import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAnyPermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import {
  withScope,
  resolveApprovalStatusOnEdit,
  APPROVED,
} from "@/lib/access-control";
import {
  computeAttendanceHours,
  recalculatePayrollsForAttendance,
} from "@/services/hr.service";
import { formatDateOnly, toAttendanceInstant } from "@/lib/attendance-date";
import { buildAttendanceEmployeeScope, lockAttendanceEmployee } from "@/lib/attendance-access";

const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "HOLIDAY", "SICK", "OFF_DAY"] as const;
const VALID_STATUSES = new Set(ATTENDANCE_STATUSES);

const EDIT_PERMISSIONS = ["employees:attendance:manage", "employees:attendance:manage_all"];
const DELETE_PERMISSIONS = ["employees:attendance:manage", "employees:attendance:manage_all"];

class AttendanceMutationError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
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

// PUT /api/attendance/[id] - Update attendance record
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requireAnyPermission(request, EDIT_PERMISSIONS);
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const body = await request.json();
    const { status, notes, overtimeHours, checkInTime, checkOutTime } = body;

    if (status && !VALID_STATUSES.has(status)) {
      return NextResponse.json(
        { success: false, error: `Invalid status. Must be one of: ${ATTENDANCE_STATUSES.join(", ")}` },
        { status: 400 }
      );
    }

    if (overtimeHours !== undefined && overtimeHours !== null) {
      const ot = Number(overtimeHours);
      if (isNaN(ot) || ot < 0) {
        return NextResponse.json(
          { success: false, error: "overtimeHours must be a non-negative number" },
          { status: 400 }
        );
      }
    }

    const { scope: employeeScope } = await buildAttendanceEmployeeScope(user, "manage");
    const existing = await db.attendance.findFirst({
      where: withScope({ id }, { employee: { is: employeeScope } }),
      select: {
        approvalStatus: true,
        employeeId: true,
        date: true,
        status: true,
        notes: true,
        overtimeHours: true,
        workedHours: true,
        checkInTime: true,
        checkOutTime: true,
      },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Attendance record not found" },
        { status: 404 }
      );
    }

    const day = formatDateOnly(existing.date);

    // Times can be cleared with null/""; omitted means "keep the stored value".
    const nextCheckIn =
      checkInTime === undefined
        ? existing.checkInTime
        : checkInTime
          ? toAttendanceInstant(day, checkInTime)
          : null;
    const nextCheckOut =
      checkOutTime === undefined
        ? existing.checkOutTime
        : checkOutTime
          ? toAttendanceInstant(day, checkOutTime)
          : null;
    if (
      (checkInTime !== undefined && checkInTime && !nextCheckIn) ||
      (checkOutTime !== undefined && checkOutTime && !nextCheckOut)
    ) {
      return NextResponse.json(
        { success: false, error: "checkInTime/checkOutTime must be HH:mm or a valid timestamp" },
        { status: 400 }
      );
    }

    const updateData: Record<string, unknown> = {};
    if (status) updateData.status = status;
    if (notes !== undefined) updateData.notes = notes;

    // Only touch the hour figures when the caller actually supplied hours or
    // clock times — a status/notes-only edit must not wipe overtime.
    const recomputeHours =
      checkInTime !== undefined ||
      checkOutTime !== undefined ||
      overtimeHours !== undefined;

    if (recomputeHours) {
      const hasOt = overtimeHours !== undefined;
      const explicitOt = hasOt
        ? overtimeHours === null
          ? null
          : Number(overtimeHours)
        : null;
      const { workedHours, overtimeHours: computedOt } = await computeAttendanceHours(
        existing.employeeId,
        nextCheckIn,
        nextCheckOut,
        explicitOt
      );
      // Overtime is only overwritten when the caller supplied it; changing the
      // clock times alone keeps the manually entered OT.
      updateData.overtimeHours = hasOt ? computedOt : existing.overtimeHours;
      updateData.workedHours = workedHours;
      if (checkInTime !== undefined) updateData.checkInTime = nextCheckIn;
      if (checkOutTime !== undefined) updateData.checkOutTime = nextCheckOut;
    }

    const outcome = await db.$transaction(async (tx) => {
      await lockAttendanceEmployee(tx, existing.employeeId);
      const actor = await resolveActiveActor(tx, user);
      if (!actor) throw new AttendanceMutationError("Session is no longer active", 401);
      if (!(await canAny(actor, EDIT_PERMISSIONS, tx))) {
        throw new AttendanceMutationError("Attendance manage permission is required", 403);
      }
      const { scope } = await buildAttendanceEmployeeScope(actor, "manage", tx);
      const current = await tx.attendance.findFirst({
        where: withScope({ id }, { employee: { is: scope } }),
        select: {
          id: true,
          status: true,
          approvalStatus: true,
          notes: true,
          overtimeHours: true,
          workedHours: true,
          checkInTime: true,
          checkOutTime: true,
        },
      });
      if (!current) return { record: null, conflict: false };
      const sameTime = (left: Date | null, right: Date | null) =>
        (left?.getTime() ?? null) === (right?.getTime() ?? null);
      if (
        current.status !== existing.status ||
        current.approvalStatus !== existing.approvalStatus ||
        current.notes !== existing.notes ||
        current.overtimeHours !== existing.overtimeHours ||
        current.workedHours !== existing.workedHours ||
        !sameTime(current.checkInTime, existing.checkInTime) ||
        !sameTime(current.checkOutTime, existing.checkOutTime)
      ) {
        return { record: null, conflict: true };
      }
      const approvalStatus = resolveApprovalStatusOnEdit(actor, current.approvalStatus);
      const transactionalUpdateData = {
        ...updateData,
        approvalStatus,
        approvedById: approvalStatus === APPROVED ? actor.id : null,
        approvedAt: approvalStatus === APPROVED ? new Date() : null,
      };
      const updated = await tx.attendance.update({
        where: { id },
        data: transactionalUpdateData,
      });
      return { record: updated, conflict: false };
    });
    if (outcome.conflict) {
      return NextResponse.json(
        { success: false, error: "Attendance record changed during update; retry the action" },
        { status: 409 }
      );
    }
    if (!outcome.record) {
      return NextResponse.json(
        { success: false, error: "Attendance record not found" },
        { status: 404 }
      );
    }
    const record = outcome.record;

    // Approved attendance automatically recalculates the affected payrolls —
    // including when an approved record is edited or its approval revoked.
    if (existing.approvalStatus === APPROVED || record.approvalStatus === APPROVED) {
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
    if (error instanceof AttendanceMutationError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.status }
      );
    }
    console.error("Attendance update error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update attendance record" },
      { status: 500 }
    );
  }
}

// DELETE /api/attendance/[id] - Delete attendance record
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requireAnyPermission(request, DELETE_PERMISSIONS);
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;

    const { scope: employeeScope } = await buildAttendanceEmployeeScope(user, "manage");
    const existing = await db.attendance.findFirst({
      where: withScope({ id }, { employee: { is: employeeScope } }),
      select: { id: true, approvalStatus: true, employeeId: true, date: true },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Attendance record not found" },
        { status: 404 }
      );
    }

    const deleted = await db.$transaction(async (tx) => {
      await lockAttendanceEmployee(tx, existing.employeeId);
      const actor = await resolveActiveActor(tx, user);
      if (!actor) throw new AttendanceMutationError("Session is no longer active", 401);
      if (!(await canAny(actor, DELETE_PERMISSIONS, tx))) {
        throw new AttendanceMutationError("Attendance manage permission is required", 403);
      }
      const { scope } = await buildAttendanceEmployeeScope(actor, "manage", tx);
      const current = await tx.attendance.findFirst({
        where: withScope({ id }, { employee: { is: scope } }),
        select: { id: true },
      });
      if (!current) return false;
      await tx.attendance.delete({ where: { id } });
      return true;
    });
    if (!deleted) {
      return NextResponse.json(
        { success: false, error: "Attendance record not found" },
        { status: 404 }
      );
    }

    // Removing approved attendance changes the payroll's attendance figures
    // too, so the affected payrolls are brought up to date.
    if (existing.approvalStatus === APPROVED) {
      try {
        await recalculatePayrollsForAttendance({
          employeeId: existing.employeeId,
          dates: [existing.date],
          userId: user.id,
        });
      } catch (error) {
        console.error("Attendance payroll recalculation error:", error);
      }
    }

    return NextResponse.json({ success: true, message: "Attendance record deleted" });
  } catch (error) {
    if (error instanceof AttendanceMutationError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.status }
      );
    }
    console.error("Attendance delete error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete attendance record" },
      { status: 500 }
    );
  }
}
