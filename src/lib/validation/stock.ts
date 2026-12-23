/**
 * Stock-transaction validation schemas (Phase 2).
 *
 * Quantities are positive major-unit floats; costs are integer MINOR units
 * (1 AFN = 100) — see src/lib/money.ts. `direction` is +1/-1 and only callers
 * may let adjustments carry it: inbound vs outbound types are fixed per schema.
 */
import { z } from "zod";
import { StockTransactionType, StockTransactionStatus } from "@prisma/client";

const baseMovement = {
  itemId: z.string().min(1, "Item is required"),
  warehouseId: z.string().min(1, "Warehouse is required"),
  quantity: z
    .number()
    .positive("Quantity must be greater than zero")
    .max(1_000_000_000, "Quantity is unreasonably large"),
  remarks: z.string().max(1000).nullish(),
  referenceDoc: z.string().max(120).nullish(),
  machineryId: z.string().min(1).nullish(),
  projectId: z.string().max(120).nullish(),
  idempotencyKey: z.string().min(8).max(120).nullish(),
};

export const receiptSchema = z.object({
  ...baseMovement,
  // Cost is optional: free receipts (donations, returns of company goods)
  // keep the existing moving average intact.
  unitCostMinor: z.number().int().min(0, "Cost must be zero or more").nullish(),
});

export const issueSchema = z.object({ ...baseMovement });

export const returnSchema = z.object({ ...baseMovement });

export const consumptionSchema = z.object({ ...baseMovement });

export const transferSchema = z.object({
  itemId: z.string().min(1, "Item is required"),
  fromWarehouseId: z.string().min(1, "Source warehouse is required"),
  toWarehouseId: z.string().min(1, "Destination warehouse is required"),
  quantity: z
    .number()
    .positive("Quantity must be greater than zero")
    .max(1_000_000_000, "Quantity is unreasonably large"),
  remarks: z.string().max(1000).nullish(),
  referenceDoc: z.string().max(120).nullish(),
  idempotencyKey: z.string().min(8).max(120).nullish(),
});

export const adjustmentSchema = z.object({
  ...baseMovement,
  // Counted-stock corrections can go either way; approval applies it.
  direction: z
    .number()
    .int()
    .refine((v) => v === 1 || v === -1, "Direction must be 1 or -1"),
});

export type ReceiptInput = z.infer<typeof receiptSchema>;
export type IssueInput = z.infer<typeof issueSchema>;
export type ReturnInput = z.infer<typeof returnSchema>;
export type ConsumptionInput = z.infer<typeof consumptionSchema>;
export type TransferInput = z.infer<typeof transferSchema>;
export type AdjustmentInput = z.infer<typeof adjustmentSchema>;

export const stockTransactionFilterSchema = z.object({
  itemId: z.string().optional(),
  warehouseId: z.string().optional(),
  type: z.nativeEnum(StockTransactionType).optional(),
  status: z.nativeEnum(StockTransactionStatus).optional(),
  search: z.string().optional(),
  /** ISO date range on postedAt (inclusive), for the ledger date filter. */
  from: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  to: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
