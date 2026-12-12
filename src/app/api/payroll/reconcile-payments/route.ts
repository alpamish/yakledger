import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope } from "@/lib/access-control";
import { db } from "@/lib/db";
import { reconcilePayrollPaymentsFromExpenses } from "@/services/payroll-reconcile.service";

/**
 * POST /api/payroll/reconcile-payments
 *
 * Marks approved/partially paid payrolls as paid (or partially paid) when the
 * salary was recorded as an approved SALARY expense instead of through the
 * payroll payment flow. Updates only the settlement counters — it never
 * creates a PayrollPayment, CashTransaction, Expense or AccountingEntry.
 *
 * Body (all optional):
 *   { dryRun?: boolean, payrollIds?: string[] }
 */
export async function POST(request: NextRequest) {
  const result = await requirePermission(request, "employees:payroll:manage");
  if ("status" in result) return result;

  try {
    let body: unknown = {};
    try {
      body = await request.json();
    } catch {
      // Empty body is valid: reconcile every candidate payroll.
    }

    const payload =
      body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const payrollIds = Array.isArray(payload.payrollIds)
      ? payload.payrollIds.filter(
          (id): id is string => typeof id === "string" && id.length > 0
        )
      : undefined;

    const employeeScope = await buildAccessScope(result.user, "employee");
    const accessibleEmployees = await db.employee.findMany({
      where: employeeScope as any,
      select: { id: true },
    });
    const accessibleEmployeeIds = accessibleEmployees.map((employee) => employee.id);

    let scopedPayrollIds: string[];
    if (payrollIds !== undefined) {
      const requestedPayrolls = payrollIds.length
        ? await db.payroll.findMany({
            where: { id: { in: payrollIds } },
            select: { id: true, employeeId: true },
          })
        : [];
      const accessibleEmployeeSet = new Set(accessibleEmployeeIds);
      if (requestedPayrolls.some((payroll) => !accessibleEmployeeSet.has(payroll.employeeId))) {
        return NextResponse.json(
          { success: false, error: "One or more payrolls were not found or are not accessible" },
          { status: 404 }
        );
      }
      // Unknown IDs preserve the service's existing no-match behavior.
      scopedPayrollIds = requestedPayrolls.map((payroll) => payroll.id);
    } else {
      const scopedPayrolls = accessibleEmployeeIds.length
        ? await db.payroll.findMany({
            where: { employeeId: { in: accessibleEmployeeIds } },
            select: { id: true },
          })
        : [];
      scopedPayrollIds = scopedPayrolls.map((payroll) => payroll.id);
    }

    const summary = await reconcilePayrollPaymentsFromExpenses({
      dryRun: payload.dryRun === true,
      payrollIds: scopedPayrollIds,
    });

    return NextResponse.json({ success: true, data: summary });
  } catch (error) {
    console.error("Payroll expense reconciliation error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to reconcile payroll payments from expenses" },
      { status: 500 }
    );
  }
}
