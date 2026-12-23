/**
 * Shared Zod schemas + field enums for the inventory master data module.
 * Single source of truth for /api/inventory/* routes, the UI forms
 * (src/components/inventory), and the DB values.
 */
import { z } from "zod";
import { InventoryNature, InventoryTrackingMethod, InventoryAccountingTreatment, InventoryUseArea, WarehouseType, SupplySettlementMethod } from "@prisma/client";
import {
  INVENTORY_NATURES,
  INVENTORY_TRACKING_METHODS,
  ACCOUNTING_TREATMENTS,
  INVENTORY_USE_AREAS,
  WAREHOUSE_TYPES,
  SETTLEMENT_METHODS,
} from "@/lib/inventory-constants";

export const unitOfMeasureSchema = z.object({
  // Optional: when omitted the service auto-generates UOM-#####.
  code: z
    .string()
    .max(10, "Code must be 10 characters or fewer")
    .regex(/^[A-Z0-9_-]+$/, "Use uppercase letters, digits, - or _")
    .nullish(),
  name: z.string().min(1, "Name is required").max(80),
  precision: z.coerce.number().int().min(0).max(6).default(3),
  isActive: z.boolean().default(true),
});

export const inventoryCategorySchema = z.object({
  name: z.string().min(1, "Name is required").max(120),
  parentId: z.string().nullish(),
  defaultNature: z.nativeEnum(InventoryNature).nullish(),
  defaultTrackingMethod: z.nativeEnum(InventoryTrackingMethod).nullish(),
  defaultAccountingTreatment: z.nativeEnum(InventoryAccountingTreatment).nullish(),
  sortOrder: z.coerce.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
});

export const warehouseSchema = z.object({
  name: z.string().min(1, "Name is required").max(120),
  warehouseType: z.nativeEnum(WarehouseType).default("MAIN"),
  location: z.string().max(200).nullish(),
  projectName: z.string().max(120).nullish(),
  isActive: z.boolean().default(true),
});

export const inventoryItemFieldsSchema = z.object({
  name: z.string().min(1, "Item name is required").max(200),
  description: z.string().max(2000).nullish(),
  categoryId: z.string().min(1, "Category is required"),
  nature: z.enum(INVENTORY_NATURES),
  trackingMethod: z.enum(INVENTORY_TRACKING_METHODS),
  accountingTreatment: z.enum(ACCOUNTING_TREATMENTS),
  baseUomId: z.string().min(1, "Unit of measure is required"),
  useArea: z.nativeEnum(InventoryUseArea).nullish(),
  brand: z.string().max(80).nullish(),
  partNumber: z.string().max(80).nullish(),
  oilSpec: z.string().max(80).nullish(),
  filterType: z.string().max(40).nullish(),
  reorderLevel: z.coerce.number().min(0).nullish(),
  // Billing / sale pricing. Prices are integer minor units (1 AFN = 100).
  isBillable: z.boolean().default(false),
  purchasePriceMinor: z.coerce.number().int().min(0).nullish(),
  salePriceMinor: z.coerce.number().int().min(0).nullish(),
  defaultSettlementMethod: z.nativeEnum(SupplySettlementMethod).default("FREE_COMPANY_SUPPLIED"),
  isActive: z.boolean().default(true),
});

/** A billable item must carry BOTH a purchase price and a sale price. */
export const inventoryItemSchema = inventoryItemFieldsSchema.superRefine((value, ctx) => {
  if (!value.isBillable) return;
  if (!value.purchasePriceMinor || value.purchasePriceMinor <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["purchasePriceMinor"],
      message: "Purchase price is required for a billable item",
    });
  }
  if (!value.salePriceMinor || value.salePriceMinor <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["salePriceMinor"],
      message: "Sale price is required for a billable item",
    });
  }
});

// NOTE: `.partial()` alone keeps the field-level defaults, which would reset
// `isBillable` / `isActive` to their defaults on every partial update. Override
// them here so an omitted field really means "leave unchanged".
export const updateInventoryItemSchema = inventoryItemFieldsSchema.partial().extend({
  isBillable: z.boolean().optional(),
  defaultSettlementMethod: z.enum(SETTLEMENT_METHODS).optional(),
  isActive: z.boolean().optional(),
});

export const updateUnitOfMeasureSchema = unitOfMeasureSchema.partial();

export const updateInventoryCategorySchema = inventoryCategorySchema
  .partial()
  .omit({ parentId: true }) // parent moves are edits of the tree; keep it simple
  .extend({ parentId: z.string().nullish() });

export const updateWarehouseSchema = warehouseSchema.partial();

/** Category code is auto-assigned (CAT-#####) or a caller-provided unique code. */
export const categoryCodeSchema = z
  .string()
  .regex(/^[A-Z0-9_-]+$/, "Use uppercase letters, digits, - or _")
  .max(20)
  .optional();

export type UnitOfMeasureInput = z.infer<typeof unitOfMeasureSchema>;
export type InventoryCategoryInput = z.infer<typeof inventoryCategorySchema>;
export type WarehouseInput = z.infer<typeof warehouseSchema>;
export type InventoryItemInput = z.infer<typeof inventoryItemSchema>;
