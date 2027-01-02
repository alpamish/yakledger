import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { walletService } from "@/services/wallet.service";
import { companyWalletService } from "@/services/company-wallet.service";
import {
  buildAccessScope,
  withScope,
  resolveApprovalStatusOnEdit,
  APPROVED,
  PENDING,
} from "@/lib/access-control";
import {
  classifyProtectedExpense,
  protectedExpenseEditMessage,
  protectedExpenseDeleteMessage,
} from "@/lib/expense-links";

class ExpenseReferenceScopeError extends Error {}
class ExpenseConflictError extends Error {}
class ExpenseLinkError extends Error {}
class ExpenseAccountingLinkError extends Error {}

// Schema for updating an expense (all fields optional)
const updateExpenseSchema = z.object({
  title: z.string().min(1, "Title is required").optional(),
  description: z.string().optional().nullable(),
  category: z
    .enum([
      "FUEL",
      "SALARY",
      "MAINTENANCE",
      "REPAIR",
      "TRANSPORTATION",
      "MACHINERY",
      "MACHINERY_TRANSPORTATION",
      "FOOD",
      "MATERIALS",
      "EQUIPMENT_RENTAL",
      "OFFICE_EXPENSE",
      "REWARD",
      "BONUS",
      "MEDICATION",
      "LOG",
      "RENT",
      "UTILITIES",
      "TRAVEL",
      "MISCELLANEOUS",
    ])
    .optional(),
  amount: z.number().positive("Amount must be positive").optional(),
  paymentMethod: z
    .enum([
      "CASH",
      "BANK_TRANSFER",
      "CHECK",
      "CREDIT_CARD",
      "DEBIT_CARD",
      "MOBILE_PAYMENT",
      "OTHER",
    ])
    .optional(),
  paidTo: z.string().min(1, "Paid to is required").optional(),
  paidBy: z.string().min(1, "Paid by is required").optional(),
  expenseDate: z.string().min(1, "Expense date is required").optional(),
  attachment: z.string().optional().nullable(),
  tags: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  currency: z.string().optional().default("AFN"),
  paidById: z.string().optional().nullable(),
  paidToId: z.string().optional().nullable(),
  paidToContractorId: z.string().optional().nullable(),
  paidByContractorId: z.string().optional().nullable(),
  walletId: z.string().optional().nullable(),
  deductFromWallet: z.boolean().optional(),
});

// GET /api/expenses/[id] - Fetch a single expense
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "expenses:view");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;

    const [scope, employeeScope, contractorScope] = await Promise.all([
      buildAccessScope(user, "expense"),
      buildAccessScope(user, "employee"),
      buildAccessScope(user, "contractor"),
    ]);

    const expense = await db.expense.findFirst({
      where: withScope({ id }, scope),
      include: {
        creator: {
          select: {
            id: true,
            email: true,
            name: true,
            role: true,
            avatar: true,
          },
        },
        paidByEmployee: {
          select: {
            id: true,
            fullName: true,
            jobTitle: true,
            department: true,
          },
        },
        paidToEmployee: {
          select: {
            id: true,
            fullName: true,
            jobTitle: true,
            department: true,
          },
        },
        paidToContractor: {
          select: {
            id: true,
            contractorName: true,
            fatherName: true,
            contractorType: true,
          },
        },
        paidByContractor: {
          select: {
            id: true,
            contractorName: true,
            contractorType: true,
          },
        },
      },
    });

    if (!expense) {
      return NextResponse.json(
        { success: false, error: "Expense not found" },
        { status: 404 }
      );
    }

    const [visibleEmployees, visibleContractors] = await Promise.all([
      db.employee.findMany({ where: employeeScope, select: { id: true } }),
      db.contractor.findMany({ where: contractorScope, select: { id: true } }),
    ]);
    const visibleEmployeeIds = new Set(visibleEmployees.map((employee) => employee.id));
    const visibleContractorIds = new Set(visibleContractors.map((contractor) => contractor.id));
    const safeExpense = {
      ...expense,
      paidByEmployee: expense.paidByEmployee && visibleEmployeeIds.has(expense.paidByEmployee.id)
        ? expense.paidByEmployee
        : null,
      paidToEmployee: expense.paidToEmployee && visibleEmployeeIds.has(expense.paidToEmployee.id)
        ? expense.paidToEmployee
        : null,
      paidByContractor: expense.paidByContractor && visibleContractorIds.has(expense.paidByContractor.id)
        ? expense.paidByContractor
        : null,
      paidToContractor: expense.paidToContractor && visibleContractorIds.has(expense.paidToContractor.id)
        ? expense.paidToContractor
        : null,
    };

    return NextResponse.json({ success: true, data: safeExpense });
  } catch (error) {
    console.error("GET /api/expenses/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch expense" },
      { status: 500 }
    );
  }
}

// PUT /api/expenses/[id] - Update an expense
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "expenses:edit");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;

    const scope = await buildAccessScope(user, "expense");

    // Check if expense exists AND the user has access to it
    const existingExpense = await db.expense.findFirst({
      where: withScope({ id }, scope),
    });

    if (!existingExpense) {
      return NextResponse.json(
        { success: false, error: "Expense not found" },
        { status: 404 }
      );
    }

    // Expenses generated by payroll, contractor payments/advances or fuel
    // purchases are owned by those records and must be corrected there.
    const protectedLink = await classifyProtectedExpense(existingExpense);
    if (protectedLink) {
      return NextResponse.json(
        {
          success: false,
          error: protectedExpenseEditMessage(protectedLink),
        },
        { status: 400 }
      );
    }

    const body = await request.json();
    const parsed = updateExpenseSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Company wallet and employee-wallet deductions are mutually exclusive.
    // Guard against the resulting state (existing values combined with incoming).
    const effectiveWalletId =
      data.walletId !== undefined ? data.walletId : existingExpense.walletId;
    const effectiveDeductFromWallet =
      data.deductFromWallet !== undefined ? data.deductFromWallet : existingExpense.deductFromWallet;
    if (effectiveWalletId && effectiveDeductFromWallet !== false) {
      return NextResponse.json(
        {
          success: false,
          error: "Select either a company wallet or an employee wallet deduction, not both.",
        },
        { status: 400 }
      );
    }

    // At least one of a company wallet or a paying employee must be selected.
    const effectivePaidById =
      data.paidById !== undefined ? data.paidById : existingExpense.paidById;
    if (!effectiveWalletId && !effectivePaidById) {
      return NextResponse.json(
        {
          success: false,
          error: "Select either a company wallet or a paying employee.",
        },
        { status: 400 }
      );
    }

    // Build update data object
    const updateData: Record<string, unknown> = {};
    if (data.title !== undefined) updateData.title = data.title;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.category !== undefined) updateData.category = data.category;
    if (data.amount !== undefined) updateData.amount = data.amount;
    if (data.paymentMethod !== undefined) updateData.paymentMethod = data.paymentMethod;
    if (data.paidTo !== undefined) updateData.paidTo = data.paidTo;
    if (data.paidBy !== undefined) updateData.paidBy = data.paidBy;
    if (data.expenseDate !== undefined) updateData.expenseDate = new Date(data.expenseDate);
    if (data.attachment !== undefined) updateData.attachment = data.attachment;
    if (data.tags !== undefined) updateData.tags = data.tags;
    if (data.notes !== undefined) updateData.notes = data.notes;
    if (data.currency !== undefined) updateData.currency = data.currency;
    if (data.paidById !== undefined) updateData.paidById = data.paidById;
    if (data.paidToId !== undefined) updateData.paidToId = data.paidToId;
    if (data.paidToContractorId !== undefined) updateData.paidToContractorId = data.paidToContractorId;
    if (data.paidByContractorId !== undefined) updateData.paidByContractorId = data.paidByContractorId;
    if (data.walletId !== undefined) updateData.walletId = data.walletId;
    if (data.deductFromWallet !== undefined) updateData.deductFromWallet = data.deductFromWallet;

    const newApprovalStatus = resolveApprovalStatusOnEdit(user, existingExpense.approvalStatus);
    updateData.approvalStatus = newApprovalStatus;
    if (newApprovalStatus === PENDING) {
      updateData.approvedById = null;
      updateData.approvedAt = null;
    } else if (newApprovalStatus === APPROVED) {
      updateData.approvedById = user.id;
      updateData.approvedAt = new Date();
    }

    const wasApproved = existingExpense.approvalStatus === APPROVED;
    const staysApproved = newApprovalStatus === APPROVED;

    const oldPaidById = existingExpense.paidById;
    const newPaidById = data.paidById !== undefined ? data.paidById : oldPaidById;
    const oldDeductFromWallet = existingExpense.deductFromWallet;
    const newDeductFromWallet = data.deductFromWallet !== undefined ? data.deductFromWallet : oldDeductFromWallet;
    const oldAmount = existingExpense.amount;
    const newAmount = data.amount !== undefined ? data.amount : oldAmount;
    const oldWalletId = existingExpense.walletId;
    const newWalletId = data.walletId !== undefined ? data.walletId : oldWalletId;

    const [employeeScope, contractorScope] = await Promise.all([
      buildAccessScope(user, "employee"),
      buildAccessScope(user, "contractor"),
    ]);
    const effectivePaidToId = data.paidToId !== undefined ? data.paidToId : existingExpense.paidToId;
    const effectivePaidByContractorId = data.paidByContractorId !== undefined
      ? data.paidByContractorId
      : existingExpense.paidByContractorId;
    const effectivePaidToContractorId = data.paidToContractorId !== undefined
      ? data.paidToContractorId
      : existingExpense.paidToContractorId;

    const expense = await db.$transaction(async (tx) => {
      const employeeIds = [...new Set([effectivePaidById, effectivePaidToId].filter((value): value is string => Boolean(value)))];
      if (employeeIds.length > 0) {
        const visibleEmployees = await tx.employee.findMany({
          where: withScope({ id: { in: employeeIds } }, employeeScope),
          select: { id: true },
        });
        if (visibleEmployees.length !== employeeIds.length) {
          throw new ExpenseReferenceScopeError("One or more employees are not accessible");
        }
      }
      const contractorIds = [...new Set([effectivePaidByContractorId, effectivePaidToContractorId].filter((value): value is string => Boolean(value)))];
      if (contractorIds.length > 0) {
        const visibleContractors = await tx.contractor.findMany({
          where: withScope({ id: { in: contractorIds } }, contractorScope),
          select: { id: true },
        });
        if (visibleContractors.length !== contractorIds.length) {
          throw new ExpenseReferenceScopeError("One or more contractors are not accessible");
        }
      }
      if (effectiveWalletId) {
        const wallet = await tx.wallet.findFirst({
          where: { id: effectiveWalletId, isActive: true },
          include: { users: { select: { userId: true } } },
        });
        const privilegedWalletUser = user.role === "ADMIN" || user.role === "MANAGER";
        if (!wallet || (!privilegedWalletUser && wallet.users.length > 0 &&
          !wallet.users.some((walletUser) => walletUser.userId === user.id))) {
          throw new ExpenseReferenceScopeError("Company wallet not found or not accessible");
        }
      }

      // Optimistic concurrency guard: wallet deltas below were computed from
      // the outer snapshot, so only apply the edit if the row is unchanged.
      const changed = await tx.expense.updateMany({
        where: {
          id,
          updatedAt: existingExpense.updatedAt,
          approvalStatus: existingExpense.approvalStatus,
        },
        data: { ...updateData, updatedAt: new Date() },
      });
      if (changed.count !== 1) {
        throw new ExpenseConflictError("Expense changed while being updated; retry");
      }
      const updated = await tx.expense.findUniqueOrThrow({
        where: { id },
        include: {
          creator: {
            select: {
              id: true,
              email: true,
              name: true,
              role: true,
              avatar: true,
            },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          action: "UPDATE",
          entity: "Expense",
          entityId: updated.id,
          details: `Updated expense: ${updated.title}`,
          userId: user.id,
        },
      });

      // Wallet adjustments only ever apply to approved expenses.
      if (wasApproved && !staysApproved) {
        // Re-submission: refund the company wallet; deduction re-applies on
        // re-approval.
        if (oldWalletId) {
          await companyWalletService.reverseExpenseDeduction(tx, oldWalletId, oldAmount, user.id, id);
        }
      } else if (wasApproved && staysApproved) {
        // Company wallet: refund old wallet if changed, then deduct new wallet.
        if (oldWalletId && oldWalletId !== newWalletId) {
          await companyWalletService.reverseExpenseDeduction(tx, oldWalletId, oldAmount, user.id, id);
        }
        if (newWalletId) {
          if (!oldWalletId || oldWalletId !== newWalletId) {
            await companyWalletService.deductForExpense(tx, newWalletId, newAmount, user.id, id);
          } else {
            const diff = newAmount - oldAmount;
            if (diff > 0) {
              await companyWalletService.deductForExpense(tx, newWalletId, diff, user.id, id);
            } else if (diff < 0) {
              await companyWalletService.reverseExpenseDeduction(tx, newWalletId, Math.abs(diff), user.id, id);
            }
          }
        }
      }

      // Reconcile employee wallets that may have changed (paidById changed, the
      // deduction flag changed, or the amount changed). Only relevant for
      // approved expenses.
      if (wasApproved || staysApproved) {
        const affected = new Set<string>();
        if (oldDeductFromWallet !== false && oldPaidById) affected.add(oldPaidById);
        if (newDeductFromWallet !== false && newPaidById) affected.add(newPaidById);
        for (const empId of affected) {
          try { await walletService.reconcileForExpense(empId, tx); }
          catch (e) { console.warn("Wallet reconcile on update failed:", e); }
        }
      }

      return updated;
    });

    return NextResponse.json({
      success: true,
      data: expense,
      message: "Expense updated successfully",
    });
  } catch (error) {
    if (error instanceof ExpenseReferenceScopeError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    }
    if (error instanceof ExpenseConflictError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 409 });
    }
    console.error("Update expense error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update expense" },
      { status: 500 }
    );
  }
}

// DELETE /api/expenses/[id] - Delete an expense
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "expenses:delete");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;

    const scope = await buildAccessScope(user, "expense");

    // Check if expense exists AND the user has access to it
    const existingExpense = await db.expense.findFirst({
      where: withScope({ id }, scope),
    });

    if (!existingExpense) {
      return NextResponse.json(
        { success: false, error: "Expense not found" },
        { status: 404 }
      );
    }

    // Expenses generated by payroll, contractor payments/advances or fuel
    // purchases are reconciled against their source record; removing them
    // directly would desync it.
    const protectedLink = await classifyProtectedExpense(existingExpense);
    if (protectedLink) {
      return NextResponse.json(
        {
          success: false,
          error: protectedExpenseDeleteMessage(protectedLink),
        },
        { status: 400 }
      );
    }

    // Re-read and lock inside the transaction so a concurrent edit cannot leave
    // the refund based on stale amount/status, and a duplicate delete cannot
    // refund the same deduction twice.
    const deletedExpense = await db.$transaction(async (tx) => {
      // FOR UPDATE conflicts with the KEY SHARE lock acquired by a new
      // AccountingEntry foreign-key reference. This closes the race where a
      // ledger row could be attached after the link check but before deletion.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Expense" WHERE "id" = ${id} FOR UPDATE
      `;
      if (locked.length !== 1) {
        throw new ExpenseConflictError("Expense changed or was removed during deletion");
      }
      const current = await tx.expense.findFirst({
        where: withScope({ id }, scope),
      });
      if (!current) {
        throw new ExpenseConflictError("Expense changed or was removed during deletion");
      }
      const currentLink = await classifyProtectedExpense(current, tx);
      if (currentLink) {
        throw new ExpenseLinkError(protectedExpenseDeleteMessage(currentLink));
      }

      // Accounting entries are immutable ledger history. Deleting an expense
      // would otherwise SetNull their expenseId and erase source traceability.
      const accountingEntryCount = await tx.accountingEntry.count({
        where: { expenseId: id },
      });
      if (accountingEntryCount > 0) {
        throw new ExpenseAccountingLinkError(
          "Expenses linked to accounting entries cannot be deleted; reverse or correct the accounting entry through its source workflow."
        );
      }

      if (current.approvalStatus === APPROVED && current.walletId) {
        await companyWalletService.reverseExpenseDeduction(
          tx,
          current.walletId,
          current.amount,
          user.id,
          id
        );
      }

      await tx.auditLog.create({
        data: {
          action: "DELETE",
          entity: "Expense",
          entityId: id,
          details: `Deleted expense: ${current.title} ($${current.amount})`,
          userId: user.id,
        },
      });

      await tx.expense.delete({
        where: { id },
      });
      return current;
    });

    // Reconcile the paying employee's wallet (deleting the expense removes it
    // from the derived balance).
    if (
      deletedExpense.approvalStatus === APPROVED &&
      deletedExpense.paidById &&
      deletedExpense.deductFromWallet !== false
    ) {
      try { await walletService.reconcileForExpense(deletedExpense.paidById); }
      catch (e) { console.warn("Wallet reconcile on delete failed:", e); }
    }

    return NextResponse.json({
      success: true,
      message: "Expense deleted successfully",
    });
  } catch (error) {
    if (error instanceof ExpenseLinkError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    if (error instanceof ExpenseConflictError || error instanceof ExpenseAccountingLinkError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 409 });
    }
    console.error("Delete expense error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete expense" },
      { status: 500 }
    );
  }
}
