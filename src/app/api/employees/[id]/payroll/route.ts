import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { withScope } from "@/lib/access-control";
import { db } from "@/lib/db";
import { buildAttendanceEmployeeScope, lockAttendanceEmployee } from "@/lib/attendance-access";
import { approvePayroll, revertPayroll } from "@/services/hr.service";

class PayrollAttendanceAccessError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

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

      // Revalidate the active actor, permission, and employee scope under the
      // same roster lock and transaction used by the payroll mutation.
      const updated = await db.$transaction(async (tx) => {
        await lockAttendanceEmployee(tx, employee.id);
        const actor = await resolveActiveActor(tx, user);
        if (!actor) throw new PayrollAttendanceAccessError("Session is no longer active", 401);
        const canManagePayroll = await checkUserPermission(
          actor.id,
          actor.role,
          "employees:payroll:manage",
          tx
        );
        if (!canManagePayroll) {
          throw new PayrollAttendanceAccessError("Payroll manage permission is required", 403);
        }
        const canReadInTransaction =
          (await checkUserPermission(actor.id, actor.role, "employees:attendance:view", tx)) ||
          (await checkUserPermission(actor.id, actor.role, "employees:attendance:view_all", tx));
        if (!canReadInTransaction) {
          throw new PayrollAttendanceAccessError("Attendance read permission is required for payroll actions", 403);
        }
        const { scope: lockedScope } = await buildAttendanceEmployeeScope(actor, "read", tx);
        const accessible = await tx.employee.findFirst({
          where: withScope({ id: employee.id }, lockedScope),
          select: { id: true },
        });
        if (!accessible) throw new PayrollAttendanceAccessError("Employee not found", 404);

        // Approval only (§2 action 6): payment is recorded separately through
        // POST /api/payroll/[id]/payments.
        return action === "approve"
          ? approvePayroll(payroll.id, user.id, tx)
          : revertPayroll(payroll.id, user.id, reason, tx);
      });
      return NextResponse.json({ success: true, data: updated });
    }
    return NextResponse.json(
      { success: false, error: "Invalid payroll action" },
      { status: 400 }
    );
  } catch (e: any) {
    if (e instanceof PayrollAttendanceAccessError) {
      return NextResponse.json(
        { success: false, error: e.message },
        { status: e.status }
      );
    }
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to process payroll" },
      { status: 400 }
    );
  }
}
