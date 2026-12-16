import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { seedUsers } from "../helpers";
import { createUnit, createCategory, createItem, createWarehouse } from "@/services/inventory.service";
import { postReceipt } from "@/services/stock-transaction.service";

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
});
