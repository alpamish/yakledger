import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { seedUsers } from "../helpers";
import { createUnit, createCategory, createItem, createWarehouse } from "@/services/inventory.service";
import { postReceipt, postIssue, recomputeBalances, requestAdjustment, approveAdjustment, rejectAdjustment, reverseStockTransaction } from "@/services/stock-transaction.service";
import { getValuation } from "@/services/inventory-valuation.service";

let adminId: string;
let sequence = 0;
const unique = () => `PG-STOCK-${Date.now()}-${sequence++}`;

beforeAll(async () => {
  adminId = (await seedUsers()).admin.id;
});

async function createFixture() {
  const suffix = unique();
  const uom = await createUnit(
    { name: `Piece ${suffix}`, precision: 0, isActive: true },
    `PCS-${suffix}`,
    adminId
  );
  const category = await createCategory(
    { name: `Stock concurrency ${suffix}`, defaultNature: "CONSUMABLE", sortOrder: 0, isActive: true },
    undefined,
    adminId
  );
  const warehouse = await createWarehouse(
    { name: `Main ${suffix}`, warehouseType: "MAIN", isActive: true },
    undefined,
    adminId
  );
  const item = await createItem(
    {
      name: `Weighted average test ${suffix}`,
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
  return { itemId: item.id, warehouseId: warehouse.id };
}

describe("PostgreSQL stock balance concurrency", () => {
  it("serializes concurrent costed receipts before recalculating weighted average", async () => {
    const { itemId, warehouseId } = await createFixture();

    await postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 1_000 }, adminId);

    await Promise.all([
      postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 3_000 }, adminId),
      postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 5_000 }, adminId),
    ]);

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(balance.quantity).toBe(30);
    // (10*1000 + 10*3000 + 10*5000) / 30 = 3000 minor units.
    expect(balance.avgUnitCostMinor).toBe(3_000);
    expect(
      await db.stockTransaction.count({ where: { itemId, warehouseId, status: "POSTED" } })
    ).toBe(3);
  }, 30_000);

  it("returns the same posting for concurrent identical idempotent receipts", async () => {
    const { itemId, warehouseId } = await createFixture();
    const input = {
      itemId,
      warehouseId,
      quantity: 7,
      unitCostMinor: 2_500,
      idempotencyKey: `PG-STOCK-REPLAY-${Date.now()}-same`,
    };

    const [first, second] = await Promise.all([
      postReceipt(input, adminId),
      postReceipt(input, adminId),
    ]);

    expect(first.id).toBe(second.id);
    expect(
      await db.stockTransaction.count({ where: { idempotencyKey: input.idempotencyKey } })
    ).toBe(1);
    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(balance.quantity).toBe(7);
  }, 30_000);

  it("excludes unapproved draft adjustments from reconciled stock", async () => {
    const { itemId, warehouseId } = await createFixture();
    await postReceipt({ itemId, warehouseId, quantity: 5, unitCostMinor: 1_000 }, adminId);
    await requestAdjustment(
      { itemId, warehouseId, quantity: 99, direction: 1, remarks: "Pending count review" },
      adminId
    );

    await recomputeBalances({ itemId });

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(balance.quantity).toBe(5);
  }, 30_000);

  it("approves a stock adjustment only once under concurrent requests", async () => {
    const { itemId, warehouseId } = await createFixture();
    await postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 1_000 }, adminId);
    const draft = await requestAdjustment(
      { itemId, warehouseId, quantity: 3, direction: -1, remarks: "Concurrent approval check" },
      adminId
    );

    const outcomes = await Promise.allSettled([
      approveAdjustment(draft.id, adminId),
      approveAdjustment(draft.id, adminId),
    ]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(1);

    const request = await db.stockTransaction.findUniqueOrThrow({ where: { id: draft.id } });
    expect(request.status).toBe("APPROVED");
    expect(request.approvedBy).toBe(adminId);
    expect(request.approvedAt).toBeInstanceOf(Date);
    expect(request.approvedPostingId).toBeTruthy();
    expect(await db.stockTransaction.count({
      where: { id: request.approvedPostingId ?? undefined, type: "ADJUSTMENT", status: "POSTED" },
    })).toBe(1);

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(balance.quantity).toBe(7);
  }, 30_000);

  it("serializes a rejection against concurrent approval and retains the decision", async () => {
    const { itemId, warehouseId } = await createFixture();
    await postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 1_000 }, adminId);
    const draft = await requestAdjustment(
      { itemId, warehouseId, quantity: 2, direction: -1, remarks: "Approval/rejection race" },
      adminId
    );
    const outcomes = await Promise.allSettled([
      approveAdjustment(draft.id, adminId),
      rejectAdjustment(draft.id, "Rejected after stock recount", adminId),
    ]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(1);
    const decision = await db.stockTransaction.findUniqueOrThrow({ where: { id: draft.id } });
    if (decision.status === "REJECTED") {
      expect(decision.rejectedBy).toBe(adminId);
      expect(decision.rejectionReason).toBe("Rejected after stock recount");
      expect(decision.approvedPostingId).toBeNull();
      const balance = await db.inventoryBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId, warehouseId } },
      });
      expect(balance.quantity).toBe(10);
    } else {
      expect(decision.status).toBe("APPROVED");
      expect(decision.approvedPostingId).toBeTruthy();
      const balance = await db.inventoryBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId, warehouseId } },
      });
      expect(balance.quantity).toBe(8);
    }
  }, 30_000);

  it("replays historical valuation using reversal posting time, not current status", async () => {
    const { itemId, warehouseId } = await createFixture();
    const first = await postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 1_000 }, adminId);
    const issue = await postIssue({ itemId, warehouseId, quantity: 4 }, adminId);
    const second = await postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 3_000 }, adminId);
    await db.stockTransaction.update({ where: { id: first!.id }, data: { postedAt: new Date("2026-12-01T10:00:00Z") } });
    await db.stockTransaction.update({ where: { id: issue!.id }, data: { postedAt: new Date("2026-12-02T10:00:00Z") } });
    await db.stockTransaction.update({ where: { id: second!.id }, data: { postedAt: new Date("2026-12-03T10:00:00Z") } });

    const dayTwo = await getValuation({ warehouseId, asOf: "2026-12-02" });
    expect(dayTwo.items[0]).toMatchObject({ itemId, quantity: 6, avgUnitCostMinor: 1_000, valueMinor: 6_000 });

    const reversal = await reverseStockTransaction(second!.id, "supplier return", adminId);
    await db.stockTransaction.update({ where: { id: reversal.reversal.id }, data: { postedAt: new Date("2026-12-04T10:00:00Z") } });
    const dayThree = await getValuation({ warehouseId, asOf: "2026-12-03" });
    expect(dayThree.items[0]).toMatchObject({ itemId, quantity: 16, avgUnitCostMinor: 2_250, valueMinor: 36_000 });
    const dayFour = await getValuation({ warehouseId, asOf: "2026-12-04" });
    expect(dayFour.items[0]).toMatchObject({ itemId, quantity: 6, avgUnitCostMinor: 1_000, valueMinor: 6_000 });
  }, 30_000);

  it("serializes ledger reconciliation with concurrent stock receipts", async () => {
    const { itemId, warehouseId } = await createFixture();
    await postReceipt({ itemId, warehouseId, quantity: 5, unitCostMinor: 1_000 }, adminId);

    await Promise.all([
      recomputeBalances({ itemId }),
      ...Array.from({ length: 8 }, (_, index) =>
        postReceipt(
          {
            itemId,
            warehouseId,
            quantity: index + 1,
            unitCostMinor: 2_000 + index * 100,
          },
          adminId
        )
      ),
    ]);

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    const ledger = await db.stockTransaction.findMany({
      where: { itemId, warehouseId, status: { in: ["POSTED", "REVERSED"] } },
    });
    const ledgerQuantity = ledger.reduce((total, movement) => total + movement.quantity * movement.direction, 0);

    expect(balance.quantity).toBe(41);
    expect(balance.quantity).toBe(ledgerQuantity);
  }, 30_000);


  it("preserves issue cost when reversing after a later weighted-average receipt", async () => {
    const { itemId, warehouseId } = await createFixture();
    await postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 1_000 }, adminId);
    const issue = await postIssue({ itemId, warehouseId, quantity: 5 }, adminId);
    expect(issue).toMatchObject({ unitCostMinor: 1_000, totalCostMinor: 5_000 });

    await postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 2_000 }, adminId);
    const { reversal } = await reverseStockTransaction(issue!.id, "restore issue valuation", adminId);
    expect(reversal).toMatchObject({ unitCostMinor: 1_000, totalCostMinor: 5_000 });

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(balance).toMatchObject({ quantity: 20, avgUnitCostMinor: 1_500 });
    const snapshot = await getValuation({ warehouseId });
    expect(snapshot.items[0]).toMatchObject({
      itemId, quantity: 20, avgUnitCostMinor: 1_500, valueMinor: 30_000,
    });
  }, 30_000);

  it("reverses a receipt at its original value and keeps current and replayed valuation aligned", async () => {
    const { itemId, warehouseId } = await createFixture();
    const original = await postReceipt(
      { itemId, warehouseId, quantity: 10, unitCostMinor: 1_000 },
      adminId
    );
    await postReceipt({ itemId, warehouseId, quantity: 10, unitCostMinor: 3_000 }, adminId);

    const { reversal } = await reverseStockTransaction(original!.id, "reverse original supplier receipt", adminId);
    expect(reversal).toMatchObject({ unitCostMinor: 1_000, totalCostMinor: 10_000 });

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(balance).toMatchObject({ quantity: 10, avgUnitCostMinor: 3_000 });

    const snapshot = await getValuation({
      warehouseId,
      asOf: new Date().toISOString().slice(0, 10),
    });
    expect(snapshot.items[0]).toMatchObject({
      itemId, quantity: 10, avgUnitCostMinor: 3_000, valueMinor: 30_000,
    });

    await recomputeBalances({ itemId, warehouseId }, adminId);
    const reconciled = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(reconciled).toMatchObject({ quantity: 10, avgUnitCostMinor: 3_000 });
  }, 30_000);

  it("serializes a receipt reversal against a concurrent issue", async () => {
    const { itemId, warehouseId } = await createFixture();
    const receipt = await postReceipt(
      { itemId, warehouseId, quantity: 10, unitCostMinor: 1_500 },
      adminId
    );

    const outcomes = await Promise.allSettled([
      postIssue({ itemId, warehouseId, quantity: 10 }, adminId),
      reverseStockTransaction(receipt.id, "concurrent reversal verification", adminId),
    ]);

    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(1);

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    const ledger = await db.stockTransaction.findMany({
      where: { itemId, warehouseId, status: { in: ["POSTED", "REVERSED"] } },
    });
    const ledgerQuantity = ledger.reduce(
      (total, movement) => total + movement.quantity * movement.direction,
      0
    );

    expect(balance.quantity).toBe(0);
    expect(balance.quantity).toBe(ledgerQuantity);
    expect(await db.stockTransaction.count({ where: { reversalOfId: receipt.id } })).toBe(
      outcomes[1].status === "fulfilled" ? 1 : 0
    );
  }, 30_000);

  it("allows only one of two concurrent reversals of the same posting", async () => {
    const { itemId, warehouseId } = await createFixture();
    const receipt = await postReceipt(
      { itemId, warehouseId, quantity: 12, unitCostMinor: 2_000 },
      adminId
    );

    const outcomes = await Promise.allSettled([
      reverseStockTransaction(receipt.id, "first concurrent approval", adminId),
      reverseStockTransaction(receipt.id, "second concurrent approval", adminId),
    ]);

    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(await db.stockTransaction.count({ where: { reversalOfId: receipt.id } })).toBe(1);

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(balance.quantity).toBe(0);
  }, 30_000);

  it("rejects an idempotency key reused for a different movement", async () => {
    const { itemId, warehouseId } = await createFixture();
    const key = `PG-STOCK-REPLAY-${Date.now()}-mismatch`;
    const first = await postReceipt(
      { itemId, warehouseId, quantity: 7, unitCostMinor: 2_500, idempotencyKey: key },
      adminId
    );

    await expect(
      postReceipt(
        { itemId, warehouseId, quantity: 8, unitCostMinor: 2_500, idempotencyKey: key },
        adminId
      )
    ).rejects.toMatchObject({ status: 409 });

    const balance = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(balance.quantity).toBe(7);
    expect(await db.stockTransaction.count({ where: { idempotencyKey: key } })).toBe(1);
    expect(first.quantity).toBe(7);
  }, 30_000);
});