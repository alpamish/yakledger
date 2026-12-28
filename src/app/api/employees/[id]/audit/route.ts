import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { db } from "@/lib/db";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:view");
  if ("status" in result) return result;
  const user = result.user;
  const canReadAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canReadAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance read permission is required for employee audit history" },
      { status: 403 }
    );
  }
  try {
    const [employeeScope, attendanceAccess] = await Promise.all([
      buildAccessScope(user, "employee"),
      buildAttendanceEmployeeScope(user, "read"),
    ]);
    const employee = await db.employee.findFirst({
      where: withScope(withScope({ id }, employeeScope), attendanceAccess.scope),
      select: { id: true },
    });
    if (!employee)
      return NextResponse.json(
        { success: false, error: "Employee not found" },
        { status: 404 }
      );

    const events = await db.employeeAuditEvent.findMany({
      where: { employeeId: id },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { performedBy: { select: { id: true, name: true } } },
    });
    return NextResponse.json({ success: true, data: events });
  } catch {
    return NextResponse.json(
      { success: false, error: "Failed to fetch audit events" },
      { status: 500 }
    );
  }
}
