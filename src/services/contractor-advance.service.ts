// Contractor advance service (Phase 4).
//
// An advance is cash handed to a contractor before a claim exists. It reduces
// what the company owes (ADVANCE_DISBURSED, negative) and is recovered
// automatically when claims are approved: approveAndPostClaim walks the
// outstanding advances FIFO, recovering `recoveryPercent` of each claim's net
// payable and writing ADVANCE_RECOVERY entries.
import { db } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { round2 } from "@/lib/money";
import { generateBusinessNumber, ADVANCE_NUMBER } from "@/lib/business-number";
import { writeLedgerEntry, lockContractor } from "@/services/contractor-ledger.service";
import { companyWalletService, lockWalletAccess } from "@/services/company-wallet.service";

export const ADVANCE_STATUSES = [
  "OUTSTANDING",
  "PARTIALLY_RECOVERED",
  "RECOVERED",
  "WRITTEN_OFF",
  "REVERSED",
] as const;
export type AdvanceStatus = (typeof ADVANCE_STATUSES)[number];

export class AdvanceError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400
  ) {
    super(message);
    this.name = "AdvanceError";
  }
}

export interface CreateAdvanceInput {
  contractorId: string;
  contractId?: string | null;
  amount: number;
  date: Date;
  recoveryPercent?: number | null;
  walletId?: string | null;
  notes?: string | null;
  userId: string;
  /** Required authorization recheck, executed under the contractor financial lock. */
  authorize: (tx: Prisma.TransactionClient, contractorId: string, contractId: string | null, walletId: string | null) => Promise<boolean>;
}

/**
 * Disburse an advance: Expense cash-out + ADVANCE_DISBURSED ledger entry,
 * atomically. Cash leaves the company, so the contractor's debt drops.
 */
export async function createAdvance(input: CreateAdvanceInput) {
  const {
    contractorId,
    contractId = null,
    amount,
    date,
    recoveryPercent = null,
    walletId = null,
    notes = null,
    userId,
    authorize,
  } = input;

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AdvanceError("Advance amount must be finite and positive");
  }
  if (recoveryPercent != null &&
    (!Number.isFinite(recoveryPercent) || recoveryPercent <= 0 || recoveryPercent > 100)) {
    throw new AdvanceError("Recovery percent must be between 0 and 100");
  }

  return db.$transaction(async (tx) => {
    // Serialize advances with every other financial mutation for this
    // contractor (claims, payments, other advances). The disbursement, its
    // expense row, the wallet debit and the ledger entry stay in this one
    // transaction.
    await lockContractor(tx, contractorId);

    const contractor = await tx.contractor.findUnique({
      where: { id: contractorId },
      select: { id: true, contractorName: true },
    });
    if (!contractor) throw new AdvanceError("Contractor not found", 404);

    if (contractId) {
      const contract = await tx.contractorContract.findFirst({
        where: { id: contractId, contractorId },
        select: { id: true, advanceAllowed: true },
      });
      if (!contract) throw new AdvanceError("Contract does not belong to the selected contractor", 400);
      if (!contract.advanceAllowed) throw new AdvanceError("The selected contract does not permit advances", 409);
    }

    if (walletId) {
      if (!(await lockWalletAccess(tx, walletId))) {
        throw new AdvanceError("Company wallet not found or inactive", 404);
      }
      const wallet = await tx.wallet.findFirst({ where: { id: walletId, isActive: true }, select: { id: true } });
      if (!wallet) throw new AdvanceError("Company wallet not found or inactive", 404);
    }

    if (!(await authorize(tx, contractorId, contractId, walletId))) {
      throw new AdvanceError("Contractor, contract, or company wallet not found or not accessible", 404);
    }

    const advanceNumber = await generateBusinessNumber(tx, ADVANCE_NUMBER);

    const expense = await tx.expense.create({
      data: {
        title: `Contractor advance ${advanceNumber} — ${contractor.contractorName}`,
        amount,
        category: "MISCELLANEOUS",
        paymentMethod: walletId ? "CASH" : "CASH",
        expenseDate: date,
        paidTo: contractor.contractorName,
        paidBy: `Contractor advance ${advanceNumber}`,
        walletId,
        deductFromWallet: !!walletId,
        notes: notes ?? `Advance to ${contractor.contractorName}`,
        createdBy: userId,
        approvalStatus: "APPROVED",
        approvedById: userId,
        approvedAt: new Date(),
      },
    });

    if (walletId) {
      await companyWalletService.deductForExpense(
        tx,
        walletId,
        amount,
        userId,
        expense.id,
        `Contractor advance ${advanceNumber}`
      );
    }

    const advance = await tx.contractorAdvance.create({
      data: {
        advanceNumber,
        contractorId,
        contractId,
        amount,
        date,
        recoveryPercent,
        walletId,
        expenseId: expense.id,
        notes,
        createdBy: userId,
      },
    });

    // Cash out the door: reduces what the company owes the contractor.
    await writeLedgerEntry(tx, {
      contractorId,
      contractId,
      advanceId: advance.id,
      type: "ADVANCE_DISBURSED",
      amount: -amount,
      reference: `Advance ${advanceNumber}`,
      occurredAt: date,
      createdBy: userId,
    });

    await tx.auditLog.create({
      data: {
        action: "CREATE",
        entity: "ContractorAdvance",
        entityId: advance.id,
        details: `Disbursed advance ${advanceNumber}: ${amount} to ${contractor.contractorName}${recoveryPercent ? ` (recover ${recoveryPercent}% per claim)` : ""}`,
        userId,
      },
    });

    return advance;
  });
}

/**
 * Write off the remaining balance of an advance (it will never be recovered).
 * The loss stays on the ledger as a WRITE_OFF entry.
 */
export async function writeOffAdvance(input: {
  advanceId: string;
  reason: string;
  userId: string;
  /**
   * Re-authorize the caller after the contractor financial lock is held.
   * Route-level prechecks alone are vulnerable to access revocation races.
   */
  authorize: (tx: Prisma.TransactionClient, contractorId: string) => Promise<boolean>;
}) {
  const { advanceId, reason, userId, authorize } = input;

  return db.$transaction(async (tx) => {
    // Find the owning contractor, lock, then re-read so a concurrent recovery
    // or write-off cannot change the remaining balance under us.
    const advanceRef = await tx.contractorAdvance.findUnique({
      where: { id: advanceId },
      select: { contractorId: true },
    });
    if (!advanceRef) throw new AdvanceError("Advance not found", 404);
    await lockContractor(tx, advanceRef.contractorId);

    if (!(await authorize(tx, advanceRef.contractorId))) {
      throw new AdvanceError("Advance not found", 404);
    }

    const advance = await tx.contractorAdvance.findUnique({
      where: { id: advanceId, contractorId: advanceRef.contractorId },
    });
    if (!advance) throw new AdvanceError("Advance not found", 404);
    if (advance.status === "REVERSED") {
      throw new AdvanceError("A reversed advance cannot be written off", 409);
    }
    if (advance.status === "RECOVERED") {
      throw new AdvanceError("A fully recovered advance cannot be written off", 409);
    }
    if (advance.status === "WRITTEN_OFF") {
      throw new AdvanceError("Advance is already written off", 409);
    }
    if (!["OUTSTANDING", "PARTIALLY_RECOVERED"].includes(advance.status)) {
      throw new AdvanceError("Advance status is inconsistent; reconcile before write-off", 409);
    }

    const amount = round2(advance.amount);
    const recoveredAmount = round2(advance.recoveredAmount);
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(recoveredAmount) ||
      recoveredAmount < 0 || recoveredAmount > amount + 0.009) {
      throw new AdvanceError("Advance amount or recovered balance is invalid; reconcile before write-off", 409);
    }

    const recoveries = await tx.advanceRecovery.findMany({
      where: { advanceId },
      include: {
        claim: {
          select: {
            id: true,
            contractorId: true,
            contractId: true,
            advanceRecoveryTotal: true,
            status: true,
          },
        },
      },
    });
    if (recoveries.some((recovery) => !Number.isFinite(recovery.amount) || recovery.amount <= 0)) {
      throw new AdvanceError("Advance recovery rows contain invalid amounts; reconcile before write-off", 409);
    }
    const recoveryTotal = round2(recoveries.reduce((sum, recovery) => sum + recovery.amount, 0));
    if (!Number.isFinite(recoveryTotal) || Math.abs(recoveryTotal - recoveredAmount) > 0.009) {
      throw new AdvanceError("Advance recovery records do not match the recovered balance; reconcile before write-off", 409);
    }
    if ((recoveredAmount <= 0.009 && advance.status !== "OUTSTANDING") ||
      (recoveredAmount > 0.009 && (recoveredAmount >= amount - 0.009 || advance.status !== "PARTIALLY_RECOVERED"))) {
      throw new AdvanceError("Advance status does not match its recovered balance; reconcile before write-off", 409);
    }

    const claimIds = [...new Set(recoveries.map((recovery) => recovery.claimId))];
    const claimRecoveryTotals = claimIds.length
      ? await tx.advanceRecovery.groupBy({
          by: ["claimId"],
          where: { claimId: { in: claimIds } },
          _sum: { amount: true },
        })
      : [];
    const claimTotals = new Map(claimRecoveryTotals.map((row) => [row.claimId, round2(row._sum.amount ?? 0)]));
    for (const recovery of recoveries) {
      const claimRecoveryTotal = claimTotals.get(recovery.claimId) ?? 0;
      if (recovery.claim.contractorId !== advance.contractorId ||
        recovery.claim.status === "VOID" || recovery.claim.status === "REJECTED" ||
        !Number.isFinite(recovery.claim.advanceRecoveryTotal) || !Number.isFinite(claimRecoveryTotal) ||
        Math.abs(round2(recovery.claim.advanceRecoveryTotal) - claimRecoveryTotal) > 0.009) {
        throw new AdvanceError("Advance recovery claim records are inconsistent; reconcile before write-off", 409);
      }
    }

    const ledgerEntries = await tx.contractorLedgerEntry.findMany({ where: { advanceId } });
    const disbursementEntries = ledgerEntries.filter((entry) => entry.type === "ADVANCE_DISBURSED");
    const recoveryLedgerEntries = ledgerEntries.filter((entry) => entry.type === "ADVANCE_RECOVERY");
    if (disbursementEntries.length !== 1 ||
      disbursementEntries[0].contractorId !== advance.contractorId ||
      disbursementEntries[0].contractId !== advance.contractId ||
      round2(disbursementEntries[0].amount) !== -amount ||
      disbursementEntries[0].claimId !== null ||
      disbursementEntries[0].paymentId !== null ||
      disbursementEntries[0].retentionReleaseId !== null ||
      ledgerEntries.length !== disbursementEntries.length + recoveryLedgerEntries.length) {
      throw new AdvanceError("Advance disbursement ledger does not match its source; reconcile before write-off", 409);
    }

    const ledgerClaimIds = [...new Set(recoveryLedgerEntries.map((entry) => entry.claimId).filter((id): id is string => id !== null))];
    const allLedgerClaimIds = [...new Set([...claimIds, ...ledgerClaimIds])];
    const ledgerClaims = allLedgerClaimIds.length
      ? await tx.contractorClaim.findMany({
          where: { id: { in: allLedgerClaimIds } },
          select: { id: true, contractorId: true, contractId: true, status: true },
        })
      : [];
    const ledgerClaimMap = new Map(ledgerClaims.map((claim) => [claim.id, claim]));
    const expectedLedgerCounts = new Map<string, number>();
    for (const recovery of recoveries) {
      expectedLedgerCounts.set(recovery.claimId, (expectedLedgerCounts.get(recovery.claimId) ?? 0) + 1);
    }
    const actualLedgerCounts = new Map<string, number>();
    for (const entry of recoveryLedgerEntries) {
      const claim = entry.claimId ? ledgerClaimMap.get(entry.claimId) : null;
      if (!claim || claim.contractorId !== advance.contractorId || claim.status === "REJECTED" ||
        entry.contractorId !== advance.contractorId || entry.amount !== 0 ||
        entry.contractId !== claim.contractId || entry.paymentId !== null ||
        entry.retentionReleaseId !== null ||
        (claim.status !== "VOID" && !expectedLedgerCounts.has(claim.id))) {
        throw new AdvanceError("Advance recovery ledger does not match its claim history; reconcile before write-off", 409);
      }
      if (claim.status !== "VOID") {
        actualLedgerCounts.set(claim.id, (actualLedgerCounts.get(claim.id) ?? 0) + 1);
      }
    }
    for (const [claimId, expectedCount] of expectedLedgerCounts) {
      if (actualLedgerCounts.get(claimId) !== expectedCount) {
        throw new AdvanceError("Advance recovery ledger does not match its recovery records; reconcile before write-off", 409);
      }
    }

    const remaining = round2(amount - recoveredAmount);
    if (remaining <= 0) {
      throw new AdvanceError("No outstanding balance remains to write off", 409);
    }
    const now = new Date();

    await tx.contractorAdvance.update({
      where: { id: advanceId },
      data: { status: "WRITTEN_OFF", writtenOffAt: now },
    });

    // The forgiven remainder was effectively owed back to the company (the
    // disbursement reduced the balance more than the recoveries restored it).
    // Writing it off brings the contractor ledger back to zero: +remaining.
    await writeLedgerEntry(tx, {
      contractorId: advance.contractorId,
      contractId: advance.contractId,
      advanceId,
      type: "WRITE_OFF",
      amount: remaining,
      reference: `Wrote off ${remaining} of ${advance.advanceNumber}: ${reason}`,
      occurredAt: now,
      createdBy: userId,
    });

    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "ContractorAdvance",
        entityId: advanceId,
        details: `Wrote off advance ${advance.advanceNumber} (remaining ${remaining}): ${reason}`,
        userId,
      },
    });

    return { ...advance, status: "WRITTEN_OFF" as const, writtenOffAt: now };
  });
}
/**
 * Reverse an unrecovered advance through its source records. The operation
 * is intentionally fail-closed: recoveries, write-offs, accounting postings,
 * or inconsistent source ledgers must be corrected through their own
 * workflows rather than silently detached.
 */
export async function reverseAdvance(input: {
  advanceId: string;
  reason: string;
  userId: string;
  authorize: (tx: Prisma.TransactionClient, contractorId: string, contractId: string | null, walletId: string | null) => Promise<boolean>;
}) {
  const { advanceId, reason, userId, authorize } = input;

  return db.$transaction(async (tx) => {
    const advanceRef = await tx.contractorAdvance.findUnique({ where: { id: advanceId }, select: { contractorId: true } });
    if (!advanceRef) throw new AdvanceError("Advance not found", 404);
    await lockContractor(tx, advanceRef.contractorId);
    const advance = await tx.contractorAdvance.findUnique({ where: { id: advanceId, contractorId: advanceRef.contractorId } });
    if (!advance) throw new AdvanceError("Advance not found", 404);
    if (advance.walletId && !(await lockWalletAccess(tx, advance.walletId))) {
      throw new AdvanceError("The original company wallet is missing; reversal was blocked", 409);
    }
    if (!(await authorize(tx, advance.contractorId, advance.contractId, advance.walletId))) {
      throw new AdvanceError("Advance not found", 404);
    }
    if (advance.status === "REVERSED") throw new AdvanceError("Advance is already reversed", 409);
    if (advance.status !== "OUTSTANDING" || round2(advance.recoveredAmount) !== 0 || advance.writtenOffAt) {
      throw new AdvanceError("Only an unrecovered, non-written-off advance can be reversed", 409);
    }
    if (await tx.advanceRecovery.count({ where: { advanceId } }) !== 0) {
      throw new AdvanceError("An advance with claim recoveries cannot be reversed; reverse the related claims first", 409);
    }
    const ledgerEntries = await tx.contractorLedgerEntry.findMany({ where: { advanceId } });
    const disbursementEntries = ledgerEntries.filter((entry) => entry.type === "ADVANCE_DISBURSED");
    const recoveryAuditEntries = ledgerEntries.filter((entry) => entry.type === "ADVANCE_RECOVERY");
    if (disbursementEntries.length !== 1 ||
      disbursementEntries[0].contractorId !== advance.contractorId ||
      disbursementEntries[0].contractId !== advance.contractId ||
      round2(disbursementEntries[0].amount) !== -round2(advance.amount) ||
      disbursementEntries[0].claimId !== null ||
      disbursementEntries[0].paymentId !== null ||
      disbursementEntries[0].retentionReleaseId !== null ||
      ledgerEntries.length !== disbursementEntries.length + recoveryAuditEntries.length) {
      throw new AdvanceError("Advance ledger does not match its original disbursement; reversal was blocked", 409);
    }

    // Claim reversal deletes live AdvanceRecovery rows but deliberately keeps
    // their zero-value ledger entries. Permit only those immutable VOID-claim
    // audit rows when reversing an advance restored to OUTSTANDING.
    const recoveryClaimIds = [...new Set(recoveryAuditEntries.map((entry) => entry.claimId).filter((id): id is string => id !== null))];
    const recoveryClaims = recoveryClaimIds.length
      ? await tx.contractorClaim.findMany({
          where: { id: { in: recoveryClaimIds } },
          select: { id: true, contractorId: true, contractId: true, status: true, advanceRecoveryTotal: true },
        })
      : [];
    const recoveryClaimMap = new Map(recoveryClaims.map((claim) => [claim.id, claim]));
    for (const entry of recoveryAuditEntries) {
      const claim = entry.claimId ? recoveryClaimMap.get(entry.claimId) : null;
      if (!claim || claim.contractorId !== advance.contractorId || claim.status !== "VOID" ||
        round2(claim.advanceRecoveryTotal) !== 0 || entry.contractorId !== advance.contractorId ||
        entry.amount !== 0 || entry.contractId !== claim.contractId ||
        entry.paymentId !== null || entry.retentionReleaseId !== null) {
        throw new AdvanceError("Advance recovery audit ledger does not match a reversed claim; reversal was blocked", 409);
      }
    }
    if (!advance.expenseId) throw new AdvanceError("The original advance expense is missing; reversal was blocked", 409);
    // Lock the source expense before checking its accounting and wallet links.
    // This conflicts with new FK references and prevents a ledger row being
    // attached after the integrity checks but before the reversal commits.
    const lockedExpense = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Expense" WHERE "id" = ${advance.expenseId} FOR UPDATE
    `;
    if (lockedExpense.length !== 1) throw new AdvanceError("The original advance expense is missing; reversal was blocked", 409);
    const expense = await tx.expense.findUnique({ where: { id: advance.expenseId } });
    if (!expense || expense.approvalStatus !== "APPROVED" ||
      expense.category !== "MISCELLANEOUS" ||
      round2(expense.amount) !== round2(advance.amount) ||
      expense.expenseDate.getTime() !== advance.date.getTime() ||
      expense.currency !== "AFN" ||
      expense.createdBy !== advance.createdBy ||
      expense.approvedById !== advance.createdBy ||
      !expense.approvedAt ||
      expense.paidBy !== `Contractor advance ${advance.advanceNumber}` ||
      !expense.paidTo.trim() ||
      expense.paidById !== null ||
      expense.paidToId !== null ||
      expense.paidToContractorId !== null ||
      expense.paidByContractorId !== null ||
      expense.payrollId !== null ||
      expense.assetId !== null ||
      expense.fuelTransactionId !== null ||
      expense.reimbursedAt !== null ||
      expense.reimbursedById !== null ||
      expense.reimbursementMethod !== null ||
      expense.reimbursementTransactionId !== null ||
      expense.walletId !== advance.walletId ||
      expense.deductFromWallet !== !!advance.walletId ||
      expense.paymentMethod !== "CASH") {
      throw new AdvanceError("The original advance expense no longer matches the disbursement; reversal was blocked", 409);
    }
    if (await tx.fuelUsage.count({ where: { linkedExpenseId: advance.expenseId } }) > 0) {
      throw new AdvanceError("The advance expense is linked to fuel usage; reverse that source link first", 409);
    }
    if (await tx.accountingEntry.count({ where: { expenseId: advance.expenseId } }) > 0) {
      throw new AdvanceError("The advance expense has accounting entries; reverse them through the accounting workflow first", 409);
    }
    const walletTransactions = await tx.walletTransaction.findMany({ where: { expenseId: advance.expenseId } });
    if (advance.walletId) {
      if (walletTransactions.length !== 1 || walletTransactions[0].type !== "EXPENSE" ||
        walletTransactions[0].walletId !== advance.walletId || round2(walletTransactions[0].amount) !== -round2(advance.amount)) {
        throw new AdvanceError("The original company-wallet deduction does not match the advance; reversal was blocked", 409);
      }
      await companyWalletService.reverseExpenseDeduction(tx, advance.walletId, advance.amount, userId, advance.expenseId);
    } else if (walletTransactions.length !== 0) {
      throw new AdvanceError("Unexpected wallet transactions are linked to the advance expense; reversal was blocked", 409);
    }
    await tx.expense.update({ where: { id: advance.expenseId }, data: {
      approvalStatus: "REJECTED",
      approvalNote: `Reversed with advance ${advance.advanceNumber}: ${reason}`,
    } });
    const now = new Date();
    const updated = await tx.contractorAdvance.update({ where: { id: advanceId }, data: { status: "REVERSED", reversedAt: now } });
    await writeLedgerEntry(tx, {
      contractorId: advance.contractorId, contractId: advance.contractId, advanceId,
      type: "ADVANCE_REVERSAL", amount: advance.amount,
      reference: `Reversal of ${advance.advanceNumber}: ${reason}`, occurredAt: now, createdBy: userId,
    });
    await tx.auditLog.create({ data: {
      action: "UPDATE", entity: "ContractorAdvance", entityId: advanceId,
      details: `Reversed advance ${advance.advanceNumber} (${advance.amount}): ${reason}`, userId,
    } });
    return updated;
  });
}
