import { fromMinor, toMinor } from "@/lib/money";

/** AFN 1,000 expressed in integer minor units. */
export const MINIMUM_CONTRACTOR_RECEIVABLE_MINOR = 100_000;

/**
 * Apply the construction contractor receivable rule without floating-point
 * threshold comparisons: values below AFN 1,000 (including negatives) settle
 * to zero; AFN 1,000 and above remain unchanged.
 */
export function adjustContractorReceivable(amountAfn: number): number {
  if (!Number.isFinite(amountAfn)) {
    throw new RangeError("Contractor receivable must be a finite AFN amount");
  }
  const amountMinor = toMinor(amountAfn);
  return amountMinor < MINIMUM_CONTRACTOR_RECEIVABLE_MINOR
    ? 0
    : fromMinor(amountMinor);
}
