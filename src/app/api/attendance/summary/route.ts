import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAnyPermission } from "@/lib/permissions";
import { withScope } from "@/lib/access-control";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { isValidDateOnly, parseDateOnly } from "@/lib/attendance-date";

// GET /api/attendance/summary?employeeId=X&dateFrom=Y&dateTo=Z
export async function GET(request: NextRequest) {
  try {
    const result = await requireAnyPermission(request, ["employees:attendance:view", "employees:attendance:view_all"]);
    if ("status" in result) return result;
    const user = result.user;

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get("employeeId");
    const dateFrom = searchParams.get("dateFrom");
    const dateTo = searchParams.get("dateTo");

    if (!employeeId) {
      return NextResponse.json(
        { success: false, error: "employeeId is required" },
        { status: 400 }
      );
    }

    if (
      (dateFrom && !isValidDateOnly(dateFrom)) ||
      (dateTo && !isValidDateOnly(dateTo))
    ) {
      return NextResponse.json(
        { success: false, error: "dateFrom and dateTo must be YYYY-MM-DD" },
        { status: 400 }
      );
    }

    const { scope: employeeScope } = await buildAttendanceEmployeeScope(user, "read");
    const employee = await db.employee.findFirst({
      where: withScope({ id: employeeId }, employeeScope),
      select: { id: true },
    });
    if (!employee) {
      return NextResponse.json(
        { success: false, error: "Employee not found" },
        { status: 404 }
      );
    }

    const where: Record<string, unknown> = { employeeId };
    if (dateFrom || dateTo) {
      const dateFilter: Record<string, Date> = {};
      if (dateFrom) dateFilter.gte = parseDateOnly(dateFrom)!;
      if (dateTo) {
        const end = parseDateOnly(dateTo)!;
        end.setUTCHours(23, 59, 59, 999);
        dateFilter.lte = end;
      }
      where.date = dateFilter;
    }

    const records = await db.attendance.findMany({
      where,
      select: { status: true, overtimeHours: true },
    });

    const summary = {
      presentDays: 0,
      halfDays: 0,
      absentDays: 0,
      leaveDays: 0,
      holidayDays: 0,
      sickDays: 0,
      offDayDays: 0,
      totalDays: records.length,
      effectiveDays: 0,
      totalOvertimeHours: 0,
    };

    for (const r of records) {
      summary.totalOvertimeHours += r.overtimeHours ?? 0;
      switch (r.status) {
        case "PRESENT":
          summary.presentDays++;
          break;
        case "HALF_DAY":
          summary.halfDays++;
          break;
        case "ABSENT":
          summary.absentDays++;
          break;
        case "LEAVE":
          summary.leaveDays++;
          break;
        case "HOLIDAY":
          summary.holidayDays++;
          break;
        case "SICK":
          summary.sickDays++;
          break;
        case "OFF_DAY":
          summary.offDayDays++;
          break;
      }
    }

    summary.effectiveDays =
      summary.presentDays +
      summary.halfDays * 0.5 +
      summary.sickDays * 0.5 +
      summary.holidayDays +
      summary.offDayDays;

    return NextResponse.json({
      success: true,
      data: summary,
    });
  } catch (error) {
    console.error("Attendance summary error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch attendance summary" },
      { status: 500 }
    );
  }
}
