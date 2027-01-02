import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import {
  resolveApprovalStatusOnCreate,
  APPROVED,
  withScope,
} from "@/lib/access-control";
import {
  LoanAccessError,
  LoanPermissionError,
  buildLoanScopeWhere,
  findScopedLoanEmployee,
} from "@/lib/loan-access";
import { walletService } from "@/services/wallet.service";
import { fromMinor } from "@/lib/money";
import { hasActivePermission, type AuthUser } from "@/lib/permissions";

type Actor = AuthUser;

/** Mirror of wallet.service's private helper: the balance recompute only
 * writes to an existing account, so make sure one is there first. */
async function ensureCashAccount(
  employeeId: string,
  client: Prisma.TransactionClient | typeof db = db
) {
  const existing = await client.employeeCashAccount.findUnique({
    where: { employeeId },
  });
  if (existing) return existing;
  return client.employeeCashAccount.create({ data: { employeeId } });
}

export type CreateLoanParams = {
  employeeId: string;
  principalMinor: number;
  issueDate: Date | string;
  dueDate?: Date | string | null;
  monthlyInstallmentMinor?: number | null;
  autoDeduct?: boolean;
  note?: string | null;
};

export type LoanDeductionProposal = {
  totalMinor: number;
  perLoan: { loanId: string; amountMinor: number }[];
};

/**
 * Loan lifecycle and repayment deduction (Plan-payroll.pdf §1 "Loans").
 *
 * A loan is created through the approval workflow like an advance: Admins get
 * it approved immediately, everyone else waits for an approver. Approval
 * disburses the principal as a `LOAN` cash transaction (the employee balance
 * counts it exactly like an ADVANCE) and flips the loan ACTIVE.
 *
 * Repayment happens two ways, both reducing `Loan.balanceMinor`:
 *  - manual: a `LOAN_REPAYMENT` cash transaction (may itself be pending);
 *  - payroll: `PayrollLoanAllocation` rows posted when the payroll is
 *    approved — no cash transaction, because the reduced salary payment
 *    already carries the money side.
 */
export const loanService = {
  async create(params: CreateLoanParams, user: Actor) {
    if (params.principalMinor <= 0) throw new Error("Loan amount must be positive");

    const issueDate =
      typeof params.issueDate === "string" ? new Date(params.issueDate) : params.issueDate;
    const dueDate =
      params.dueDate == null
        ? null
        : typeof params.dueDate === "string"
          ? new Date(params.dueDate)
          : params.dueDate;
    const approvalStatus = resolveApprovalStatusOnCreate(user);
    const approvedNow = approvalStatus === APPROVED;

    return db.$transaction(async (tx) => {
      if (!(await hasActivePermission(tx, user, "cashAdvance:create"))) {
        throw new LoanPermissionError();
      }

      // Check scope before taking a lock on the employee, then re-check after
      // locking so grant/revoke changes cannot race the financial write.
      const preflightEmployee = await findScopedLoanEmployee(user, params.employeeId, tx);
      if (!preflightEmployee) throw new LoanAccessError();

      // Serialize loan issuance with payroll, repayments, and loan approval.
      const lockedEmployeeCount = await tx.$executeRaw`
        UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${params.employeeId}
      `;
      if (lockedEmployeeCount !== 1) throw new LoanAccessError();

      // Re-resolve employee scope under the lock so an out-of-scope employee
      // cannot receive a loan and a concurrent grant/revoke cannot race the
      // write. This is defense-in-depth for every service caller.
      const employee = await findScopedLoanEmployee(user, params.employeeId, tx);
      if (!employee) throw new LoanAccessError();

      const created = await tx.loan.create({
        data: {
          employeeId: params.employeeId,
          principalMinor: params.principalMinor,
          balanceMinor: params.principalMinor,
          currency: "AFN",
          issueDate,
          dueDate,
          monthlyInstallmentMinor: params.monthlyInstallmentMinor ?? null,
          autoDeduct: params.autoDeduct !== false,
          status: approvedNow ? "ACTIVE" : "PENDING",
          note: params.note ?? null,
          createdById: user.id,
          approvalStatus,
          approvedById: approvedNow ? user.id : null,
          approvedAt: approvedNow ? new Date() : null,
        },
      });

      if (approvedNow) {
        await ensureCashAccount(params.employeeId, tx);
        await disburseLoan(tx, created.id, params.employeeId, params.principalMinor, params.note ?? null, user.id);
        await walletService.recomputeBalance(params.employeeId, tx);
      }

      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "Loan",
          entityId: created.id,
          details: approvedNow
            ? `Loan of ${fromMinor(params.principalMinor)} AFN issued to ${params.employeeId}`
            : `Loan of ${fromMinor(params.principalMinor)} AFN requested for ${params.employeeId}`,
          userId: user.id,
        },
      });

      return created;
    });
  },

  /**
   * Called from the generic approval pipeline (applyWalletEffect): the loan
   * was pending, now disburse the principal and activate it. Runs inside the
   * approval transaction, so a failure rolls the approval back.
   */
  async applyApproval(loanId: string, userId: string, tx: Prisma.TransactionClient) {
    // Read only the stable employee key first, then take the same employee lock
    // used by payroll and repayments before re-reading mutable loan state.
    const preflight = await tx.loan.findUnique({
      where: { id: loanId },
      select: { employeeId: true },
    });
    if (!preflight) throw new Error("Loan not found");

    const lockedEmployeeCount = await tx.$executeRaw`
      UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${preflight.employeeId}
    `;
    if (lockedEmployeeCount !== 1) throw new Error("Employee not found");

    const loan = await tx.loan.findUnique({ where: { id: loanId } });
    if (!loan) throw new Error("Loan not found");
    if (loan.employeeId !== preflight.employeeId) {
      throw new Error("Loan employee changed during approval; retry the action");
    }
    if (loan.status === "ACTIVE" && loan.approvalStatus === APPROVED) return;
    if (loan.status !== "PENDING" || !["PENDING", APPROVED].includes(loan.approvalStatus)) {
      throw new Error("Loan is no longer pending approval; retry the action");
    }

    await ensureCashAccount(loan.employeeId, tx);
    await disburseLoan(tx, loan.id, loan.employeeId, loan.principalMinor, loan.note, userId);
    await tx.loan.update({
      where: { id: loan.id },
      data: {
        status: "ACTIVE",
        approvalStatus: APPROVED,
        approvedById: userId,
        approvedAt: new Date(),
      },
    });
    await walletService.recomputeBalance(loan.employeeId, tx);
  },

  /**
   * Record a manual repayment (cash handed back by the employee). Rejected
   * when it exceeds the outstanding balance — HR decides how to settle the
   * remainder (cash, adjustment, next payroll) outside this row.
   */
  async recordRepayment(
    opts: { loanId: string; amountMinor: number; note?: string | null },
    user: Actor
  ) {
    const { loanId, amountMinor } = opts;
    if (amountMinor <= 0) throw new Error("Amount must be positive");

    const approvalStatus = resolveApprovalStatusOnCreate(user);
    return db.$transaction(async (tx) => {
      if (!(await hasActivePermission(tx, user, "cashAdvance:create"))) {
        throw new LoanPermissionError();
      }

      // Resolve the employee inside the transaction, then take the same row
      // lock used by payroll approval and cash-transaction approval.
      const initialLoan = await tx.loan.findFirst({
        where: withScope({ id: loanId }, await buildLoanScopeWhere(user, tx)),
        select: { employeeId: true },
      });
      if (!initialLoan) throw new LoanAccessError();

      const lockedEmployeeCount = await tx.$executeRaw`
        UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${initialLoan.employeeId}
      `;
      if (lockedEmployeeCount !== 1) throw new LoanAccessError();

      // Re-resolve employee scope under the lock before reading or mutating
      // the loan so direct service callers cannot bypass route scoping.
      const loan = await tx.loan.findFirst({
        where: withScope({ id: loanId }, await buildLoanScopeWhere(user, tx)),
      });
      if (!loan) throw new LoanAccessError();
      if (loan.employeeId !== initialLoan.employeeId) {
        throw new Error("Loan employee changed during repayment; retry the action");
      }
      if (loan.approvalStatus !== APPROVED || loan.status !== "ACTIVE") {
        throw new Error("Only an approved loan with an outstanding balance can be repaid");
      }
      if (amountMinor > loan.balanceMinor) {
        throw new Error(
          `Repayment (${fromMinor(amountMinor)} AFN) exceeds the outstanding loan balance of ` +
            `${fromMinor(loan.balanceMinor)} AFN; HR must handle the remainder separately`
        );
      }

      const txn = await tx.cashTransaction.create({
        data: {
          employeeId: loan.employeeId,
          type: "LOAN_REPAYMENT",
          amount: amountMinor / 100,
          note: opts.note ?? "Loan repayment",
          loanId: loan.id,
          createdBy: user.id,
          approvalStatus,
          approvedById: approvalStatus === APPROVED ? user.id : null,
          approvedAt: approvalStatus === APPROVED ? new Date() : null,
        },
      });

      if (approvalStatus === APPROVED) {
        await applyRepaymentToLoan(tx, loan, amountMinor);
        await walletService.recomputeBalance(loan.employeeId, tx);
      }

      await tx.auditLog.create({
        data: {
          action: "REPAYMENT",
          entity: "Loan",
          entityId: loan.id,
          details: `${approvalStatus === APPROVED ? "Recorded" : "Requested"} manual loan repayment of ${fromMinor(amountMinor)} AFN`,
          userId: user.id,
        },
      });

      return txn;
    });
  },

  /**
   * Propose the automatic deduction for one payroll: every active loan with
   * `autoDeduct` on, oldest first — its installment (or the full remaining
   * balance when no schedule exists), capped by the salary that is still
   * payable after the advance offset. Whatever does not fit stays on the loan
   * for HR to settle separately.
   *
   * Pass `effectivePayrollId` while that payroll still holds allocations
   * (before a restore): the amounts it already deducted are treated as
   * available again, so a proposal computed during a rebuild sees the same
   * balances the rebuild will free up.
   */
  async proposeDeduction(
    employeeId: string,
    capMinor: number,
    client: Prisma.TransactionClient | typeof db = db,
    opts?: { effectivePayrollId?: string }
  ): Promise<LoanDeductionProposal> {
    if (capMinor <= 0) return { totalMinor: 0, perLoan: [] };

    const loans = await client.loan.findMany({
      where: {
        employeeId,
        approvalStatus: APPROVED,
        OR: [
          { status: "ACTIVE" },
          ...(opts?.effectivePayrollId
            ? [{ allocations: { some: { payrollId: opts.effectivePayrollId } } }]
            : []),
        ],
      },
      orderBy: { issueDate: "asc" },
      select: {
        id: true,
        balanceMinor: true,
        monthlyInstallmentMinor: true,
        autoDeduct: true,
        status: true,
        allocations: {
          where: { payrollId: opts?.effectivePayrollId ?? "__none__" },
          select: { amountMinor: true },
        },
      },
    });

    // Balances as they will be once this payroll's own allocations are
    // restored: add back what this payroll already took from each loan. A
    // loan this payroll fully paid off (status PAID) counts too — the restore
    // will bring it back to ACTIVE.
    const available = loans.map((loan) => {
      const restored = loan.allocations.reduce((s, a) => s + a.amountMinor, 0);
      return {
        id: loan.id,
        balanceMinor: loan.balanceMinor + restored,
        monthlyInstallmentMinor: loan.monthlyInstallmentMinor,
        autoDeduct: loan.autoDeduct,
        status: loan.status,
        hadOwnAllocation: restored > 0,
      };
    });

    let remaining = capMinor;
    const perLoan: LoanDeductionProposal["perLoan"] = [];
    for (const loan of available) {
      if (remaining <= 0) break;
      if (!loan.autoDeduct) continue;
      if (loan.status !== "ACTIVE" && !loan.hadOwnAllocation) continue;
      const scheduled =
        loan.monthlyInstallmentMinor && loan.monthlyInstallmentMinor > 0
          ? Math.min(loan.monthlyInstallmentMinor, loan.balanceMinor)
          : loan.balanceMinor;
      const take = Math.min(scheduled, remaining);
      if (take <= 0) continue;
      perLoan.push({ loanId: loan.id, amountMinor: take });
      remaining -= take;
    }

    return { totalMinor: capMinor - remaining, perLoan };
  },

  /**
   * Deduct `targetMinor` from the employee's active loans into this payroll.
   * Idempotent (tops itself up like allocateAdvances) and never allocates
   * more than the outstanding balances — the caller validates the target
   * first so a violation throws before anything is written.
   *
   * Distribution mirrors `proposeDeduction`: each loan is filled up to its
   * installment schedule first (oldest loan first), then any remainder — an
   * HR override above the schedules — tops up remaining balances, also
   * oldest first. What HR reviewed on the draft is what gets allocated.
   */
  async allocate(
    tx: Prisma.TransactionClient,
    employeeId: string,
    payrollId: string,
    targetMinor: number
  ): Promise<number> {
    if (targetMinor <= 0) return 0;

    const existingAgg = await tx.payrollLoanAllocation.aggregate({
      _sum: { amountMinor: true },
      where: { payrollId },
    });
    const alreadyAllocated = existingAgg._sum.amountMinor ?? 0;
    if (alreadyAllocated >= targetMinor) return alreadyAllocated;

    const loans = await tx.loan.findMany({
      where: { employeeId, status: "ACTIVE", approvalStatus: APPROVED },
      orderBy: { issueDate: "asc" },
      select: { id: true, balanceMinor: true, monthlyInstallmentMinor: true },
    });
    const available = loans.reduce((s, l) => s + l.balanceMinor, 0);
    if (alreadyAllocated + available < targetMinor) {
      throw new Error(
        `Loan deduction (${fromMinor(targetMinor)} AFN) exceeds the outstanding loan balances ` +
          `(${fromMinor(alreadyAllocated + available)} AFN); HR must adjust the deduction`
      );
    }

    let toAllocate = targetMinor - alreadyAllocated;
    const takes: { loan: (typeof loans)[number]; amountMinor: number }[] = [];

    // Pass 1: honor the installment schedule, oldest loan first.
    for (const loan of loans) {
      if (toAllocate <= 0) break;
      const scheduled =
        loan.monthlyInstallmentMinor && loan.monthlyInstallmentMinor > 0
          ? Math.min(loan.monthlyInstallmentMinor, loan.balanceMinor)
          : loan.balanceMinor;
      const amount = Math.min(scheduled, toAllocate);
      if (amount <= 0) continue;
      takes.push({ loan, amountMinor: amount });
      toAllocate -= amount;
    }

    // Pass 2: HR asked for more than the schedules cover — fill the
    // remaining balances, oldest first.
    for (const loan of loans) {
      if (toAllocate <= 0) break;
      const already = takes.find((t) => t.loan.id === loan.id)?.amountMinor ?? 0;
      const amount = Math.min(loan.balanceMinor - already, toAllocate);
      if (amount <= 0) continue;
      takes.push({ loan, amountMinor: amount });
      toAllocate -= amount;
    }

    let totalAllocated = alreadyAllocated;
    for (const { loan, amountMinor } of takes) {
      const newBalance = loan.balanceMinor - amountMinor;
      await tx.payrollLoanAllocation.create({
        data: { payrollId, loanId: loan.id, amountMinor },
      });
      await tx.loan.update({
        where: { id: loan.id },
        data: {
          balanceMinor: newBalance,
          status: newBalance === 0 ? "PAID" : "ACTIVE",
        },
      });
      totalAllocated += amountMinor;
    }

    return totalAllocated;
  },

  /**
   * Give the balances allocated to a payroll back to the loans and drop the
   * rows — the mirror image of `allocate`, used by revert / recalculation /
   * deletion so a deduction only exists while its payroll does.
   */
  async restoreAllocations(tx: Prisma.TransactionClient, payrollId: string): Promise<number> {
    const rows = await tx.payrollLoanAllocation.findMany({ where: { payrollId } });
    if (rows.length === 0) return 0;

    let restored = 0;
    for (const row of rows) {
      const loan = await tx.loan.findUnique({ where: { id: row.loanId } });
      if (!loan) continue;
      const newBalance = loan.balanceMinor + row.amountMinor;
      await tx.loan.update({
        where: { id: loan.id },
        data: {
          balanceMinor: newBalance,
          status: newBalance > 0 ? "ACTIVE" : "PAID",
        },
      });
      restored += row.amountMinor;
    }
    await tx.payrollLoanAllocation.deleteMany({ where: { payrollId } });
    return restored;
  },

  /**
   * Total of all active loan balances for an employee — the ceiling an HR
   * loan deduction can never exceed.
   */
  async outstandingTotalMinor(
    employeeId: string,
    client: Prisma.TransactionClient | typeof db = db
  ): Promise<number> {
    const agg = await client.loan.aggregate({
      _sum: { balanceMinor: true },
      where: { employeeId, status: "ACTIVE", approvalStatus: APPROVED },
    });
    return agg._sum.balanceMinor ?? 0;
  },
};

/** Create the disbursing `LOAN` cash transaction inside an existing tx. */
async function disburseLoan(
  tx: Prisma.TransactionClient,
  loanId: string,
  employeeId: string,
  principalMinor: number,
  note: string | null,
  userId: string
) {
  await tx.cashTransaction.create({
    data: {
      employeeId,
      type: "LOAN",
      amount: principalMinor / 100,
      note: note ?? "Loan issued",
      createdBy: userId,
      approvalStatus: APPROVED,
      approvedById: userId,
      approvedAt: new Date(),
      paidAt: new Date(),
    },
  });
}

/** Reduce the loan balance for a repayment that just became effective. */
async function applyRepaymentToLoan(
  client: Prisma.TransactionClient | typeof db,
  loan: { id: string; balanceMinor: number },
  amountMinor: number
) {
  const newBalance = Math.max(0, loan.balanceMinor - amountMinor);
  await client.loan.update({
    where: { id: loan.id },
    data: {
      balanceMinor: newBalance,
      status: newBalance === 0 ? "PAID" : "ACTIVE",
    },
  });
}

/**
 * Keep a pending `LOAN_REPAYMENT` cash transaction in sync with its loan when
 * the transaction is approved through the generic approval pipeline.
 */
export async function applyRepaymentApproval(
  record: { loanId?: unknown; amount?: unknown; employeeId?: unknown },
  tx: Prisma.TransactionClient
) {
  const loanId = typeof record.loanId === "string" ? record.loanId : null;
  const amount = typeof record.amount === "number" ? record.amount : Number.NaN;
  if (!loanId) throw new Error("A loan repayment must reference a loan");
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("A loan repayment amount must be positive and finite");
  }

  const loan = await tx.loan.findUnique({ where: { id: loanId } });
  if (!loan || loan.status !== "ACTIVE" || loan.approvalStatus !== APPROVED) {
    throw new Error("The loan is no longer active; reject or reconcile this pending repayment");
  }
  if (typeof record.employeeId !== "string" || record.employeeId !== loan.employeeId) {
    throw new Error("Repayment employee does not match the loan");
  }

  // A pending repayment is a cash transaction for its full amount. Silently
  // applying only the remaining loan balance would credit the employee's cash
  // account for the full amount while reducing the loan by less, leaving an
  // unallocated overpayment. Fail the approval atomically so HR can correct
  // or reject the pending transaction instead.
  const amountMinor = Math.round(amount * 100);
  if (amountMinor > loan.balanceMinor) {
    throw new Error(
      `Repayment (${fromMinor(amountMinor)} AFN) exceeds the current outstanding loan balance of ${fromMinor(loan.balanceMinor)} AFN; reject or correct the pending repayment`
    );
  }
  await applyRepaymentToLoan(tx, loan, amountMinor);
}
