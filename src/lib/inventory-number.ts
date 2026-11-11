/**
 * Inventory business numbers — `ITM-00001`, `WH-00001`, `CAT-00001`.
 * Same `Sequence`-table pattern as CLM-/PAY-/CON- so a number is never reused.
 */
import { generateBusinessNumber, type NumberSpec } from "@/lib/business-number";

export const ITEM_NUMBER: NumberSpec = {
  prefix: "ITM",
  sequenceName: "inventoryItemNumber",
  modelKey: "inventoryItem",
  column: "itemCode",
};

export const WAREHOUSE_NUMBER: NumberSpec = {
  prefix: "WH",
  sequenceName: "warehouseNumber",
  modelKey: "warehouse",
  column: "code",
};

export const CATEGORY_NUMBER: NumberSpec = {
  prefix: "CAT",
  sequenceName: "inventoryCategoryNumber",
  modelKey: "inventoryCategory",
  column: "code",
};

export const generateItemCode = (tx: Parameters<typeof generateBusinessNumber>[0]) =>
  generateBusinessNumber(tx, ITEM_NUMBER);

export const generateWarehouseCode = (tx: Parameters<typeof generateBusinessNumber>[0]) =>
  generateBusinessNumber(tx, WAREHOUSE_NUMBER);

export const generateCategoryCode = (tx: Parameters<typeof generateBusinessNumber>[0]) =>
  generateBusinessNumber(tx, CATEGORY_NUMBER);

export const STOCK_NUMBER: NumberSpec = {
  prefix: "STK",
  sequenceName: "stockTransactionNumber",
  modelKey: "stockTransaction",
  column: "txnNumber",
};

export const SUPPLY_NUMBER: NumberSpec = {
  prefix: "SUP",
  sequenceName: "machinerySupplyNumber",
  modelKey: "machinerySupply",
  column: "supplyNumber",
};
