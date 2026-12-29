import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import {
  requireAttendancePermission,
  resolveAttendanceAccess,
  employeeInAttendanceScope,
  ATTENDANCE_MANAGE_PERMISSION,
  lockEmployeeAccess,
} from "@/lib/attendance-access";
import { resolveActiveActor } from "@/lib/access-actor";
import {
  resolveApprovalStatusOnEdit,
  APPROVED,
} from "@/lib/access-control";
import {
  computeAttendanceHours,
  recalculatePayrollsForAttendance,
} from "@/services/hr.service";
import { formatDateOnly, toAttendanceInstant } from "@/lib/attendance-date";

const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "HOLIDAY", "SICK", "OFF_DAY"] as const;
const VALID_STATUSES = new Set(ATTENDANCE_STATUSES);

// PUT /api/attendance/[id] - Update attendance record
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requireAttendancePermission(request, ATTENDANCE_MANAGE_PERMISSION);
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const body = await request.json();
    const { status, notes, overtimeHours, checkInTime, checkOutTime } = body;

    if (status && !VALID_STATUSES.has(status)) {
      return NextResponse.json(
        {
          success: false,
          error: `Invalid status. Must be one of: ${ATTENDANCE_STATUSES.join(", ")}`,
        },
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

    // Authorize the employee under the caller's attendance manage scope inside
    // the write transaction, then lock the employee so grant/revoke and other
    // attendance writes cannot race; the record itself is re-read after the
    // lock so updates never act on a stale snapshot.
    const { updatedRecord, existing } = await db.$transaction(async (tx) => {
      const actor = await resolveActiveActor(tx, user);
      if (!actor) {
        throw new Error("Session no longer active", { cause: 401 });
      }

      const locator = await tx.attendance.findUnique({
        where: { id },
        select: { employeeId: true },
      });
      if (!locator) {
        throw new Error("Attendance record not found", { cause: 404 });
      }

      // Lock the target employee first so a concurrent grant/revoke cannot
      // interleave between the scope check and the write.
      await lockEmployeeAccess(tx, locator.employeeId);

      // Recheck the manage permission inside the transaction using the active
      // actor (DB-backed role/status), then verify employee scope (owner or
      // explicit manage grant, or explicit company-wide management).
      const scope = await resolveAttendanceAccess(actor, tx);
      const companyManage = scope.companyManage;

      if (
        !scope.canManage ||
        (!companyManage &&
          !(await employeeInAttendanceScope(
            tx,
            locator.employeeId,
            scope.employeeManageScope
          )))
      ) {
        // Treat an out-of-scope record as not found to avoid leaking its
        // existence across employees/users.
        throw new Error("Attendance record not found", { cause: 404 });
      }

      const existing = await tx.attendance.findUnique({
        where: { id },
        select: {
          id: true,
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
        throw new Error("Attendance record not found", { cause: 404 });
      }

      const day = formatDateOnly(existing.date);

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
        throw new Error(
          "checkInTime/checkOutTime must be HH:mm or a valid timestamp",
          { cause: 400 }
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

      const approvalStatus = resolveApprovalStatusOnEdit(
        actor,
        existing.approvalStatus
      );
      updateData.approvalStatus = approvalStatus;
      updateData.approvedById = approvalStatus === APPROVED ? actor.id : null;
      updateData.approvedAt = approvalStatus === APPROVED ? new Date() : null;

      const updatedRecord = await tx.attendance.update({
        where: { id },
        data: updateData,
      });
      return { updatedRecord, existing };
    });

    // Approved attendance automatically recalculates the affected payrolls —
    // including when an approved record is edited or its approval revoked.
    if (
      existing.approvalStatus === APPROVED ||
      updatedRecord.approvalStatus === APPROVED
    ) {
      try {
        await recalculatePayrollsForAttendance({
          employeeId: updatedRecord.employeeId,
          dates: [updatedRecord.date],
          userId: user.id,
        });
      } catch (error) {
        console.error("Attendance payroll recalculation error:", error);
      }
    }

    return NextResponse.json({ success: true, data: updatedRecord });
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
    if (cause === 401) {
      return NextResponse.json(
        { success: false, error: (error as Error).message },
        { status: 401 }
      );
    }
    if (cause === 400) {
      return NextResponse.json(
        { success: false, error: (error as Error).message },
        { status: 400 }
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
    const result = await requireAttendancePermission(request, ATTENDANCE_MANAGE_PERMISSION);
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;

    const existing = await db.$transaction(async (tx) => {
      const actor = await resolveActiveActor(tx, user);
      if (!actor) {
        throw new Error("Session no longer active", { cause: 401 });
      }

      const locator = await tx.attendance.findUnique({
        where: { id },
        select: { employeeId: true },
      });
      if (!locator) {
        throw new Error("Attendance record not found", { cause: 404 });
      }

      // Lock the target employee first, then recheck manage permission and
      // employee scope inside the transaction.
      await lockEmployeeAccess(tx, locator.employeeId);

      const scope = await resolveAttendanceAccess(actor, tx);
      const companyManage = scope.companyManage;
      if (
        !scope.canManage ||
        (!companyManage &&
          !(await employeeInAttendanceScope(
            tx,
            locator.employeeId,
            scope.employeeManageScope
          )))
      ) {
        throw new Error("Attendance record not found", { cause: 404 });
      }

      const existing = await tx.attendance.findUnique({
        where: { id },
        select: { id: true, approvalStatus: true, employeeId: true, date: true },
      });
      if (!existing) {
        throw new Error("Attendance record not found", { cause: 404 });
      }

      const deleted = await tx.attendance.deleteMany({ where: { id } });
      if (deleted.count !== 1) {
        throw new Error("Attendance record not found", { cause: 404 });
      }
      return existing;
    });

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
    if (cause === 401) {
      return NextResponse.json(
        { success: false, error: (error as Error).message },
        { status: 401 }
      );
    }
    console.error("Attendance delete error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete attendance record" },
      { status: 500 }
    );
  }
}