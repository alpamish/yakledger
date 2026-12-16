import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { GET as GET_TRANSACTIONS, POST as POST_MOVEMENT } from "@/app/api/inventory/transactions/route";
import { POST as POST_ADJUSTMENT } from "@/app/api/inventory/adjustments/route";
import { POST as POST_ACTION } from "@/app/api/inventory/transactions/[id]/actions/route";
import { GET as GET_STOCK } from "@/app/api/inventory/stock/route";
import { seedUsers, TEST_ADMIN, buildRequest } from "../helpers";
import { createUnit, createCategory, createItem, createWarehouse } from "@/services/inventory.service";

let adminToken: string;
let userToken: string;
let itemId = "";
let whMainId = "";
let whKitchenId = "";

// AuditLog FK — service calls inside route handlers use real users.
beforeAll(async () => {
  const seeded = await seedUsers();
  adminToken = seeded.adminToken;
  userToken = seeded.userToken; // USER role: view/create/edit + receive/issue, no transfer/adjust/approve
});

beforeEach(async () => {
  // Reversal rows reference their originals (Restrict) — clear them first.
  await db.stockTransaction.deleteMany({ where: { type: "REVERSAL" } });
  await db.stockTransaction.deleteMany({});
  await db.inventoryBalance.deleteMany({});
  await db.inventoryItem.deleteMany({});
  await db.inventoryCategory.deleteMany({});
  await db.warehouse.deleteMany({});
  await db.unitOfMeasure.deleteMany({});

  const adminId = TEST_ADMIN.id;
  const uom = await createUnit({ name: "Piece", precision: 0, isActive: true }, "UOM-PCS", adminId);
  const category = await createCategory({ name: "API Category", sortOrder: 0, isActive: true }, undefined, adminId);
  const whMain = await createWarehouse({ name: "Main", warehouseType: "MAIN", isActive: true }, undefined, adminId);
  const whKitchen = await createWarehouse({ name: "Kitchen", warehouseType: "KITCHEN", isActive: true }, undefined, adminId);
  whMainId = whMain.id;
  whKitchenId = whKitchen.id;
  const item = await createItem(
    {
      name: "API Test Item",
      categoryId: category.id,
      nature: "CONSUMABLE",
      trackingMethod: "QUANTITY",
      accountingTreatment: "INVENTORY",
      isBillable: false,
      defaultSettlementMethod: "FREE_COMPANY_SUPPLIED",
      baseUomId: uom.id,
      isActive: true,
    },
    undefined,
    adminId
  );
  itemId = item.id;
});

const receiptReq = (body: Record<string, unknown>, token = adminToken) =>
  buildRequest("/api/inventory/transactions", { method: "POST", token, body: { kind: "RECEIPT", ...body } });

describe("stock API (Phase 2)", () => {
  it("posts a receipt through the endpoint and exposes the balance", async () => {
    const res = await POST_MOVEMENT(receiptReq({ itemId, warehouseId: whMainId, quantity: 5, unitCostMinor: 7000 }));
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.txnNumber).toMatch(/^STK-\d{5}$/);

    const balRes = await GET_STOCK(buildRequest(`/api/inventory/stock?itemId=${itemId}`, { token: adminToken }));
    const balBody = await balRes.json();
    expect(balBody.success).toBe(true);
    expect(balBody.data).toHaveLength(1);
    expect(balBody.data[0].quantity).toBe(5);
    expect(balBody.data[0].avgUnitCostMinor).toBe(7000);
  });

  it("rejects invalid movement payloads with 400 and errors with the right status", async () => {
    const badKind = await POST_MOVEMENT(buildRequest("/api/inventory/transactions", {
      method: "POST",
      token: adminToken,
      body: { kind: "NOPE" },
    }));
    expect(badKind.status).toBe(400);

    const negative = await POST_MOVEMENT(receiptReq({ itemId, warehouseId: whMainId, quantity: 0 }));
    expect(negative.status).toBe(400);

    const oversell = await POST_MOVEMENT(buildRequest("/api/inventory/transactions", {
      method: "POST",
      token: adminToken,
      body: { kind: "ISSUE", itemId, warehouseId: whMainId, quantity: 99 },
    }));
    expect(oversell.status).toBe(400);
    const oversellBody = await oversell.json();
    expect(oversellBody.error).toContain("Insufficient stock");
  });

  it("gates stock posting by permission (regular user has receive/issue but not transfer/approve)", async () => {
    const okIssue = await POST_MOVEMENT(buildRequest("/api/inventory/transactions", {
      method: "POST",
      token: userToken,
      body: { kind: "ISSUE", itemId, warehouseId: whMainId, quantity: 1 },
    }));
    // Nothing in stock yet — but the permission passes, so it must be a domain 400, not 403.
    expect(okIssue.status).toBe(400);

    const transfer = await POST_MOVEMENT(buildRequest("/api/inventory/transactions", {
      method: "POST",
      token: userToken,
      body: { kind: "TRANSFER", itemId, fromWarehouseId: whMainId, toWarehouseId: whKitchenId, quantity: 1 },
    }));
    expect(transfer.status).toBe(403);

    const adjust = await POST_ADJUSTMENT(buildRequest("/api/inventory/adjustments", {
      method: "POST",
      token: userToken,
      body: { itemId, warehouseId: whMainId, quantity: 1, direction: -1 },
    }));
    expect(adjust.status).toBe(403);
  });

  it("runs the full adjustment approval flow through the API", async () => {
    await POST_MOVEMENT(receiptReq({ itemId, warehouseId: whMainId, quantity: 9 }));

    const draftRes = await POST_ADJUSTMENT(buildRequest("/api/inventory/adjustments", {
      method: "POST",
      token: adminToken,
      body: { itemId, warehouseId: whMainId, quantity: 4, direction: -1, remarks: "damaged" },
    }));
    const draftBody = await draftRes.json();
    expect(draftBody.success).toBe(true);
    expect(draftBody.data.status).toBe("DRAFT");

    const balRes = await GET_STOCK(buildRequest(`/api/inventory/stock?itemId=${itemId}`, { token: adminToken }));
    const stillDraft = (await balRes.json()).data[0];
    expect(stillDraft.quantity).toBe(9); // DRAFT untouched

    const approveRes = await POST_ACTION(
      buildRequest(`/api/inventory/transactions/${draftBody.data.id}/actions`, {
        method: "POST",
        token: adminToken,
        body: { action: "APPROVE_ADJUSTMENT" },
      }),
      { params: Promise.resolve({ id: draftBody.data.id }) }
    );
    expect(approveRes.status).toBe(200);

    const afterRes = await GET_STOCK(buildRequest(`/api/inventory/stock?itemId=${itemId}`, { token: adminToken }));
    expect(((await afterRes.json()).data as { quantity: number }[])[0].quantity).toBe(5);
  });

  it("ledger listing excludes adjustment request records but includes posted adjustments", async () => {
    await POST_MOVEMENT(receiptReq({ itemId, warehouseId: whMainId, quantity: 10 }));

    const pendingRes = await POST_ADJUSTMENT(buildRequest("/api/inventory/adjustments", {
      method: "POST", token: adminToken,
      body: { itemId, warehouseId: whMainId, quantity: 1, direction: -1, remarks: "Pending" },
    }));
    const pending = (await pendingRes.json()).data;

    const approvedRes = await POST_ADJUSTMENT(buildRequest("/api/inventory/adjustments", {
      method: "POST", token: adminToken,
      body: { itemId, warehouseId: whMainId, quantity: 2, direction: -1, remarks: "Approved" },
    }));
    const approved = (await approvedRes.json()).data;
    const approvedAction = await POST_ACTION(
      buildRequest(`/api/inventory/transactions/${approved.id}/actions`, {
        method: "POST", token: adminToken, body: { action: "APPROVE_ADJUSTMENT" },
      }),
      { params: Promise.resolve({ id: approved.id }) }
    );
    expect(approvedAction.status).toBe(200);

    const rejectedRes = await POST_ADJUSTMENT(buildRequest("/api/inventory/adjustments", {
      method: "POST", token: adminToken,
      body: { itemId, warehouseId: whMainId, quantity: 1, direction: 1, remarks: "Rejected" },
    }));
    const rejected = (await rejectedRes.json()).data;
    const rejectedAction = await POST_ACTION(
      buildRequest(`/api/inventory/transactions/${rejected.id}/actions`, {
        method: "POST", token: adminToken, body: { action: "REJECT_ADJUSTMENT", reason: "Count verified" },
      }),
      { params: Promise.resolve({ id: rejected.id }) }
    );
    expect(rejectedAction.status).toBe(200);

    const ledger = await GET_TRANSACTIONS(buildRequest("/api/inventory/transactions", { token: adminToken }));
    const body = await ledger.json();
    const rows = body.data.data as Array<{ id: string; status: string; type: string }>;
    expect(rows.some((row) => row.id === pending.id)).toBe(false);
    expect(rows.some((row) => row.id === approved.id)).toBe(false);
    expect(rows.some((row) => row.id === rejected.id)).toBe(false);
    expect(rows).toHaveLength(2); // receipt + approved posted adjustment
    expect(rows.every((row) => row.status === "POSTED" || row.status === "REVERSED")).toBe(true);
  });

  it("reverses a posted movement through the approval endpoint", async () => {
    const recRes = await POST_MOVEMENT(receiptReq({ itemId, warehouseId: whMainId, quantity: 8 }));
    const txn = (await recRes.json()).data;

    const revRes = await POST_ACTION(
      buildRequest(`/api/inventory/transactions/${txn.id}/actions`, {
        method: "POST",
        token: adminToken,
        body: { action: "REVERSE", reason: "wrong GRN" },
      }),
      { params: Promise.resolve({ id: txn.id }) }
    );
    expect(revRes.status).toBe(200);

    const balRes = await GET_STOCK(buildRequest(`/api/inventory/stock?itemId=${itemId}`, { token: adminToken }));
    const data = (await balRes.json()).data;
    // Empty ledger result → balance row deleted... after full reversal quantity is 0 and recompute removes it.
    const balNow = data.length === 0 ? { quantity: 0 } : data[0];
    expect(balNow.quantity).toBe(0);
  });
});
