import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest } from "../helpers";
import { POST as CREATE_ITEM } from "@/app/api/inventory/items/route";
import { PUT as UPDATE_ITEM } from "@/app/api/inventory/items/[id]/route";
import { POST as CREATE_SUPPLY } from "@/app/api/machinery-supplies/route";
import { GET as GET_VALUATION } from "@/app/api/inventory/valuation/route";
import { postReceipt } from "@/services/stock-transaction.service";
import { toMinor } from "@/lib/money";

/**
 * Billing rules for the inventory module:
 *  - billable items require both prices
 *  - deductible supplies are charged at the SALE price (cost fallback)
 *  - charges and costs are frozen on the supply at issue time
 *  - valuation is cost-based, with a recoverable / company-borne split
 */

let adminToken = "";
let userToken = "";
let adminId = "";
let categoryId = "";
let uomId = "";
let contractorId = "";
let contractId = "";
let machineId = "";
let seq = 0;

const req = (method: string, body?: unknown, url = "/api/inventory/items") =>
  buildRequest(url, { token: adminToken, method, body });

async function createItem(overrides: Record<string, unknown> = {}) {
  seq += 1;
  return CREATE_ITEM(
    req("POST", {
      name: `Billing item ${seq}`,
      categoryId,
      nature: "CONSUMABLE",
      trackingMethod: "QUANTITY",
      accountingTreatment: "INVENTORY",
      baseUomId: uomId,
      useArea: "MACHINERY",
      ...overrides,
    })
  );
}

/** Create an item directly (bypasses validation) to model legacy rows. */
async function createItemDirect(overrides: Record<string, unknown> = {}) {
  seq += 1;
  return db.inventoryItem.create({
    data: {
      itemCode: `ITM-BILL-${String(seq).padStart(3, "0")}`,
      name: `Direct billing item ${seq}`,
      categoryId,
      nature: "CONSUMABLE",
      trackingMethod: "QUANTITY",
      accountingTreatment: "INVENTORY",
      baseUomId: uomId,
      useArea: "MACHINERY",
      createdBy: adminId,
      ...overrides,
    },
  });
}

async function createWarehouse(name: string) {
  return db.warehouse.create({
    data: { code: `WH-BILL-${++seq}`, name, warehouseType: "MAIN", createdBy: adminId },
  });
}

async function stock(itemId: string, warehouseId: string, quantity: number, unitCostMinor: number) {
  return postReceipt(
    {
      itemId,
      warehouseId,
      quantity,
      unitCostMinor,
      remarks: "Billing test opening stock",
    },
    adminId
  );
}

async function issue(
  itemId: string,
  warehouseId: string,
  quantity: number,
  overrides: Record<string, unknown> = {}
) {
  return CREATE_SUPPLY(
    req(
      "POST",
      {
        itemId,
        warehouseId,
        machineryId: machineId,
        quantity,
        supplyType: "OIL",
        purpose: "TOPUP",
        settlementMethod: "DEDUCT_FROM_CONTRACTOR",
        ...overrides,
      },
      "/api/machinery-supplies"
    )
  );
}

beforeAll(async () => {
  const seeded = await seedUsers();
  adminToken = seeded.adminToken;
  userToken = seeded.userToken;
  adminId = seeded.admin.id;

  const uom = await db.unitOfMeasure.create({
    data: { code: "UOM-BILL", name: "Litre", precision: 2, createdBy: adminId },
  });
  uomId = uom.id;

  const category = await db.inventoryCategory.create({
    data: { code: "CAT-BILL", name: "Billing tests", sortOrder: 1, createdBy: adminId },
  });
  categoryId = category.id;

  const contractor = await db.contractor.create({
    data: {
      contractorName: "Billing Contractor",
      fatherName: "Test",
      phoneNumber: "0700000001",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
  contractorId = contractor.id;

  const contract = await db.contractorContract.create({
    data: {
      contractNumber: "CON-BILL-001",
      contractorId,
      title: "Billing contract",
      startDate: new Date(),
      createdBy: adminId,
    },
  });
  contractId = contract.id;

  const machine = await db.machinery.create({
    data: {
      machineryName: "Billing Excavator",
      machineryType: "EXCAVATOR",
      assignedContractorId: contractorId,
      ownershipType: "CONTRACTOR_OWNED",
      createdBy: adminId,
    },
  });
  machineId = machine.id;
});

describe("inventory item — billable price validation", () => {
  it("rejects a billable item with no prices", async () => {
    const res = await createItem({ isBillable: true });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/purchase price/i);
  });

  it("rejects a billable item missing the sale price", async () => {
    const res = await createItem({ isBillable: true, purchasePriceMinor: toMinor(10) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/sale price/i);
  });

  it("accepts a billable item with both prices", async () => {
    const res = await createItem({
      isBillable: true,
      purchasePriceMinor: toMinor(10),
      salePriceMinor: toMinor(15),
      defaultSettlementMethod: "DEDUCT_FROM_CONTRACTOR",
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.isBillable).toBe(true);
    expect(body.data.purchasePriceMinor).toBe(1000);
    expect(body.data.salePriceMinor).toBe(1500);
    expect(body.data.defaultSettlementMethod).toBe("DEDUCT_FROM_CONTRACTOR");
  });

  it("accepts a non-billable item without prices", async () => {
    const res = await createItem({ isBillable: false });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.isBillable).toBe(false);
    expect(body.data.purchasePriceMinor).toBeNull();
  });

  it("refuses to flip an existing item to billable without prices", async () => {
    const created = await createItem({ isBillable: false });
    const { data } = await created.json();

    const res = await UPDATE_ITEM(
      req("PUT", { isBillable: true }, `/api/inventory/items/${data.id}`),
      { params: Promise.resolve({ id: data.id }) } as never
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/purchase price|sale price/i);
  });
});

describe("machinery supplies — charge basis", () => {
  it("charges a billable issue at the sale price, not the cost", async () => {
    const item = await createItemDirect({
      isBillable: true,
      purchasePriceMinor: toMinor(10),
      salePriceMinor: toMinor(15),
      defaultSettlementMethod: "DEDUCT_FROM_CONTRACTOR",
    });
    const wh = await createWarehouse("Sale price store");
    await stock(item.id, wh.id, 100, toMinor(10));

    const res = await issue(item.id, wh.id, 4);
    expect(res.status).toBe(201);
    const { data } = await res.json();

    // Cost frozen at 10 AFN → 40 AFN. Charge frozen at sale 15 AFN → 60 AFN.
    expect(data.totalCostMinor).toBe(4000);
    expect(data.billingUnitPriceMinor).toBe(1500);
    expect(data.billingAmountMinor).toBe(6000);
    expect(data.settlementStatus).toBe("PENDING");

    const settlement = await db.supplySettlement.findUnique({
      where: { machinerySupplyId: data.id },
    });
    expect(settlement!.amountMinor).toBe(6000);
    expect(settlement!.status).toBe("PENDING");
    expect(settlement!.sourceType).toBe("SUPPLY");
  });

  it("falls back to the moving-average cost when the item has no sale price", async () => {
    // Legacy row: billable but no sale price (validation prevents new ones).
    const item = await createItemDirect({
      isBillable: true,
      purchasePriceMinor: toMinor(10),
      salePriceMinor: null,
      defaultSettlementMethod: "DEDUCT_FROM_CONTRACTOR",
    });
    const wh = await createWarehouse("Fallback store");
    await stock(item.id, wh.id, 100, toMinor(10));

    const res = await issue(item.id, wh.id, 4);
    expect(res.status).toBe(201);
    const { data } = await res.json();

    expect(data.billingUnitPriceMinor).toBe(1000);
    expect(data.billingAmountMinor).toBe(4000);

    const settlement = await db.supplySettlement.findUnique({
      where: { machinerySupplyId: data.id },
    });
    expect(settlement!.amountMinor).toBe(4000);
  });

  it("refuses to deduct a non-billable item from the contractor", async () => {
    const item = await createItemDirect({ isBillable: false });
    const wh = await createWarehouse("Non-billable store");
    await stock(item.id, wh.id, 100, toMinor(10));

    const res = await issue(item.id, wh.id, 2);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/not marked billable/i);

    // Nothing was issued and no settlement exists.
    expect(await db.machinerySupply.count({ where: { itemId: item.id } })).toBe(0);
  });

  it("records a free issue as a company cost with no settlement", async () => {
    const item = await createItemDirect({
      isBillable: true,
      purchasePriceMinor: toMinor(10),
      salePriceMinor: toMinor(15),
    });
    const wh = await createWarehouse("Free issue store");
    await stock(item.id, wh.id, 100, toMinor(10));

    const res = await issue(item.id, wh.id, 5, {
      settlementMethod: "FREE_COMPANY_SUPPLIED",
    });
    expect(res.status).toBe(201);
    const { data } = await res.json();

    expect(data.settlementStatus).toBe("NOT_APPLICABLE");
    expect(data.totalCostMinor).toBe(5000);
    expect(data.billingAmountMinor).toBeNull();

    const settlement = await db.supplySettlement.findUnique({
      where: { machinerySupplyId: data.id },
    });
    expect(settlement).toBeNull();
  });

  it("never rewrites an issued supply or a posted settlement on a price change", async () => {
    const item = await createItemDirect({
      isBillable: true,
      purchasePriceMinor: toMinor(10),
      salePriceMinor: toMinor(15),
      defaultSettlementMethod: "DEDUCT_FROM_CONTRACTOR",
    });
    const wh = await createWarehouse("Snapshot store");
    await stock(item.id, wh.id, 100, toMinor(10));

    const first = await issue(item.id, wh.id, 2);
    const { data: firstSupply } = await first.json();

    // Reprice the item after the issue.
    const put = await UPDATE_ITEM(
      req("PUT", { salePriceMinor: toMinor(20) }, `/api/inventory/items/${item.id}`),
      { params: Promise.resolve({ id: item.id }) } as never
    );
    expect(put.status).toBe(200);

    const stored = await db.machinerySupply.findUnique({ where: { id: firstSupply.id } });
    expect(stored!.billingUnitPriceMinor).toBe(1500);
    expect(stored!.billingAmountMinor).toBe(3000);

    const settlement = await db.supplySettlement.findUnique({
      where: { machinerySupplyId: firstSupply.id },
    });
    expect(settlement!.amountMinor).toBe(3000);

    // A new issue picks up the new sale price.
    const second = await issue(item.id, wh.id, 2);
    const secondBody = await second.json();
    expect(second.status, JSON.stringify(secondBody)).toBe(201);
    const secondSupply = secondBody.data;
    expect(secondSupply.billingUnitPriceMinor).toBe(2000);
    expect(secondSupply.billingAmountMinor).toBe(4000);
  });
});

describe("GET /api/inventory/valuation", () => {
  it("values stock at cost and splits recoverable vs company-borne (supplies only)", async () => {
    // A company-borne free issue, so companyBorneMinor is non-zero.
    const freeItem = await createItemDirect({
      isBillable: false,
    });
    const freeWh = await createWarehouse("Valuation free store");
    await stock(freeItem.id, freeWh.id, 10, toMinor(7));
    const freeRes = await issue(freeItem.id, freeWh.id, 3, {
      settlementMethod: "FREE_COMPANY_SUPPLIED",
    });
    expect(freeRes.status).toBe(201);

    // A fuel-sourced settlement must be excluded from inventory valuation.
    const fuelSettlement = await db.supplySettlement.create({
      data: {
        sourceType: "FUEL",
        machineryId: machineId,
        contractorId,
        amountMinor: 999999,
        status: "PENDING",
        createdBy: adminId,
      },
    });

    const res = await GET_VALUATION(
      buildRequest("/api/inventory/valuation", { token: adminToken })
    );
    expect(res.status).toBe(200);
    const { data } = await res.json();

    // Cost value is Σ qty × moving-average cost from the balances themselves.
    const balances = await db.inventoryBalance.findMany({
      select: { quantity: true, avgUnitCostMinor: true },
    });
    const expectedValue = balances.reduce(
      (sum, b) => sum + Math.round(b.quantity * b.avgUnitCostMinor),
      0
    );
    expect(data.totals.stockValueMinor).toBe(expectedValue);

    // Every item row carries its own minor-unit value.
    for (const row of data.items) {
      expect(row.valueMinor).toBe(Math.round(row.quantity * row.avgUnitCostMinor));
    }
    expect(data.items.length).toBe(balances.filter((b) => b.quantity !== 0).length);
    expect(data.byWarehouse.length).toBeGreaterThan(0);
    expect(data.byCategory.length).toBeGreaterThan(0);
    expect(
      data.byWarehouse.reduce((s: number, w: { valueMinor: number }) => s + w.valueMinor, 0)
    ).toBe(expectedValue);
    expect(
      data.byCategory.reduce((s: number, c: { valueMinor: number }) => s + c.valueMinor, 0)
    ).toBe(expectedValue);

    // Recoverable = PENDING + APPLIED supply settlements (fuel excluded).
    const supplySettlements = await db.supplySettlement.findMany({
      where: { sourceType: "SUPPLY" },
      select: { status: true, amountMinor: true },
    });
    const expectedRecoverable = supplySettlements
      .filter((s) => s.status === "PENDING" || s.status === "APPLIED")
      .reduce((sum, s) => sum + s.amountMinor, 0);
    expect(data.totals.recoverableMinor).toBe(expectedRecoverable);
    // The FUEL settlement above is deliberately not in the recoverable total.
    expect(data.totals.recoverableMinor).toBeLessThan(999999);

    const freeAgg = await db.machinerySupply.aggregate({
      where: { settlementMethod: "FREE_COMPANY_SUPPLIED", status: "ACTIVE" },
      _sum: { totalCostMinor: true },
    });
    expect(data.totals.companyBorneMinor).toBe(freeAgg._sum.totalCostMinor ?? 0);
    expect(data.totals.companyBorneMinor).toBeGreaterThan(0);

    // Margin = billed − cost of billed supplies.
    expect(data.totals.marginMinor).toBe(
      data.totals.billedMinor - data.totals.billedCostMinor
    );

    await db.supplySettlement.delete({ where: { id: fuelSettlement.id } });
  });

  it("requires authentication", async () => {
    const res = await GET_VALUATION(buildRequest("/api/inventory/valuation"));
    expect(res.status).toBe(401);
  });
});

describe("machinery supplies — direct contractor recipient", () => {
  it("issues directly to a contractor and queues a pending settlement", async () => {
    const item = await createItemDirect({
      isBillable: true,
      purchasePriceMinor: toMinor(10),
      salePriceMinor: toMinor(18),
      defaultSettlementMethod: "DEDUCT_FROM_CONTRACTOR",
    });
    const wh = await createWarehouse("Direct sale store");
    await stock(item.id, wh.id, 10, toMinor(10));

    const res = await issue(item.id, wh.id, 2, {
      machineryId: null,
      contractorId,
    });
    expect(res.status).toBe(201);
    const { data } = await res.json();

    expect(data.machineryId).toBeNull();
    expect(data.contractorId).toBe(contractorId);
    expect(data.settlementStatus).toBe("PENDING");
    // Charged at the sale price, frozen at issue time.
    expect(data.billingAmountMinor).toBe(2 * toMinor(18));

    const settlement = await db.supplySettlement.findUnique({
      where: { machinerySupplyId: data.id },
    });
    expect(settlement?.contractorId).toBe(contractorId);
    expect(settlement?.machineryId).toBeNull();
    expect(settlement?.amountMinor).toBe(2 * toMinor(18));
  });

  it("requires machinerySupplies:create (inventory issue alone is not enough)", async () => {
    const item = await createItemDirect({
      isBillable: true,
      purchasePriceMinor: toMinor(10),
      salePriceMinor: toMinor(18),
      defaultSettlementMethod: "DEDUCT_FROM_CONTRACTOR",
    });
    const wh = await createWarehouse("Permission store");
    await stock(item.id, wh.id, 5, toMinor(10));

    // USER holds inventory:issue + machinerySupplies:view, but not create.
    const res = await CREATE_SUPPLY(
      buildRequest("/api/machinery-supplies", {
        token: userToken,
        method: "POST",
        body: {
          itemId: item.id,
          warehouseId: wh.id,
          machineryId: machineId,
          quantity: 1,
          supplyType: "OIL",
          purpose: "TOPUP",
        },
      })
    );
    expect(res.status).toBe(403);
    expect(await db.machinerySupply.count({ where: { itemId: item.id } })).toBe(0);
  });
});
