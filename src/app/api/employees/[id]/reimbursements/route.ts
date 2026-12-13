import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";
import type { AuthUser } from "@/lib/permissions";
import { reimbursementSchema } from "@/lib/validations/hr";
import { db } from "@/lib/db";
import { companyWalletService } from "@/services/company-wallet.service";
import {
  listReimbursements,
  recordReimbursement,
} from "@/services/reimbursement.service";

async function findScopedEmployee(user: AuthUser, id: string) {
  const scope = await buildAccessScope(user, "employee");
  return db.employee.findFirst({
    where: withScope({ id }, scope),
    select: { id: true },
  });
}

/** List employee-paid expenses and their reimbursement state. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requirePermission(request, "expenses:view");
  if ("status" in result) return result;
  const { id } = await params;

  try {
    const employee = await findScopedEmployee(result.user, id);
    if (!employee) {
      return NextResponse.json(
        { success: false, error: "Employee not found" },
        { status: 404 }
      );
    }

    const url = new URL(request.url);
    const status = url.searchParams.get("status") as
      | "PENDING"
      | "APPROVED"
      | "REIMBURSED"
      | "REJECTED"
      | null;
    const expenseScope = await buildAccessScope(result.user, "expense");
    const accessibleExpenses = await db.expense.findMany({
      where: withScope({ paidById: id }, expenseScope),
      select: { id: true },
    });
    const data = await listReimbursements(
      id,
      status ? { status } : undefined,
      accessibleExpenses.map((expense) => expense.id)
    );
    return NextResponse.json({ success: true, data });
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to load reimbursements" },
      { status: 500 }
    );
  }
}

/** Pay approved employee-paid expenses back to the employee. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requirePermission(request, "expenses:approve");
  if ("status" in result) return result;
  const user = result.user;
  const { id } = await params;

  try {
    const body = await request.json();
    const parsed = reimbursementSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid input" },
        { status: 400 }
      );
    }

    const employee = await findScopedEmployee(user, id);
    if (!employee) {
      return NextResponse.json(
        { success: false, error: "Employee not found" },
        { status: 404 }
      );
    }

    const expenseScope = await buildAccessScope(user, "expense");
    const requestedExpenseIds = [...new Set(parsed.data.expenseIds)];
    const accessibleExpenses = await db.expense.findMany({
      where: withScope({ id: { in: requestedExpenseIds }, paidById: id }, expenseScope),
      select: { id: true },
    });
    if (accessibleExpenses.length !== requestedExpenseIds.length) {
      return NextResponse.json(
        { success: false, error: "One or more expenses are not accessible for this employee" },
        { status: 404 }
      );
    }

    if (parsed.data.paymentMethod === "COMPANY_WALLET" && parsed.data.walletId) {
      const wallet = await db.wallet.findFirst({
        where: {
          id: parsed.data.walletId,
          isActive: true,
          OR: [
            { employees: { none: {} } },
            { employees: { some: { employeeId: id } } },
          ],
        },
        select: { id: true },
      });
      const hasUserAccess = await companyWalletService.hasUserAccess(
        parsed.data.walletId,
        user.id,
        user.role
      );
      if (!wallet || !hasUserAccess) {
        return NextResponse.json(
          { success: false, error: "Wallet not found or not accessible" },
          { status: 404 }
        );
      }
    }

    const employeeAccessWhere = withScope(
      { id },
      await buildAccessScope(user, "employee")
    );
    const expenseAccessWhere = withScope({ paidById: id }, expenseScope);
    const data = await recordReimbursement({
      employeeId: id,
      expenseIds: parsed.data.expenseIds,
      paymentMethod: parsed.data.paymentMethod,
      walletId: parsed.data.walletId ?? null,
      paidById: user.id,
      note: parsed.data.note ?? null,
      employeeAccessWhere,
      expenseAccessWhere,
    });

    return NextResponse.json({ success: true, data });
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to record reimbursement" },
      { status: 400 }
    );
  }
}
