import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { LoanAccessError, LoanPermissionError, findScopedLoan } from "@/lib/loan-access";
import { hasActivePermission } from "@/lib/permissions";

const updateLoanSchema = z.object({
  autoDeduct: z.boolean().optional(),
  monthlyInstallmentMinor: z.number().int().positive().nullable().optional(),
  dueDate: z.coerce.date().nullable().optional(),
  note: z.string().nullable().optional(),
});

// PATCH /api/loans/[id] - edit loan terms (schedule / auto-deduct / note).
// Money fields (principal, balance) are never edited here: they move only
// through repayments and payroll allocations.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "cashAdvance:edit");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const initial = await findScopedLoan(user, id);
    if (!initial) {
      return NextResponse.json({ success: false, error: "Loan not found" }, { status: 404 });
    }
    if (initial.status === "PAID" || initial.status === "CANCELLED") {
      return NextResponse.json(
        { success: false, error: "A paid or cancelled loan cannot be edited" },
        { status: 400 }
      );
    }

    const body = await request.json();
    const parsed = updateLoanSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }

    const updated = await db.$transaction(async (tx) => {
      if (!(await hasActivePermission(tx, user, "cashAdvance:edit"))) {
        throw new LoanPermissionError();
      }

      // Serialize with payroll approval, repayments, and loan approval using
      // the same per-employee lock, then re-resolve scope under the lock.
      const locked = await tx.$executeRaw`
        UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${initial.employeeId}
      `;
      if (locked !== 1) throw new LoanAccessError();

      const current = await findScopedLoan(user, id, tx);
      if (!current) throw new LoanAccessError();
      if (current.employeeId !== initial.employeeId) {
        throw new Error("Loan changed concurrently; retry the update");
      }
      if (current.status === "PAID" || current.status === "CANCELLED") {
        throw new Error("A paid or cancelled loan cannot be edited");
      }

      const row = await tx.loan.update({ where: { id }, data: parsed.data });
      await tx.auditLog.create({
        data: {
          action: "UPDATE",
          entity: "Loan",
          entityId: id,
          details: `Updated loan terms for employee ${row.employeeId}`,
          userId: user.id,
        },
      });
      return row;
    });

    return NextResponse.json({ success: true, data: updated, message: "Loan updated" });
  } catch (error) {
    if (error instanceof LoanPermissionError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 403 });
    }
    if (error instanceof LoanAccessError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    }
    if (
      error instanceof Error &&
      (error.message === "A paid or cancelled loan cannot be edited" ||
        error.message === "Loan changed concurrently; retry the update")
    ) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.message.includes("concurrently") ? 409 : 400 }
      );
    }
    console.error("Update loan error:", error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : "Failed to update loan" },
      { status: 500 }
    );
  }
}
