import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, buildListScope, withScope, resolveApprovalStatusOnEdit, APPROVED } from "@/lib/access-control";

const updateAssetLogSchema = z.object({
  date: z.string().optional(),
  startTime: z.string().optional().nullable(),
  endTime: z.string().optional().nullable(),
  operatorId: z.string().optional().nullable(),
  startOdometer: z.coerce.number().min(0).optional().nullable(),
  endOdometer: z.coerce.number().min(0).optional().nullable(),
  distanceTraveled: z.coerce.number().min(0).optional().nullable(),
  engineHoursStart: z.coerce.number().min(0).optional().nullable(),
  engineHoursEnd: z.coerce.number().min(0).optional().nullable(),
  engineHoursUsed: z.coerce.number().min(0).optional().nullable(),
  fuelConsumed: z.coerce.number().min(0).optional().nullable(),
  workSite: z.string().optional().nullable(),
  project: z.string().optional().nullable(),
  conditions: z.string().optional().nullable(),
  issues: z.string().optional().nullable(),
  status: z.string().optional().nullable(),
  remarks: z.string().optional().nullable(),
});

const approveSchema = z.object({
  status: z.enum(["APPROVED", "REJECTED"]),
});

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "assets:view");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const [employeeScope, assetScope] = await Promise.all([
      buildAccessScope(user, "employee"),
      buildAccessScope(user, "asset"),
    ]);
    const log = await db.assetLog.findFirst({
      where: withScope({ id }, await buildListScope(user, "assetLog")),
      include: {
        asset: { select: { id: true, name: true, category: true, plateNumber: true } },
        operator: { select: { id: true, fullName: true } },
        approvedBy: { select: { id: true, name: true } },
      },
    });
    if (!log) return NextResponse.json({ success: false, error: "Asset log not found" }, { status: 404 });
    const [visibleEmployees, visibleAssets] = await Promise.all([
      db.employee.findMany({ where: employeeScope, select: { id: true } }),
      db.asset.findMany({ where: assetScope, select: { id: true } }),
    ]);
    const visibleEmployeeIds = new Set(visibleEmployees.map((employee) => employee.id));
    const visibleAssetIds = new Set(visibleAssets.map((asset) => asset.id));
    const safeLog = {
      ...log,
      operator: log.operator && visibleEmployeeIds.has(log.operator.id) ? log.operator : null,
      asset: log.asset && visibleAssetIds.has(log.asset.id) ? log.asset : null,
    };
    return NextResponse.json({ success: true, data: safeLog });
  } catch (error) {
    console.error("Get asset log error:", error);
    return NextResponse.json({ success: false, error: "Failed to fetch asset log" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "assets:edit");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const existing = await db.assetLog.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "assetLog")),
      select: {
        startOdometer: true,
        endOdometer: true,
        engineHoursStart: true,
        engineHoursEnd: true,
        approvalStatus: true,
      },
    });
    if (!existing) return NextResponse.json({ success: false, error: "Asset log not found" }, { status: 404 });

    const body = await request.json();
    const parsed = updateAssetLogSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: parsed.error.issues.map((i) => i.message).join(", ") }, { status: 400 });
    }

    const data = parsed.data;
    const updateData: Record<string, unknown> = {};

    if (data.date !== undefined) updateData.date = new Date(data.date);
    if (data.startTime !== undefined) updateData.startTime = data.startTime ?? null;
    if (data.endTime !== undefined) updateData.endTime = data.endTime ?? null;
    if (data.operatorId !== undefined) {
      if (data.operatorId) {
        const employeeScope = await buildAccessScope(user, "employee");
        const operator = await db.employee.findFirst({
          where: withScope({ id: data.operatorId }, employeeScope),
          select: { id: true },
        });
        if (!operator) {
          return NextResponse.json({ success: false, error: "Operator not found" }, { status: 404 });
        }
      }
      updateData.operatorId = data.operatorId ?? null;
    }
    if (data.startOdometer !== undefined) updateData.startOdometer = data.startOdometer ?? null;
    if (data.endOdometer !== undefined) updateData.endOdometer = data.endOdometer ?? null;

    const start = data.startOdometer !== undefined ? data.startOdometer : existing.startOdometer;
    const end = data.endOdometer !== undefined ? data.endOdometer : existing.endOdometer;
    if (data.distanceTraveled !== undefined) {
      updateData.distanceTraveled = data.distanceTraveled ?? null;
    } else if (start !== null && start !== undefined && end !== null && end !== undefined) {
      updateData.distanceTraveled = (end as number) - (start as number);
    }

    if (data.engineHoursStart !== undefined) updateData.engineHoursStart = data.engineHoursStart ?? null;
    if (data.engineHoursEnd !== undefined) updateData.engineHoursEnd = data.engineHoursEnd ?? null;

    const engStart = data.engineHoursStart !== undefined ? data.engineHoursStart : existing.engineHoursStart;
    const engEnd = data.engineHoursEnd !== undefined ? data.engineHoursEnd : existing.engineHoursEnd;
    if (data.engineHoursUsed !== undefined) {
      updateData.engineHoursUsed = data.engineHoursUsed ?? null;
    } else if (engStart !== null && engStart !== undefined && engEnd !== null && engEnd !== undefined) {
      updateData.engineHoursUsed = (engEnd as number) - (engStart as number);
    }

    if (data.fuelConsumed !== undefined) updateData.fuelConsumed = data.fuelConsumed ?? null;
    if (data.workSite !== undefined) updateData.workSite = data.workSite ?? null;
    if (data.project !== undefined) updateData.project = data.project ?? null;
    if (data.conditions !== undefined) updateData.conditions = data.conditions ?? null;
    if (data.issues !== undefined) updateData.issues = data.issues ?? null;
    if (data.status !== undefined) updateData.status = data.status;
    if (data.remarks !== undefined) updateData.remarks = data.remarks ?? null;

    const approvalStatus = resolveApprovalStatusOnEdit(user, existing.approvalStatus);
    updateData.approvalStatus = approvalStatus;
    updateData.approvedById = approvalStatus === APPROVED ? user.id : null;
    updateData.approvedAt = approvalStatus === APPROVED ? new Date() : null;

    const log = await db.assetLog.update({
      where: { id },
      data: updateData,
      include: {
        asset: { select: { id: true, name: true, category: true, plateNumber: true } },
        operator: { select: { id: true, fullName: true } },
        approvedBy: { select: { id: true, name: true } },
      },
    });

    await db.auditLog.create({
      data: { action: "UPDATE", entity: "AssetLog", entityId: id, details: `Updated asset log`, userId: user.id },
    });

    const [employeeScope, assetScope] = await Promise.all([
      buildAccessScope(user, "employee"),
      buildAccessScope(user, "asset"),
    ]);
    const [visibleEmployees, visibleAssets] = await Promise.all([
      db.employee.findMany({ where: employeeScope, select: { id: true } }),
      db.asset.findMany({ where: assetScope, select: { id: true } }),
    ]);
    const visibleEmployeeIds = new Set(visibleEmployees.map((employee) => employee.id));
    const visibleAssetIds = new Set(visibleAssets.map((asset) => asset.id));
    const safeLog = {
      ...log,
      operator: log.operator && visibleEmployeeIds.has(log.operator.id) ? log.operator : null,
      asset: log.asset && visibleAssetIds.has(log.asset.id) ? log.asset : null,
    };

    return NextResponse.json({ success: true, data: safeLog, message: "Asset log updated successfully" });
  } catch (error) {
    console.error("Update asset log error:", error);
    return NextResponse.json({ success: false, error: "Failed to update asset log" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "assets:edit");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const existing = await db.assetLog.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "assetLog")),
      select: { id: true },
    });
    if (!existing) return NextResponse.json({ success: false, error: "Asset log not found" }, { status: 404 });

    const body = await request.json();
    const parsed = approveSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: parsed.error.issues.map((i) => i.message).join(", ") }, { status: 400 });
    }

    const log = await db.assetLog.update({
      where: { id },
      data: {
        status: parsed.data.status,
        approvalStatus: parsed.data.status,
        approvedById: user.id,
        approvedAt: new Date(),
        approvalNote: parsed.data.status === "REJECTED" ? "Rejected via asset log review" : null,
      },
      include: {
        asset: { select: { id: true, name: true, category: true, plateNumber: true } },
        operator: { select: { id: true, fullName: true } },
        approvedBy: { select: { id: true, name: true } },
      },
    });

    await db.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "AssetLog",
        entityId: id,
        details: `Log ${parsed.data.status === "APPROVED" ? "approved" : "rejected"}`,
        userId: user.id,
      },
    });

    const employeeScope = await buildAccessScope(user, "employee");
    const visibleEmployees = await db.employee.findMany({
      where: employeeScope,
      select: { id: true },
    });
    const visibleEmployeeIds = new Set(visibleEmployees.map((employee) => employee.id));
    const safeLog = {
      ...log,
      operator: log.operator && visibleEmployeeIds.has(log.operator.id) ? log.operator : null,
    };

    return NextResponse.json({ success: true, data: safeLog, message: `Log ${parsed.data.status === "APPROVED" ? "approved" : "rejected"} successfully` });
  } catch (error) {
    console.error("Approve asset log error:", error);
    return NextResponse.json({ success: false, error: "Failed to update log status" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "assets:delete");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const assetLogScope = await buildAccessScope(user, "assetLog");
    const deleted = await db.$transaction(async (tx) => {
      const existing = await tx.assetLog.findFirst({
        where: withScope({ id }, assetLogScope),
        select: { id: true },
      });
      if (!existing) return false;

      await tx.assetLog.delete({ where: { id: existing.id } });
      await tx.auditLog.create({
        data: {
          action: "DELETE",
          entity: "AssetLog",
          entityId: existing.id,
          details: "Deleted asset log",
          userId: user.id,
        },
      });
      return true;
    });
    if (!deleted) return NextResponse.json({ success: false, error: "Asset log not found" }, { status: 404 });

    return NextResponse.json({ success: true, message: "Asset log deleted successfully" });
  } catch (error) {
    console.error("Delete asset log error:", error);
    return NextResponse.json({ success: false, error: "Failed to delete asset log" }, { status: 500 });
  }
}
