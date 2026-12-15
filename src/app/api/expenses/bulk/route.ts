import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { walletService } from "@/services/wallet.service";
import { companyWalletService } from "@/services/company-wallet.service";
import {
  resolveApprovalStatusOnCreate,
  APPROVED,
  buildAccessScope,
  withScope,
} from "@/lib/access-control";

// Per-record schema mirrors the single-create schema in /api/expenses/route.ts
const bulkExpenseRecordSchema = z.object({
  title: z.string().min(1, "Title is required").max(500, "Title too long"),
  description: z.string().max(10000, "Description too long").optional().nullable(),
  category: z.enum([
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
  ]),
  amount: z.number().positive("Amount must be positive").max(999_999_999, "Amount too large"),
  paymentMethod: z.enum([
    "CASH",
    "BANK_TRANSFER",
    "CHECK",
    "CREDIT_CARD",
    "DEBIT_CARD",
    "MOBILE_PAYMENT",
    "OTHER",
  ]),
  paidTo: z.string().min(1, "Paid to is required").max(200, "Paid to too long"),
  paidBy: z.string().min(1, "Paid by is required").max(200, "Paid by too long"),
  expenseDate: z.string().min(1, "Expense date is required"),
  attachment: z.string().max(500).optional().nullable(),
  tags: z.string().max(500).optional().nullable(),
  notes: z.string().max(2000, "Notes too long").optional().nullable(),
  currency: z.string().max(10).optional().default("AFN"),
  paidById: z.string().max(100).optional().nullable(),
  paidToId: z.string().max(100).optional().nullable(),
  paidToContractorId: z.string().max(100).optional().nullable(),
  paidByContractorId: z.string().max(100).optional().nullable(),
  walletId: z.string().max(100).optional().nullable(),
  deductFromWallet: z.boolean().optional().default(true),
}).refine(
  (data) => data.walletId || data.paidById,
  { message: "Select either a company wallet or a paying employee." }
);

const bulkCreateSchema = z.object({
  records: z.array(bulkExpenseRecordSchema).min(1, "At least one record is required").max(200, "Too many records"),
});

function parseExpenseDate(value: string): Date {
  if (!isNaN(Number(value))) {
    return new Date(Number(value));
  }
  return new Date(value);
}

// POST /api/expenses/bulk - Create multiple expenses at once
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "expenses:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = bulkCreateSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const { records } = parsed.data;

    // Company wallet and employee-wallet deductions are mutually exclusive.
    for (const record of records) {
      if (record.walletId && record.deductFromWallet !== false) {
        return NextResponse.json(
          {
            success: false,
            error: "Select either a company wallet or an employee wallet deduction, not both.",
          },
          { status: 400 }
        );
      }
    }

    // Referenced entities must be visible to the caller (admins unrestricted):
    // paying employees / paid-to employees against the employee access scope,
    // paid-to contractors against the contractor scope, and company wallets
    // against the wallet sharing list.
    const referencedEmployees = new Set<string>();
    const referencedContractors = new Set<string>();
    const referencedWallets = new Set<string>();
    for (const record of records) {
      if (record.paidById) referencedEmployees.add(record.paidById);
      if (record.paidToId) referencedEmployees.add(record.paidToId);
      if (record.paidToContractorId) referencedContractors.add(record.paidToContractorId);
      if (record.paidByContractorId) referencedContractors.add(record.paidByContractorId);
      if (record.walletId) referencedWallets.add(record.walletId);
    }
    if (referencedEmployees.size > 0 || referencedContractors.size > 0) {
      const [employeeScope, contractorScope] = await Promise.all([
        buildAccessScope(user, "employee"),
        buildAccessScope(user, "contractor"),
      ]);
      const inaccessible: string[] = [];
      if (referencedEmployees.size > 0 && Object.keys(employeeScope).length > 0) {
        const visible = await db.employee.findMany({
          where: withScope({ id: { in: [...referencedEmployees] } }, employeeScope),
          select: { id: true },
        });
        const visibleIds = new Set(visible.map((e) => e.id));
        for (const id of referencedEmployees) {
          if (!visibleIds.has(id)) inaccessible.push(id);
        }
      }
      if (referencedContractors.size > 0 && Object.keys(contractorScope).length > 0) {
        const visible = await db.contractor.findMany({
          where: withScope({ id: { in: [...referencedContractors] } }, contractorScope),
          select: { id: true },
        });
        const visibleIds = new Set(visible.map((c) => c.id));
        for (const id of referencedContractors) {
          if (!visibleIds.has(id)) inaccessible.push(id);
        }
      }
      if (inaccessible.length > 0) {
        return NextResponse.json(
          {
            success: false,
            error: `Referenced employee(s) or contractor(s) are outside your access scope: ${inaccessible.join(", ")}`,
          },
          { status: 400 }
        );
      }
    }
    if (referencedWallets.size > 0) {
      const activeWallets = await db.wallet.findMany({
        where: { id: { in: [...referencedWallets] }, isActive: true },
        select: { id: true },
      });
      if (activeWallets.length !== referencedWallets.size) {
        return NextResponse.json(
          { success: false, error: "One or more company wallets are not active or do not exist" },
          { status: 400 }
        );
      }
      const accessChecks = await Promise.all(
        [...referencedWallets].map((walletId) =>
          companyWalletService.hasUserAccess(walletId, user.id, user.role)
        )
      );
      const denied = [...referencedWallets].filter((_, i) => !accessChecks[i]);
      if (denied.length > 0) {
        return NextResponse.json(
          {
            success: false,
            error: `You do not have access to the selected company wallet(s): ${denied.join(", ")}`,
          },
          { status: 400 }
        );
      }
    }

    const includes = {
      creator: {
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          avatar: true,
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
    } as const;

    const approvalStatus = resolveApprovalStatusOnCreate(user);
    const approvedById = approvalStatus === APPROVED ? user.id : null;
    const approvedAt = approvalStatus === APPROVED ? new Date() : null;

    // Fail fast before writing anything: every referenced company wallet must
    // hold enough balance for its share of the batch (only approved expenses
    // deduct immediately). The in-transaction check remains authoritative.
    if (approvalStatus === APPROVED && referencedWallets.size > 0) {
      const walletTotals = new Map<string, number>();
      for (const record of records) {
        if (record.walletId) {
          walletTotals.set(record.walletId, (walletTotals.get(record.walletId) ?? 0) + record.amount);
        }
      }
      try {
        await companyWalletService.assertBatchBalance(
          [...walletTotals].map(([walletId, total]) => ({ walletId, total }))
        );
      } catch (error) {
        return NextResponse.json(
          { success: false, error: (error as Error).message },
          { status: 400 }
        );
      }
    }

    // Expense ids are needed for the per-expense wallet ledger rows, so the
    // creates stay per-row (but without includes); audit logs and wallet
    // ledger rows are batched. Each distinct wallet is validated and its
    // ledger aggregated ONCE for the whole batch instead of twice per row.
    const created = await db.$transaction(async (tx) => {
      const rows: Array<{ id: string; title: string; amount: number }> = [];
      const walletItems = new Map<
        string,
        { amount: number; expenseId: string; note: string }[]
      >();

      for (const record of records) {
        const expense = await tx.expense.create({
          data: {
            title: record.title,
            description: record.description ?? null,
            category: record.category,
            amount: record.amount,
            paymentMethod: record.paymentMethod,
            paidTo: record.paidTo,
            paidBy: record.paidBy,
            expenseDate: parseExpenseDate(record.expenseDate),
            attachment: record.attachment ?? null,
            tags: record.tags ?? null,
            notes: record.notes ?? null,
            currency: record.currency,
            paidById: record.paidById ?? null,
            paidToId: record.paidToId ?? null,
            paidToContractorId: record.paidToContractorId ?? null,
            paidByContractorId: record.paidByContractorId ?? null,
            walletId: record.walletId ?? null,
            deductFromWallet: record.deductFromWallet,
            createdBy: user.id,
            approvalStatus,
            approvedById,
            approvedAt,
          },
          select: { id: true, title: true, amount: true },
        });
        rows.push(expense);

        if (approvalStatus === APPROVED && record.walletId) {
          const items = walletItems.get(record.walletId) ?? [];
          items.push({
            amount: record.amount,
            expenseId: expense.id,
            note: `Expense: ${expense.title}`,
          });
          walletItems.set(record.walletId, items);
        }
      }

      if (rows.length > 0) {
        await tx.auditLog.createMany({
          data: rows.map((expense) => ({
            action: "CREATE",
            entity: "Expense",
            entityId: expense.id,
            details: `Created expense: ${expense.title} ($${expense.amount})`,
            userId: user.id,
          })),
        });
      }

      for (const [walletId, items] of walletItems) {
        await companyWalletService.deductForExpenses(tx, walletId, items, user.id);
      }

      // Assemble the response records with includes in one query.
      return tx.expense.findMany({
        where: { id: { in: rows.map((r) => r.id) } },
        include: includes,
        orderBy: { createdAt: "asc" },
      });
    });

    // Refresh paying employees' wallet balances to reflect the new expenses.
    // Distinct payers reconcile in parallel — each recomputation is read-only
    // and independent.
    if (approvalStatus === APPROVED) {
      const payers = new Set<string>();
      for (const record of records) {
        if (record.paidById && record.deductFromWallet !== false) {
          payers.add(record.paidById);
        }
      }
      await Promise.allSettled(
        [...payers].map((employeeId) =>
          (async () => {
            try {
              await walletService.reconcileForExpense(employeeId);
            } catch (walletErr) {
              console.warn("Wallet reconcile failed:", walletErr);
            }
          })()
        )
      );
    }

    return NextResponse.json(
      {
        success: true,
        data: { created: created.length, records: created },
        message: `${created.length} expense${created.length > 1 ? "s" : ""} created successfully`,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Bulk create expenses error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create expenses" },
      { status: 500 }
    );
  }
}
