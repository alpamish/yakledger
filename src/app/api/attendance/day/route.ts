import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requireAttendancePermission,
  resolveAttendanceAccess,
  employeeInAttendanceScope,
  attendanceEmployeeWhere,
  ATTENDANCE_READ_PERMISSION,
  ATTENDANCE_MANAGE_PERMISSION,
  lockEmployeeAccess,
} from "@/lib/attendance-access";
import { resolveActiveActor } from "@/lib/access-actor";
import { isValidDateOnly, parseDateOnly } from "@/lib/attendance-date";
import {
  computePaidDailyHours,
  computeAttendanceHoursForSchedule,
  recalculatePayrollsForAttendance,
} from "@/services/hr.service";
import { APPROVED } from "@/lib/access-control";

const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "HOLIDAY", "SICK", "OFF_DAY"] as const;

export async function GET(request: NextRequest) {
  try {
    const result = await requireAttendancePermission(request, ATTENDANCE_READ_PERMISSION);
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

    // Resolve attendance access: ownership + explicit read grants.
    // Company-wide read requires explicit employees:attendance:view:company.
    const { canRead, companyRead, employeeReadScope } =
      await resolveAttendanceAccess(user, db);
    if (!canRead) {
      return NextResponse.json(
        { success: false, error: "Forbidden: insufficient permissions" },
        { status: 403 }
      );
    }

    // Build employee where clause based on scope.
    // When companyRead is true, all employees are accessible; otherwise only
    // owned or explicitly granted employees match the scope.
    const employeeWhere: Record<string, unknown> = {};
    if (!includeInactive) employeeWhere.status = "ACTIVE";
    if (department) employeeWhere.department = department;
    if (search) employeeWhere.fullName = { contains: search };

    const effectiveEmployeeWhere = companyRead
      ? { ...employeeWhere }
      : { AND: [employeeWhere, employeeReadScope] };

    const [employees, records] = await Promise.all([
      db.employee.findMany({
        where: effectiveEmployeeWhere,
        select: {
          id: true,
          fullName: true,
          jobTitle: true,
          department: true,
          workStartTime: true,
          workEndTime: true,
        },
        orderBy: [{ department: "asc" }, { fullName: "asc" }],
      }),
      db.attendance.findMany({
        where: {
          date: day,
          ...(companyRead
            ? {}
            : attendanceEmployeeWhere(employeeReadScope)),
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
      }),
    ]);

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

export async function POST(request: NextRequest) {
  try {
    const result = await requireAttendancePermission(request, ATTENDANCE_MANAGE_PERMISSION);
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

    if (!ATTENDANCE_STATUSES.includes(status)) {
      return NextResponse.json(
        { success: false, error: `Invalid status. Must be one of: ${ATTENDANCE_STATUSES.join(", ")}` },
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

    // Resolve employee schedule data for overtime computation
    const employee = await db.employee.findFirst({
      where: { id: employeeId },
      select: {
        id: true,
        workHoursPerDay: true,
        workStartTime: true,
        workEndTime: true,
        breakMinutes: true,
      },
    });
    if (!employee) {
      return NextResponse.json(
        { success: false, error: "Employee not found" },
        { status: 404 }
      );
    }

    const paidDailyHours = computePaidDailyHours(employee);

    const saved = await db.$transaction(async (tx) => {
      const actor = await resolveActiveActor(tx, user);
      if (!actor) throw new Error("Session no longer active", { cause: 401 });

      // Lock the employee first so a concurrent grant/revoke cannot interleave
      // between the scope check and the attendance write.
      await lockEmployeeAccess(tx, employeeId);

      const scope = await resolveAttendanceAccess(actor, tx);
      const employeeManageable =
        scope.canManage &&
        (scope.companyManage ||
          (await employeeInAttendanceScope(
            tx,
            employeeId,
            scope.employeeManageScope
          )));
      if (!employeeManageable) {
        throw new Error(
          "You do not have permission to manage attendance for this employee",
          { cause: 403 }
        );
      }

      const existing = await tx.attendance.findFirst({
        where: { employeeId, date: day },
        select: {
          id: true,
          approvalStatus: true,
          status: true,
          approvedById: true,
          approvedAt: true,
        },
      });

      const isNewRecord = !existing;
      let newApprovalStatus: string;
      let newApprovedById: string | null;
      let newApprovedAt: Date | null;

      if (isNewRecord) {
        newApprovalStatus = "PENDING";
        newApprovedById = null;
        newApprovedAt = null;
      } else {
        // Determine approval status for an existing record being updated.
        // If the new status is APPROVED, approve it (with actor as approvedBy).
        // Otherwise, preserve the existing approval status.
        if (status === "APPROVED") {
          newApprovalStatus = APPROVED;
          newApprovedById = actor.id;
          newApprovedAt = new Date();
        } else {
          newApprovalStatus = existing.approvalStatus;
          newApprovedById = existing.approvedById;
          newApprovedAt = existing.approvedAt;
        }
      }

      // Compute worked/overtime hours from the employee schedule. The day
      // endpoint does not take explicit check-in/check-out times, so hours are
      // derived from the schedule when the status is PRESENT (paid days).
      const checkIn = null;
      const checkOut = null;
      const explicitOt = null;
      const { workedHours, overtimeHours: computedOt } =
        computeAttendanceHoursForSchedule(
          paidDailyHours,
          checkIn,
          checkOut,
          explicitOt
        );

      if (existing) {
        return tx.attendance.update({
          where: { id: existing.id },
          data: {
            status,
            notes: notes ?? null,
            approvalStatus: newApprovalStatus,
            approvedById: newApprovedById,
            approvedAt: newApprovedAt,
            overtimeHours: computedOt ?? 0,
            workedHours: workedHours ?? 0,
            checkInTime: checkIn,
            checkOutTime: checkOut,
          },
        });
      }

      const created = await tx.attendance.create({
        data: {
          employeeId,
          date: day,
          status,
          notes: notes ?? null,
          createdBy: user.id,
          approvalStatus: newApprovalStatus,
          approvedById: newApprovedById,
          approvedAt: newApprovedAt,
          overtimeHours: computedOt ?? 0,
          workedHours: workedHours ?? 0,
          checkInTime: checkIn,
          checkOutTime: checkOut,
        },
      });

      // Trigger payroll recalculation when the new record is APPROVED.
      // A PENDING record recalculates once its status changes to APPROVED.
      if (newApprovalStatus === APPROVED) {
        try {
          await recalculatePayrollsForAttendance({
            employeeId: employeeId,
            dates: [day],
            userId: user.id,
          });
        } catch (error) {
          console.error("Attendance payroll recalculation error:", error);
        }
      }

      return created;
    });

    return NextResponse.json({ success: true, data: saved });
  } catch (error) {
    const cause = (error as { cause?: number }).cause;
    if (cause === 401 || cause === 403 || cause === 404) {
      return NextResponse.json(
        { success: false, error: (error as Error).message },
        { status: cause }
      );
    }
    console.error("Attendance day create error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create/update attendance record" },
      { status: 500 }
    );
  }
}