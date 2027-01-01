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
import { companyWalletService } from "@/services/company-wallet.service";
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
    if (a.amount <= 0) throw new PaymentError("Allocation amounts must be positive");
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
    if (payment.status !== "COMPLETED") {
      throw new PaymentError(`Cannot allocate a ${payment.status.toLowerCase()} payment`, 409);
    }

    const existingAllocations = await tx.paymentAllocation.aggregate({
      _sum: { amount: true },
      where: { paymentId },
    });
    const alreadyAllocated = existingAllocations._sum.amount ?? 0;
    const freeAmount = round2(payment.amount - alreadyAllocated);
    const requestedTotal = round2(allocations.reduce((s, a) => s + a.amount, 0));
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
      if (!["POSTED", "PARTIALLY_PAID"].includes(claim.status)) {
        throw new PaymentError(
          `Claim ${claim.claimNumber} is not payable (status ${claim.status})`,
          409
        );
      }
      const outstanding = round2(claim.netAmount - claim.advanceRecoveryTotal - claim.paidAmount);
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
    if (allocation.payment.status !== "COMPLETED") {
      throw new PaymentError("Cannot modify allocations of a reversed payment", 409);
    }

    const claim = allocation.claim;
    const newPaid = round2(Math.max(0, claim.paidAmount - allocation.amount));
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
}) {
  const { paymentId, reason, userId } = input;

  return db.$transaction(async (tx) => {
    // Serialize reversals per contractor: two concurrent reverses must not
    // both pass the COMPLETED check and credit the wallet twice.
    const paymentRef = await tx.contractorPayment.findUnique({
      where: { id: paymentId },
      select: { contractorId: true },
    });
    if (!paymentRef) throw new PaymentError("Payment not found", 404);
    await lockContractor(tx, paymentRef.contractorId);

    const payment = await tx.contractorPayment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new PaymentError("Payment not found", 404);
    if (payment.status !== "COMPLETED") {
      throw new PaymentError(`A ${payment.status.toLowerCase()} payment cannot be reversed`, 409);
    }

    // 1. Unwind allocations. Aggregate per claim so a claim with multiple
    // allocations is debited once instead of every iteration overwriting the
    // stale batched paidAmount.
    const allocations = await tx.paymentAllocation.findMany({ where: { paymentId } });
    const ownedByClaim = new Map<string, number>();
    for (const alloc of allocations) {
      ownedByClaim.set(
        alloc.claimId,
        round2((ownedByClaim.get(alloc.claimId) ?? 0) + alloc.amount)
      );
    }
    const allocClaimIds = [...ownedByClaim.keys()];
    const allocClaims = allocClaimIds.length
      ? await tx.contractorClaim.findMany({ where: { id: { in: allocClaimIds } } })
      : [];
    for (const claim of allocClaims) {
      const allocated = ownedByClaim.get(claim.id) ?? 0;
      const newPaid = round2(Math.max(0, claim.paidAmount - allocated));
      await tx.contractorClaim.update({
        where: { id: claim.id },
        data: {
          paidAmount: newPaid,
          status: newPaid <= 0 ? "POSTED" : "PARTIALLY_PAID",
        },
      });
    }
    await tx.paymentAllocation.deleteMany({ where: { paymentId } });

    // 2. Credit the wallet back for cash payments.
    if (payment.walletId && payment.expenseId) {
      await companyWalletService.reverseExpenseDeduction(
        tx,
        payment.walletId,
        payment.amount,
        userId,
        payment.expenseId
      );
    }

    // 3. Reverse the linked cash-out Expense (never delete it) so approved
    // expense aggregates no longer count a reversed payment.
    if (payment.expenseId) {
      await tx.expense.updateMany({
        where: { id: payment.expenseId },
        data: {
          approvalStatus: "REJECTED",
          approvalNote: `Reversed with payment ${payment.paymentNumber}: ${reason}`,
        },
      });
    }

    // 3. Compensating ledger entry — never delete the original.
    await writeLedgerEntry(tx, {
      contractorId: payment.contractorId,
      contractId: payment.contractId,
      paymentId,
      type: "PAYMENT_REVERSAL",
      amount: payment.amount,
      reference: `Reversal of ${payment.paymentNumber}: ${reason}`,
      occurredAt: new Date(),
      createdBy: userId,
    });

    const updated = await tx.contractorPayment.update({
      where: { id: paymentId },
      data: { status: "REVERSED" },
    });

    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "ContractorPayment",
        entityId: paymentId,
        details: `Reversed payment ${payment.paymentNumber} (${payment.amount}): ${reason}`,
        userId,
      },
    });

    return updated;
  });
}
