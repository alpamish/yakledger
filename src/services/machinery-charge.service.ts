/**
 * Machinery charge settlements sourced from fuel issues.
 *
 * A deductible fuel issue creates exactly one PENDING SupplySettlement (fuelTransactionId unique).
 * The claim screen applies it as a FUEL deduction; posting the claim flips it POSTED.
 * Reversing a fuel issue voids the settlement back to PENDING; APPLIED/POSTED locks the issue.
 *
 * Money: FuelTransaction totals are major-unit Float; the settlement is created
 * once via toMinor + Math.round. Conversion stays in this service so routes and
 * PDFs can never disagree on fuel amounts.
 */
import { Prisma } from "@prisma/client";
import { isPrismaErrorCode } from "@/lib/prisma-errors";
import { db } from "@/lib/db";
import { toMinor } from "@/lib/money";
import { lockContractor } from "@/services/contractor-ledger.service";
import { InventoryError } from "@/services/inventory.service";

export { InventoryError };

type Tx = Prisma.TransactionClient;

/**
 * Charge basis used when a fuel issue is billed to a contractor.
 */
export function computeFuelCharge(
  billingUnitPrice: number | null | undefined,
  billingTotal: number | null | undefined,
  unitPrice: number | null | undefined,
  quantity: number,
  totalCost: number | null | undefined
): { chargeMinor: number; source: "override" | "totalCost" | "unitPrice" } {
  // Every branch returns integer MINOR units: per-unit prices are major units
  // (AFN per litre), so the product is converted once here.
  if (billingUnitPrice != null && billingUnitPrice > 0) {
    return { chargeMinor: toMinor(billingUnitPrice * quantity), source: "override" };
  }
  if (billingTotal != null && billingTotal >= 0) {
    return { chargeMinor: toMinor(billingTotal), source: "totalCost" };
  }
  if (unitPrice != null && unitPrice > 0) {
    return { chargeMinor: toMinor(unitPrice * quantity), source: "unitPrice" };
  }
  return { chargeMinor: toMinor(totalCost ?? 0), source: "totalCost" };
}

/**
 * Materialize a deductible fuel issue into a PENDING settlement.
 * Atomic with the issue: if the issue fails, no settlement exists.
 */
export async function createFuelSettlement(
  opts: {
    fuelTransactionId: string;
    machineryId: string;
    contractorId: string;
    chargeMinor: number;
    userId: string;
  },
  tx?: Tx
) {
  // Callers that already hold a transaction MUST pass it: opening a second
  // connection here would deadlock on SQLite's write lock.
  const client = tx ?? db;

  const existing = await client.supplySettlement.findFirst({
    where: { fuelTransactionId: opts.fuelTransactionId, status: { not: "REVERSED" } },
  });
  if (existing) {
    // Settlement already materialized (idempotent retry on the route).
    return existing;
  }

  let created;
  try {
    created = await client.supplySettlement.create({
      data: {
        sourceType: "FUEL",
        fuelTransactionId: opts.fuelTransactionId,
        machineryId: opts.machineryId,
        contractorId: opts.contractorId,
        amountMinor: opts.chargeMinor,
        status: "PENDING",
        createdBy: opts.userId,
      },
    });
  } catch (err) {
    // Outside a caller transaction, a concurrent create on the same fuel issue
    // loses to the unique(fuelTransactionId) constraint. Treat that as an
    // idempotent retry and return the winner rather than erroring. Inside a
    // caller transaction we cannot recover (the transaction is aborted), so
    // the error surfaces for the caller to retry.
    if (!tx && isPrismaErrorCode(err, "P2002")) {
      const raced = await db.supplySettlement.findFirst({
        where: { fuelTransactionId: opts.fuelTransactionId, status: { not: "REVERSED" } },
      });
      if (raced) return raced;
    }
    throw err;
  }

  await client.fuelTransaction.update({
    where: { id: opts.fuelTransactionId },
    data: { settlement: { connect: { id: created.id } } },
  });

  return created;
}

/** Re-sync the charge when a fuel issue that is not yet locked on a claim is edited. */
export async function syncFuelSettlement(
  fuelTransactionId: string,
  chargeMinor: number,
  userId: string,
  outerTx?: Tx
) {
  const run = async (tx: Tx) => {
    // Serialize with the claim-side settlement lifecycle (apply/remove) before
    // reading the settlement: otherwise an apply could snapshot the old amount
    // while this re-price commits, leaving the deduction and settlement out of
    // step.
    const ref = await tx.supplySettlement.findUnique({
      where: { fuelTransactionId },
      select: { contractorId: true },
    });
    if (!ref) throw new InventoryError("No settlement exists for this fuel issue", 404);
    await lockContractor(tx, ref.contractorId);

    const settlement = await tx.supplySettlement.findUnique({
      where: { fuelTransactionId },
      include: { fuelTransaction: true },
    });
    if (!settlement) throw new InventoryError("No settlement exists for this fuel issue", 404);
    if (settlement.status === "APPLIED" || settlement.status === "POSTED") {
      throw new InventoryError(
        `Cannot change the billed amount of a settlement already on a claim (${settlement.status})`,
        409
      );
    }
    if (settlement.status === "REVERSED") {
      // The settlement was voided earlier but its row survives (the fuel issue is
      // still there and fuelTransactionId is unique). Re-billing the same issue
      // must reactivate that row, otherwise the charge would stay dead.
      return tx.supplySettlement.update({
        where: { id: settlement.id },
        data: {
          amountMinor: chargeMinor,
          status: "PENDING",
          claimId: null,
          appliedAt: null,
          postedAt: null,
          updatedAt: new Date(),
        },
      });
    }
    await tx.supplySettlement.update({
      where: { id: settlement.id },
      data: { amountMinor: chargeMinor, updatedAt: new Date() },
    });
    return settlement;
  };

  return outerTx ? run(outerTx) : db.$transaction(run);
}

/**
 * Void a fuel settlement when the issue is deleted (or unbilled).
 *
 * - PENDING / REVERSED rows are removed (nothing was ever claimed).
 * - APPLIED rows are rolled back to REVERSED only while the claim is still DRAFT;
 *   once the claim is locked the deduction must be removed on the claim first.
 * - POSTED rows are financial history: they are never deleted, only the claim
 *   reversal path may unwind them.
 */
export async function voidFuelSettlement(
  fuelTransactionId: string,
  userId: string,
  outerTx?: Tx
) {
  const run = async (tx: Tx) => {
    // Serialize with the claim-side settlement lifecycle so an apply cannot
    // create a deduction from a settlement that is being voided concurrently.
    const ref = await tx.supplySettlement.findUnique({
      where: { fuelTransactionId },
      select: { contractorId: true },
    });
    if (!ref) return null;
    await lockContractor(tx, ref.contractorId);

    const settlement = await tx.supplySettlement.findUnique({
      where: { fuelTransactionId },
      include: { fuelTransaction: true, claimDeductions: true },
    });
    if (!settlement) return null;

    if (settlement.status === "POSTED") {
      throw new InventoryError(
        "Cannot delete a fuel charge that is already posted to a claim. " +
          "Reverse the claim or payment instead.",
        409
      );
    }

    if (settlement.status === "APPLIED" && settlement.claimId) {
      const claim = await tx.contractorClaim.findUnique({
        where: { id: settlement.claimId },
        select: { status: true, claimNumber: true },
      });
      if (!claim || claim.status !== "DRAFT") {
        throw new InventoryError(
          `Cannot delete: the charge is locked on claim ${claim?.claimNumber ?? settlement.claimId} (${claim?.status ?? "UNKNOWN"}). ` +
            "Remove the deduction from the draft claim first.",
          409
        );
      }
      // Retire the deduction so the settlement can be voided, then refresh the
      // draft claim so its deductionsTotal/netAmount no longer include the
      // voided charge (mirrors finalizeMachinerySupplyReversal).
      if (settlement.claimDeductions.length > 0) {
        const deduction = settlement.claimDeductions[0];
        await tx.contractorDeduction.delete({ where: { id: deduction.id } });
      }
      await tx.supplySettlement.update({
        where: { id: settlement.id },
        data: { status: "REVERSED", claimId: null, appliedAt: null },
      });
      const { recomputeClaimTotals } = await import("@/services/contractor-claim.service");
      await recomputeClaimTotals(settlement.claimId, tx);
    } else if (settlement.status === "APPLIED") {
      throw new InventoryError("Settlement has no claim to roll back", 409);
    } else {
      // PENDING or REVERSED — nothing was posted, so the row can go.
      await tx.supplySettlement.delete({ where: { id: settlement.id } });
    }

    return settlement;
  };

  return outerTx ? run(outerTx) : db.$transaction(run);
}

/** Label shown on the claim screen for a fuel charge. */
export function fuelSettlementLabel(supplySettlement: {
  fuelTransaction?: { fuelType: string; quantity: number; date: Date; machineryId?: string | null } | null;
  machinery: { machineryName: string };
}): string {
  const ft = supplySettlement.fuelTransaction;
  if (!ft) return "Unknown fuel charge";
  const label = `Fuel ${ft.fuelType}: ${ft.quantity}L → ${supplySettlement.machinery.machineryName}`;
  if (ft.date) return `${label} (${ft.date.toDateString()})`;
  return label;
}
