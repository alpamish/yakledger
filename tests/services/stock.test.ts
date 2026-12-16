import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN } from "../helpers";
import { createUnit, createCategory, createItem } from "@/services/inventory.service";
import {
  postReceipt,
  postIssue,
  postTransfer,
  postReturn,
  requestAdjustment,
  approveAdjustment,
  rejectAdjustment,
  reverseStockTransaction,
  recomputeBalances,
  getStockCard,
} from "@/services/stock-transaction.service";
import { toMinor } from "@/lib/money";
import { getValuation } from "@/services/inventory-valuation.service";

// AuditLog has a real FK on userId — use a seeded user.
const USER = TEST_ADMIN.id;

let itemId = "";
let whMainId = "";
let whKitchenId = "";

beforeAll(async () => {
  await seedUsers();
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

  const uom = await createUnit({ name: "Piece", precision: 0, isActive: true }, "UOM-PCS", USER);
  const category = await createCategory(
    { name: "Test Category", defaultNature: "CONSUMABLE", sortOrder: 0, isActive: true },
    undefined,
    USER
  );
  const { createWarehouse } = await import("@/services/inventory.service");
  const whMain = await createWarehouse({ name: "Main", warehouseType: "MAIN", isActive: true }, undefined, USER);
  const whKitchen = await createWarehouse({ name: "Kitchen", warehouseType: "KITCHEN", isActive: true }, undefined, USER);
  whMainId = whMain.id;
  whKitchenId = whKitchen.id;

  const item = await createItem(
    {
      name: "Test Oil 1L",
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
    USER
  );
  itemId = item.id;
});

describe("stock ledger (Phase 2)", () => {
  it("recomputes average cost when a reversal removes stock at its original value", async () => {
    const { movingAverageUnitCostAfterRemoval } = await import("@/lib/stock-math");
    expect(movingAverageUnitCostAfterRemoval(10, 2_000, 5, 1_000)).toBe(3_000);
    expect(() => movingAverageUnitCostAfterRemoval(10, 1_000, 5, 3_000)).toThrow(
      "Removal cost exceeds the current stock value"
    );
  });
  it("receipts build stock and moving average; costless receipts keep the average", async () => {
    const r1 = await postReceipt(
      { itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: toMinor(100) + 50 }, // 10,050 minor
      USER
    );
    expect(r1!.txnNumber).toMatch(/^STK-\d{5}$/);
    let bal = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(bal.quantity).toBe(10);
    expect(bal.avgUnitCostMinor).toBe(10050);

    // 5 more @ 10,950: avg = (10*10050 + 5*10950) / 15 = 10,350
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 5, unitCostMinor: toMinor(109.5) }, USER);
    bal = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(bal.quantity).toBe(15);
    expect(bal.avgUnitCostMinor).toBe(10350);

    // Costless receipt keeps the average.
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 5 }, USER);
    bal = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(bal.quantity).toBe(20);
    expect(bal.avgUnitCostMinor).toBe(10350);
  });

  it("records issue cost and restores the original moving average on reversal", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: 1_000 }, USER);
    const issue = await postIssue({ itemId, warehouseId: whMainId, quantity: 5 }, USER);
    expect(issue).toMatchObject({ unitCostMinor: 1_000, totalCostMinor: 5_000 });

    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: 2_000 }, USER);
    const { reversal } = await reverseStockTransaction(issue!.id, "restore issue valuation", USER);
    expect(reversal).toMatchObject({ unitCostMinor: 1_000, totalCostMinor: 5_000 });

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(balance).toMatchObject({ quantity: 20, avgUnitCostMinor: 1_500 });
  });

  it("carries source moving-average cost across warehouse transfers", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: 1_000 }, USER);
    await postReceipt({ itemId, warehouseId: whKitchenId, quantity: 10, unitCostMinor: 2_000 }, USER);

    const { out, back } = await postTransfer(
      { itemId, fromWarehouseId: whMainId, toWarehouseId: whKitchenId, quantity: 10 },
      USER
    ) as { out: { unitCostMinor: number | null; totalCostMinor: number | null }; back: { unitCostMinor: number | null; totalCostMinor: number | null } };

    expect(out).toMatchObject({ unitCostMinor: 1_000, totalCostMinor: 10_000 });
    expect(back).toMatchObject({ unitCostMinor: 1_000, totalCostMinor: 10_000 });
    const destination = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whKitchenId } },
    });
    expect(destination).toMatchObject({ quantity: 20, avgUnitCostMinor: 1_500 });
  });

  it("refuses to issue more than available (negative stock prohibited)", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 5 }, USER);
    await expect(
      postIssue({ itemId, warehouseId: whMainId, quantity: 6 }, USER)
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("Insufficient stock") });
    const bal = await db.inventoryBalance.findUnique({ where: { itemId_warehouseId: { itemId, warehouseId: whMainId } } });
    expect(bal?.quantity).toBe(5);
  });

  it("issues decrease stock and transfers create a linked pair", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 12 }, USER);
    const issue = await postIssue({ itemId, warehouseId: whMainId, quantity: 2 }, USER);
    expect(issue!.direction).toBe(-1);

    const { out, back } = (await postTransfer(
      { itemId, fromWarehouseId: whMainId, toWarehouseId: whKitchenId, quantity: 4 },
      USER
    )) as { out: { transferGroupId: string | null; type: string }; back: { transferGroupId: string | null; type: string } };
    expect(out.type).toBe("TRANSFER_OUT");
    expect(back.type).toBe("TRANSFER_IN");
    expect(out.transferGroupId).toBe(back.transferGroupId);
    expect(out.transferGroupId).not.toBeNull();

    const main = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    const kitchen = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whKitchenId } },
    });
    expect(main.quantity).toBe(6);
    expect(kitchen.quantity).toBe(4);

    await expect(
      postTransfer({ itemId, fromWarehouseId: whMainId, toWarehouseId: whMainId, quantity: 1 }, USER)
    ).rejects.toMatchObject({ status: 400 });
  });

  it("replays a transfer idempotently as the complete linked pair", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: 1_000 }, USER);
    const input = {
      itemId,
      fromWarehouseId: whMainId,
      toWarehouseId: whKitchenId,
      quantity: 3,
      idempotencyKey: `transfer-retry-${Date.now()}`,
    };
    const first = await postTransfer(input, USER) as {
      out: { id: string; transferGroupId: string | null; unitCostMinor: number | null; totalCostMinor: number | null };
      back: { id: string; transferGroupId: string | null; unitCostMinor: number | null; totalCostMinor: number | null };
    };
    const replay = await postTransfer(input, USER) as {
      out: { id: string; transferGroupId: string | null; unitCostMinor: number | null; totalCostMinor: number | null };
      back: { id: string; transferGroupId: string | null; unitCostMinor: number | null; totalCostMinor: number | null };
    };

    expect(replay.out.id).toBe(first.out.id);
    expect(replay.back.id).toBe(first.back.id);
    expect(first.out).toMatchObject({ unitCostMinor: 1_000, totalCostMinor: 3_000 });
    expect(first.back).toMatchObject({ unitCostMinor: 1_000, totalCostMinor: 3_000 });
    expect(replay.out.unitCostMinor).toBe(1_000);
    expect(replay.back.unitCostMinor).toBe(1_000);
    expect(first.out.transferGroupId).toBe(first.back.transferGroupId);
    expect(await db.stockTransaction.count({ where: { transferGroupId: first.out.transferGroupId } })).toBe(2);

    const main = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    const kitchen = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whKitchenId } },
    });
    expect(main.quantity).toBe(7);
    expect(kitchen.quantity).toBe(3);
  });

  it("reverses a transfer at its original cost after destination revaluation", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: 1_000 }, USER);
    const transfer = await postTransfer(
      { itemId, fromWarehouseId: whMainId, toWarehouseId: whKitchenId, quantity: 5 },
      USER
    ) as { out: { id: string; unitCostMinor: number | null }; back: { id: string; unitCostMinor: number | null } };
    expect(transfer.out.unitCostMinor).toBe(1_000);
    expect(transfer.back.unitCostMinor).toBe(1_000);

    await postReceipt({ itemId, warehouseId: whKitchenId, quantity: 5, unitCostMinor: 3_000 }, USER);
    const reversed = await reverseStockTransaction(transfer.out.id, "undo transfer valuation", USER);
    const reversals = [reversed, ...(reversed.paired ?? [])].map((entry) => entry.reversal);
    expect(reversals).toHaveLength(2);
    expect(reversals.every((entry) => entry.unitCostMinor === 1_000)).toBe(true);
    expect(reversals.every((entry) => entry.totalCostMinor === 5_000)).toBe(true);

    const source = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    const destination = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whKitchenId } },
    });
    expect(source).toMatchObject({ quantity: 10, avgUnitCostMinor: 1_000 });
    expect(destination).toMatchObject({ quantity: 5, avgUnitCostMinor: 3_000 });
  });

  it("reverses both halves of a transfer atomically", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10 }, USER);
    const transfer = await postTransfer(
      { itemId, fromWarehouseId: whMainId, toWarehouseId: whKitchenId, quantity: 4 },
      USER
    ) as { out: { id: string; transferGroupId: string }; back: { id: string } };

    const result = await reverseStockTransaction(transfer.out.id, "wrong destination", USER);
    expect(result.original.status).toBe("REVERSED");
    expect(result.paired).toHaveLength(1);
    expect(result.paired?.[0].original.id).toBe(transfer.back.id);
    expect(result.paired?.[0].original.status).toBe("REVERSED");

    const main = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    const kitchen = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whKitchenId } },
    });
    expect(main.quantity).toBe(10);
    expect(kitchen.quantity).toBe(0);
    expect(await db.stockTransaction.count({ where: { reversalOfId: { in: [transfer.out.id, transfer.back.id] } } })).toBe(2);

    await expect(
      reverseStockTransaction(transfer.back.id, "retry pair reversal", USER)
    ).rejects.toMatchObject({ status: 409 });
  });
  it("reverses a posted movement once and rebuilds the balance; double reversal → 409", async () => {
    const receipt = await postReceipt({ itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: 5000 }, USER);
    const { original, reversal } = await reverseStockTransaction(receipt!.id, "wrong delivery", USER);
    expect(original.status).toBe("REVERSED");
    expect(reversal.type).toBe("REVERSAL");
    expect(reversal.direction).toBe(-1);
    expect(reversal.reversalOfId).toBe(original.id);

    const bal = await db.inventoryBalance.findUnique({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(bal?.quantity ?? 0).toBe(0);

    await expect(
      reverseStockTransaction(receipt!.id, "again", USER)
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      reverseStockTransaction(reversal.id, "reversal reversal", USER)
    ).rejects.toMatchObject({ status: 400 });
  });

  it("outbound reversal refuses when the stock was already consumed", async () => {
    const receipt = await postReceipt({ itemId, warehouseId: whMainId, quantity: 10 }, USER);
    await postIssue({ itemId, warehouseId: whMainId, quantity: 10 }, USER);
    await expect(
      reverseStockTransaction(receipt!.id, "mistake", USER)
    ).rejects.toMatchObject({ status: 409 });
  });

  it("adjustments are DRAFT until approved, then applied exactly once", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10 }, USER);

    const draft = await requestAdjustment(
      { itemId, warehouseId: whMainId, quantity: 2, direction: -1, remarks: "cycle count" },
      USER
    );
    expect(draft.status).toBe("DRAFT");

    // DRAFT does not touch balances.
    let bal = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(bal.quantity).toBe(10);

    const posted = await approveAdjustment(draft.id, USER);
    expect(posted.status).toBe("POSTED");
    bal = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(bal.quantity).toBe(8);

    const approvedRequest = await db.stockTransaction.findUniqueOrThrow({ where: { id: draft.id } });
    expect(approvedRequest.status).toBe("APPROVED");
    expect(approvedRequest.approvedPostingId).toBe(posted.id);
    expect(approvedRequest.approvedBy).toBe(USER);
    expect(approvedRequest.approvedAt).toBeInstanceOf(Date);
    await expect(approveAdjustment(draft.id, USER)).rejects.toMatchObject({ status: 409 });

    // Positive adjustment approval adds stock back.
    const up = await requestAdjustment({ itemId, warehouseId: whMainId, quantity: 3, direction: 1 }, USER);
    await approveAdjustment(up.id, USER);
    bal = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(bal.quantity).toBe(11);
  });

  it("rejection retains its reason and does not change stock", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10 }, USER);
    const request = await requestAdjustment(
      { itemId, warehouseId: whMainId, quantity: 4, direction: -1, remarks: "Count mismatch" },
      USER
    );
    const rejected = await rejectAdjustment(request.id, "Physical recount confirms no shortage", USER);
    expect(rejected.status).toBe("REJECTED");
    expect(rejected.rejectedBy).toBe(USER);
    expect(rejected.rejectedAt).toBeInstanceOf(Date);
    expect(rejected.rejectionReason).toBe("Physical recount confirms no shortage");
    expect(rejected.approvedPostingId).toBeNull();
    await expect(approveAdjustment(request.id, USER)).rejects.toMatchObject({ status: 409 });
    await expect(rejectAdjustment(request.id, "Duplicate decision", USER)).rejects.toMatchObject({ status: 409 });
    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(balance.quantity).toBe(10);
    await expect(rejectAdjustment(request.id, " ", USER)).rejects.toMatchObject({ status: 400 });
  });

  it("idempotencyKey replays return the original posting without double-applying", async () => {
    const key = `retry-${Date.now()}`;
    const first = await postReceipt(
      { itemId, warehouseId: whMainId, quantity: 7, unitCostMinor: 3000, idempotencyKey: key },
      USER
    );
    const second = await postReceipt(
      { itemId, warehouseId: whMainId, quantity: 7, unitCostMinor: 3000, idempotencyKey: key },
      USER
    );
    expect(second!.id).toBe(first!.id);
    const bal = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    expect(bal.quantity).toBe(7); // not 14
  });

  it("recomputeBalances replays the ledger deterministically (reconcile matches derived balances)", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: 5000 }, USER);
    await postIssue({ itemId, warehouseId: whMainId, quantity: 4 }, USER);
    await postTransfer({ itemId, fromWarehouseId: whMainId, toWarehouseId: whKitchenId, quantity: 2 }, USER);
    const ret = await postReturn({ itemId, warehouseId: whMainId, quantity: 1 }, USER);
    await reverseStockTransaction(ret!.id, "not a real return", USER);

    // Wipe the derived rows — reconcile must rebuild them from the ledger.
    await db.inventoryBalance.updateMany({ data: { quantity: 0 } });

    await recomputeBalances({}, USER);

    const main = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whMainId } },
    });
    const kitchen = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId: whKitchenId } },
    });
    expect(main.quantity).toBe(4); // 10 - 4 - 2, return reversed
    expect(kitchen.quantity).toBe(2);
    expect(main.avgUnitCostMinor).toBe(5000);
  });

  it("reconstructs historical moving-average valuation across later reversals", async () => {
    const first = await postReceipt(
      { itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: 1_000 },
      USER
    );
    const issue = await postIssue({ itemId, warehouseId: whMainId, quantity: 4 }, USER);
    const second = await postReceipt(
      { itemId, warehouseId: whMainId, quantity: 10, unitCostMinor: 3_000 },
      USER
    );
    await db.stockTransaction.update({
      where: { id: first!.id },
      data: { postedAt: new Date("2026-12-01T10:00:00.000Z") },
    });
    await db.stockTransaction.update({
      where: { id: issue!.id },
      data: { postedAt: new Date("2026-12-02T10:00:00.000Z") },
    });
    await db.stockTransaction.update({
      where: { id: second!.id },
      data: { postedAt: new Date("2026-12-03T10:00:00.000Z") },
    });

    const beforeSecondReceipt = await getValuation({ warehouseId: whMainId, asOf: "2026-12-02" });
    expect(beforeSecondReceipt.items[0]).toMatchObject({
      itemId, quantity: 6, avgUnitCostMinor: 1_000, valueMinor: 6_000,
    });

    const reversal = await reverseStockTransaction(second!.id, "supplier return", USER);
    await db.stockTransaction.update({
      where: { id: reversal.reversal.id },
      data: { postedAt: new Date("2026-12-04T10:00:00.000Z") },
    });

    // The original row is now REVERSED in today's database, but it still
    // existed on Dec 3. The compensating event did not exist until Dec 4.
    const beforeReversal = await getValuation({ warehouseId: whMainId, asOf: "2026-12-03" });
    expect(beforeReversal.items[0]).toMatchObject({
      itemId, quantity: 16, avgUnitCostMinor: 2_250, valueMinor: 36_000,
    });

    const afterReversal = await getValuation({ warehouseId: whMainId, asOf: "2026-12-04" });
    expect(afterReversal.items[0]).toMatchObject({
      itemId, quantity: 6, avgUnitCostMinor: 1_000, valueMinor: 6_000,
    });
    await expect(getValuation({ asOf: "2026-02-30" })).rejects.toThrow("Invalid valuation as-of date");
  });

  it("stock card shows the running balance and reversed rows excluded", async () => {
    await postReceipt({ itemId, warehouseId: whMainId, quantity: 10 }, USER);
    await postIssue({ itemId, warehouseId: whMainId, quantity: 3 }, USER);
    const issue2 = await postIssue({ itemId, warehouseId: whMainId, quantity: 1 }, USER);
    await reverseStockTransaction(issue2!.id, "miscounted", USER);

    const { card } = await getStockCard(itemId, whMainId);
    expect(card).toHaveLength(4); // receipt, issue, issue2, reversal
    const last = card[card.length - 1];
    expect(last.type).toBe("REVERSAL");
    expect(last.runningQuantity).toBe(7);
    // The reversed issue row shows zero running effect.
    const reversedRow = card.find((r) => r.status === "REVERSED");
    expect(reversedRow).toBeDefined();
  });
});