import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { db } from "@/lib/db";
import { withScope } from "@/lib/access-control";

/**
 * Audit trail of every change made to a payroll (Plan-payroll.pdf §2
 * action 13): who did what, when — including the Admin-only old-value
 * snapshots.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:payroll:view");
  if ("status" in result) return result;

  try {
    // Payroll audit events can contain attendance-derived hours and totals,
    // so payroll-view permission alone must not expose this history.
    const canReadAttendance =
      (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:view")) ||
      (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:view_all"));
    if (!canReadAttendance) {
      return NextResponse.json(
        { success: false, error: "Attendance read permission is required for payroll history" },
        { status: 403 }
      );
    }

    const { scope } = await buildAttendanceEmployeeScope(result.user, "read");
    const payroll = await db.payroll.findFirst({
      where: { id, employee: { is: withScope({}, scope) } },
      select: { id: true },
    });
    if (!payroll) return NextResponse.json({ success: false, error: "Payroll not found" }, { status: 404 });
    const rows = await db.payrollAuditLog.findMany({
      where: { payrollId: id },
      orderBy: { createdAt: "desc" },
      include: {
        user: { select: { id: true, name: true, email: true, role: true } },
      },
    });
    return NextResponse.json({ success: true, data: rows });
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to load audit trail" },
      { status: 400 }
    );
  }
}
