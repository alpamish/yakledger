/**
 * Shared Zod schemas + field enums for the inventory master data module.
 * Single source of truth for /api/inventory/* routes, the UI forms
 * (src/components/inventory), and the DB values.
 */
import { z } from "zod";
import {
  INVENTORY_NATURES,
  INVENTORY_TRACKING_METHODS,
  ACCOUNTING_TREATMENTS,
  INVENTORY_USE_AREAS,
  WAREHOUSE_TYPES,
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
  defaultNature: z.enum(INVENTORY_NATURES).nullish(),
  defaultTrackingMethod: z.enum(INVENTORY_TRACKING_METHODS).nullish(),
  defaultAccountingTreatment: z.enum(ACCOUNTING_TREATMENTS).nullish(),
  sortOrder: z.coerce.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
});

export const warehouseSchema = z.object({
  name: z.string().min(1, "Name is required").max(120),
  warehouseType: z.enum(WAREHOUSE_TYPES).default("MAIN"),
  location: z.string().max(200).nullish(),
  projectName: z.string().max(120).nullish(),
  isActive: z.boolean().default(true),
});

export const inventoryItemSchema = z.object({
  name: z.string().min(1, "Item name is required").max(200),
  description: z.string().max(2000).nullish(),
  categoryId: z.string().min(1, "Category is required"),
  nature: z.enum(INVENTORY_NATURES),
  trackingMethod: z.enum(INVENTORY_TRACKING_METHODS),
  accountingTreatment: z.enum(ACCOUNTING_TREATMENTS),
  baseUomId: z.string().min(1, "Unit of measure is required"),
  useArea: z.enum(INVENTORY_USE_AREAS).nullish(),
  brand: z.string().max(80).nullish(),
  partNumber: z.string().max(80).nullish(),
  oilSpec: z.string().max(80).nullish(),
  filterType: z.string().max(40).nullish(),
  reorderLevel: z.coerce.number().min(0).nullish(),
  isActive: z.boolean().default(true),
});

export const updateInventoryItemSchema = inventoryItemSchema.partial();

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
