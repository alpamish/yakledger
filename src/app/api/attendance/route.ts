import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requireAttendancePermission,
  resolveAttendanceAccess,
  employeeInAttendanceScope,
  ATTENDANCE_MANAGE_PERMISSION,
  ATTENDANCE_READ_PERMISSION,
  lockEmployeeAccess,
} from "@/lib/attendance-access";
import { resolveActiveActor } from "@/lib/access-actor";
import {
  computeAttendanceHoursForSchedule,
  computePaidDailyHours,
  recalculatePayrollsForAttendance,
} from "@/services/hr.service";
import {
  isValidDateOnly,
  parseDateOnly,
  toAttendanceInstant,
} from "@/lib/attendance-date";
import {
  APPROVED,
  resolveApprovalStatusOnCreate,
  resolveApprovalStatusOnEdit,
} from "@/lib/access-control";

const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "HOLIDAY", "SICK", "OFF_DAY"] as const;

const VALID_STATUSES = new Set(ATTENDANCE_STATUSES);

export async function GET(request: NextRequest) {
  try {
    const result = await requireAttendancePermission(request, ATTENDANCE_READ_PERMISSION);
    if ("status" in result) return result;
    const user = result.user;

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get("employeeId");
    const search = searchParams.get("search");
    const dateFrom = searchParams.get("dateFrom");
    const dateTo = searchParams.get("dateTo");
    const status = searchParams.get("status");
    const page = Math.max(1, parseInt(searchParams.get("page") ?? "1"));
    const pageSize = Math.min(
      366,
      Math.max(1, parseInt(searchParams.get("pageSize") ?? "50"))
    );

    if ((dateFrom && !isValidDateOnly(dateFrom)) || (dateTo && !isValidDateOnly(dateTo))) {
      return NextResponse.json(
        { success: false, error: "dateFrom and dateTo must be YYYY-MM-DD" },
        { status: 400 }
      );
    }

    const where: Record<string, unknown> = {};
    if (employeeId) where.employeeId = employeeId;
    if (status) where.status = status;

    if (search) {
      where.employee = { fullName: { contains: search } };
    }

    if (dateFrom || dateTo) {
      const dateFilter: Record<string, Date> = {};
      const from = dateFrom ? parseDateOnly(dateFrom) : null;
      const to = dateTo ? parseDateOnly(dateTo) : null;
      if (from) dateFilter.gte = from;
      if (to) {
        const end = new Date(to);
        end.setUTCHours(23, 59, 59, 999);
        dateFilter.lte = end;
      }
      where.date = dateFilter;
    }

    // Resolve attendance access: owner grants + explicit read grants.
    // Company-wide read requires explicit employees:attendance:view:company permission.
    const { companyRead, employeeReadScope } = await resolveAttendanceAccess(user, db);

    // Apply employee scope to filter attendance rows. When companyRead is true,
    // the scope is empty meaning all company employees are accessible. Combine
    // with any search predicate instead of overwriting the employee filter.
    const effectiveWhere: Record<string, unknown> = companyRead
      ? { ...where }
      : where.employee
        ? { AND: [where, { employee: { is: employeeReadScope } }] }
        : { ...where, employee: { is: employeeReadScope } };

    const [records, total] = await Promise.all([
      db.attendance.findMany({
        where: effectiveWhere,
        orderBy: { date: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          employee: {
            select: { id: true, fullName: true, jobTitle: true, department: true },
          },
        },
      }),
      db.attendance.count({ where: effectiveWhere }),
    ]);

    return NextResponse.json({
      success: true,
      data: { data: records, total },
    });
  } catch (error) {
    console.error("Attendance list error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch attendance records" },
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
    const { employeeId, date, status, notes, overtimeHours, checkInTime, checkOutTime } = body;

    if (!employeeId || !date || !status) {
      return NextResponse.json(
        { success: false, error: "employeeId, date, and status are required" },
        { status: 400 }
      );
    }

    if (!isValidDateOnly(date)) {
      return NextResponse.json(
        { success: false, error: "date must be a valid YYYY-MM-DD day" },
        { status: 400 }
      );
    }

    if (!VALID_STATUSES.has(status)) {
      return NextResponse.json(
        { success: false, error: `Invalid status. Must be one of: ${ATTENDANCE_STATUSES.join(", ")}` },
        { status: 400 }
      );
    }

    const explicitOt =
      overtimeHours !== undefined && overtimeHours !== null ? Number(overtimeHours) : null;
    if (explicitOt !== null && (isNaN(explicitOt) || explicitOt < 0)) {
      return NextResponse.json(
        { success: false, error: "overtimeHours must be a non-negative number" },
        { status: 400 }
      );
    }

    const checkIn = checkInTime ? toAttendanceInstant(date, checkInTime) : null;
    const checkOut = checkOutTime ? toAttendanceInstant(date, checkOutTime) : null;
    if ((checkInTime && !checkIn) || (checkOutTime && !checkOut)) {
      return NextResponse.json(
        { success: false, error: "checkInTime/checkOutTime must be HH:mm or a valid timestamp" },
        { status: 400 }
      );
    }

    const day = parseDateOnly(date)!;

    const { record, existingApprovalStatus } = await db.$transaction(async (tx) => {
      const actor = await resolveActiveActor(tx, user);
      if (!actor) {
        throw new Error("Session no longer active", { cause: 401 });
      }

      // Lock the target employee before resolving the scope so a concurrent
      // grant/revoke cannot interleave between the check and the write.
      await lockEmployeeAccess(tx, employeeId);

      // Resolve the employee scope inside the transaction using the active actor.
      const scope = await resolveAttendanceAccess(actor, tx);
      const companyManage = scope.companyManage;

      // Ownership OR explicit manage grant, unless the caller holds explicit
      // company-wide management. An empty scope denies rather than widens.
      if (
        !scope.canManage ||
        (!companyManage &&
          !(await employeeInAttendanceScope(tx, employeeId, scope.employeeManageScope)))
      ) {
        throw new Error(
          "You do not have permission to manage attendance for this employee",
          { cause: 403 }
        );
      }

      // Resolve the employee under the caller's attendance manage scope before
      // computing hours or touching attendance rows.
      const employee = await tx.employee.findFirst({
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
        throw new Error("Employee not found", { cause: 404 });
      }

      const { workedHours, overtimeHours: computedOt } =
        computeAttendanceHoursForSchedule(
          computePaidDailyHours(employee),
          checkIn,
          checkOut,
          explicitOt
        );

      // Upsert: create or update if record exists for same employee + date
      const existing = await tx.attendance.findUnique({
        where: { employeeId_date: { employeeId, date: day } },
        select: { id: true, approvalStatus: true },
      });

      let saved;
      if (existing) {
        const approvalStatus = resolveApprovalStatusOnEdit(
          actor,
          existing.approvalStatus
        );
        saved = await tx.attendance.update({
          where: { id: existing.id },
          data: {
            status,
            notes: notes ?? null,
            overtimeHours: computedOt,
            workedHours,
            checkInTime: checkIn,
            checkOutTime: checkOut,
            approvalStatus,
            approvedById: approvalStatus === APPROVED ? actor.id : null,
            approvedAt: approvalStatus === APPROVED ? new Date() : null,
          },
        });
      } else {
        const approvalStatus = resolveApprovalStatusOnCreate(actor);
        saved = await tx.attendance.create({
          data: {
            employeeId,
            date: day,
            status,
            notes: notes ?? null,
            overtimeHours: computedOt,
            workedHours,
            checkInTime: checkIn,
            checkOutTime: checkOut,
            createdBy: user.id,
            approvalStatus,
            approvedById: approvalStatus === APPROVED ? actor.id : null,
            approvedAt: approvalStatus === APPROVED ? new Date() : null,
          },
        });
      }

      return {
        record: saved,
        existingApprovalStatus: existing?.approvalStatus ?? null,
      };
    });

    // Approved attendance automatically recalculates the affected payrolls;
    // a recalculation failure must never fail the attendance write itself.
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
    const cause = (error as { cause?: number }).cause;
    if (cause === 404) {
      return NextResponse.json(
        { success: false, error: (error as Error).message },
        { status: 404 }
      );
    }
    if (cause === 403) {
      return NextResponse.json(
        { success: false, error: (error as Error).message },
        { status: 403 }
      );
    }
    console.error("Attendance create error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create attendance record" },
      { status: 500 }
    );
  }
}