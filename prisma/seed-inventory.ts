/**
 * Seed data for the Assets & Resource Management module (Phase 1):
 * units of measure, warehouses, the inventory category tree, and a starter
 * set of items covering construction, machinery, kitchen, office, and safety.
 *
 *   bunx tsx prisma/seed-inventory.ts
 *
 * Idempotent: master-data rows are upserted on deterministic codes
 * (CAT-OILS, WH-MAIN, UOM-KG…), items are matched by name + category and get
 * fixed ITM-SEED-### codes, so re-running never creates duplicates.
 * This script never deletes anything.
 */
import "dotenv/config";
import { InventoryNature, InventoryTrackingMethod, InventoryAccountingTreatment, InventoryUseArea, WarehouseType } from "@prisma/client";
import { db } from "../src/lib/db";

const UNITS = [
  { code: "UOM-KG", name: "Kilogram", precision: 2 },
  { code: "UOM-L", name: "Litre", precision: 2 },
  { code: "UOM-PCS", name: "Piece", precision: 0 },
  { code: "UOM-BAG", name: "Bag", precision: 0 },
  { code: "UOM-CTN", name: "Carton", precision: 0 },
  { code: "UOM-M", name: "Metre", precision: 2 },
  { code: "UOM-BOX", name: "Box", precision: 0 },
  { code: "UOM-DRUM", name: "Drum", precision: 0 },
];

const WAREHOUSES = [
  { code: "WH-MAIN", name: "Main Store", warehouseType: WarehouseType.MAIN, location: "Company HQ", projectName: null },
  { code: "WH-KITCHEN", name: "Kitchen Store", warehouseType: WarehouseType.KITCHEN, location: "Company HQ", projectName: null },
];

/** [code, name, parentCode, defaultNature, defaultTracking, defaultTreatment] */
const CATEGORIES: [string, string, string | null, InventoryNature | null, InventoryTrackingMethod, InventoryAccountingTreatment][] = [
  ["CAT-OILS", "Oils & Lubricants", null, "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-OILS-ENG", "Engine Oil", "CAT-OILS", "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-OILS-HYD", "Hydraulic Oil", "CAT-OILS", "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-OILS-GEAR", "Gear Oil", "CAT-OILS", "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-OILS-GREASE", "Grease", "CAT-OILS", "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-OILS-COOLANT", "Coolant & Brake Oil", "CAT-OILS", "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-FILTERS", "Filters", null, "SPARE_PART", "QUANTITY", "INVENTORY"],
  ["CAT-FILTERS-OIL", "Oil Filters", "CAT-FILTERS", "SPARE_PART", "QUANTITY", "INVENTORY"],
  ["CAT-FILTERS-FUEL", "Fuel Filters", "CAT-FILTERS", "SPARE_PART", "QUANTITY", "INVENTORY"],
  ["CAT-FILTERS-AIR", "Air Filters", "CAT-FILTERS", "SPARE_PART", "QUANTITY", "INVENTORY"],
  ["CAT-FILTERS-HYD", "Hydraulic Filters", "CAT-FILTERS", "SPARE_PART", "QUANTITY", "INVENTORY"],
  ["CAT-FILTERS-WS", "Water Separators", "CAT-FILTERS", "SPARE_PART", "QUANTITY", "INVENTORY"],
  ["CAT-SPARES", "Spare Parts", null, "SPARE_PART", "QUANTITY", "INVENTORY"],
  ["CAT-CONSTRUCTION", "Construction Materials", null, "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-FUEL", "Fuel & Petroleum", null, "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-KITCHEN", "Kitchen & Food Supplies", null, "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-KITCHEN-EQUIP", "Kitchen Equipment", "CAT-KITCHEN", "DURABLE_ASSET", "INDIVIDUAL", "FIXED_ASSET"],
  ["CAT-OFFICE", "Office Supplies", null, "CONSUMABLE", "QUANTITY", "INVENTORY"],
  ["CAT-SAFETY", "Safety Supplies", null, "ISSUED_ITEM", "QUANTITY", "EXPENSE_ON_PURCHASE"],
  ["CAT-TOOLS", "Tools & Reusable Equipment", null, "REUSABLE_TOOL", "INDIVIDUAL", "EXPENSE_ON_PURCHASE"],
];

interface ItemSeed {
  name: string;
  categoryCode: string;
  useArea: InventoryUseArea | null;
  oilSpec?: string;
  filterType?: string;
  brand?: string;
  reorderLevel?: number;
}

const ITEMS: ItemSeed[] = [
  { name: "Engine Oil 15W-40", categoryCode: "CAT-OILS-ENG", useArea: InventoryUseArea.MACHINERY, oilSpec: "15W-40", brand: "Shell", reorderLevel: 60 },
  { name: "Hydraulic Oil ISO 68", categoryCode: "CAT-OILS-HYD", useArea: InventoryUseArea.MACHINERY, oilSpec: "ISO 68", brand: "Shell", reorderLevel: 40 },
  { name: "Gear Oil 80W-90", categoryCode: "CAT-OILS-GEAR", useArea: InventoryUseArea.MACHINERY, oilSpec: "80W-90", reorderLevel: 20 },
  { name: "Grease EP2", categoryCode: "CAT-OILS-GREASE", useArea: InventoryUseArea.MACHINERY, reorderLevel: 10 },
  { name: "Coolant", categoryCode: "CAT-OILS-COOLANT", useArea: InventoryUseArea.MACHINERY, reorderLevel: 20 },
  { name: "Oil Filter (Excavator)", categoryCode: "CAT-FILTERS-OIL", useArea: InventoryUseArea.MACHINERY, filterType: "OIL", brand: "Donaldson", reorderLevel: 6 },
  { name: "Fuel Filter (Excavator)", categoryCode: "CAT-FILTERS-FUEL", useArea: InventoryUseArea.MACHINERY, filterType: "FUEL", brand: "Donaldson", reorderLevel: 6 },
  { name: "Air Filter (Outer)", categoryCode: "CAT-FILTERS-AIR", useArea: InventoryUseArea.MACHINERY, filterType: "AIR", brand: "Donaldson", reorderLevel: 4 },
  { name: "Hydraulic Return Filter", categoryCode: "CAT-FILTERS-HYD", useArea: InventoryUseArea.MACHINERY, filterType: "HYDRAULIC", reorderLevel: 4 },
  { name: "Diesel", categoryCode: "CAT-FUEL", useArea: InventoryUseArea.FUEL, reorderLevel: 200 },
  { name: "Cement", categoryCode: "CAT-CONSTRUCTION", useArea: InventoryUseArea.CONSTRUCTION, reorderLevel: 50 },
  { name: "Steel Rebar 12mm", categoryCode: "CAT-CONSTRUCTION", useArea: InventoryUseArea.CONSTRUCTION },
  { name: "Rice", categoryCode: "CAT-KITCHEN", useArea: InventoryUseArea.KITCHEN, reorderLevel: 5 },
  { name: "Cooking Oil", categoryCode: "CAT-KITCHEN", useArea: InventoryUseArea.KITCHEN, reorderLevel: 4 },
  { name: "Tea", categoryCode: "CAT-KITCHEN", useArea: InventoryUseArea.KITCHEN, reorderLevel: 2 },
  { name: "Sugar", categoryCode: "CAT-KITCHEN", useArea: InventoryUseArea.KITCHEN, reorderLevel: 10 },
  { name: "Drinking Water (0.5L)", categoryCode: "CAT-KITCHEN", useArea: InventoryUseArea.KITCHEN, reorderLevel: 20 },
  { name: "Gas Cylinder Refill", categoryCode: "CAT-KITCHEN", useArea: InventoryUseArea.KITCHEN },
  { name: "Printer Paper", categoryCode: "CAT-OFFICE", useArea: InventoryUseArea.OFFICE, reorderLevel: 2 },
  { name: "Safety Helmet", categoryCode: "CAT-SAFETY", useArea: InventoryUseArea.SAFETY, reorderLevel: 10 },
  { name: "Work Boots", categoryCode: "CAT-SAFETY", useArea: InventoryUseArea.SAFETY, reorderLevel: 6 },
  { name: "Safety Gloves", categoryCode: "CAT-SAFETY", useArea: InventoryUseArea.SAFETY, reorderLevel: 20 },
  { name: "Hammer", categoryCode: "CAT-TOOLS", useArea: InventoryUseArea.GENERAL },
  { name: "Shovel", categoryCode: "CAT-TOOLS", useArea: InventoryUseArea.GENERAL },
  { name: "Angle Grinder", categoryCode: "CAT-TOOLS", useArea: InventoryUseArea.GENERAL },
];

/** Which UOM each seeded item uses (otherwise pieces). */
const ITEM_UOM: Record<string, "UOM-L" | "UOM-KG" | "UOM-PCS" | "UOM-BAG" | "UOM-CTN"> = {
  "Engine Oil 15W-40": "UOM-L",
  "Hydraulic Oil ISO 68": "UOM-L",
  "Gear Oil 80W-90": "UOM-L",
  "Grease EP2": "UOM-KG",
  "Coolant": "UOM-L",
  "Diesel": "UOM-L",
  "Cement": "UOM-BAG",
  "Steel Rebar 12mm": "UOM-PCS",
  "Rice": "UOM-BAG",
  "Cooking Oil": "UOM-CTN",
  "Tea": "UOM-KG",
  "Sugar": "UOM-KG",
  "Drinking Water (0.5L)": "UOM-CTN",
  "Gas Cylinder Refill": "UOM-PCS",
  "Printer Paper": "UOM-CTN",
};

let itemSeq = 0;

async function seed() {
  console.log("Seeding inventory master data…");

  for (const u of UNITS) {
    await db.unitOfMeasure.upsert({
      where: { code: u.code },
      create: { code: u.code, name: u.name, precision: u.precision, createdBy: "seed" },
      update: {},
    });
  }
  console.log(`  Units upserted: ${UNITS.length}`);

  for (const w of WAREHOUSES) {
    await db.warehouse.upsert({
      where: { code: w.code },
      create: { ...w, createdBy: "seed" },
      update: {},
    });
  }
  console.log(`  Warehouses upserted: ${WAREHOUSES.length}`);

  const unitIds = new Map<string, string>();
  for (const u of UNITS) {
    const row = await db.unitOfMeasure.findUnique({ where: { code: u.code } });
    if (row) unitIds.set(u.code, row.id);
  }

  const categoryIds = new Map<string, string>();
  for (const [code, name, parentCode, nature, tracking, treatment] of CATEGORIES) {
    const parentId = parentCode ? (categoryIds.get(parentCode) ?? null) : null;
    const existing = await db.inventoryCategory.findUnique({ where: { code } });
    if (existing) {
      categoryIds.set(code, existing.id);
      continue;
    }
    const created = await db.inventoryCategory.create({
      data: {
        code,
        name,
        parentId,
        defaultNature: nature,
        defaultTrackingMethod: tracking,
        defaultAccountingTreatment: treatment,
        createdBy: "seed",
      },
    });
    categoryIds.set(code, created.id);
  }
  console.log(`  Categories ensured: ${CATEGORIES.length}`);

  let createdItems = 0;
  for (const item of ITEMS) {
    const categoryId = categoryIds.get(item.categoryCode);
    if (!categoryId) continue;
    const category = await db.inventoryCategory.findUnique({ where: { code: item.categoryCode } });
    if (!category) continue;

    const existing = await db.inventoryItem.findFirst({ where: { name: item.name, categoryId } });
    if (existing) continue;

    const uomCode = ITEM_UOM[item.name] ?? (item.categoryCode.startsWith("CAT-FILTERS") ? "UOM-PCS" : "UOM-PCS");
    const baseUomId = unitIds.get(uomCode);
    if (!baseUomId) continue;

    itemSeq++;
    await db.inventoryItem.create({
      data: {
        itemCode: `ITM-SEED-${String(itemSeq).padStart(3, "0")}`,
        name: item.name,
        categoryId,
        nature: category.defaultNature ?? "CONSUMABLE",
        trackingMethod: category.defaultTrackingMethod ?? "QUANTITY",
        accountingTreatment: category.defaultAccountingTreatment ?? "INVENTORY",
        baseUomId,
        useArea: item.useArea,
        brand: item.brand ?? null,
        oilSpec: item.oilSpec ?? null,
        filterType: item.filterType ?? null,
        reorderLevel: item.reorderLevel ?? null,
        createdBy: "seed",
      },
    });
    createdItems++;
  }
  console.log(`  Items created: ${createdItems}`);
  console.log("Inventory seed complete.");
}

seed()
  .then(() => db.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
