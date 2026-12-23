import type {
  InventoryNature as PrismaInventoryNature,
  InventoryTrackingMethod as PrismaInventoryTrackingMethod,
  InventoryAccountingTreatment as PrismaInventoryAccountingTreatment,
  InventoryUseArea as PrismaInventoryUseArea,
  WarehouseType as PrismaWarehouseType,
  StockTransactionType as PrismaStockTransactionType,
  SupplySettlementMethod as PrismaSupplySettlementMethod,
} from "@prisma/client";

/**
 * Assets & Resource Management — shared classification constants.
 *
 * The three classification dimensions below are INDEPENDENT (plan §3): never
 * merge item nature, tracking method, and accounting treatment into one
 * combined category. A low-cost drill can be expensed but tracked as reusable
 * equipment; a generator is a fixed asset; a filter is inventory until
 * installed.
 *
 * SQLite stores these as String; the Postgres schema declares the same values
 * as real enums (InventoryNature, InventoryTrackingMethod, ...). The
 * schema-parity test keeps both files in lockstep.
 */

export const INVENTORY_NATURES = [
  "CONSUMABLE",
  "SPARE_PART",
  "REUSABLE_TOOL",
  "DURABLE_ASSET",
  "ISSUED_ITEM",
] as const;
export type InventoryNature = PrismaInventoryNature;

export const INVENTORY_NATURE_LABELS: Record<InventoryNature, string> = {
  CONSUMABLE: "Consumable",
  SPARE_PART: "Spare Part",
  REUSABLE_TOOL: "Reusable Tool",
  DURABLE_ASSET: "Durable Asset",
  ISSUED_ITEM: "Issued Item",
};

export const INVENTORY_TRACKING_METHODS = [
  "QUANTITY",
  "BATCH",
  "SERIALIZED",
  "INDIVIDUAL",
  "METER_BASED",
] as const;
export type InventoryTrackingMethod = PrismaInventoryTrackingMethod;

export const TRACKING_METHOD_LABELS: Record<InventoryTrackingMethod, string> = {
  QUANTITY: "Quantity",
  BATCH: "Batch / Lot",
  SERIALIZED: "Serialized",
  INDIVIDUAL: "Individual Unit",
  METER_BASED: "Meter Based",
};

export const ACCOUNTING_TREATMENTS = [
  "INVENTORY",
  "EXPENSE_ON_PURCHASE",
  "FIXED_ASSET",
  "POLICY_CONTROLLED",
] as const;
export type InventoryAccountingTreatment = PrismaInventoryAccountingTreatment;

export const ACCOUNTING_TREATMENT_LABELS: Record<InventoryAccountingTreatment, string> = {
  INVENTORY: "Inventory",
  EXPENSE_ON_PURCHASE: "Expense on Purchase",
  FIXED_ASSET: "Fixed Asset",
  POLICY_CONTROLLED: "Policy Controlled",
};

/** Operational area where an item is used — drives filtered views (e.g. the
 * Kitchen tab) WITHOUT duplicating items across modules (plan §4). */
export const INVENTORY_USE_AREAS = [
  "MACHINERY",
  "KITCHEN",
  "CONSTRUCTION",
  "OFFICE",
  "SAFETY",
  "FUEL",
  "GENERAL",
] as const;
export type InventoryUseArea = PrismaInventoryUseArea;

export const USE_AREA_LABELS: Record<InventoryUseArea, string> = {
  MACHINERY: "Machinery",
  KITCHEN: "Kitchen & Accommodation",
  CONSTRUCTION: "Construction",
  OFFICE: "Office",
  SAFETY: "Safety",
  FUEL: "Fuel & Petroleum",
  GENERAL: "General",
};

export const WAREHOUSE_TYPES = [
  "MAIN",
  "SITE",
  "KITCHEN",
  "ACCOMMODATION",
  "FUEL",
] as const;
export type WarehouseTypeValue = PrismaWarehouseType;

export const WAREHOUSE_TYPE_LABELS: Record<WarehouseTypeValue, string> = {
  MAIN: "Main Store",
  SITE: "Site Store",
  KITCHEN: "Kitchen",
  ACCOMMODATION: "Accommodation",
  FUEL: "Fuel Store",
};

/** Machinery supply types (used from Phase 3 for oils / filters / parts). */
export const FILTER_TYPES = [
  "OIL",
  "FUEL",
  "AIR",
  "HYDRAULIC",
  "TRANSMISSION",
  "WATER_SEPARATOR",
  "OTHER",
] as const;
export type FilterType = (typeof FILTER_TYPES)[number];

export const FILTER_TYPE_LABELS: Record<FilterType, string> = {
  OIL: "Oil Filter",
  FUEL: "Fuel Filter",
  AIR: "Air Filter",
  HYDRAULIC: "Hydraulic Filter",
  TRANSMISSION: "Transmission Filter",
  WATER_SEPARATOR: "Water Separator",
  OTHER: "Other",
};

/** How a machinery supply / fuel issue is paid for.
 * - FREE_COMPANY_SUPPLIED: company bears the cost (no contractor deduction)
 * - DEDUCT_FROM_CONTRACTOR: charged to the contractor (reduces total demand) */
export const SETTLEMENT_METHODS = [
  "DEDUCT_FROM_CONTRACTOR",
  "FREE_COMPANY_SUPPLIED",
] as const;
export type SettlementMethodValue = PrismaSupplySettlementMethod;

export const SETTLEMENT_METHOD_LABELS: Record<SettlementMethodValue, string> = {
  DEDUCT_FROM_CONTRACTOR: "Deduct from contractor",
  FREE_COMPANY_SUPPLIED: "Free / company supplied",
};

/** Settlement source type for the widened SupplySettlement model. */
export const SETTLEMENT_SOURCE_TYPES = ["SUPPLY", "FUEL"] as const;
export type SettlementSourceTypeValue = (typeof SETTLEMENT_SOURCE_TYPES)[number];

export const SETTLEMENT_SOURCE_TYPE_LABELS: Record<SettlementSourceTypeValue, string> = {
  SUPPLY: "Machinery supply",
  FUEL: "Fuel issue",
};

// ── Stock ledger (Phase 2) ───────────────────────────────────────────────────

export const STOCK_TRANSACTION_TYPES = [
  "RECEIPT",
  "ISSUE",
  "TRANSFER_OUT",
  "TRANSFER_IN",
  "RETURN",
  "ADJUSTMENT",
  "CONSUMPTION",
  "REVERSAL",
] as const;
export type StockTransactionTypeValue = PrismaStockTransactionType;

export const TRANSACTION_TYPE_LABELS: Record<StockTransactionTypeValue, string> = {
  RECEIPT: "Receipt",
  ISSUE: "Issue",
  TRANSFER_OUT: "Transfer Out",
  TRANSFER_IN: "Transfer In",
  RETURN: "Return to Store",
  ADJUSTMENT: "Adjustment",
  CONSUMPTION: "Consumption",
  REVERSAL: "Reversal",
};
