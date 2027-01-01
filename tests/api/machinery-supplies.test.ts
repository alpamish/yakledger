import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { ClaimStatus } from "@prisma/client";
import { seedUsers, buildRequest, TEST_USER } from "../helpers";
import { GET as LIST_SUPPLIES, POST as CREATE_SUPPLY } from "@/app/api/machinery-supplies/route";
import { GET as GET_SUPPLY } from "@/app/api/machinery-supplies/[id]/route";
import { POST as SUPPLY_ACTION } from "@/app/api/machinery-supplies/[id]/actions/route";
import { GET as LIST_SETTLEMENTS } from "@/app/api/machinery-supplies/settlements/route";
import { GET as LIST_INSTALLATIONS } from "@/app/api/machinery-supplies/installations/route";
import { GET as CONSUMPTION_REPORT } from "@/app/api/machinery-supplies/reports/consumption/route";
import { POST as INVENTORY_TRANSACTION_ACTIONS } from "@/app/api/inventory/transactions/[id]/actions/route";
import {
  POST as APPLY_SETTLEMENT,
  DELETE as DETACH_SETTLEMENT,
} from "@/app/api/contractor-claims/[id]/supply-settlements/route";
import { toMinor } from "@/lib/money";
import { postReceipt } from "@/services/stock-transaction.service";

const UNIT_COST_MINOR = toMinor(12.5);

let adminToken = "";
let userToken = "";
let adminId = "";
let contractorId: string;
let contractId: string;
let itemId: string;
let warehouseId: string;
let contractorMachineId: string;
let claimCounter = 0;

/** Create a DRAFT claim (with one line) directly so routes can be exercised. */
async function makeClaim(gross: number, status: ClaimStatus = ClaimStatus.DRAFT) {
  claimCounter += 1;
  const claim = await db.contractorClaim.create({
    data: {
      claimNumber: `CLM-P3A-${String(claimCounter).padStart(4, "0")}`,
      contractorId,
      contractId,
      title: `P3 API claim ${claimCounter}`,
      periodStart: new Date(),
      periodEnd: new Date(),
      grossAmount: gross,
      netAmount: gross,
      status,
      createdBy: adminId,
    },
  });
  await db.contractorClaimLine.create({
    data: {
      claimId: claim.id,
      description: "P3 API line",
      quantity: 1,
      rateAmount: gross,
      amount: gross,
    },
  });
  return claim;
}

async function createSupply(quantity: number, overrides: Record<string, unknown> = {}) {
  return CREATE_SUPPLY(
    buildRequest("/api/machinery-supplies", {
      token: adminToken,
      method: "POST",
      body: {
        itemId,
        warehouseId,
        machineryId: contractorMachineId,
        quantity,
        supplyType: "OIL",
        purpose: "TOPUP",
        settlementMethod: "DEDUCT_FROM_CONTRACTOR",
        ...overrides,
      },
    })
  );
}

beforeAll(async () => {
  const { adminToken: seededAdminToken, userToken: seededUserToken, admin } = await seedUsers();
  adminToken = seededAdminToken;
  userToken = seededUserToken;
  adminId = admin.id;

  const uom = await db.unitOfMeasure.create({
    data: { code: "UOM-L", name: "Litre", precision: 2, createdBy: adminId },
  });
  const category = await db.inventoryCategory.create({
    data: { code: "CAT-P3A-OILS", name: "P3 API Oils", sortOrder: 99, createdBy: adminId },
  });
  const item = await db.inventoryItem.create({
    data: {
      itemCode: "ITM-P3A-OIL",
      name: "Engine Oil 15W-40 (P3 API)",
      categoryId: category.id,
      nature: "CONSUMABLE",
      trackingMethod: "QUANTITY",
      accountingTreatment: "INVENTORY",
      baseUomId: uom.id,
      useArea: "MACHINERY",
      isBillable: true,
      purchasePriceMinor: toMinor(12.5),
      salePriceMinor: toMinor(15),
      createdBy: adminId,
    },
  });
  const warehouse = await db.warehouse.create({
    data: { code: "WH-P3A", name: "P3 API Store", warehouseType: "MAIN", createdBy: adminId },
  });

  const contractor = await db.contractor.create({
    data: {
      contractorName: "P3 API Machinery Co",
      fatherName: "Test",
      phoneNumber: "0700000000",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
  const contract = await db.contractorContract.create({
    data: {
      contractNumber: "CON-P3A-001",
      contractorId: contractor.id,
      title: "P3 API machinery hire",
      startDate: new Date(),
      createdBy: adminId,
    },
  });
  const machine = await db.machinery.create({
    data: {
      machineryName: "Truck T300",
      machineryType: "TRUCK",
      assignedContractorId: contractor.id,
      ownershipType: "CONTRACTOR_OWNED",
      createdBy: adminId,
    },
  });

  await postReceipt(
    {
      itemId: item.id,
      warehouseId: warehouse.id,
      quantity: 200,
      unitCostMinor: UNIT_COST_MINOR,
      remarks: "P3 API opening stock",
    },
    adminId
  );

  contractorId = contractor.id;
  contractId = contract.id;
  itemId = item.id;
  warehouseId = warehouse.id;
  contractorMachineId = machine.id;
});

describe("/api/machinery-supplies — auth & validation", () => {
  it("rejects an unauthenticated list request", async () => {
    const res = await LIST_SUPPLIES(buildRequest("/api/machinery-supplies"));
    expect(res.status).toBe(401);
  });

  it("rejects an unauthenticated issue request", async () => {
    const res = await CREATE_SUPPLY(
      buildRequest("/api/machinery-supplies", { method: "POST", body: {} })
    );
    expect(res.status).toBe(401);
  });

  it("forbids issuing supplies for a plain USER", async () => {
    const res = await CREATE_SUPPLY(
      buildRequest("/api/machinery-supplies", {
        token: userToken,
        method: "POST",
        body: {
          itemId,
          warehouseId,
          machineryId: contractorMachineId,
          quantity: 1,
          supplyType: "OIL",
          settlementMethod: "DEDUCT_FROM_CONTRACTOR",
        },
      })
    );
    expect(res.status).toBe(403);
  });

  it("does not allow an authorized creator to issue stock against another user machinery", async () => {
    const permissions = await db.permission.findMany({
      where: { name: { in: ["machinerySupplies:create", "inventory:view", "inventory:issue", "content:machinery"] } },
    });
    expect(permissions).toHaveLength(4);
    for (const permission of permissions) {
      const granted = permission.name !== "content:machinery";
      await db.userPermission.upsert({
        where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission.id } },
        create: { userId: TEST_USER.id, permissionId: permission.id, granted },
        update: { granted },
      });
    }
    try {
      const res = await CREATE_SUPPLY(
        buildRequest("/api/machinery-supplies", {
          token: userToken,
          method: "POST",
          body: { itemId, warehouseId, machineryId: contractorMachineId, quantity: 1, supplyType: "OIL", settlementMethod: "DEDUCT_FROM_CONTRACTOR" },
        })
      );
      expect(res.status).toBe(404);
    } finally {
      await db.userPermission.deleteMany({
        where: { userId: TEST_USER.id, permissionId: { in: permissions.map((permission) => permission.id) } },
      });
    }
  });
  it("validates the issue payload", async () => {
    const res = await CREATE_SUPPLY(
      buildRequest("/api/machinery-supplies", {
        token: adminToken,
        method: "POST",
        body: { itemId, warehouseId, machineryId: contractorMachineId, quantity: 0, supplyType: "OIL" },
      })
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
  });
});

describe("/api/machinery-supplies — issue & read", () => {
  it("issues a supply and returns SUP-##### with a PENDING settlement", async () => {
    const res = await createSupply(5);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.supplyNumber).toMatch(/^SUP-\d{5}$/);
    expect(body.data.status).toBe("ACTIVE");
    expect(body.data.settlementStatus).toBe("PENDING");
    expect(body.data.totalCostMinor).toBe(5 * UNIT_COST_MINOR);
  });

  it("lists supplies with aggregates", async () => {
    const res = await LIST_SUPPLIES(
      buildRequest(`/api/machinery-supplies?contractorId=${contractorId}`, { token: adminToken })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.total).toBeGreaterThan(0);
    expect(body.data.aggregates.length).toBeGreaterThan(0);
  });

  it("scopes list and detail reads for a user with view permission but no machinery grant", async () => {
    const permission = await db.permission.findUnique({ where: { name: "machinerySupplies:view" } });
    expect(permission).toBeTruthy();
    // The USER role receives content:machinery via timesheets/fuel dependencies;
    // deny it so this actor really has no machinery grant.
    const contentPermission = await db.permission.findUnique({
      where: { name: "content:machinery" },
    });
    expect(contentPermission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission!.id } },
      create: { userId: TEST_USER.id, permissionId: permission!.id, granted: true },
      update: { granted: true },
    });
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: contentPermission!.id } },
      create: { userId: TEST_USER.id, permissionId: contentPermission!.id, granted: false },
      update: { granted: false },
    });
    try {
      const created = await createSupply(1);
      const supply = (await created.json()).data;
      const list = await LIST_SUPPLIES(buildRequest("/api/machinery-supplies", { token: userToken }));
      expect(list.status).toBe(200);
      const listBody = await list.json();
      expect(listBody.data.data.some((row: { id: string }) => row.id === supply.id)).toBe(false);
      const detail = await GET_SUPPLY(
        buildRequest("/api/machinery-supplies/" + supply.id, { token: userToken }),
        { params: Promise.resolve({ id: supply.id }) }
      );
      expect(detail.status).toBe(404);
    } finally {
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: permission!.id } });
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: contentPermission!.id } });
    }
  });
  it("returns one supply with its settlement", async () => {
    const created = await createSupply(2);
    const supply = (await created.json()).data;

    const res = await GET_SUPPLY(
      buildRequest(`/api/machinery-supplies/${supply.id}`, { token: adminToken }),
      { params: Promise.resolve({ id: supply.id }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.id).toBe(supply.id);
    expect(body.data.settlements).toHaveLength(1);
  });

  it("404s for an unknown supply", async () => {
    const res = await GET_SUPPLY(
      buildRequest("/api/machinery-supplies/never-exists", { token: adminToken }),
      { params: Promise.resolve({ id: "never-exists" }) }
    );
    expect(res.status).toBe(404);
  });

  it("lists pending settlements for the contractor", async () => {
    const res = await LIST_SETTLEMENTS(
      buildRequest(`/api/machinery-supplies/settlements?contractorId=${contractorId}&page=1&pageSize=1`, {
        token: adminToken,
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(1);
    expect(body.pagination.total).toBeGreaterThan(0);
    expect(body.pagination.page).toBe(1);
    expect(body.pagination.pageSize).toBe(1);
    expect(body.data.every((s: { status: string }) => s.status === "PENDING")).toBe(true);
  });
});

describe("/api/machinery-supplies/[id]/actions", () => {
  it("records an installation", async () => {
    const created = await createSupply(4, { purpose: "SCHEDULED_REPLACEMENT" });
    const supply = (await created.json()).data;

    const res = await SUPPLY_ACTION(
      buildRequest(`/api/machinery-supplies/${supply.id}/actions`, {
        token: adminToken,
        method: "POST",
        body: {
          action: "INSTALL",
          installDate: new Date().toISOString(),
          meterReading: 900,
          meterType: "HOURS",
          expectedIntervalValue: 250,
          expectedIntervalUnit: "HOURS",
        },
      }),
      { params: Promise.resolve({ id: supply.id }) }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.nextDueMeter).toBe(1150);
  });

  it("blocks generic inventory reversal of a machinery-supply source movement", async () => {
    const created = await createSupply(2);
    const supply = (await created.json()).data;
    const stockBefore = await db.stockTransaction.findUniqueOrThrow({
      where: { id: supply.stockTransactionId },
    });
    const balanceBefore = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    const settlementBefore = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });

    const response = await INVENTORY_TRANSACTION_ACTIONS(
      buildRequest(`/api/inventory/transactions/${supply.stockTransactionId}/actions`, {
        token: adminToken,
        method: "POST",
        body: { action: "REVERSE", reason: "generic reversal must not bypass supply workflow" },
      }),
      { params: Promise.resolve({ id: supply.stockTransactionId }) }
    );
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("machinery supply");

    const [stockAfter, balanceAfter, supplyAfter, settlementAfter] = await Promise.all([
      db.stockTransaction.findUniqueOrThrow({ where: { id: supply.stockTransactionId } }),
      db.inventoryBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId, warehouseId } },
      }),
      db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } }),
      db.supplySettlement.findUniqueOrThrow({ where: { machinerySupplyId: supply.id } }),
    ]);
    expect(stockAfter.status).toBe(stockBefore.status);
    expect(balanceAfter.quantity).toBe(balanceBefore.quantity);
    expect(supplyAfter.status).toBe("ACTIVE");
    expect(settlementAfter.status).toBe(settlementBefore.status);
  });

  it("reverses a supply (approval permission)", async () => {
    const created = await createSupply(3);
    const supply = (await created.json()).data;

    const res = await SUPPLY_ACTION(
      buildRequest(`/api/machinery-supplies/${supply.id}/actions`, {
        token: adminToken,
        method: "POST",
        body: { action: "REVERSE", reason: "Issued to the wrong machine" },
      }),
      { params: Promise.resolve({ id: supply.id }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.original.status).toBe("REVERSED");
    expect(body.data.original.settlementStatus).toBe("REVERSED");
  });

  it("keeps stock and supply unchanged when reversal is blocked by a posted claim", async () => {
    const created = await createSupply(2);
    const supply = (await created.json()).data;
    const settlement = await db.supplySettlement.findUniqueOrThrow({ where: { machinerySupplyId: supply.id } });
    const claim = await makeClaim(500);
    const applied = await APPLY_SETTLEMENT(
      buildRequest("/api/contractor-claims/" + claim.id + "/supply-settlements", {
        token: adminToken, method: "POST", body: { settlementId: settlement.id },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(applied.status).toBe(201);
    await db.contractorClaim.update({ where: { id: claim.id }, data: { status: "SUBMITTED" } });
    const stockBefore = await db.stockTransaction.findUniqueOrThrow({ where: { id: supply.stockTransactionId } });

    const reversed = await SUPPLY_ACTION(
      buildRequest("/api/machinery-supplies/" + supply.id + "/actions", {
        token: adminToken, method: "POST", body: { action: "REVERSE", reason: "claim already submitted" },
      }),
      { params: Promise.resolve({ id: supply.id }) }
    );
    expect(reversed.status).toBe(409);
    const [stockAfter, supplyAfter] = await Promise.all([
      db.stockTransaction.findUniqueOrThrow({ where: { id: supply.stockTransactionId } }),
      db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } }),
    ]);
    expect(stockAfter.status).toBe(stockBefore.status);
    expect(supplyAfter.status).toBe("ACTIVE");
  });
  it("forbids reversing a supply without approval permission", async () => {
    const created = await createSupply(1);
    const supply = (await created.json()).data;

    const res = await SUPPLY_ACTION(
      buildRequest(`/api/machinery-supplies/${supply.id}/actions`, {
        token: userToken,
        method: "POST",
        body: { action: "REVERSE", reason: "not allowed for regular user" },
      }),
      { params: Promise.resolve({ id: supply.id }) }
    );
    expect(res.status).toBe(403);
    const untouched = await db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } });
    expect(untouched.status).toBe("ACTIVE");
  });

  it("hides out-of-scope supply reversal from a non-admin approver", async () => {
    const permissions = await db.permission.findMany({
      where: { name: { in: ["machinerySupplies:approve", "machinerySupplies:view"] } },
    });
    expect(permissions).toHaveLength(2);
    for (const permission of permissions) {
      await db.userPermission.upsert({
        where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission.id } },
        create: { userId: TEST_USER.id, permissionId: permission.id, granted: true },
        update: { granted: true },
      });
    }
    try {
      const created = await createSupply(1);
      const supply = (await created.json()).data;

      const res = await SUPPLY_ACTION(
        buildRequest(`/api/machinery-supplies/${supply.id}/actions`, {
          token: userToken,
          method: "POST",
          body: { action: "REVERSE", reason: "out of scope supply" },
        }),
        { params: Promise.resolve({ id: supply.id }) }
      );
      expect(res.status).toBe(404);
      const untouched = await db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } });
      expect(untouched.status).toBe("ACTIVE");
    } finally {
      await db.userPermission.deleteMany({
        where: {
          userId: TEST_USER.id,
          permissionId: { in: permissions.map((permission) => permission.id) },
        },
      });
    }
  });

  it("rejects a repeated dedicated reversal without restoring stock twice", async () => {
    const created = await createSupply(2);
    const supply = (await created.json()).data;
    const balanceBeforeReversal = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });

    const first = await SUPPLY_ACTION(
      buildRequest(`/api/machinery-supplies/${supply.id}/actions`, {
        token: adminToken,
        method: "POST",
        body: { action: "REVERSE", reason: "first reversal" },
      }),
      { params: Promise.resolve({ id: supply.id }) }
    );
    expect(first.status).toBe(200);
    const balanceAfterFirst = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });

    const second = await SUPPLY_ACTION(
      buildRequest(`/api/machinery-supplies/${supply.id}/actions`, {
        token: adminToken,
        method: "POST",
        body: { action: "REVERSE", reason: "second reversal" },
      }),
      { params: Promise.resolve({ id: supply.id }) }
    );
    expect(second.status).toBe(409);

    const [balanceAfterSecond, twinCount, reversalCount] = await Promise.all([
      db.inventoryBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId, warehouseId } },
      }),
      db.machinerySupply.count({ where: { reversalOfId: supply.id } }),
      db.stockTransaction.count({ where: { reversalOfId: supply.stockTransactionId } }),
    ]);
    expect(balanceAfterSecond.quantity).toBe(balanceAfterFirst.quantity);
    expect(balanceAfterSecond.quantity).toBeGreaterThan(balanceBeforeReversal.quantity);
    expect(twinCount).toBe(1);
    expect(reversalCount).toBe(1);
  });

  it("rejects an unknown action", async () => {
    const created = await createSupply(1);
    const supply = (await created.json()).data;

    const res = await SUPPLY_ACTION(
      buildRequest(`/api/machinery-supplies/${supply.id}/actions`, {
        token: adminToken,
        method: "POST",
        body: { action: "NOPE" },
      }),
      { params: Promise.resolve({ id: supply.id }) }
    );
    expect(res.status).toBe(400);
  });
  it("lists installation history for a machine", async () => {
    const created = await createSupply(3, { purpose: "SCHEDULED_REPLACEMENT" });
    const supply = (await created.json()).data;
    await SUPPLY_ACTION(
      buildRequest(`/api/machinery-supplies/${supply.id}/actions`, {
        token: adminToken,
        method: "POST",
        body: {
          action: "INSTALL",
          installDate: new Date().toISOString(),
          meterReading: 500,
          meterType: "HOURS",
          expectedIntervalValue: 250,
          expectedIntervalUnit: "HOURS",
        },
      }),
      { params: Promise.resolve({ id: supply.id }) }
    );

    const res = await LIST_INSTALLATIONS(
      buildRequest(`/api/machinery-supplies/installations?machineryId=${contractorMachineId}&page=1&pageSize=1`, {
        token: adminToken,
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.pagination.total).toBeGreaterThan(0);
    expect(body.pagination.pageSize).toBe(1);
    expect(body.data[0].machinery.machineryName).toBe("Truck T300");
    expect(body.data[0].nextDueMeter).toBe(750);
  });

  it("returns the machinery consumption report in minor units", async () => {
    const res = await CONSUMPTION_REPORT(
      buildRequest(`/api/machinery-supplies/reports/consumption?machineryId=${contractorMachineId}`, {
        token: adminToken,
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    const truck = body.data.find(
      (r: { machineryId: string }) => r.machineryId === contractorMachineId
    );
    expect(truck).toBeTruthy();
    expect(truck.totalCostMinor).toBeGreaterThan(0);
    expect(truck.suppliesCount).toBeGreaterThan(0);
  });
});

describe("/api/contractor-claims/[id]/supply-settlements", () => {
  it("applies a pending settlement to a draft claim and detaches it again", async () => {
    const created = await createSupply(5);
    const supply = (await created.json()).data;
    const settlementId = supply.settlements
      ? supply.settlements[0].id
      : (await db.supplySettlement.findUniqueOrThrow({ where: { machinerySupplyId: supply.id } })).id;

    const claim = await makeClaim(500);

    const applyRes = await APPLY_SETTLEMENT(
      buildRequest(`/api/contractor-claims/${claim.id}/supply-settlements`, {
        token: adminToken,
        method: "POST",
        body: { settlementId },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(applyRes.status).toBe(201);
    const applied = await applyRes.json();
    expect(applied.success).toBe(true);
    // Deduction is charged at the item's sale price (5 × 15 = 75), not the unit cost.
    expect(applied.data.deductionsTotal).toBe(5 * 15);
    expect(applied.data.netAmount).toBe(500 - 5 * 15);

    const deduction = await db.contractorDeduction.findFirst({ where: { claimId: claim.id } });
    expect(deduction?.type).toBe("MATERIALS");
    expect(deduction?.supplySettlementId).toBe(settlementId);

    const detachRes = await DETACH_SETTLEMENT(
      buildRequest(
        `/api/contractor-claims/${claim.id}/supply-settlements?settlementId=${settlementId}`,
        { token: adminToken, method: "DELETE" }
      ),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(detachRes.status).toBe(200);
    const detached = await detachRes.json();
    expect(detached.data.deductionsTotal).toBe(0);
    expect(detached.data.netAmount).toBe(500);

    const settled = await db.supplySettlement.findUnique({ where: { id: settlementId } });
    expect(settled?.status).toBe("PENDING");
    expect(settled?.claimId).toBeNull();
  });

  it("cannot detach a settlement through a different accessible claim URL", async () => {
    const created = await createSupply(2);
    const supply = (await created.json()).data;
    const settlementId = (await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    })).id;
    const actualClaim = await makeClaim(500);
    const otherClaim = await makeClaim(600);

    const applyRes = await APPLY_SETTLEMENT(
      buildRequest("/api/contractor-claims/" + actualClaim.id + "/supply-settlements", {
        token: adminToken,
        method: "POST",
        body: { settlementId },
      }),
      { params: Promise.resolve({ id: actualClaim.id }) }
    );
    expect(applyRes.status).toBe(201);

    const detachRes = await DETACH_SETTLEMENT(
      buildRequest("/api/contractor-claims/" + otherClaim.id + "/supply-settlements?settlementId=" + settlementId, {
        token: adminToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: otherClaim.id }) }
    );
    expect(detachRes.status).toBe(404);
    const unchanged = await db.supplySettlement.findUniqueOrThrow({ where: { id: settlementId } });
    expect(unchanged.claimId).toBe(actualClaim.id);
    expect(unchanged.status).toBe("APPLIED");
  });

  it("requires the settlementId query parameter on detach", async () => {
    const claim = await makeClaim(500);
    const res = await DETACH_SETTLEMENT(
      buildRequest(`/api/contractor-claims/${claim.id}/supply-settlements`, {
        token: adminToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(res.status).toBe(400);
  });

  it("refuses to apply a settlement to a submitted claim", async () => {
    const created = await createSupply(2);
    const supply = (await created.json()).data;
    const settlementId = (
      await db.supplySettlement.findUniqueOrThrow({ where: { machinerySupplyId: supply.id } })
    ).id;
    const claim = await makeClaim(500, "SUBMITTED");

    const res = await APPLY_SETTLEMENT(
      buildRequest(`/api/contractor-claims/${claim.id}/supply-settlements`, {
        token: adminToken,
        method: "POST",
        body: { settlementId },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(res.status).toBe(409);
  });

  it("404s when the claim does not exist", async () => {
    const created = await createSupply(1);
    const supply = (await created.json()).data;
    const settlementId = (
      await db.supplySettlement.findUniqueOrThrow({ where: { machinerySupplyId: supply.id } })
    ).id;

    const res = await APPLY_SETTLEMENT(
      buildRequest("/api/contractor-claims/never-exists/supply-settlements", {
        token: adminToken,
        method: "POST",
        body: { settlementId },
      }),
      { params: Promise.resolve({ id: "never-exists" }) }
    );
    expect(res.status).toBe(404);
  });

  it("forbids applying settlements for a plain USER", async () => {
    const created = await createSupply(1);
    const supply = (await created.json()).data;
    const settlementId = (
      await db.supplySettlement.findUniqueOrThrow({ where: { machinerySupplyId: supply.id } })
    ).id;
    const claim = await makeClaim(500);

    const res = await APPLY_SETTLEMENT(
      buildRequest(`/api/contractor-claims/${claim.id}/supply-settlements`, {
        token: userToken,
        method: "POST",
        body: { settlementId },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(res.status).toBe(403);
  });
});
