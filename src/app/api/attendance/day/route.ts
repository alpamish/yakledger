import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requireAnyPermission,
  checkUserPermission,
  resolveActiveActor,
} from "@/lib/permissions";
import {
  withScope,
  resolveApprovalStatusOnCreate,
  resolveApprovalStatusOnEdit,
  APPROVED,
} from "@/lib/access-control";
import { isValidDateOnly, parseDateOnly } from "@/lib/attendance-date";
import {
  buildAttendanceEmployeeScope,
  lockAttendanceEmployee,
} from "@/lib/attendance-access";
import {
  computePaidDailyHours,
  computeAttendanceHoursForSchedule,
  recalculatePayrollsForAttendance,
} from "@/services/hr.service";

const VIEW_PERMISSIONS = ["employees:attendance:view", "employees:attendance:view_all"];
const WRITE_PERMISSIONS = ["employees:attendance:manage", "employees:attendance:manage_all"];
const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "HOLIDAY", "SICK", "OFF_DAY"] as const;
const VALID_STATUSES = new Set(ATTENDANCE_STATUSES);

class AttendanceDayError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "AttendanceDayError";
    this.status = status;
  }
}

async function canAny(
  user: { id: string; role: string },
  permissions: string[],
  client: Parameters<typeof checkUserPermission>[3] = db
) {
  for (const permission of permissions) {
    if (await checkUserPermission(user.id, user.role, permission, client)) return true;
  }
  return false;
}

/**
 * GET /api/attendance/day?date=YYYY-MM-DD
 *
 * One-shot roster payload: every active employee plus their attendance record
 * for the day (or null when unmarked) and the day's summary. Using
 * `buildAccessScope` (rather than the list scope) means PENDING rows are
 * visible to the people who can act on them, so the roster never shows a day
 * as "not marked" when a pending record already exists.
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requireAnyPermission(request, VIEW_PERMISSIONS);
    if ("status" in result) return result;
    const user = result.user;

    const { searchParams } = new URL(request.url);
    const date = searchParams.get("date");
    const search = searchParams.get("search")?.trim();
    const department = searchParams.get("department")?.trim();
    const includeInactive = searchParams.get("includeInactive") === "1";

    if (!isValidDateOnly(date)) {
      return NextResponse.json(
        { success: false, error: "date must be a valid YYYY-MM-DD day" },
        { status: 400 }
      );
    }

    const day = parseDateOnly(date)!;

    const employeeWhere: Record<string, unknown> = {};
    if (!includeInactive) employeeWhere.status = "ACTIVE";
    if (department) employeeWhere.department = department;
    if (search) employeeWhere.fullName = { contains: search };

    const { scope: employeeScope } = await buildAttendanceEmployeeScope(user, "read");
    const scopedEmployeeWhere = withScope(employeeWhere, employeeScope);

    const employees = await db.employee.findMany({
      where: scopedEmployeeWhere,
      select: {
        id: true,
        fullName: true,
        jobTitle: true,
        department: true,
        workStartTime: true,
        workEndTime: true,
      },
      orderBy: [{ department: "asc" }, { fullName: "asc" }],
    });

    const records = employees.length
      ? await db.attendance.findMany({
          where: {
            date: day,
            employeeId: { in: employees.map((employee) => employee.id) },
          },
          select: {
            id: true,
            employeeId: true,
            date: true,
            status: true,
            notes: true,
            overtimeHours: true,
            workedHours: true,
            checkInTime: true,
            checkOutTime: true,
            approvalStatus: true,
          },
        })
      : [];

    const recordByEmployee = new Map<string, (typeof records)[number]>(
      records.map((r) => [r.employeeId, r] as const)
    );

    const summary = {
      totalEmployees: employees.length,
      marked: 0,
      unmarked: 0,
      present: 0,
      absent: 0,
      halfDay: 0,
      leave: 0,
      holiday: 0,
      sick: 0,
      offDay: 0,
      totalOvertimeHours: 0,
    };

    const rows = employees.map((employee) => {
      const record = recordByEmployee.get(employee.id) ?? null;
      if (record) {
        summary.marked++;
        summary.totalOvertimeHours += record.overtimeHours ?? 0;
        switch (record.status) {
          case "PRESENT":
            summary.present++;
            break;
          case "ABSENT":
            summary.absent++;
            break;
          case "HALF_DAY":
            summary.halfDay++;
            break;
          case "LEAVE":
            summary.leave++;
            break;
          case "HOLIDAY":
            summary.holiday++;
            break;
          case "SICK":
            summary.sick++;
            break;
          case "OFF_DAY":
            summary.offDay++;
            break;
        }
      } else {
        summary.unmarked++;
      }
      return { employee, record };
    });

    summary.totalOvertimeHours = +summary.totalOvertimeHours.toFixed(2);

    return NextResponse.json({
      success: true,
      data: { date, summary, rows },
    });
  } catch (error) {
    console.error("Attendance day roster error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to load the attendance roster" },
      { status: 500 }
    );
  }
}

// POST /api/attendance/day - mark one employee's calendar day
export async function POST(request: NextRequest) {
  try {
    const result = await requireAnyPermission(request, WRITE_PERMISSIONS);
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const { employeeId, date, status, notes } = body;

    if (!employeeId || !date || !status) {
      return NextResponse.json(
        { success: false, error: "employeeId, date, and status are required" },
        { status: 400 }
      );
    }

    if (!VALID_STATUSES.has(status)) {
      return NextResponse.json(
        {
          success: false,
          error: `Invalid status. Must be one of: ${ATTENDANCE_STATUSES.join(", ")}`,
        },
        { status: 400 }
      );
    }

    if (!isValidDateOnly(date)) {
      return NextResponse.json(
        { success: false, error: "date must be a valid YYYY-MM-DD day" },
        { status: 400 }
      );
    }

    const day = parseDateOnly(date)!;

    const { record, existingApprovalStatus } = await db.$transaction(async (tx) => {
      await lockAttendanceEmployee(tx, employeeId);
      const actor = await resolveActiveActor(tx, user);
      if (!actor) throw new AttendanceDayError("Session is no longer active", 401);
      if (!(await canAny(actor, WRITE_PERMISSIONS, tx))) {
        throw new AttendanceDayError("Attendance manage permission is required", 403);
      }

      const { scope: employeeScope } = await buildAttendanceEmployeeScope(actor, "manage", tx);
      const employee = await tx.employee.findFirst({
        where: withScope({ id: employeeId }, employeeScope),
        select: {
          id: true,
          workHoursPerDay: true,
          workStartTime: true,
          workEndTime: true,
          breakMinutes: true,
        },
      });
      if (!employee) throw new AttendanceDayError("Employee not found", 404);

      const { workedHours, overtimeHours } = computeAttendanceHoursForSchedule(
        computePaidDailyHours(employee),
        null,
        null,
        null
      );

      const existing = await tx.attendance.findUnique({
        where: { employeeId_date: { employeeId, date: day } },
        select: { id: true, approvalStatus: true },
      });

      if (existing) {
        const approvalStatus = resolveApprovalStatusOnEdit(actor, existing.approvalStatus);
        const saved = await tx.attendance.update({
          where: { id: existing.id },
          data: {
            status,
            notes: notes ?? null,
            overtimeHours,
            workedHours,
            checkInTime: null,
            checkOutTime: null,
            approvalStatus,
            approvedById: approvalStatus === APPROVED ? actor.id : null,
            approvedAt: approvalStatus === APPROVED ? new Date() : null,
          },
        });
        return { record: saved, existingApprovalStatus: existing.approvalStatus };
      }

      const approvalStatus = resolveApprovalStatusOnCreate(actor);
      const saved = await tx.attendance.create({
        data: {
          employeeId,
          date: day,
          status,
          notes: notes ?? null,
          overtimeHours,
          workedHours,
          checkInTime: null,
          checkOutTime: null,
          createdBy: actor.id,
          approvalStatus,
          approvedById: approvalStatus === APPROVED ? actor.id : null,
          approvedAt: approvalStatus === APPROVED ? new Date() : null,
        },
      });
      return { record: saved, existingApprovalStatus: null };
    });

    if (record.approvalStatus === APPROVED || existingApprovalStatus === APPROVED) {
      try {
        await recalculatePayrollsForAttendance({
          employeeId: record.employeeId,
          dates: [record.date],
          userId: user.id,
        });
      } catch (error) {
        console.error("Attendance payroll recalculation error:", error);
      }
    }

    return NextResponse.json({ success: true, data: record });
  } catch (error) {
    if (error instanceof AttendanceDayError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.status }
      );
    }
    console.error("Attendance day create error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create/update attendance record" },
      { status: 500 }
    );
  }
}
