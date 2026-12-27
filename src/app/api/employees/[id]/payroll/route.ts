import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { db } from "@/lib/db";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { approvePayroll, revertPayroll } from "@/services/hr.service";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:payroll:view");
  if ("status" in result) return result;
  const canReadAttendance =
    (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:view")) ||
    (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:view_all"));
  if (!canReadAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance view permission is required for employee payroll history" },
      { status: 403 }
    );
  }
  try {
    const { scope } = await buildAttendanceEmployeeScope(result.user, "read");
    const employee = await db.employee.findFirst({
      where: withScope({ id }, scope),
      select: { id: true },
    });
    if (!employee) {
      return NextResponse.json(
        { success: false, error: "Employee not found or not accessible" },
        { status: 404 }
      );
    }

    const payroll = await db.payroll.findMany({
      where: { employeeId: employee.id },
      include: {
        lines: true,
        wallet: { select: { id: true, name: true, currency: true } },
      },
      orderBy: { periodStart: "desc" },
    });
    return NextResponse.json({ success: true, data: payroll });
  } catch {
    return NextResponse.json(
      { success: false, error: "Failed to fetch payroll" },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:payroll:manage");
  if ("status" in result) return result;
  const user = result.user;
  const canReadAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canReadAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance read permission is required for payroll actions" },
      { status: 403 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const { payrollId, action, reason } = body as {
      payrollId?: string;
      action?: string;
      reason?: string;
    };
    if ((action === "approve" || action === "revert") && payrollId) {
      const { scope } = await buildAttendanceEmployeeScope(user, "read");
      const employee = await db.employee.findFirst({
        where: withScope({ id }, scope),
        select: { id: true },
      });
      if (!employee) {
        return NextResponse.json(
          { success: false, error: "Employee not found or not accessible" },
          { status: 404 }
        );
      }

      // Bind the body payroll ID to the path employee before invoking a
      // service that performs a global payroll lookup.
      const payroll = await db.payroll.findFirst({
        where: { id: payrollId, employeeId: employee.id },
        select: { id: true },
      });
      if (!payroll) {
        return NextResponse.json(
          { success: false, error: "Payroll not found for this employee" },
          { status: 404 }
        );
      }

      // Approval only (§2 action 6): payment is recorded separately through
      // POST /api/payroll/[id]/payments.
      const updated =
        action === "approve"
          ? await approvePayroll(payroll.id, user.id)
          : await revertPayroll(payroll.id, user.id, reason);
      return NextResponse.json({ success: true, data: updated });
    }
    return NextResponse.json(
      { success: false, error: "Invalid payroll action" },
      { status: 400 }
    );
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to process payroll" },
      { status: 400 }
    );
  }
}
