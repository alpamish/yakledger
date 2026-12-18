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
import { InventoryError } from "@/services/inventory.service";
import { lockContractor } from "@/services/contractor-ledger.service";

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

/** Re-sync the charge when a PENDING fuel issue is edited. */
export async function syncFuelSettlement(
  fuelTransactionId: string,
  chargeMinor: number,
  userId: string,
  outerTx?: Tx
) {
  const run = async (tx: Tx) => {
    // Read only the lock key first, then serialize with claim application/removal
    // before deciding whether the source charge can be repriced.
    const initial = await tx.supplySettlement.findUnique({
      where: { fuelTransactionId },
      select: { contractorId: true },
    });
    if (!initial) throw new InventoryError("No settlement exists for this fuel issue", 404);
    await lockContractor(tx, initial.contractorId);

    const settlement = await tx.supplySettlement.findUnique({
      where: { fuelTransactionId },
      include: { fuelTransaction: true },
    });
    if (!settlement) throw new InventoryError("No settlement exists for this fuel issue", 404);
    if (settlement.contractorId !== initial.contractorId) {
      throw new InventoryError("Settlement contractor changed concurrently; reload and retry", 409);
    }
    if (settlement.status === "APPLIED" || settlement.status === "POSTED") {
      throw new InventoryError(
        `Cannot change the billed amount of a settlement already on a claim (${settlement.status})`,
        409
      );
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
 * Void a PENDING fuel settlement when the issue is deleted (or otherwise unwritten).
 * APPLIED/POSTED settlements block the delete.
 */
export async function voidFuelSettlement(
  fuelTransactionId: string,
  userId: string,
  outerTx?: Tx
) {
  const run = async (tx: Tx) => {
    // Claim application/removal and source deletion must share one contractor
    // serialization point. Re-read the settlement after acquiring that lock.
    const initial = await tx.supplySettlement.findUnique({
      where: { fuelTransactionId },
      select: { contractorId: true },
    });
    if (!initial) return null;
    await lockContractor(tx, initial.contractorId);

    const settlement = await tx.supplySettlement.findUnique({
      where: { fuelTransactionId },
      include: { fuelTransaction: true, claimDeductions: true },
    });
    if (!settlement) return null;
    if (settlement.contractorId !== initial.contractorId) {
      throw new InventoryError("Settlement contractor changed concurrently; reload and retry", 409);
    }

    // A posted deduction is part of the finalized claim's financial history.
    // Do not fall through to the generic delete branch: the FK from the
    // contractor deduction intentionally preserves this settlement record.
    if (settlement.status === "POSTED") {
      throw new InventoryError(
        "Cannot delete: the fuel charge is posted on a contractor claim. Reverse the claim before removing the fuel issue.",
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
      // Retire the deduction so the settlement can be voided.
      if (settlement.claimDeductions.length > 0) {
        const deduction = settlement.claimDeductions[0];
        await tx.contractorDeduction.delete({ where: { id: deduction.id } });
      }
      await tx.supplySettlement.update({
        where: { id: settlement.id },
        // Keep the reversed settlement as an audit record, but detach the
        // optional source FK so the originating fuel transaction can be deleted.
        data: {
          status: "REVERSED",
          claimId: null,
          appliedAt: null,
          fuelTransactionId: null,
        },
      });
      // Removing the deduction changes the draft claim's calculated payable;
      // keep its stored totals in sync in the same transaction.
      const { recomputeClaimTotals } = await import("@/services/contractor-claim.service");
      await recomputeClaimTotals(settlement.claimId, tx);
    } else if (settlement.status === "APPLIED") {
      throw new InventoryError("Settlement has no claim to roll back", 409);
    } else {
      // PENDING or REVERSED — simply remove it.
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
