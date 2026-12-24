import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { lockContractor } from "@/services/contractor-ledger.service";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "timesheets:approve");
    if ("status" in result) return result;
    const user = result.user;
    const { id } = await params;
    const timesheetScope = await buildAccessScope(user, "timesheet");

    // Resolve the lock key under the caller's record scope, then serialize
    // approval with claim creation and timesheet reassignment. Re-read under
    // the same scope after acquiring the lock so stale reads or scope changes
    // cannot approve a foreign or moved row.
    const initial = await db.timesheet.findFirst({
      where: withScope({ id }, timesheetScope),
      select: { contractorId: true },
    });
    if (!initial) {
      return NextResponse.json(
        { success: false, error: "Timesheet not found" },
        { status: 404 }
      );
    }

    const updated = await db.$transaction(async (tx) => {
      await lockContractor(tx, initial.contractorId);
      const current = await tx.timesheet.findFirst({
        where: withScope({ id }, timesheetScope),
        select: { contractorId: true, approvedBy: true, approvalStatus: true },
      });
      if (!current) throw new Error("TIMESHEET_NOT_FOUND");
      if (current.contractorId !== initial.contractorId) {
        throw new Error("TIMESHEET_CONCURRENTLY_CHANGED");
      }
      if (current.approvalStatus === "APPROVED" || current.approvedBy) {
        throw new Error("TIMESHEET_ALREADY_APPROVED");
      }

      const row = await tx.timesheet.update({
        where: { id },
        data: {
          approvedBy: user.id,
          approvedById: user.id,
          approvedAt: new Date(),
          approvalStatus: "APPROVED",
          approvalNote: null,
        },
        include: {
          contractor: {
            select: { id: true, contractorName: true, contractorType: true },
          },
          machinery: {
            select: { id: true, machineryName: true, machineryType: true, plateNumber: true },
          },
          approver: {
            select: { id: true, name: true },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          action: "APPROVE",
          entity: "Timesheet",
          entityId: id,
          details: `Approved timesheet for ${row.operatorName || "contractor"}`,
          userId: user.id,
        },
      });
      return row;
    });

    return NextResponse.json({
      success: true,
      data: updated,
      message: "Timesheet approved successfully",
    });
  } catch (error) {
    if (error instanceof Error && error.message === "TIMESHEET_NOT_FOUND") {
      return NextResponse.json({ success: false, error: "Timesheet not found" }, { status: 404 });
    }
    if (error instanceof Error && error.message === "TIMESHEET_ALREADY_APPROVED") {
      return NextResponse.json({ success: false, error: "Timesheet is already approved" }, { status: 409 });
    }
    if (error instanceof Error && error.message === "TIMESHEET_CONCURRENTLY_CHANGED") {
      return NextResponse.json({ success: false, error: "Timesheet changed concurrently; retry approval" }, { status: 409 });
    }
    console.error("Approve timesheet error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to approve timesheet" },
      { status: 500 }
    );
  }
}
