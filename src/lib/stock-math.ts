/**
 * Stock math helpers — pure functions, no Prisma dependency.
 *
 * Quantity rule: a StockTransaction stores a POSITIVE quantity plus a
 * direction (+1 in, -1 out). Balance math uses signedQuantity.
 * Money rule: all cost fields are integer minor units (1 AFN = 100).
 */

import { MINOR_PER_UNIT } from "@/lib/money";
import {
  STOCK_TRANSACTION_TYPES,
  type StockTransactionTypeValue,
  TRANSACTION_TYPE_LABELS,
} from "@/lib/inventory-constants";

// Single source of truth for stock transaction types lives in
// inventory-constants.ts — re-exported here for server-side callers.
export type StockTransactionType = StockTransactionTypeValue;
export { STOCK_TRANSACTION_TYPES, TRANSACTION_TYPE_LABELS };

/** +1 increases stock, -1 decreases stock. */
export const TYPE_DIRECTIONS: Record<StockTransactionType, 1 | -1> = {
  RECEIPT: 1,
  RETURN: 1,
  TRANSFER_IN: 1,
  ISSUE: -1,
  CONSUMPTION: -1,
  TRANSFER_OUT: -1,
  ADJUSTMENT: -1, // direction is given explicitly for adjustments
  REVERSAL: -1, // direction is the inverse of the reversed transaction
};

export type TransactionDirection = 1 | -1;

/** Signed quantity actually applied to the stock balance. */
export function signedQuantity(quantity: number, direction: TransactionDirection): number {
  return Math.abs(quantity) * direction;
}

/**
 * Moving weighted average after an inbound movement.
 * All inputs are minor units; the result is rounded to the nearest minor unit.
 */
export function movingAverageUnitCost(
  currentQuantity: number,
  currentAvgUnitCostMinor: number,
  incomingQuantity: number,
  incomingUnitCostMinor: number
): number {
  const newQuantity = currentQuantity + incomingQuantity;
  if (newQuantity <= 0) return 0;
  const totalValue =
    Math.max(currentQuantity, 0) * currentAvgUnitCostMinor +
    incomingQuantity * incomingUnitCostMinor;
  return Math.round(totalValue / newQuantity);
}

/** Round a major-unit AFN amount to integer minor units (never float-math). */
export function toMinorUnits(amount: number): number {
  return Math.round(amount * MINOR_PER_UNIT);
}

export function fromMinorUnits(minor: number): number {
  return minor / MINOR_PER_UNIT;
}

export const STOCK_TXN_STATUSES = ["DRAFT", "APPROVED", "REJECTED", "POSTED", "REVERSED"] as const;
export type StockTransactionStatus = (typeof STOCK_TXN_STATUSES)[number];
