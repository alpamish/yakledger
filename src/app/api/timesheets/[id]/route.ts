import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission, isAdminUser } from "@/lib/permissions";
import { buildAccessScope, withScope, resolveApprovalStatusOnEdit, APPROVED } from "@/lib/access-control";
import { calculateTotalHours } from "@/lib/timesheet-hours";
import { resolveRateForWork } from "@/services/contract-rate.service";
import { lockContractor } from "@/services/contractor-ledger.service";

const updateTimesheetSchema = z.object({
  contractorId: z.string().min(1).optional(),
  machineryId: z.string().min(1).optional(),
  machineryRateId: z.string().optional().nullable(),
  contractId: z.string().optional().nullable(),
  rateLabel: z.string().optional().nullable(),
  operatorName: z.string().optional().nullable(),
  workSite: z.string().optional().nullable(),
  date: z.string().min(1).optional(),
  startTime: z.string().optional().nullable(),
  lunchStart: z.string().optional().nullable(),
  lunchEnd: z.string().optional().nullable(),
  endTime: z.string().optional().nullable(),
  totalHours: z.number().min(0).optional(),
  overtimeHours: z.number().min(0).optional(),
  approvedBy: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

// PUT /api/timesheets/[id] - Update timesheet
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "timesheets:edit");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const body = await request.json();
    const parsedResult = updateTimesheetSchema.safeParse(body);

    if (!parsedResult.success) {
      const errors = parsedResult.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const data = parsedResult.data;

    // Build update object
    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) {
        if (key === "date" && value) {
          updateData[key] = new Date(value as string);
        } else {
          updateData[key] = value;
        }
      }
    }

    // Auto-recalculate totalHours if any time field changed and totalHours not explicitly set
    if ((data.startTime !== undefined || data.lunchStart !== undefined || data.lunchEnd !== undefined || data.endTime !== undefined) && data.totalHours === undefined) {
      const existing = await db.timesheet.findFirst({
        where: withScope({ id }, await buildAccessScope(user, "timesheet")),
        select: { startTime: true, lunchStart: true, lunchEnd: true, endTime: true },
      });
      if (existing) {
        const startTime = (data.startTime ?? existing.startTime) as string | null;
        const lunchStart = (data.lunchStart ?? existing.lunchStart) as string | null;
        const lunchEnd = (data.lunchEnd ?? existing.lunchEnd) as string | null;
        const endTime = (data.endTime ?? existing.endTime) as string | null;
        const calculated = calculateTotalHours(startTime, lunchStart, lunchEnd, endTime);
        if (calculated > 0) {
          updateData.totalHours = calculated;
        }
      }
    }

    const current = await db.timesheet.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "timesheet")),
      select: {
        approvalStatus: true,
        date: true,
        contractorId: true,
        machineryId: true,
        contractId: true,
        rateLabel: true,
      },
    });

    if (!current) {
      return NextResponse.json(
        { success: false, error: "Timesheet not found" },
        { status: 404 }
      );
    }

    if (current.approvalStatus === APPROVED && !isAdminUser(user)) {
      return NextResponse.json(
        { success: false, error: "Approved timesheets can only be modified by an admin" },
        { status: 403 }
      );
    }

    const approvalStatus = resolveApprovalStatusOnEdit(user, current.approvalStatus);
    updateData.approvalStatus = approvalStatus;
    updateData.approvedById = approvalStatus === APPROVED ? user.id : null;
    updateData.approvedAt = approvalStatus === APPROVED ? new Date() : null;

    // Re-stamp the rate snapshot when any billing-relevant field changes so
    // the stored rate always matches the work's date/contract/label.
    const billingChanged =
      data.date !== undefined ||
      data.contractorId !== undefined ||
      data.machineryId !== undefined ||
      data.contractId !== undefined ||
      data.rateLabel !== undefined;
    if (billingChanged) {
      const workDate = data.date ? new Date(data.date) : current.date;
      const contractorId = data.contractorId ?? current.contractorId;
      const machineryId = data.machineryId ?? current.machineryId;
      let contractId: string | null;
      if (data.contractId !== undefined) {
        contractId = data.contractId;
      } else if (data.date !== undefined || data.contractorId !== undefined) {
        // The date/contractor moved: re-discover the active contract unless
        // the existing contract still covers it.
        const active = await db.contractorContract.findFirst({
          where: {
            id: current.contractId ?? "__none__",
            contractorId,
            status: "ACTIVE",
            startDate: { lte: workDate },
            OR: [{ endDate: null }, { endDate: { gte: workDate } }],
          },
          select: { id: true },
        });
        contractId = active?.id ?? null;
      } else {
        contractId = current.contractId;
      }

      const machinery = machineryId
        ? await db.machinery.findUnique({
            where: { id: machineryId },
            select: { id: true, hourlyRate: true, dailyRate: true, monthlyRate: true, workHoursPerDay: true, contractDaysPerMonth: true },
          })
        : null;
      const resolved = await resolveRateForWork({
        client: db,
        contractId,
        machineryId,
        label: data.rateLabel !== undefined ? data.rateLabel : current.rateLabel,
        at: workDate,
        machinery,
      });
      updateData.contractId = contractId;
      updateData.contractRateId = resolved.contractRateId;
      updateData.rateLabel = resolved.label;
      updateData.rateAmount = resolved.hourlyRate > 0 ? resolved.hourlyRate : null;
    }

    const timesheet = await db.$transaction(async (tx) => {
      // Serialize against claim creation. Lock both ownership scopes in stable
      // order when a timesheet is reassigned between contractors.
      const contractorIds = [...new Set([current.contractorId, data.contractorId ?? current.contractorId])].sort();
      for (const contractorId of contractorIds) await lockContractor(tx, contractorId);

      const fresh = await tx.timesheet.findFirst({
        where: withScope({ id }, await buildAccessScope(user, "timesheet")),
        select: { contractorId: true, approvalStatus: true },
      });
      if (!fresh) throw new Error("TIMESHEET_NOT_FOUND");
      if (!contractorIds.includes(fresh.contractorId)) throw new Error("TIMESHEET_CONCURRENTLY_CHANGED");
      if (fresh.approvalStatus === APPROVED && !isAdminUser(user)) {
        throw new Error("APPROVED_TIMESHEET_REQUIRES_ADMIN");
      }
      const claimed = await tx.contractorClaimLine.findFirst({
        where: { timesheetId: id, claim: { status: { not: "VOID" } } },
        select: { id: true },
      });
      if (claimed) throw new Error("TIMESHEET_ALREADY_CLAIMED");

      const updated = await tx.timesheet.update({
        where: { id },
        data: updateData,
        include: {
          contractor: { select: { id: true, contractorName: true, contractorType: true } },
          machinery: { select: { id: true, machineryName: true, machineryType: true, plateNumber: true } },
        },
      });
      await tx.auditLog.create({
        data: {
          action: "UPDATE", entity: "Timesheet", entityId: updated.id,
          details: `Updated timesheet for ${updated.operatorName || "contractor"}`,
          userId: user.id,
        },
      });
      return updated;
    });

    return NextResponse.json({
      success: true,
      data: timesheet,
      message: "Timesheet updated successfully",
    });
  } catch (error) {
    if (error instanceof Error && error.message === "TIMESHEET_ALREADY_CLAIMED") return NextResponse.json({ success: false, error: "A timesheet included in a non-void claim cannot be modified" }, { status: 409 });
    if (error instanceof Error && error.message === "APPROVED_TIMESHEET_REQUIRES_ADMIN") return NextResponse.json({ success: false, error: "Approved timesheets can only be modified by an admin" }, { status: 403 });
    if (error instanceof Error && error.message === "TIMESHEET_NOT_FOUND") return NextResponse.json({ success: false, error: "Timesheet not found" }, { status: 404 });
    if (error instanceof Error && error.message === "TIMESHEET_CONCURRENTLY_CHANGED") return NextResponse.json({ success: false, error: "Timesheet changed concurrently; retry the update" }, { status: 409 });
    console.error("Update timesheet error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update timesheet" },
      { status: 500 }
    );
  }
}

// DELETE /api/timesheets/[id] - Delete timesheet
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "timesheets:delete");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;

    // Get timesheet info before deletion for audit log
    const timesheet = await db.timesheet.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "timesheet")),
      select: { operatorName: true, date: true, approvalStatus: true },
    });

    if (!timesheet) {
      return NextResponse.json(
        { success: false, error: "Timesheet not found" },
        { status: 404 }
      );
    }

    if (timesheet.approvalStatus === APPROVED && !isAdminUser(user)) {
      return NextResponse.json(
        { success: false, error: "Approved timesheets can only be deleted by an admin" },
        { status: 403 }
      );
    }

    await db.$transaction(async (tx) => {
      const current = await tx.timesheet.findUnique({
        where: { id },
        select: { contractorId: true, approvalStatus: true, operatorName: true },
      });
      if (!current) throw new Error("TIMESHEET_NOT_FOUND");
      await lockContractor(tx, current.contractorId);
      const claimed = await tx.contractorClaimLine.findFirst({
        where: { timesheetId: id, claim: { status: { not: "VOID" } } },
        select: { id: true },
      });
      if (claimed) throw new Error("TIMESHEET_ALREADY_CLAIMED");
      if (current.approvalStatus === APPROVED && !isAdminUser(user)) {
        throw new Error("APPROVED_TIMESHEET_REQUIRES_ADMIN");
      }
      await tx.auditLog.create({
        data: {
          action: "DELETE", entity: "Timesheet", entityId: id,
          details: `Deleted timesheet for ${current.operatorName || "contractor"}`,
          userId: user.id,
        },
      });
      await tx.timesheet.delete({ where: { id } });
    });

    return NextResponse.json({
      success: true,
      message: "Timesheet deleted successfully",
    });
  } catch (error) {
    if (error instanceof Error && error.message === "TIMESHEET_ALREADY_CLAIMED") return NextResponse.json({ success: false, error: "A timesheet included in a non-void claim cannot be deleted" }, { status: 409 });
    if (error instanceof Error && error.message === "APPROVED_TIMESHEET_REQUIRES_ADMIN") return NextResponse.json({ success: false, error: "Approved timesheets can only be deleted by an admin" }, { status: 403 });
    if (error instanceof Error && error.message === "TIMESHEET_NOT_FOUND") return NextResponse.json({ success: false, error: "Timesheet not found" }, { status: 404 });
    console.error("Delete timesheet error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete timesheet" },
      { status: 500 }
    );
  }
}
