import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN } from "../helpers";
import {
  createUnit,
  updateUnit,
  createCategory,
  updateCategory,
  createWarehouse,
  updateWarehouse,
  createItem,
  updateItem,
  InventoryError,
} from "@/services/inventory.service";

// AuditLog has a real FK on userId — use a seeded user.
const USER = TEST_ADMIN.id;

beforeAll(async () => {
  await seedUsers();
});

beforeEach(async () => {
  // FK-safe order: items reference categories and units, categories can
  // reference other categories, warehouses/units are leaves here.
  await db.inventoryItem.deleteMany({});
  await db.inventoryCategory.deleteMany({});
  await db.unitOfMeasure.deleteMany({});
  await db.warehouse.deleteMany({});
});

const unit = async () =>
  createUnit({ code: "KG", name: "Kilogram", precision: 2, isActive: true }, "UOM-KG", USER);

const parentCategory = () =>
  createCategory(
    {
      name: "Oils & Lubricants",
      parentId: null,
      defaultNature: "CONSUMABLE",
      defaultTrackingMethod: "QUANTITY",
      defaultAccountingTreatment: "INVENTORY",
      sortOrder: 0,
      isActive: true,
    },
    "CAT-OILS",
    USER
  );

describe("inventory.service (Phase 1)", () => {
  it("creates a unit of measure and forbids code changes", async () => {
    const created = await unit();
    expect(created.code).toBe("UOM-KG");

    await expect(
      updateUnit(created.id, { code: "GRAM", name: "Gram" }, USER)
    ).rejects.toMatchObject({ status: 400 });
  });

  it("inherits category defaults when creating an item, and item may override", async () => {
    const uom = await unit();
    const parent = await parentCategory();

    const inherited = await createItem(
      {
        name: "Engine Oil 15W-40",
        categoryId: parent.id,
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
    expect(inherited.itemCode).toMatch(/^ITM-\d{5}$/);
    expect(inherited.nature).toBe("CONSUMABLE");

    const overridden = await createItem(
      {
        name: "Premium Drill",
        categoryId: parent.id,
        nature: "REUSABLE_TOOL",
        trackingMethod: "INDIVIDUAL",
        accountingTreatment: "EXPENSE_ON_PURCHASE",
        isBillable: false,
        defaultSettlementMethod: "FREE_COMPANY_SUPPLIED",
        baseUomId: uom.id,
        isActive: true,
      },
      undefined,
      USER
    );
    expect(overridden.nature).toBe("REUSABLE_TOOL");
    expect(overridden.accountingTreatment).toBe("EXPENSE_ON_PURCHASE");
  });

  it("rejects a child category whose parent does not exist", async () => {
    await expect(
      createCategory(
        {
          name: "Orphan",
          parentId: "nonexistent",
          sortOrder: 0,
          isActive: true,
        },
        undefined,
        USER
      )
    ).rejects.toMatchObject({ status: 404 });
  });

  it("rejects category cycles when moving a tree branch", async () => {
    const root = await createCategory({ name: "A", sortOrder: 0, isActive: true }, undefined, USER);
    const child = await createCategory(
      { name: "B", parentId: root.id, sortOrder: 0, isActive: true },
      undefined,
      USER
    );
    const grandChild = await createCategory(
      { name: "C", parentId: child.id, sortOrder: 0, isActive: true },
      undefined,
      USER
    );

    // Making A's parent C would create A → C → B → A.
    await expect(
      updateCategory(root.id, { parentId: grandChild.id }, USER)
    ).rejects.toMatchObject({ status: 400 });
  });

  it("creates warehouses with an auto-generated code and preserves the type", async () => {
    const created = await createWarehouse(
      { name: "Main Store", warehouseType: "MAIN", location: "HQ", projectName: null, isActive: true },
      undefined,
      USER
    );
    expect(created.code).toMatch(/^WH-\d{5}$/);

    await expect(
      createWarehouse({ name: "Kitchen", warehouseType: "KITCHEN", isActive: true }, created.code, USER)
    ).rejects.toMatchObject({ status: 409 });

    await expect(
      updateWarehouse(created.id, { warehouseType: "KITCHEN" }, USER)
    ).rejects.toBeInstanceOf(InventoryError);
  });

  it("rejects items referencing missing/inactive category or unit", async () => {
    const uom = await unit();
    const parent = await parentCategory();

    await expect(
      createItem(
        {
          name: "Ghost Item",
          categoryId: "missing",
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
      )
    ).rejects.toMatchObject({ status: 404 });

    await updateCategory(parent.id, { isActive: false }, USER);
    await expect(
      createItem(
        {
          name: "Any Item",
          categoryId: parent.id,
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
      )
    ).rejects.toMatchObject({ status: 400 });

    await updateCategory(parent.id, { isActive: true }, USER);
    await updateUnit(uom.id, { isActive: false }, USER);
    await expect(
      createItem(
        {
          name: "Any Item 2",
          categoryId: parent.id,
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
      )
    ).rejects.toMatchObject({ status: 400 });
  });

  it("deactivating a category keeps it and its item reference intact (no delete)", async () => {
    const uom = await unit();
    const parent = await createCategory(
      { name: "Filters", defaultNature: "SPARE_PART", sortOrder: 0, isActive: true },
      undefined,
      USER
    );
    const item = await createItem(
      {
        name: "Oil Filter",
        categoryId: parent.id,
        nature: "SPARE_PART",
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

    await updateCategory(parent.id, { isActive: false }, USER);
    const stillThere = await db.inventoryItem.findUnique({ where: { id: item.id } });
    expect(stillThere).not.toBeNull();
    expect(stillThere?.categoryId).toBe(parent.id);
  });
});
