import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { Prisma, Category, PaymentMethod } from "@prisma/client";
import { walletService } from "@/services/wallet.service";
import { companyWalletService } from "@/services/company-wallet.service";
import {
  buildListScope,
  buildAccessScope,
  withScope,
  resolveApprovalStatusOnCreate,
  APPROVED,
} from "@/lib/access-control";

// Schema for creating an expense
const createExpenseSchema = z.object({
  title: z.string().min(1, "Title is required").max(500, "Title too long"),
  description: z.string().max(10000, "Description too long").optional().nullable(),
  category: z.nativeEnum(Category),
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
  paymentMethod: z.nativeEnum(PaymentMethod)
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

// GET /api/expenses - Get all expenses with filtering, pagination, sorting
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "expenses:view");
    if ("status" in result) return result;
    const user = result.user;

    const { searchParams } = new URL(request.url);

    // Parse pagination params
    const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
    const pageSize = Math.min(
      100,
      Math.max(1, parseInt(searchParams.get("pageSize") || "50"))
    );

    // Parse filter params
    const search = searchParams.get("search") || undefined;
    const searchField = searchParams.get("searchField") || undefined;
    // Support both "category" (repeated) and "categories" (comma-separated) formats
    const categoryValues = searchParams.getAll("category");
    const categoriesParam = searchParams.get("categories");
    const categoryFilters = categoryValues.length > 0
      ? categoryValues
      : categoriesParam
        ? categoriesParam.split(",").filter(Boolean)
        : undefined;
    const categories = categoryFilters?.filter((value): value is Category => Object.values(Category).includes(value as Category));
    if (categoryFilters && categories?.length !== categoryFilters.length) return NextResponse.json({ success: false, error: "Invalid expense category filter" }, { status: 400 });
    const paymentMethodValues = searchParams.getAll("paymentMethod");
    const paymentMethodsParam = searchParams.get("paymentMethods");
    const paymentMethodFilters = paymentMethodValues.length > 0
      ? paymentMethodValues
      : paymentMethodsParam
        ? paymentMethodsParam.split(",").filter(Boolean)
        : undefined;
    const paymentMethods = paymentMethodFilters?.filter((value): value is PaymentMethod => Object.values(PaymentMethod).includes(value as PaymentMethod));
    if (paymentMethodFilters && paymentMethods?.length !== paymentMethodFilters.length) return NextResponse.json({ success: false, error: "Invalid payment method filter" }, { status: 400 });
    const dateFrom = searchParams.get("dateFrom") || undefined;
    const dateTo = searchParams.get("dateTo") || undefined;
    const amountMin = searchParams.get("amountMin")
      ? parseFloat(searchParams.get("amountMin")!)
      : undefined;
    const amountMax = searchParams.get("amountMax")
      ? parseFloat(searchParams.get("amountMax")!)
      : undefined;
    const paidBy = searchParams.get("paidBy") || undefined;
    const paidTo = searchParams.get("paidTo") || undefined;
    const paidById = searchParams.get("paidById") || undefined;
    const paidToId = searchParams.get("paidToId") || undefined;
    const tagsParam = searchParams.get("tags") || undefined;

    // Parse sorting params
    const sortBy = searchParams.get("sortBy") || "createdAt";
    const sortOrder = searchParams.get("sortOrder") || "desc";

    // Build dynamic where clause
    const where: Prisma.ExpenseWhereInput = {};

    if (search) {
      if (searchField && searchField !== "all" && ["title", "description", "paidTo", "paidBy", "notes"].includes(searchField)) {
        (where as Record<string, unknown>)[searchField] = { contains: search };
      } else {
        where.OR = [
          { title: { contains: search } },
          { description: { contains: search } },
          { paidTo: { contains: search } },
          { paidBy: { contains: search } },
          { notes: { contains: search } },
        ];
      }
    }

    if (categories && categories.length > 0) {
      where.category = { in: categories };
    }

    if (paymentMethods && paymentMethods.length > 0) {
      where.paymentMethod = {
        in: paymentMethods,
      };
    }

    if (dateFrom || dateTo) {
      where.expenseDate = {};
      if (dateFrom) {
        (where.expenseDate as Prisma.DateTimeFilter).gte = new Date(dateFrom);
      }
      if (dateTo) {
        (where.expenseDate as Prisma.DateTimeFilter).lte = new Date(dateTo);
      }
    }

    if (amountMin !== undefined || amountMax !== undefined) {
      where.amount = {};
      if (amountMin !== undefined) {
        (where.amount as Prisma.FloatFilter).gte = amountMin;
      }
      if (amountMax !== undefined) {
        (where.amount as Prisma.FloatFilter).lte = amountMax;
      }
    }

    if (paidBy) {
      where.paidBy = { contains: paidBy };
    }

    if (paidTo) {
      where.paidTo = { contains: paidTo };
    }

    if (paidById) {
      where.paidById = paidById;
    }

    if (paidToId) {
      where.paidToId = paidToId;
    }

    if (tagsParam) {
      const tagValues = tagsParam.split(",").map((t) => t.trim()).filter(Boolean);
      if (tagValues.length > 0) {
        where.OR = [
          ...(where.OR ?? []),
          ...tagValues.map((t) => ({ tags: { contains: t } })),
        ];
      }
    }

    // Validate sort field
    const validSortFields = [
      "createdAt",
      "updatedAt",
      "title",
      "amount",
      "expenseDate",
      "category",
      "paymentMethod",
      "paidTo",
      "paidBy",
    ];
    const sortField = validSortFields.includes(sortBy) ? sortBy : "createdAt";
    const order = sortOrder === "asc" ? "asc" : "desc";

    const scope = await buildListScope(user, "expense");
    const scopedWhere = withScope(where, scope);
    const employeeScope = await buildAccessScope(user, "employee");
    const contractorScope = await buildAccessScope(user, "contractor");

    // Related people are independently scoped: access to an expense does not
    // automatically disclose employee or contractor profile details.
    const [expenses, total, visibleEmployees, visibleContractors] = await Promise.all([
      db.expense.findMany({
        where: scopedWhere,
        include: {
          paidToEmployee: {
            select: { id: true, fullName: true, jobTitle: true, department: true },
          },
          paidToContractor: {
            select: { id: true, contractorName: true, fatherName: true, contractorType: true },
          },
        },
        orderBy: { [sortField]: order },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.expense.count({ where: scopedWhere }),
      db.employee.findMany({ where: employeeScope, select: { id: true } }),
      db.contractor.findMany({ where: contractorScope, select: { id: true } }),
    ]);
    const visibleEmployeeIds = new Set(visibleEmployees.map((employee) => employee.id));
    const visibleContractorIds = new Set(visibleContractors.map((contractor) => contractor.id));
    const safeExpenses = expenses.map((expense) => ({
      ...expense,
      paidToEmployee: expense.paidToEmployee && visibleEmployeeIds.has(expense.paidToEmployee.id)
        ? expense.paidToEmployee
        : null,
      paidToContractor: expense.paidToContractor && visibleContractorIds.has(expense.paidToContractor.id)
        ? expense.paidToContractor
        : null,
    }));

    const totalPages = Math.ceil(total / pageSize);

    return NextResponse.json(
      {
        success: true,
        data: {
          data: safeExpenses,
          total,
          page,
          pageSize,
          totalPages,
        },
      },
      {
        headers: {
          "Cache-Control": "private, max-age=10, must-revalidate",
        },
      }
    );
  } catch (error) {
    console.error("Get expenses error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch expenses" },
      { status: 500 }
    );
  }
}

class ExpenseReferenceScopeError extends Error {}

// POST /api/expenses - Create a new expense
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "expenses:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = createExpenseSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Company wallet and employee-wallet deductions are mutually exclusive.
    if (data.walletId && data.deductFromWallet !== false) {
      return NextResponse.json(
        {
          success: false,
          error: "Select either a company wallet or an employee wallet deduction, not both.",
        },
        { status: 400 }
      );
    }

    // Convert expenseDate: handle both timestamp strings and ISO date strings
    let expenseDate: Date;
    if (!isNaN(Number(data.expenseDate))) {
      expenseDate = new Date(Number(data.expenseDate));
    } else {
      expenseDate = new Date(data.expenseDate);
    }

    const [employeeScope, contractorScope] = await Promise.all([
      buildAccessScope(user, "employee"),
      buildAccessScope(user, "contractor"),
    ]);
    const referencedEmployeeIds = [...new Set([data.paidById, data.paidToId].filter((id): id is string => Boolean(id)))];
    const referencedContractorIds = [...new Set([data.paidByContractorId, data.paidToContractorId].filter((id): id is string => Boolean(id)))];

    const expense = await db.$transaction(async (tx) => {
      if (referencedEmployeeIds.length > 0) {
        const visibleEmployees = await tx.employee.findMany({
          where: withScope({ id: { in: referencedEmployeeIds } }, employeeScope),
          select: { id: true },
        });
        if (visibleEmployees.length !== referencedEmployeeIds.length) {
          throw new ExpenseReferenceScopeError("One or more employees are not accessible");
        }
      }
      if (referencedContractorIds.length > 0) {
        const visibleContractors = await tx.contractor.findMany({
          where: withScope({ id: { in: referencedContractorIds } }, contractorScope),
          select: { id: true },
        });
        if (visibleContractors.length !== referencedContractorIds.length) {
          throw new ExpenseReferenceScopeError("One or more contractors are not accessible");
        }
      }
      if (data.walletId) {
        const wallet = await tx.wallet.findFirst({
          where: { id: data.walletId, isActive: true },
          include: { users: { select: { userId: true } } },
        });
        const privilegedWalletUser = user.role === "ADMIN" || user.role === "MANAGER";
        if (!wallet || (!privilegedWalletUser && wallet.users.length > 0 &&
          !wallet.users.some((walletUser) => walletUser.userId === user.id))) {
          throw new ExpenseReferenceScopeError("Company wallet not found or not accessible");
        }
      }

      const approvalStatus = resolveApprovalStatusOnCreate(user);
      const created = await tx.expense.create({
        data: {
          title: data.title,
          description: data.description ?? null,
          category: data.category,
          amount: data.amount,
          paymentMethod: data.paymentMethod,
          paidTo: data.paidTo,
          paidBy: data.paidBy,
          expenseDate,
          attachment: data.attachment ?? null,
          tags: data.tags ?? null,
          notes: data.notes ?? null,
          currency: data.currency,
          paidById: data.paidById ?? null,
          paidToId: data.paidToId ?? null,
          paidToContractorId: data.paidToContractorId ?? null,
          paidByContractorId: data.paidByContractorId ?? null,
          walletId: data.walletId ?? null,
          deductFromWallet: data.deductFromWallet,
          createdBy: user.id,
          approvalStatus,
          approvedById: approvalStatus === APPROVED ? user.id : null,
          approvedAt: approvalStatus === APPROVED ? new Date() : null,
        },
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
          action: "CREATE",
          entity: "Expense",
          entityId: created.id,
          details: `Created expense: ${created.title} ($${created.amount})`,
          userId: user.id,
        },
      });

      // Deduct approved expenses from the selected company wallet, atomically
      // with the expense creation.
      if (approvalStatus === APPROVED && data.walletId) {
        await companyWalletService.deductForExpense(
          tx,
          data.walletId,
          data.amount,
          user.id,
          created.id,
          `Expense: ${created.title}`
        );
      }

      return created;
    });

    // Refresh the paying employee's wallet balance to reflect this expense
    // (best-effort; the account is created on first expense activity).
    if (expense.approvalStatus === APPROVED && data.paidById && data.deductFromWallet !== false) {
      try {
        await walletService.reconcileForExpense(data.paidById);
      } catch (walletErr) {
        console.warn("Wallet reconcile failed:", walletErr);
      }
    }

    return NextResponse.json(
      {
        success: true,
        data: expense,
        message: "Expense created successfully",
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof ExpenseReferenceScopeError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    }
    console.error("Create expense error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create expense" },
      { status: 500 }
    );
  }
}
