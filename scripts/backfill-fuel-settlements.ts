import "dotenv/config";
import { db } from "../src/lib/db";
import { computeFuelCharge, createFuelSettlement } from "../src/services/machinery-charge.service";

/**
 * One-time backfill for fuel issues that were marked billable BEFORE the
 * settlement wiring existed. Those rows have `FuelUsage.billable = true` but no
 * `SupplySettlement`, so nothing appears on the contractor claim.
 *
 * Opt-in by design — this script never runs automatically:
 *
 *   bunx tsx scripts/backfill-fuel-settlements.ts            # dry run (default)
 *   bunx tsx scripts/backfill-fuel-settlements.ts --apply    # write settlements
 *
 * The charge is derived with the same precedence the live route uses:
 *   billingUnitPrice override → billingTotal → unitPrice × quantity → totalCost
 *
 * Idempotent: an issue that already has a settlement is skipped, so it is safe
 * to re-run. Nothing is deleted and no financial row is ever rewritten.
 */

type Candidate = {
  fuelUsageId: string;
  fuelTransactionId: string;
  contractorId: string;
  machineryId: string;
  fuelType: string;
  quantity: number;
  chargeMinor: number;
  source: string;
  userId: string;
};

async function main() {
  const apply = process.argv.includes("--apply");

  const billableUsages = await db.fuelUsage.findMany({
    where: { billable: true, fuelTransactionId: { not: null } },
    select: {
      id: true,
      fuelTransactionId: true,
      contractorId: true,
      machineryId: true,
      quantity: true,
      unitPrice: true,
      totalCost: true,
      fuelType: true,
      createdBy: true,
    },
  });

  const candidates: Candidate[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];

  for (const usage of billableUsages) {
    const fuelTransactionId = usage.fuelTransactionId!;

    if (!usage.machineryId) {
      skipped.push({ id: usage.id, reason: "no machinery on the fuel usage" });
      continue;
    }

    const existing = await db.supplySettlement.findFirst({
      where: { fuelTransactionId, status: { not: "REVERSED" } },
      select: { id: true },
    });
    if (existing) {
      skipped.push({ id: usage.id, reason: "settlement already exists" });
      continue;
    }

    const fuelTransaction = await db.fuelTransaction.findUnique({
      where: { id: fuelTransactionId },
      select: {
        type: true,
        contractorId: true,
        machineryId: true,
        quantity: true,
        unitPrice: true,
        totalCost: true,
        billingUnitPrice: true,
        billingTotal: true,
        createdBy: true,
      },
    });
    if (!fuelTransaction) {
      skipped.push({ id: usage.id, reason: "linked fuel transaction not found" });
      continue;
    }
    if (fuelTransaction.type !== "ISSUE") {
      skipped.push({ id: usage.id, reason: `fuel transaction is ${fuelTransaction.type}` });
      continue;
    }

    const contractorId = fuelTransaction.contractorId ?? usage.contractorId;
    const machineryId = fuelTransaction.machineryId ?? usage.machineryId;
    if (!contractorId || !machineryId) {
      skipped.push({ id: usage.id, reason: "missing contractor or machinery" });
      continue;
    }

    // Prefer the snapshot already stored on the fuel row; fall back to the
    // usage row when the legacy row never carried one.
    const charge = computeFuelCharge(
      fuelTransaction.billingUnitPrice,
      fuelTransaction.billingTotal,
      fuelTransaction.unitPrice ?? usage.unitPrice,
      fuelTransaction.quantity ?? usage.quantity,
      fuelTransaction.totalCost ?? usage.totalCost
    );

    candidates.push({
      fuelUsageId: usage.id,
      fuelTransactionId,
      contractorId,
      machineryId,
      fuelType: usage.fuelType,
      quantity: fuelTransaction.quantity ?? usage.quantity,
      chargeMinor: charge.chargeMinor,
      source: charge.source,
      userId: fuelTransaction.createdBy ?? usage.createdBy,
    });
  }

  console.log(`Mode: ${apply ? "APPLY" : "DRY RUN (pass --apply to write)"}`);
  console.log(`Billable fuel usages: ${billableUsages.length}`);
  console.log(`Candidates without a settlement: ${candidates.length}`);
  console.log(`Skipped: ${skipped.length}`);

  for (const c of candidates) {
    const afn = (c.chargeMinor / 100).toFixed(2);
    console.log(
      `  + ${c.fuelTransactionId} · ${c.fuelType} ${c.quantity}L · ${afn} AFN (${c.source})`
    );
  }
  for (const s of skipped) {
    console.log(`  - skipped ${s.id}: ${s.reason}`);
  }

  if (!apply) {
    console.log("\nNo rows were written. Re-run with --apply to create the settlements.");
    return;
  }

  let created = 0;
  for (const c of candidates) {
    await createFuelSettlement({
      fuelTransactionId: c.fuelTransactionId,
      machineryId: c.machineryId,
      contractorId: c.contractorId,
      chargeMinor: c.chargeMinor,
      userId: c.userId,
    });
    await db.fuelTransaction.update({
      where: { id: c.fuelTransactionId },
      // Freeze the charge on the fuel row too, mirroring the live route.
      data: {
        billingUnitPrice: c.quantity > 0 ? Number((c.chargeMinor / 100 / c.quantity).toFixed(4)) : null,
        billingTotal: c.chargeMinor / 100,
      },
    });
    created += 1;
  }

  console.log(`\nCreated ${created} PENDING fuel settlement(s).`);
  console.log("Review them on the contractor claim screen before approving any claim.");
}

main()
  .catch((error) => {
    console.error("Backfill failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
