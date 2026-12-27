import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { getEmployeeFinancialSummary } from "@/services/hr.service";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { db } from "@/lib/db";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requirePermission(request, "employees:payroll:view");
  if ("status" in result) return result;
  const user = result.user;
  const canViewAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canViewAttendance) {
    return NextResponse.json(
      { success: false, error: "Forbidden: attendance read permission is required" },
      { status: 403 }
    );
  }
  const { id } = await params;
  try {
    const [employeeScope, attendanceScope] = await Promise.all([
      buildAccessScope(user, "employee"),
      buildAttendanceEmployeeScope(user, "read"),
    ]);
    const employee = await db.employee.findFirst({
      where: withScope(withScope({ id }, employeeScope), attendanceScope.scope),
      select: { id: true },
    });
    if (!employee) {
      return NextResponse.json(
        { success: false, error: "Employee not found" },
        { status: 404 }
      );
    }

    const summary = await getEmployeeFinancialSummary(id);
    return NextResponse.json({ success: true, data: summary });
  } catch (e: any) {
    return NextResponse.json(
      {
        success: false,
        error: e?.message || "Failed to load financial summary",
      },
      { status: 500 }
    );
  }
}