import { db } from "@/lib/db";
import { buildAccessScope, withScope } from "@/lib/access-control";
import type { AuthUser } from "@/lib/permissions";
import { Prisma, PaymentMethod } from "@prisma/client";
import { companyWalletService } from "@/services/company-wallet.service";
import type { LedgerEntry } from "@/types/expense";
import {
  resolveApprovalStatusOnCreate,
  type ApprovalStatus,
} from "@/lib/access-control";
import { ALLOCATING_PAYROLL_STATUSES } from "@/lib/payroll-status";

type Actor = { id: string; role: string };

const APPROVED = "APPROVED" as const;

function createAuditLog(userId: string, entityId: string, action: string, details: string) {
  return db.auditLog.create({
    data: { action, entity: "CashTransaction", entityId, details, userId },
  });
}

async function getOrCreateAccount(
  employeeId: string,
  client: Prisma.TransactionClient | typeof db = db
) {
  let account = await client.employeeCashAccount.findUnique({
    where: { employeeId },
  });
  if (!account) {
    account = await client.employeeCashAccount.create({
      data: { employeeId },
    });
  }
  return account;
}

async function computeAndStoreBalance(
  employeeId: string,
  tx: Prisma.TransactionClient
) {
  // Serialize all balance recomputations and ledger mutations for this
  // employee. Without the row lock a concurrent recompute can read an older
  // snapshot and overwrite a newer committed balance with a stale value.
  const lockedEmployeeCount = await tx.$executeRaw`
    UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${employeeId}
  `;
  if (lockedEmployeeCount !== 1) throw new Error("Employee not found");

  const advancesAgg = await tx.cashTransaction.aggregate({
    _sum: { amount: true },
    where: { employeeId, type: "ADVANCE", approvalStatus: APPROVED },
  });

  const returnsAgg = await tx.cashTransaction.aggregate({
    _sum: { amount: true },
    where: { employeeId, type: "RETURN", approvalStatus: APPROVED },
  });

  // Loans behave like advances on the cash balance: the disbursed principal
  // increases what the employee owes, manual repayments decrease it. Payroll
  // deductions never post a repayment row — the reduced salary payment already
  // carries the effect.
  const loansAgg = await tx.cashTransaction.aggregate({
    _sum: { amount: true },
    where: { employeeId, type: "LOAN", approvalStatus: APPROVED },
  });
  const loanRepaymentsAgg = await tx.cashTransaction.aggregate({
    _sum: { amount: true },
    where: { employeeId, type: "LOAN_REPAYMENT", approvalStatus: APPROVED },
  });

  const salaryPaymentsAgg = await tx.cashTransaction.aggregate({
    _sum: { amount: true },
    where: { employeeId, type: "SALARY_PAYMENT", approvalStatus: APPROVED },
  });

  const adjustmentsAgg = await tx.cashTransaction.aggregate({
    _sum: { amount: true },
    where: { employeeId, type: "ADJUSTMENT", approvalStatus: APPROVED },
  });

  const deductionsAgg = await tx.cashTransaction.aggregate({
    _sum: { amount: true },
    where: { employeeId, type: "DEBIT", approvalStatus: APPROVED },
  });

  const transfersFromAgg = await tx.transfer.aggregate({
    _sum: { amount: true },
    where: { fromEmployeeId: employeeId, approvalStatus: APPROVED },
  });
  const transfersToAgg = await tx.transfer.aggregate({
    _sum: { amount: true },
    where: { toEmployeeId: employeeId, approvalStatus: APPROVED },
  });

  // Approved payroll earnings are stored in minor units. A payroll keeps
  // counting as earned while it is being paid (APPROVED → PARTIALLY_PAID →
  // PAID); only drafts / reverted / cancelled payrolls drop out.
  const payrollGrossAgg = await tx.payrollLine.aggregate({
    _sum: { grossPayMinor: true },
    where: {
      employeeId,
      payroll: { status: { in: [...ALLOCATING_PAYROLL_STATUSES] } },
    },
  });

  // Approved employee-paid company expenses reduce what the employee owes
  // (money they spent on the company's behalf). Honored only when the expense
  // was flagged to deduct from the wallet. Reimbursements pay that money back
  // to the employee, so they are added again — once an expense is reimbursed
  // the pair nets out to zero.
  const expensesPaidByAgg = await tx.expense.aggregate({
    _sum: { amount: true },
    where: {
      paidById: employeeId,
      approvalStatus: APPROVED,
      deductFromWallet: { not: false },
    },
  });
  const reimbursementsAgg = await tx.cashTransaction.aggregate({
    _sum: { amount: true },
    where: { employeeId, type: "REIMBURSEMENT", approvalStatus: APPROVED },
  });

  const totalAdvances = advancesAgg._sum.amount ?? 0;
  const totalReturns = returnsAgg._sum.amount ?? 0;
  const totalLoans = loansAgg._sum.amount ?? 0;
  const totalLoanRepayments = loanRepaymentsAgg._sum.amount ?? 0;
  const totalSalaryPayments = salaryPaymentsAgg._sum.amount ?? 0;
  const totalAdjustments = adjustmentsAgg._sum.amount ?? 0;
  const totalDeductions = deductionsAgg._sum.amount ?? 0;
  const totalTransfersOut = transfersFromAgg._sum.amount ?? 0;
  const totalTransfersIn = transfersToAgg._sum.amount ?? 0;
  const totalEarned = (payrollGrossAgg._sum.grossPayMinor ?? 0) / 100;
  const totalExpensesPaidBy = expensesPaidByAgg._sum.amount ?? 0;
  const totalReimbursements = reimbursementsAgg._sum.amount ?? 0;

  // Net received by employee (cash given to them) minus what they earned via
  // approved payroll and what they spent on approved company expenses, plus
  // reimbursements paid back to them.
  // Positive => employee owes the company.
  const balance =
    totalAdvances +
    totalLoans +
    totalSalaryPayments +
    totalAdjustments -
    totalReturns -
    totalLoanRepayments -
    totalDeductions -
    totalEarned +
    totalTransfersIn -
    totalTransfersOut -
    totalExpensesPaidBy +
    totalReimbursements;

  // Only update an existing account. Payroll approval/revert recomputes must
  // never create a wallet for an employee who has had no cash activity.
  const account = await tx.employeeCashAccount.findUnique({
    where: { employeeId },
  });
  if (!account) return balance;
  await tx.employeeCashAccount.update({
    where: { employeeId },
    data: { currentBalance: balance },
  });

  return balance;
}

async function recalculateBalance(
  employeeId: string,
  client: Prisma.TransactionClient | typeof db = db
) {
  if (typeof (client as { $transaction?: unknown }).$transaction === "function") {
    return (client as typeof db).$transaction((tx) =>
      computeAndStoreBalance(employeeId, tx)
    );
  }
  return computeAndStoreBalance(employeeId, client as Prisma.TransactionClient);
}

/**
 * Record an advance as paid (Plan-payroll.pdf §2 action 5): stores the payment
 * method and `paidAt`, posts the matching company financial transaction and —
 * when the advance is paid from a company wallet — debits that wallet.
 * Idempotent: an advance that is already paid is left alone.
 */
async function markAdvancePaid(
  txnId: string,
  userId: string,
  opts?: { paymentMethod?: PaymentMethod | null; walletId?: string | null },
  client: Prisma.TransactionClient | typeof db = db
) {
  const txn = await client.cashTransaction.findUnique({ where: { id: txnId } });
  if (!txn || txn.type !== "ADVANCE") return txn;
  if (txn.paidAt) return txn;

  const paymentMethod = opts?.paymentMethod ?? txn.paymentMethod ?? "CASH";
  const walletId =
    paymentMethod === "COMPANY_WALLET"
      ? opts?.walletId ?? txn.walletId ?? null
      : null;

  if (paymentMethod === "COMPANY_WALLET" && !walletId) {
    throw new Error("Paying an advance from a company wallet requires a wallet");
  }
  if (paymentMethod === "COMPANY_WALLET" && walletId) {
    const actor = await client.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    const allowed = actor
      ? await companyWalletService.hasEmployeeWalletAccess(
          client as Prisma.TransactionClient,
          walletId,
          userId,
          actor.role,
          txn.employeeId
        )
      : false;
    if (!allowed) throw new Error("Wallet not found or not accessible");
  }

  const updated = await client.cashTransaction.update({
    where: { id: txnId },
    data: { paidAt: new Date(), paymentMethod, walletId },
  });

  // Negative amount = the company paid money out.
  await client.accountingEntry.create({
    data: {
      type: "ADVANCE_PAYMENT",
      amountMinor: -Math.round(txn.amount * 100),
      description: `Cash advance paid via ${paymentMethod}`,
      cashTransactionId: txnId,
      walletId,
      postedById: userId,
    },
  });

  if (paymentMethod === "COMPANY_WALLET" && walletId) {
    await companyWalletService.deductForAdvance(
      client,
      walletId,
      txn.amount,
      userId,
      `Cash advance for employee ${txn.employeeId}`
    );
  }

  return updated;
}

export const walletService = {
  markAdvancePaid,

  async createAdvance(
    employeeId: string,
    amount: number,
    user: Actor,
    opts?: {
      note?: string;
      referenceNumber?: string;
      dueDate?: Date | null;
      paymentMethod?: PaymentMethod | null;
      walletId?: string | null;
    }
  ) {
    if (amount <= 0) throw new Error("Amount must be positive");
    if (opts?.paymentMethod === "COMPANY_WALLET" && !opts?.walletId) {
      throw new Error("Paying an advance from a company wallet requires a wallet");
    }

    const employeeScope = await buildAccessScope(user as AuthUser, "employee");
    const approvalStatus = resolveApprovalStatusOnCreate(user);
    return db.$transaction(async (tx) => {
      const employee = await tx.employee.findFirst({
        where: withScope({ id: employeeId }, employeeScope),
        select: { id: true },
      });
      if (!employee) throw new Error("Employee not found or outside your access scope");

      const lockedCount = await tx.$executeRaw`
        UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${employeeId}
      `;
      if (lockedCount !== 1) throw new Error("Employee not found or outside your access scope");

      if (opts?.paymentMethod === "COMPANY_WALLET" && opts.walletId) {
        const walletAllowed = await companyWalletService.hasEmployeeWalletAccess(
          tx,
          opts.walletId,
          user.id,
          user.role,
          employeeId
        );
        if (!walletAllowed) throw new Error("Wallet not found or not accessible");
      }

      await getOrCreateAccount(employeeId, tx);
      const created = await tx.cashTransaction.create({
        data: {
          employeeId,
          type: "ADVANCE",
          amount,
          note: opts?.note ?? null,
          referenceNumber: opts?.referenceNumber ?? null,
          dueDate: opts?.dueDate ?? null,
          paymentMethod: opts?.paymentMethod ?? null,
          walletId: opts?.walletId ?? null,
          createdBy: user.id,
          approvalStatus,
          approvedById: approvalStatus === APPROVED ? user.id : null,
          approvedAt: approvalStatus === APPROVED ? new Date() : null,
        },
      });
      if (approvalStatus === APPROVED) {
        await markAdvancePaid(
          created.id,
          user.id,
          { paymentMethod: opts?.paymentMethod, walletId: opts?.walletId },
          tx
        );
        await recalculateBalance(employeeId, tx);
      }
      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "CashTransaction",
          entityId: created.id,
          details: `Cash advance of ${amount} to employee ${employeeId}`,
          userId: user.id,
        },
      });
      return tx.cashTransaction.findUniqueOrThrow({ where: { id: created.id } });
    });
  },

    /**
   * Edit a cash advance. Editing a *paid* advance is an allowed exception
   * (Plan-payroll.pdf §2 action 3) for users holding `cashAdvance:edit`;
   * amount changes additionally trigger payroll recalculation / adjustment
   * (action 4) which the caller kicks off with the returned `amountChanged`.
   */
  async updateAdvance(
    txnId: string,
    user: Actor,
    updates: {
      amount?: number;
      note?: string | null;
      referenceNumber?: string | null;
      dueDate?: Date | null;
      paymentMethod?: PaymentMethod | null;
      walletId?: string | null;
    }
  ) {
    const scope = await buildAccessScope(user as AuthUser, "cashTransaction");
    const existing = await db.cashTransaction.findFirst({
      where: withScope({ id: txnId }, scope),
    });
    if (!existing) throw new Error("Transaction not found");
    if (existing.type !== "ADVANCE") {
      throw new Error("Only cash advances can be edited");
    }
    if (updates.amount !== undefined && updates.amount <= 0) {
      throw new Error("Amount must be positive");
    }

    const data: Prisma.CashTransactionUncheckedUpdateInput = {};
    const changes: Record<string, string> = {};
    const isPaid = existing.paidAt != null;

    if (updates.amount !== undefined && updates.amount !== existing.amount) {
      data.amount = updates.amount;
      changes.amount = `${existing.amount} -> ${updates.amount}`;
    }
    if (updates.note !== undefined && (updates.note ?? null) !== existing.note) {
      data.note = updates.note ?? null;
      changes.note = `${existing.note ?? ""} -> ${updates.note ?? ""}`;
    }
    if (
      updates.referenceNumber !== undefined &&
      (updates.referenceNumber ?? null) !== existing.referenceNumber
    ) {
      data.referenceNumber = updates.referenceNumber ?? null;
      changes.referenceNumber = `${existing.referenceNumber ?? ""} -> ${updates.referenceNumber ?? ""}`;
    }
    if (updates.dueDate !== undefined) {
      const next = updates.dueDate ?? null;
      const prev = existing.dueDate ?? null;
      if ((next?.getTime() ?? null) !== (prev?.getTime() ?? null)) {
        data.dueDate = next;
        changes.dueDate = `${prev?.toISOString() ?? "-"} -> ${next?.toISOString() ?? "-"}`;
      }
    }

    // Once an advance is paid, its disbursement method/wallet is part of the
    // posted cash history and cannot be switched through an edit.
    let nextPaymentMethod = existing.paymentMethod;
    let nextWalletId = existing.walletId;
    if (updates.paymentMethod !== undefined) {
      const requested = updates.paymentMethod ?? null;
      if (requested !== existing.paymentMethod) {
        if (isPaid) throw new Error("Payment method and wallet cannot be changed for a paid advance");
        nextPaymentMethod = requested;
        data.paymentMethod = requested;
        changes.paymentMethod = `${existing.paymentMethod ?? "-"} -> ${requested ?? "-"}`;
      }
    }
    if (updates.walletId !== undefined) {
      const requested = updates.walletId ?? null;
      if (requested !== existing.walletId) {
        if (isPaid) throw new Error("Payment method and wallet cannot be changed for a paid advance");
        nextWalletId = requested;
        data.walletId = requested;
        changes.walletId = `${existing.walletId ?? "-"} -> ${requested ?? "-"}`;
      }
    }
    if (!isPaid && nextPaymentMethod !== "COMPANY_WALLET" && nextWalletId !== null) {
      nextWalletId = null;
      if (existing.walletId !== null) {
        data.walletId = null;
        changes.walletId = `${existing.walletId ?? "-"} -> -`;
      }
    }
    if (nextPaymentMethod === "COMPANY_WALLET" && !nextWalletId) {
      throw new Error("Paying an advance from a company wallet requires a wallet");
    }

    const oldAmountMinor = Math.round(existing.amount * 100);
    const newAmountMinor =
      updates.amount !== undefined ? Math.round(updates.amount * 100) : oldAmountMinor;

    if (Object.keys(changes).length === 0) {
      return { transaction: existing, amountChanged: false, oldAmountMinor, newAmountMinor };
    }

    const updated = await db.$transaction(async (tx) => {
      // Lock first, then re-read the scoped cash row. A concurrent update may
      // commit while this transaction waits for the employee lock.
      const lockedEmployeeCount = await tx.$executeRaw`
        UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${existing.employeeId}
      `;
      if (lockedEmployeeCount !== 1) throw new Error("Transaction not found");

      const current = await tx.cashTransaction.findFirst({
        where: withScope({ id: txnId }, scope),
      });
      if (!current || current.type !== "ADVANCE" || current.employeeId !== existing.employeeId) {
        throw new Error("Transaction not found");
      }
      if (
        current.amount !== existing.amount ||
        current.note !== existing.note ||
        current.referenceNumber !== existing.referenceNumber ||
        (current.dueDate?.getTime() ?? null) !== (existing.dueDate?.getTime() ?? null) ||
        (current.editedAt?.getTime() ?? null) !== (existing.editedAt?.getTime() ?? null) ||
        (current.paidAt?.getTime() ?? null) !== (existing.paidAt?.getTime() ?? null) ||
        current.approvalStatus !== existing.approvalStatus ||
        current.paymentMethod !== existing.paymentMethod ||
        current.walletId !== existing.walletId
      ) {
        throw new Error("Cash advance changed while being edited; retry the update");
      }

      // Pending advances can switch their intended payment method/wallet, but
      // the wallet must still be active and accessible to this actor.
      if (
        !isPaid &&
        (data.paymentMethod !== undefined || data.walletId !== undefined) &&
        nextPaymentMethod === "COMPANY_WALLET" &&
        nextWalletId
      ) {
        const walletAllowed = await companyWalletService.hasEmployeeWalletAccess(
          tx,
          nextWalletId,
          user.id,
          user.role,
          current.employeeId
        );
        if (!walletAllowed) throw new Error("Wallet not found or not accessible");
      }

      const u = await tx.cashTransaction.update({
        where: { id: txnId },
        data: { ...data, editedById: user.id, editedAt: new Date() },
      });

      const deltaMinor =
        changes.amount !== undefined
          ? Math.round((data.amount as number) * 100) - Math.round(current.amount * 100)
          : 0;
      if (isPaid && deltaMinor !== 0) {
        // Keep the disbursement ledger and journal aligned with the corrected
        // amount. Accounting entries are append-only: post the delta as its own
        // ADVANCE_PAYMENT row instead of rewriting history.
        const deltaMajor = deltaMinor / 100;
        if (
          current.paymentMethod === "COMPANY_WALLET" &&
          current.walletId
        ) {
          await companyWalletService.adjustAdvanceDeduction(
            tx,
            current.walletId,
            deltaMajor,
            user.id,
            deltaMinor > 0
              ? "Cash advance amount increased"
              : "Cash advance amount reduced"
          );
        }
        await tx.accountingEntry.create({
          data: {
            type: "ADVANCE_PAYMENT",
            amountMinor: -deltaMinor,
            description: `Cash advance amount changed from ${current.amount} to ${data.amount} AFN`,
            cashTransactionId: txnId,
            walletId:
              current.paymentMethod === "COMPANY_WALLET" ? current.walletId : null,
            postedById: user.id,
          },
        });
      }

      if (current.approvalStatus === APPROVED) {
        await recalculateBalance(current.employeeId, tx);
      }
      await tx.auditLog.create({
        data: {
          action: "UPDATE",
          entity: "CashTransaction",
          entityId: txnId,
          details: `Edited cash advance: ${Object.entries(changes)
            .map(([k, v]) => `${k} (${v})`)
            .join(", ")}`,
          userId: user.id,
        },
      });
      return u;
    });

    return {
      transaction: updated,
      amountChanged: changes.amount !== undefined,
      oldAmountMinor,
      newAmountMinor,
    };
  },
  async createReturn(
    employeeId: string,
    amount: number,
    user: Actor,
    note?: string,
    referenceNumber?: string
  ) {
    if (amount <= 0) throw new Error("Amount must be positive");
    const employeeScope = await buildAccessScope(user as AuthUser, "employee");
    const approvalStatus = resolveApprovalStatusOnCreate(user);

    return db.$transaction(async (tx) => {
      const employee = await tx.employee.findFirst({
        where: withScope({ id: employeeId }, employeeScope),
        select: { id: true },
      });
      if (!employee) throw new Error("Employee not found or outside your access scope");
      const lockedCount = await tx.$executeRaw`
        UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${employeeId}
      `;
      if (lockedCount !== 1) throw new Error("Employee not found or outside your access scope");

      await getOrCreateAccount(employeeId, tx);
      const txn = await tx.cashTransaction.create({
        data: {
          employeeId,
          type: "RETURN",
          amount,
          note: note ?? null,
          referenceNumber: referenceNumber ?? null,
          createdBy: user.id,
          approvalStatus,
          approvedById: approvalStatus === APPROVED ? user.id : null,
          approvedAt: approvalStatus === APPROVED ? new Date() : null,
        },
      });
      if (approvalStatus === APPROVED) await recalculateBalance(employeeId, tx);
      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "CashTransaction",
          entityId: txn.id,
          details: `Cash return of ${amount} from employee ${employeeId}`,
          userId: user.id,
        },
      });
      return txn;
    });
  },

  async createAdjustment(
    employeeId: string,
    amount: number,
    user: Actor,
    note?: string,
  ) {
    if (amount <= 0) throw new Error("Amount must be positive");
    const employeeScope = await buildAccessScope(user as AuthUser, "employee");
    const approvalStatus = resolveApprovalStatusOnCreate(user);

    return db.$transaction(async (tx) => {
      const employee = await tx.employee.findFirst({
        where: withScope({ id: employeeId }, employeeScope),
        select: { id: true },
      });
      if (!employee) throw new Error("Employee not found or outside your access scope");
      const lockedCount = await tx.$executeRaw`
        UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${employeeId}
      `;
      if (lockedCount !== 1) throw new Error("Employee not found or outside your access scope");

      await getOrCreateAccount(employeeId, tx);
      const txn = await tx.cashTransaction.create({
        data: {
          employeeId,
          type: "ADJUSTMENT",
          amount,
          note: note ?? null,
          createdBy: user.id,
          approvalStatus,
          approvedById: approvalStatus === APPROVED ? user.id : null,
          approvedAt: approvalStatus === APPROVED ? new Date() : null,
        },
      });
      if (approvalStatus === APPROVED) await recalculateBalance(employeeId, tx);
      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "CashTransaction",
          entityId: txn.id,
          details: `Adjustment of ${amount} to employee ${employeeId} wallet`,
          userId: user.id,
        },
      });
      return txn;
    });
  },

  async createTransfer(
    fromEmployeeId: string,
    toEmployeeId: string,
    amount: number,
    user: Actor,
    note?: string,
  ) {
    if (fromEmployeeId === toEmployeeId) {
      throw new Error("Cannot transfer to the same employee");
    }
    if (amount <= 0) {
      throw new Error("Amount must be positive");
    }

    const employeeScope = await buildAccessScope(user as AuthUser, "employee");
    return db.$transaction(async (tx) => {
      const [fromEmployee, toEmployee] = await Promise.all([
        tx.employee.findFirst({
          where: withScope({ id: fromEmployeeId }, employeeScope),
          select: { id: true },
        }),
        tx.employee.findFirst({
          where: withScope({ id: toEmployeeId }, employeeScope),
          select: { id: true },
        }),
      ]);
      if (!fromEmployee || !toEmployee) {
        throw new Error("One or both employees were not found or are outside your access scope");
      }

      await getOrCreateAccount(fromEmployeeId, tx);
      await getOrCreateAccount(toEmployeeId, tx);
      const referenceNumber = `TRF-${Date.now()}`;
      const approvalStatus = resolveApprovalStatusOnCreate(user);
      const transfer = await tx.transfer.create({
        data: {
          fromEmployeeId,
          toEmployeeId,
          amount,
          note: note ?? null,
          referenceNumber,
          createdBy: user.id,
          approvalStatus,
          approvedById: approvalStatus === APPROVED ? user.id : null,
          approvedAt: approvalStatus === APPROVED ? new Date() : null,
        },
      });

      if (approvalStatus === APPROVED) {
        await recalculateBalance(fromEmployeeId, tx);
        await recalculateBalance(toEmployeeId, tx);
      }

      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "CashTransaction",
          entityId: transfer.id,
          details: `Transfer of ${amount} from ${fromEmployeeId} to ${toEmployeeId}`,
          userId: user.id,
        },
      });
      return transfer;
    });
  },

  async createSalaryPayment(
    employeeId: string,
    amountMinor: number,
    userId: string,
    opts?: { note?: string; referenceNumber?: string; method?: string; payrollId?: string }
  ) {
    if (amountMinor <= 0) return null;
    const account = await getOrCreateAccount(employeeId);
    const amount = amountMinor / 100;

    const txn = await db.cashTransaction.create({
      data: {
        employeeId,
        type: "SALARY_PAYMENT",
        amount,
        note: opts?.note ?? (opts?.payrollId ? `Salary payment ${opts.payrollId}` : "Salary payment"),
        referenceNumber: opts?.referenceNumber ?? null,
        createdBy: userId,
        approvalStatus: APPROVED,
        approvedById: userId,
        approvedAt: new Date(),
      },
    });

    await recalculateBalance(employeeId);
    void account;
    return txn;
  },

  async deductFromWallet(employeeId: string, amount: number, userId: string) {
    if (amount <= 0) return;
    await getOrCreateAccount(employeeId);
    await db.cashTransaction.create({
      data: {
        employeeId,
        type: "DEBIT",
        amount,
        note: "Wallet deduction",
        createdBy: userId,
        approvalStatus: APPROVED,
        approvedById: userId,
        approvedAt: new Date(),
      },
    });
    await recalculateBalance(employeeId);
  },

  async addBackToWallet(employeeId: string, amount: number, userId: string) {
    if (amount <= 0) return;
    // Add-back reverses a deduction: record a negative DEBIT so the ledger
    // and derived balance both increase by `amount`.
    await getOrCreateAccount(employeeId);
    await db.cashTransaction.create({
      data: {
        employeeId,
        type: "DEBIT",
        amount: -amount,
        note: "Wallet add-back",
        createdBy: userId,
        approvalStatus: APPROVED,
        approvedById: userId,
        approvedAt: new Date(),
      },
    });
    await recalculateBalance(employeeId);
  },

  async getAccount(employeeId: string) {
    return db.employeeCashAccount.findUnique({
      where: { employeeId },
      include: { employee: { select: { id: true, fullName: true, jobTitle: true, department: true } } },
    });
  },

  async recomputeBalance(employeeId: string, client?: Prisma.TransactionClient) {
    return recalculateBalance(employeeId, client ?? db);
  },

  /**
   * Ensure an employee cash account exists and refresh its derived balance.
   * Used when an approved employee-paid expense is created so the wallet
   * reflects the expense even before any cash-advance activity.
   */
  async reconcileForExpense(employeeId: string, client?: Prisma.TransactionClient) {
    if (client) {
      await getOrCreateAccount(employeeId, client);
      return recalculateBalance(employeeId, client);
    }
    return db.$transaction(async (tx) => {
      await getOrCreateAccount(employeeId, tx);
      return recalculateBalance(employeeId, tx);
    });
  },

  async getLedger(employeeId: string): Promise<LedgerEntry[]> {
    const [transactions, expenses, transfersFrom, transfersTo] = await Promise.all([
      db.cashTransaction.findMany({
        where: { employeeId, approvalStatus: APPROVED },
        orderBy: { createdAt: "asc" },
      }),
      db.expense.findMany({
        where: { paidById: employeeId, approvalStatus: APPROVED },
        orderBy: { createdAt: "asc" },
      }),
      db.transfer.findMany({
        where: { fromEmployeeId: employeeId, approvalStatus: APPROVED },
        include: { toEmployee: { select: { fullName: true } } },
        orderBy: { createdAt: "asc" },
      }),
      db.transfer.findMany({
        where: { toEmployeeId: employeeId, approvalStatus: APPROVED },
        include: { fromEmployee: { select: { fullName: true } } },
        orderBy: { createdAt: "asc" },
      }),
    ]);

    const entries: { date: Date; type: LedgerEntry["type"]; description: string; amount: number }[] = [];

    for (const txn of transactions) {
      // Sign convention must match `recalculateBalance`: amounts that increase
      // what the employee owes (ADVANCE, LOAN, SALARY_PAYMENT, ADJUSTMENT) are
      // shown positive; amounts that reduce it (RETURN, LOAN_REPAYMENT, DEBIT)
      // are shown negative. A reimbursement is cash paid back to the employee,
      // so like a payment it increases their balance and cancels out the
      // EXPENSE entry.
      const increasesDebt =
        txn.type === "ADVANCE" ||
        txn.type === "LOAN" ||
        txn.type === "SALARY_PAYMENT" ||
        txn.type === "ADJUSTMENT" ||
        txn.type === "REIMBURSEMENT";
      entries.push({
        date: txn.createdAt,
        type: txn.type,
        description:
          txn.note ??
          (txn.type === "ADVANCE"
            ? "Cash Advance"
            : txn.type === "RETURN"
              ? "Cash Return"
              : txn.type === "SALARY_PAYMENT"
                ? "Salary Payment"
                : txn.type === "REIMBURSEMENT"
                  ? "Expense Reimbursement"
                  : txn.type === "LOAN"
                    ? "Loan"
                    : txn.type === "LOAN_REPAYMENT"
                      ? "Loan Repayment"
                      : "Adjustment"),
        amount: increasesDebt ? txn.amount : -txn.amount,
      });
    }

    for (const exp of expenses) {
      entries.push({
        date: exp.expenseDate,
        type: "EXPENSE",
        description: `${exp.title} (${exp.category})`,
        amount: -exp.amount,
      });
    }

    for (const trf of transfersFrom) {
      entries.push({
        date: trf.createdAt,
        type: "TRANSFER",
        description: `Transfer to ${trf.toEmployee?.fullName ?? "Unknown"}${trf.note ? ` - ${trf.note}` : ""}`,
        amount: -trf.amount,
      });
    }
    for (const trf of transfersTo) {
      entries.push({
        date: trf.createdAt,
        type: "TRANSFER",
        description: `Transfer from ${trf.fromEmployee?.fullName ?? "Unknown"}${trf.note ? ` - ${trf.note}` : ""}`,
        amount: trf.amount,
      });
    }

    entries.sort((a, b) => a.date.getTime() - b.date.getTime());

    let running = 0;
    return entries.map((e, i) => {
      running += e.amount;
      return {
        id: `entry-${i}`,
        date: e.date.toISOString(),
        type: e.type,
        description: e.description,
        amount: e.amount,
        runningBalance: running,
      };
    });
  },

  async getFilteredLedger(
    employeeId: string,
    options?: {
      dateFrom?: string;
      dateTo?: string;
      page?: number;
      pageSize?: number;
      type?: string;
      search?: string;
    }
  ): Promise<{ ledger: LedgerEntry[]; total: number; page: number; pageSize: number }> {
    const requestedPage = Number.isFinite(options?.page) ? Math.trunc(options!.page!) : 1;
    const requestedPageSize = Number.isFinite(options?.pageSize) ? Math.trunc(options!.pageSize!) : 15;
    const page = Math.max(1, requestedPage);
    const pageSize = Math.min(100, Math.max(1, requestedPageSize));
    const skip = (page - 1) * pageSize;

    const conditions: Prisma.Sql[] = [];
    if (options?.dateFrom) {
      const from = new Date(options.dateFrom);
      if (Number.isNaN(from.getTime())) throw new Error("Invalid ledger start date");
      from.setHours(0, 0, 0, 0);
      conditions.push(Prisma.sql`eventDate >= ${from}`);
    }
    if (options?.dateTo) {
      const to = new Date(options.dateTo);
      if (Number.isNaN(to.getTime())) throw new Error("Invalid ledger end date");
      to.setHours(23, 59, 59, 999);
      conditions.push(Prisma.sql`eventDate <= ${to}`);
    }
    if (options?.type && options.type !== "ALL") {
      conditions.push(Prisma.sql`entryType = ${options.type}`);
    }
    const search = options?.search?.trim();
    if (search) {
      conditions.push(Prisma.sql`LOWER(description) LIKE ${`%${search.toLowerCase()}%`}`);
    }
    const where = conditions.length
      ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}`
      : Prisma.empty;

    // Merge the four event sources in SQL before pagination. The window sum is
    // calculated over the complete approved ledger before date/type/search
    // filters are applied, preserving the historical running-balance meaning.
    // Stable source/id tie-breakers make equal-timestamp pages deterministic.
    const ledgerCte = Prisma.sql`
      WITH ledger AS (
        SELECT
          'cash:' || ct.id AS id,
          ct."createdAt" AS eventDate,
          CAST(ct.type AS TEXT) AS entryType,
          COALESCE(ct.note, CASE ct.type
            WHEN 'ADVANCE' THEN 'Cash Advance'
            WHEN 'RETURN' THEN 'Cash Return'
            WHEN 'SALARY_PAYMENT' THEN 'Salary Payment'
            WHEN 'REIMBURSEMENT' THEN 'Expense Reimbursement'
            WHEN 'LOAN' THEN 'Loan'
            WHEN 'LOAN_REPAYMENT' THEN 'Loan Repayment'
            ELSE 'Adjustment'
          END) AS description,
          CASE
            WHEN ct.type IN ('ADVANCE', 'LOAN', 'SALARY_PAYMENT', 'ADJUSTMENT', 'REIMBURSEMENT')
            THEN ct.amount ELSE -ct.amount
          END AS amount,
          0 AS sourceOrder,
          ct.id AS sortId
        FROM "CashTransaction" ct
        WHERE ct."employeeId" = ${employeeId} AND ct."approvalStatus" = ${APPROVED}

        UNION ALL

        SELECT
          'expense:' || e.id AS id,
          e."expenseDate" AS eventDate,
          'EXPENSE' AS entryType,
          e.title || ' (' || e.category || ')' AS description,
          -e.amount AS amount,
          1 AS sourceOrder,
          e.id AS sortId
        FROM "Expense" e
        WHERE e."paidById" = ${employeeId} AND e."approvalStatus" = ${APPROVED}

        UNION ALL

        SELECT
          'transfer-out:' || t.id AS id,
          t."createdAt" AS eventDate,
          'TRANSFER' AS entryType,
          'Transfer to ' || COALESCE(toEmployee."fullName", 'Unknown') ||
            CASE WHEN t.note IS NOT NULL AND t.note <> '' THEN ' - ' || t.note ELSE '' END AS description,
          -t.amount AS amount,
          2 AS sourceOrder,
          t.id AS sortId
        FROM "Transfer" t
        LEFT JOIN "Employee" toEmployee ON toEmployee.id = t."toEmployeeId"
        WHERE t."fromEmployeeId" = ${employeeId} AND t."approvalStatus" = ${APPROVED}

        UNION ALL

        SELECT
          'transfer-in:' || t.id AS id,
          t."createdAt" AS eventDate,
          'TRANSFER' AS entryType,
          'Transfer from ' || COALESCE(fromEmployee."fullName", 'Unknown') ||
            CASE WHEN t.note IS NOT NULL AND t.note <> '' THEN ' - ' || t.note ELSE '' END AS description,
          t.amount AS amount,
          3 AS sourceOrder,
          t.id AS sortId
        FROM "Transfer" t
        LEFT JOIN "Employee" fromEmployee ON fromEmployee.id = t."fromEmployeeId"
        WHERE t."toEmployeeId" = ${employeeId} AND t."approvalStatus" = ${APPROVED}
      ),
      ledger_with_balance AS (
        SELECT
          id, eventDate, entryType, description, amount, sourceOrder, sortId,
          SUM(amount) OVER (
            ORDER BY eventDate ASC, sourceOrder ASC, sortId ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
          ) AS runningBalance
        FROM ledger
      )
    `;

    const [countRows, rows] = await Promise.all([
      db.$queryRaw(
        Prisma.sql`${ledgerCte} SELECT COUNT(*) AS total FROM ledger_with_balance ${where}`
      ) as Promise<Array<{ total: bigint | number }>>,
      db.$queryRaw(
        Prisma.sql`${ledgerCte}
          SELECT id, eventDate AS date, entryType AS type, description, amount, runningBalance AS "runningBalance"
          FROM ledger_with_balance
          ${where}
          ORDER BY eventDate ASC, sourceOrder ASC, sortId ASC
          LIMIT ${pageSize} OFFSET ${skip}`
      ) as Promise<Array<{
        id: string;
        date: Date | string;
        type: string;
        description: string;
        amount: number;
        runningBalance: number;
      }>>,
    ]);

    return {
      ledger: rows.map((entry) => ({
        id: entry.id,
        date: entry.date instanceof Date ? entry.date.toISOString() : new Date(entry.date).toISOString(),
        type: entry.type as LedgerEntry["type"],
        description: entry.description,
        amount: Number(entry.amount),
        runningBalance: Number(entry.runningBalance),
      })),
      total: Number(countRows[0]?.total ?? 0),
      page,
      pageSize,
    };
  },

  async getLedgerSummary(employeeId: string) {
    const [cashByType, expensesAgg, transfersFromAgg, transfersToAgg] = await Promise.all([
      db.cashTransaction.groupBy({
        by: ["type"],
        _sum: { amount: true },
        where: { employeeId, approvalStatus: APPROVED },
      }),
      db.expense.aggregate({
        _sum: { amount: true },
        where: { paidById: employeeId, approvalStatus: APPROVED },
      }),
      db.transfer.aggregate({
        _sum: { amount: true },
        where: { fromEmployeeId: employeeId, approvalStatus: APPROVED },
      }),
      db.transfer.aggregate({
        _sum: { amount: true },
        where: { toEmployeeId: employeeId, approvalStatus: APPROVED },
      }),
    ]);
    const totalFor = (type: string) =>
      cashByType.find((row) => row.type === type)?._sum.amount ?? 0;
    return {
      totalAdvances: totalFor("ADVANCE"),
      totalExpenseSpend: expensesAgg._sum.amount ?? 0,
      totalReturns: totalFor("RETURN"),
      transfersIn: transfersToAgg._sum.amount ?? 0,
      transfersOut: transfersFromAgg._sum.amount ?? 0,
    };
  },

  async getAccountWithLedger(employeeId: string) {
    const account = await this.getAccount(employeeId);
    const ledger = await this.getLedger(employeeId);
    return { account, ledger };
  },

  async getAllAccounts() {
    return db.employeeCashAccount.findMany({
      include: {
        employee: {
          select: { id: true, fullName: true, jobTitle: true, department: true, status: true },
        },
      },
      orderBy: { updatedAt: "desc" },
    });
  },

  async reverseLastDeduction(employeeId: string, amount: number, userId: string) {
    return this.addBackToWallet(employeeId, amount, userId);
  },

  /**
   * Transfer cash held by an employee (their wallet balance) into a company
   * wallet. Records an approved RETURN on the employee ledger and credits the
   * company wallet with a TRANSFER_IN, atomically.
   *
   * When `force` is true the balance check is skipped, allowing the company to
   * receive cash even when the employee's balance is zero or negative (the
   * company already owes them). The employee balance will go further negative.
   */
  async transferToCompanyWallet(
    employeeId: string,
    walletId: string,
    amount: number,
    user: Actor,
    note?: string,
    force?: boolean,
  ) {
    if (amount <= 0) throw new Error("Amount must be positive");
    const employeeScope = await buildAccessScope(user, "employee");

    const txn = await db.$transaction(async (tx) => {
      const employee = await tx.employee.findFirst({
        where: withScope({ id: employeeId }, employeeScope),
        select: { id: true },
      });
      if (!employee) throw new Error("Employee not found or outside your access scope");

      // Serialize balance-consuming transfers for this employee. The no-op
      // UPDATE acquires a write/row lock on both supported database providers;
      // only after the lock is held do we rebuild the balance from the ledger.
      // This prevents two concurrent requests from both spending the same
      // cached EmployeeCashAccount.currentBalance.
      const lockedEmployeeCount = await tx.$executeRaw`
        UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${employeeId}
      `;
      if (lockedEmployeeCount !== 1) {
        throw new Error("Employee not found or outside your access scope");
      }

      const account = await tx.employeeCashAccount.findUnique({
        where: { employeeId },
      });
      if (!account) {
        throw new Error("Employee does not have a wallet");
      }
      const currentBalance = await recalculateBalance(employeeId, tx);
      if (!force && currentBalance < amount) {
        throw new Error("Insufficient employee wallet balance");
      }

      const wallet = await tx.wallet.findUnique({ where: { id: walletId } });
      if (!wallet) throw new Error("Selected wallet not found");

      const returned = await tx.cashTransaction.create({
        data: {
          employeeId,
          type: "RETURN",
          amount,
          note: note ?? `Transferred to wallet ${wallet.name}`,
          walletId,
          createdBy: user.id,
          approvalStatus: APPROVED,
          approvedById: user.id,
          approvedAt: new Date(),
        },
      });

      await companyWalletService.creditFromEmployee(
        tx,
        walletId,
        amount,
        user.id,
        `Transfer in from employee (${note ?? "wallet return"})`
      );

      await recalculateBalance(employeeId, tx);
      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "CashTransaction",
          entityId: returned.id,
          details: `Cash of ${amount} transferred from employee ${employeeId} to wallet ${walletId}${force ? " (forced)" : ""}`,
          userId: user.id,
        },
      });

      return returned;
    });

    return txn;
  },
};
