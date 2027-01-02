import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { loanService } from "@/services/loan.service";
import { LoanAccessError, LoanPermissionError } from "@/lib/loan-access";

const createLoanSchema = z.object({
  employeeId: z.string().min(1, "Employee is required"),
  principalMinor: z.number().int().positive("Loan amount must be positive"),
  issueDate: z.coerce.date(),
  dueDate: z.coerce.date().optional().nullable(),
  monthlyInstallmentMinor: z.number().int().positive().optional().nullable(),
  autoDeduct: z.boolean().optional(),
  note: z.string().optional().nullable(),
});

// GET /api/loans - list loans (filter by ?employeeId= / ?status=)
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "cashAdvance:view");
    if ("status" in result) return result;
    const user = result.user;

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get("employeeId");
    const status = searchParams.get("status");

    const where: Record<string, unknown> = {};
    if (employeeId) where.employeeId = employeeId;
    if (status) where.status = status;

    // Loans are scoped through their employee; an empty employee scope for a
    // non-admin denies every row. Admin scope is empty and sees all loans.
    const employeeScope = await buildAccessScope(user, "employee");
    const scopedWhere = withScope(where, { employee: { is: employeeScope } });

    const loans = await db.loan.findMany({
      where: scopedWhere,
      include: {
        employee: { select: { id: true, fullName: true, jobTitle: true, department: true } },
        createdBy: { select: { id: true, name: true } },
        _count: { select: { allocations: true, repayments: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json({ success: true, data: loans });
  } catch (error) {
    console.error("Get loans error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch loans" },
      { status: 500 }
    );
  }
}

// POST /api/loans - issue a loan (pending approval unless created by Admin)
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "cashAdvance:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = createLoanSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }

    const loan = await loanService.create(parsed.data, user);
    return NextResponse.json(
      { success: true, data: loan, message: "Loan created successfully" },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof LoanPermissionError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 403 }
      );
    }
    if (error instanceof LoanAccessError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 404 }
      );
    }
    if (error instanceof Error && error.message === "Loan amount must be positive") {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 400 }
      );
    }
    console.error("Create loan error:", error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : "Failed to create loan" },
      { status: 500 }
    );
  }
}
