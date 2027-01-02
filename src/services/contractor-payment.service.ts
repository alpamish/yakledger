// Contractor payment service (Phase 4).
//
// Cash moves exactly once per payment, atomically with the ledger:
//   recordPayment → Expense (paidToContractorId, D4) [+ wallet deduction]
//                 + ContractorPayment + PAYMENT ledger entry
//   allocatePayment → distributes a payment across posted claims
//                    (partial allowed), updates claim paidAmount/status
//   reversePayment → BOUNCED/REVERSED with compensating entries (never deletes)
// Idempotency: an `Idempotency-Key` stored on the payment row makes retries
// return the original payment instead of double-posting.
import { isPrismaErrorCode } from "@/lib/prisma-errors";
import { Category, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { round2 } from "@/lib/money";
import { generateBusinessNumber, PAYMENT_NUMBER } from "@/lib/business-number";
import { writeLedgerEntry, lockContractor } from "@/services/contractor-ledger.service";
import { companyWalletService, lockWalletAccess } from "@/services/company-wallet.service";
import { checkPaymentAllowed } from "@/services/contractor-compliance.service";

export const PAYMENT_METHODS = ["CASH", "BANK_TRANSFER", "CHEQUE"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ["PENDING", "COMPLETED", "BOUNCED", "REVERSED"] as const;

export class PaymentError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400
  ) {
    super(message);
    this.name = "PaymentError";
  }
}

export interface RecordPaymentInput {
  contractorId: string;
  contractId?: string | null;
  amount: number;
  paymentDate: Date;
  method: PaymentMethod;
  walletId?: string | null;
  authorizedById?: string | null;
  notes?: string | null;
  idempotencyKey?: string | null;
  userId: string;
  /** Required transaction-scoped check of contractor, contract, and wallet visibility. */
  authorize: (tx: Prisma.TransactionClient, contractorId: string, contractId: string | null, walletId: string | null) => Promise<boolean>;
  /** Expense category for the cash-out row (must be a valid Category value). */
  category?: Category;
}

/**
 * The money/routing fields that define "the same request" for idempotent
 * retries. Free-text metadata (notes, category) is deliberately excluded so a
 * cosmetic difference does not break a legitimate retry.
 */
function idempotentPayload(payment: { contractorId: string; contractId: string | null; amount: number; method: string; paymentDate: Date; walletId: string | null; createdBy: string }) {
  return { contractorId: payment.contractorId, contractId: payment.contractId ?? null, amount: round2(payment.amount),
    method: payment.method, paymentDate: payment.paymentDate.getTime(),
    walletId: payment.method === "CASH" ? payment.walletId ?? null : null, createdBy: payment.createdBy };
}

function sameIdempotentPayload(existing: { contractorId: string; contractId: string | null; amount: number; method: string; paymentDate: Date; walletId: string | null; createdBy: string },
  candidate: { contractorId: string; contractId: string | null; amount: number; method: string; paymentDate: Date; walletId: string | null; createdBy: string }): boolean {
  const a = idempotentPayload(existing); const b = idempotentPayload(candidate);
  return a.contractorId === b.contractorId && a.contractId === b.contractId && a.amount === b.amount &&
    a.method === b.method && a.paymentDate === b.paymentDate && a.walletId === b.walletId && a.createdBy === b.createdBy;
}

function resolveIdempotentReplay(existing: { id: string; contractorId: string; contractId: string | null; amount: number; method: string; paymentDate: Date; walletId: string | null; expenseId: string | null; createdBy: string },
  candidate: { contractorId: string; contractId: string | null; amount: number; method: string; paymentDate: Date; walletId: string | null; createdBy: string }) {
  if (!sameIdempotentPayload(existing, candidate)) throw new PaymentError("Idempotency key reused with a different payload", 409);
  return { payment: existing, idempotent: true as const };
}
/**
 * Record a payment to a contractor: creates the Expense cash-out row (D4),
 * deducts the wallet when requested, writes the PAYMENT ledger entry, all in
 * one $transaction. Retries with the same idempotencyKey return the original.
 */
export async function recordPayment(input: RecordPaymentInput) {
  const { contractorId, contractId = null, amount, paymentDate, method, walletId = null, authorizedById = null, notes = null, idempotencyKey = null, userId, authorize, category = Category.EQUIPMENT_RENTAL } = input;
  if (amount <= 0) throw new PaymentError("Payment amount must be positive");
  const effectiveWalletId = method === "CASH" ? walletId : null;
  // Bind replay to the actor as well as the money-routing fields.
  const idempotentCandidate = { contractorId, contractId, amount: round2(amount), method, paymentDate, walletId: effectiveWalletId, createdBy: userId };
  const assertPaymentScope = async (tx: Prisma.TransactionClient) => {
    if (contractId) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "ContractorContract" WHERE "id" = ${contractId} AND "contractorId" = ${contractorId} FOR UPDATE`;
      if (rows.length !== 1) throw new PaymentError("Contract does not belong to the selected contractor", 400);
    }
    if (effectiveWalletId) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Wallet" WHERE "id" = ${effectiveWalletId} FOR UPDATE`;
      if (rows.length !== 1) throw new PaymentError("Company wallet not found", 404);
      await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "WalletUser" WHERE "walletId" = ${effectiveWalletId} ORDER BY "id" FOR UPDATE`;
      const wallet = await tx.wallet.findUnique({ where: { id: effectiveWalletId }, select: { isActive: true } });
      if (!wallet?.isActive) throw new PaymentError("Company wallet not found or inactive", 404);
    }
    if (!(await authorize(tx, contractorId, contractId, effectiveWalletId))) throw new PaymentError("Contractor, contract, or company wallet not found or not accessible", 404);
  };
  try {
    return await db.$transaction(async (tx) => {
      await lockContractor(tx, contractorId);
      const contractor = await tx.contractor.findUnique({ where: { id: contractorId }, select: { id: true, contractorName: true } });
      if (!contractor) throw new PaymentError("Contractor not found", 404);
      await assertPaymentScope(tx);
      if (idempotencyKey) {
        const replay = await tx.contractorPayment.findUnique({ where: { idempotencyKey } });
        if (replay) return resolveIdempotentReplay(replay, idempotentCandidate);
      }
      const compliance = await checkPaymentAllowed(contractorId, amount, authorizedById, paymentDate, tx);
      if (!compliance.allowed) throw new PaymentError(compliance.reason ?? "Payment blocked by compliance rules", 403);
      const auth = compliance.authorization;
      const paymentNumber = await generateBusinessNumber(tx, PAYMENT_NUMBER);
      const expense = await tx.expense.create({ data: {
        title: `Contractor payment ${paymentNumber} — ${contractor.contractorName}`, amount, category,
        paymentMethod: method === "CASH" ? "CASH" : method === "BANK_TRANSFER" ? "BANK_TRANSFER" : "CHECK",
        expenseDate: paymentDate, paidTo: contractor.contractorName, paidBy: `Contractor payment ${paymentNumber}`,
        paidToContractorId: contractorId, walletId: effectiveWalletId, deductFromWallet: !!effectiveWalletId,
        notes: notes ?? `Payment to ${contractor.contractorName}`, createdBy: userId,
        approvalStatus: "APPROVED", approvedById: userId, approvedAt: new Date(),
      } });
      if (effectiveWalletId) {
        try { await companyWalletService.deductForExpense(tx, effectiveWalletId, amount, userId, expense.id, `Contractor payment ${paymentNumber}`); }
        catch (err) { throw new PaymentError(err instanceof Error ? err.message : "Wallet deduction failed"); }
      }
      const payment = await tx.contractorPayment.create({ data: {
        paymentNumber, contractorId, contractId, amount, paymentDate, method, walletId: effectiveWalletId, authorizedById,
        expenseId: expense.id, paymentAuthorizationId: auth?.id ?? null,
        authorizationSnapshot: auth ? { authorizationNumber: auth.authorizationNumber, receiverName: auth.receiverName, maxAmount: auth.maxAmount,
          validFrom: auth.validFrom, validTo: auth.validTo, snapshotAt: new Date().toISOString(), snapshottedBy: userId } : Prisma.DbNull,
        status: "COMPLETED", idempotencyKey, notes, createdBy: userId,
      } });
      await writeLedgerEntry(tx, { contractorId, contractId, paymentId: payment.id, type: "PAYMENT", amount: -amount, reference: `Payment ${paymentNumber}`, occurredAt: paymentDate, createdBy: userId });
      await tx.auditLog.create({ data: { action: "CREATE", entity: "ContractorPayment", entityId: payment.id, details: `Recorded payment ${paymentNumber}: ${amount} to ${contractor.contractorName} (${method})`, userId } });
      return { payment, idempotent: false as const };
    });
  } catch (err) {
    if (idempotencyKey && isPrismaErrorCode(err, "P2002")) {
      const replay = await db.$transaction(async (tx) => {
        await lockContractor(tx, contractorId);
        const contractor = await tx.contractor.findUnique({ where: { id: contractorId }, select: { id: true } });
        if (!contractor) throw new PaymentError("Contractor not found", 404);
        await assertPaymentScope(tx);
        const existing = await tx.contractorPayment.findUnique({ where: { idempotencyKey } });
        return existing ? resolveIdempotentReplay(existing, idempotentCandidate) : null;
      });
      if (replay) return replay;
    }
    throw err;
  }
}
export interface AllocateInput {
  paymentId: string;
  allocations: Array<{ claimId: string; amount: number }>;
  userId: string;
  /** Re-authorize contractor, contract, and wallet visibility under the financial lock. */
  authorize: (tx: Prisma.TransactionClient, contractorId: string, contractId: string | null, walletId: string | null) => Promise<boolean>;
}

/**
 * Distribute a payment across posted claims. The sum of allocations cannot
 * exceed the payment amount nor any claim's outstanding balance. Updates each
 * claim's paidAmount and marks PARTIALLY_PAID/PAID.
 */
export async function allocatePayment(input: AllocateInput) {
  const { paymentId, allocations, userId } = input;
  if (allocations.length === 0) throw new PaymentError("At least one allocation is required");
  for (const a of allocations) {
    if (!Number.isFinite(a.amount) || a.amount <= 0) {
      throw new PaymentError("Allocation amounts must be finite and positive");
    }
  }

  return db.$transaction(async (tx) => {
    // Serialize allocations per contractor: two concurrent allocations against
    // the same claim must not both read the same outstanding balance.
    const paymentRef = await tx.contractorPayment.findUnique({
      where: { id: paymentId },
      select: { contractorId: true },
    });
    if (!paymentRef) throw new PaymentError("Payment not found", 404);
    await lockContractor(tx, paymentRef.contractorId);

    const payment = await tx.contractorPayment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new PaymentError("Payment not found", 404);
    if (payment.walletId && !(await lockWalletAccess(tx, payment.walletId))) {
      throw new PaymentError("Payment not found", 404);
    }
    if (!(await input.authorize(tx, payment.contractorId, payment.contractId, payment.walletId))) {
      throw new PaymentError("Payment not found", 404);
    }
    if (payment.status !== "COMPLETED") {
      throw new PaymentError(`Cannot allocate a ${payment.status.toLowerCase()} payment`, 409);
    }
    if (!Number.isFinite(payment.amount) || payment.amount <= 0) {
      throw new PaymentError("Payment amount is invalid; allocation was blocked", 409);
    }

    const existingAllocations = await tx.paymentAllocation.aggregate({
      _sum: { amount: true },
      where: { paymentId },
    });
    const alreadyAllocated = existingAllocations._sum.amount ?? 0;
    const freeAmount = round2(payment.amount - alreadyAllocated);
    const requestedTotal = round2(allocations.reduce((s, a) => s + a.amount, 0));
    if (!Number.isFinite(alreadyAllocated) || alreadyAllocated < 0 ||
      !Number.isFinite(freeAmount) || freeAmount < 0 ||
      !Number.isFinite(requestedTotal) || requestedTotal <= 0) {
      throw new PaymentError("Payment allocation totals are invalid; reconcile before allocation", 409);
    }
    if (requestedTotal > freeAmount) {
      throw new PaymentError(
        `Allocations (${requestedTotal}) exceed the unallocated part of the payment (${freeAmount})`,
        400
      );
    }

    // Collapse duplicate claim entries so each claim's outstanding balance is
    // validated against the total requested for it and updated exactly once.
    const requestedByClaim = new Map<string, number>();
    for (const a of allocations) {
      requestedByClaim.set(a.claimId, round2((requestedByClaim.get(a.claimId) ?? 0) + a.amount));
    }

    // Batch-load every referenced claim once instead of one findUnique per
    // allocation inside the loop.
    const claimIds = [...requestedByClaim.keys()];
    const claimRows = claimIds.length
      ? await tx.contractorClaim.findMany({ where: { id: { in: claimIds } } })
      : [];
    const claimMap = new Map<string, (typeof claimRows)[number]>(
      claimRows.map((c) => [c.id, c])
    );
    const claimAllocationRows = claimIds.length
      ? await tx.paymentAllocation.groupBy({
          by: ["claimId"],
          where: { claimId: { in: claimIds } },
          _sum: { amount: true },
        })
      : [];
    const claimAllocationTotals = new Map(
      claimAllocationRows.map((row) => [row.claimId, round2(row._sum.amount ?? 0)])
    );

    const results: Array<{ id: string }> = [];
    for (const [claimId, requestedAmount] of requestedByClaim) {
      const claim = claimMap.get(claimId);
      if (!claim) throw new PaymentError(`Claim ${claimId} not found`, 404);
      if (claim.contractorId !== payment.contractorId) {
        throw new PaymentError(
          `Claim ${claim.claimNumber} belongs to a different contractor`,
          400
        );
      }
      if (payment.contractId && claim.contractId !== payment.contractId) {
        throw new PaymentError(
          `Claim ${claim.claimNumber} belongs to a different contract`,
          400
        );
      }
      if (!["POSTED", "PARTIALLY_PAID"].includes(claim.status)) {
        throw new PaymentError(
          `Claim ${claim.claimNumber} is not payable (status ${claim.status})`,
          409
        );
      }
      const activeAllocated = claimAllocationTotals.get(claimId) ?? 0;
      const netAmount = round2(claim.netAmount);
      const recoveryAmount = round2(claim.advanceRecoveryTotal);
      const paidAmount = round2(claim.paidAmount);
      if (!Number.isFinite(requestedAmount) || requestedAmount <= 0 ||
        !Number.isFinite(activeAllocated) || activeAllocated < 0 ||
        !Number.isFinite(netAmount) || netAmount <= 0 ||
        !Number.isFinite(recoveryAmount) || recoveryAmount < 0 || recoveryAmount > netAmount + 0.009 ||
        !Number.isFinite(paidAmount) || paidAmount < 0 ||
        Math.abs(activeAllocated - paidAmount) > 0.009) {
        throw new PaymentError("Claim payment and recovery totals are invalid or inconsistent; allocation was blocked", 409);
      }
      const outstanding = round2(netAmount - recoveryAmount - paidAmount);
      if (!Number.isFinite(outstanding) || outstanding < -0.009) {
        throw new PaymentError("Claim outstanding balance is invalid; allocation was blocked", 409);
      }
      if (requestedAmount > outstanding) {
        throw new PaymentError(
          `Allocation (${requestedAmount}) exceeds the outstanding balance of ${claim.claimNumber} (${outstanding})`,
          400
        );
      }

      await tx.paymentAllocation.create({
        data: { paymentId, claimId, amount: requestedAmount },
      });

      const newPaid = round2(claim.paidAmount + requestedAmount);
      const cashPayable = round2(claim.netAmount - claim.advanceRecoveryTotal);
      const fullyPaid = newPaid >= cashPayable;
      const updatedClaim = await tx.contractorClaim.update({
        where: { id: claimId },
        data: {
          paidAmount: newPaid,
          status: fullyPaid ? "PAID" : "PARTIALLY_PAID",
        },
      });
      results.push(updatedClaim);

      await tx.auditLog.create({
        data: {
          action: "UPDATE",
          entity: "ContractorClaim",
          entityId: claimId,
          details: `Allocated ${requestedAmount} from payment ${payment.paymentNumber} to ${claim.claimNumber} (paid ${newPaid}/${cashPayable})`,
          userId,
        },
      });
    }

    return results;
  });
}

/** Undo an allocation (draft-level correction before reversal). */
export async function removeAllocation(input: {
  paymentId: string;
  allocationId: string;
  userId: string;
  /** Re-authorize contractor, contract, and wallet visibility under the financial lock. */
  authorize: (tx: Prisma.TransactionClient, contractorId: string, contractId: string | null, walletId: string | null) => Promise<boolean>;
}) {
  const { paymentId, allocationId, userId } = input;
  return db.$transaction(async (tx) => {
    // Find the owning contractor first, then lock and re-read so a concurrent
    // reversal cannot invalidate the allocation under us.
    const ref = await tx.paymentAllocation.findFirst({
      where: { id: allocationId, paymentId },
      select: { payment: { select: { contractorId: true } } },
    });
    if (!ref) throw new PaymentError("Allocation not found", 404);
    await lockContractor(tx, ref.payment.contractorId);

    const allocation = await tx.paymentAllocation.findFirst({
      where: { id: allocationId, paymentId },
      include: { claim: true, payment: true },
    });
    if (!allocation) throw new PaymentError("Allocation not found", 404);
    if (allocation.payment.walletId && !(await lockWalletAccess(tx, allocation.payment.walletId))) {
      throw new PaymentError("Allocation not found", 404);
    }
    if (!(await input.authorize(tx, allocation.payment.contractorId, allocation.payment.contractId, allocation.payment.walletId))) {
      throw new PaymentError("Allocation not found", 404);
    }
    if (allocation.payment.status !== "COMPLETED") {
      throw new PaymentError("Cannot modify allocations of a reversed payment", 409);
    }

    const claim = allocation.claim;
    if (
      !Number.isFinite(allocation.amount) ||
      allocation.amount <= 0 ||
      !Number.isFinite(claim.paidAmount) ||
      claim.paidAmount < 0 ||
      claim.contractorId !== allocation.payment.contractorId ||
      (allocation.payment.contractId !== null && claim.contractId !== allocation.payment.contractId) ||
      claim.status === "VOID" ||
      claim.status === "REJECTED" ||
      round2(claim.paidAmount) < round2(allocation.amount)
    ) {
      throw new PaymentError("Payment allocation no longer matches its claim balance; removal was blocked", 409);
    }
    const activeAllocations = await tx.paymentAllocation.aggregate({
      where: { claimId: claim.id },
      _sum: { amount: true },
    });
    const activeAllocated = round2(activeAllocations._sum.amount ?? 0);
    if (!Number.isFinite(activeAllocated) || activeAllocated < 0 ||
      Math.abs(activeAllocated - round2(claim.paidAmount)) > 0.009) {
      throw new PaymentError("Claim paid counter does not match its active payment allocations; removal was blocked", 409);
    }
    const newPaid = round2(claim.paidAmount - allocation.amount);
    await tx.contractorClaim.update({
      where: { id: claim.id },
      data: {
        paidAmount: newPaid,
        status: newPaid <= 0 ? "POSTED" : "PARTIALLY_PAID",
      },
    });
    await tx.paymentAllocation.delete({ where: { id: allocationId } });

    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "ContractorPayment",
        entityId: paymentId,
        details: `Removed allocation ${allocationId} (${allocation.amount}) from claim ${claim.claimNumber}`,
        userId,
      },
    });

    return { id: allocationId };
  });
}

/**
 * Reverse a payment (BOUNCED/REVERSED). Never deletes: allocations are
 * unwound, the wallet is credited back, a compensating PAYMENT_REVERSAL
 * ledger entry is written, and the linked expense is reversed.
 */
export async function reversePayment(input: {
  paymentId: string;
  reason: string;
  userId: string;
  authorize: (tx: Prisma.TransactionClient, contractorId: string, contractId: string | null, walletId: string | null) => Promise<boolean>;
}) {
  const { paymentId, reason, userId, authorize } = input;

  return db.$transaction(async (tx) => {
    const paymentRef = await tx.contractorPayment.findUnique({ where: { id: paymentId }, select: { contractorId: true } });
    if (!paymentRef) throw new PaymentError("Payment not found", 404);
    await lockContractor(tx, paymentRef.contractorId);
    const payment = await tx.contractorPayment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new PaymentError("Payment not found", 404);
    if (payment.status !== "COMPLETED") throw new PaymentError(`A ${payment.status.toLowerCase()} payment cannot be reversed`, 409);
    if (!Number.isFinite(payment.amount) || payment.amount <= 0) {
      throw new PaymentError("Payment amount is invalid; reversal was blocked", 409);
    }
    if (payment.walletId && !(await lockWalletAccess(tx, payment.walletId))) {
      throw new PaymentError("The original company wallet is missing; reversal was blocked", 409);
    }
    if (!(await authorize(tx, payment.contractorId, payment.contractId, payment.walletId))) {
      throw new PaymentError("Payment not found", 404);
    }

    // Lock and verify the original expense before inspecting accounting and wallet
    // links. New foreign-key references cannot be attached after these checks.
    if (!payment.expenseId) throw new PaymentError("The original payment expense is missing; reversal was blocked", 409);
    const expenseRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Expense" WHERE "id" = ${payment.expenseId} FOR UPDATE
    `;
    if (expenseRows.length !== 1) throw new PaymentError("The original payment expense is missing; reversal was blocked", 409);
    const expense = await tx.expense.findUnique({ where: { id: payment.expenseId } });
    const expectedExpenseMethod = payment.method === "CASH"
      ? "CASH"
      : payment.method === "BANK_TRANSFER"
        ? "BANK_TRANSFER"
        : "CHECK";
    const expectedWalletDeduction = payment.method === "CASH" && !!payment.walletId;
    if (!expense || expense.approvalStatus !== "APPROVED" ||
      round2(expense.amount) !== round2(payment.amount) ||
      expense.expenseDate.getTime() !== payment.paymentDate.getTime() ||
      expense.currency !== "AFN" ||
      expense.createdBy !== payment.createdBy ||
      expense.approvedById !== payment.createdBy ||
      !expense.approvedAt ||
      expense.paidBy !== `Contractor payment ${payment.paymentNumber}` ||
      !expense.paidTo.trim() ||
      expense.paidById !== null ||
      expense.paidToId !== null ||
      expense.paidToContractorId !== payment.contractorId ||
      expense.paidByContractorId !== null ||
      expense.payrollId !== null ||
      expense.assetId !== null ||
      expense.fuelTransactionId !== null ||
      expense.reimbursedAt !== null ||
      expense.reimbursedById !== null ||
      expense.reimbursementMethod !== null ||
      expense.reimbursementTransactionId !== null ||
      expense.walletId !== payment.walletId ||
      expense.paymentMethod !== expectedExpenseMethod ||
      expense.deductFromWallet !== expectedWalletDeduction) {
      throw new PaymentError("The original payment expense no longer matches the payment; reversal was blocked", 409);
    }
    if (await tx.fuelUsage.count({ where: { linkedExpenseId: payment.expenseId } }) > 0) {
      throw new PaymentError("The payment expense is linked to fuel usage; reverse that source link first", 409);
    }
    if (await tx.accountingEntry.count({ where: { expenseId: payment.expenseId } }) > 0) {
      throw new PaymentError("The payment expense has accounting entries; reverse them through the accounting workflow first", 409);
    }

    const ledgerEntries = await tx.contractorLedgerEntry.findMany({ where: { paymentId } });
    if (ledgerEntries.length !== 1 || ledgerEntries[0].type !== "PAYMENT" ||
      ledgerEntries[0].contractorId !== payment.contractorId || ledgerEntries[0].contractId !== payment.contractId ||
      !Number.isFinite(ledgerEntries[0].amount) || round2(ledgerEntries[0].amount) !== -round2(payment.amount) || ledgerEntries[0].claimId !== null ||
      ledgerEntries[0].advanceId !== null || ledgerEntries[0].retentionReleaseId !== null) {
      throw new PaymentError("Payment ledger does not match the original disbursement; reversal was blocked", 409);
    }

    const walletTransactions = await tx.walletTransaction.findMany({ where: { expenseId: payment.expenseId } });
    if (payment.walletId) {
      if (walletTransactions.length !== 1 || walletTransactions[0].type !== "EXPENSE" ||
        walletTransactions[0].walletId !== payment.walletId || round2(walletTransactions[0].amount) !== -round2(payment.amount)) {
        throw new PaymentError("The original company-wallet deduction does not match the payment; reversal was blocked", 409);
      }
    } else if (walletTransactions.length !== 0) {
      throw new PaymentError("Unexpected wallet transactions are linked to the payment expense; reversal was blocked", 409);
    }

    // Unwind allocations only after proving that every allocation still belongs
    // to this contractor and is represented in the claim's paidAmount counter.
    const allocations = await tx.paymentAllocation.findMany({ where: { paymentId } });
    if (allocations.some((allocation) => !Number.isFinite(allocation.amount) || allocation.amount <= 0)) {
      throw new PaymentError("Payment allocations contain invalid amounts; reversal was blocked", 409);
    }
    const allocationTotal = round2(allocations.reduce((sum, allocation) => sum + allocation.amount, 0));
    if (!Number.isFinite(allocationTotal) || allocationTotal < 0 || allocationTotal > round2(payment.amount)) {
      throw new PaymentError("Payment allocations exceed the payment amount; reversal was blocked", 409);
    }
    const ownedByClaim = new Map<string, number>();
    for (const allocation of allocations) {
      ownedByClaim.set(allocation.claimId, round2((ownedByClaim.get(allocation.claimId) ?? 0) + allocation.amount));
    }
    const claimIds = [...ownedByClaim.keys()];
    const claims = claimIds.length ? await tx.contractorClaim.findMany({ where: { id: { in: claimIds } } }) : [];
    if (claims.length !== claimIds.length) throw new PaymentError("A payment allocation references a missing claim; reversal was blocked", 409);
    const activeClaimAllocationRows = claimIds.length
      ? await tx.paymentAllocation.groupBy({
          by: ["claimId"],
          where: { claimId: { in: claimIds } },
          _sum: { amount: true },
        })
      : [];
    const activeClaimAllocationTotals = new Map(
      activeClaimAllocationRows.map((row) => [row.claimId, round2(row._sum.amount ?? 0)])
    );
    for (const claim of claims) {
      const allocated = ownedByClaim.get(claim.id) ?? 0;
      const activeAllocated = activeClaimAllocationTotals.get(claim.id) ?? 0;
      if (claim.contractorId !== payment.contractorId ||
        (payment.contractId !== null && claim.contractId !== payment.contractId) ||
        claim.status === "VOID" || claim.status === "REJECTED" ||
        !Number.isFinite(claim.paidAmount) || claim.paidAmount < 0 ||
        !Number.isFinite(activeAllocated) || activeAllocated < 0 ||
        round2(claim.paidAmount) < allocated ||
        Math.abs(activeAllocated - round2(claim.paidAmount)) > 0.009) {
        throw new PaymentError("A payment allocation no longer matches its contractor claim; reversal was blocked", 409);
      }
    }
    for (const claim of claims) {
      const allocated = ownedByClaim.get(claim.id) ?? 0;
      const newPaid = round2(Math.max(0, claim.paidAmount - allocated));
      await tx.contractorClaim.update({
        where: { id: claim.id },
        data: { paidAmount: newPaid, status: newPaid <= 0 ? "POSTED" : "PARTIALLY_PAID" },
      });
    }
    await tx.paymentAllocation.deleteMany({ where: { paymentId } });

    if (payment.walletId) {
      await companyWalletService.reverseExpenseDeduction(tx, payment.walletId, payment.amount, userId, payment.expenseId);
    }
    await tx.expense.update({
      where: { id: payment.expenseId },
      data: { approvalStatus: "REJECTED", approvalNote: `Reversed with payment ${payment.paymentNumber}: ${reason}` },
    });
    await writeLedgerEntry(tx, {
      contractorId: payment.contractorId, contractId: payment.contractId, paymentId,
      type: "PAYMENT_REVERSAL", amount: payment.amount,
      reference: `Reversal of ${payment.paymentNumber}: ${reason}`, occurredAt: new Date(), createdBy: userId,
    });
    const updated = await tx.contractorPayment.update({ where: { id: paymentId }, data: { status: "REVERSED" } });
    await tx.auditLog.create({ data: {
      action: "UPDATE", entity: "ContractorPayment", entityId: paymentId,
      details: `Reversed payment ${payment.paymentNumber} (${payment.amount}): ${reason}`, userId,
    } });
    return updated;
  });
}
