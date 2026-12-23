import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { AssetCategory, AssetStatus, FuelType, FuelTransactionType } from "@prisma/client";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, buildListScope, withScope } from "@/lib/access-control";

class AssetReferenceScopeError extends Error {}

const updateAssetSchema = z.object({
  name: z.string().min(1).optional(),
  category: z.nativeEnum(AssetCategory).optional(),
  purchaseDate: z.string().optional(),
  purchasePrice: z.coerce.number().min(0).optional(),
  currentValue: z.coerce.number().min(0).optional(),
  quantity: z.coerce.number().int().min(1).optional(),
  serialNumber: z.string().optional().nullable(),
  plateNumber: z.string().optional().nullable(),
  assignedToId: z.string().optional().nullable(),
  status: z.nativeEnum(AssetStatus).optional(),
  notes: z.string().optional().nullable(),
  images: z.string().optional().nullable(),
  fuelType: z.nativeEnum(FuelType).optional().nullable(),
  fuelCapacity: z.coerce.number().min(0).optional().nullable(),
  fuelLocation: z.string().optional().nullable(),
  isMainContainer: z.boolean().optional(),
});

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "assets:view");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const [employeeScope, maintenanceScope, assetLogScope, fuelTransactionScope] = await Promise.all([
      buildAccessScope(user, "employee"),
      buildAccessScope(user, "maintenance"),
      buildListScope(user, "assetLog"),
      buildAccessScope(user, "fuelTransaction"),
    ]);
    const asset = await db.asset.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "asset")),
      include: {
        assignedTo: { select: { id: true, fullName: true, jobTitle: true } },
        maintenanceRecords: {
          where: maintenanceScope,
          orderBy: { serviceDate: "desc" },
          include: { creator: { select: { id: true, name: true } } },
        },
        assetLogs: {
          where: assetLogScope,
          orderBy: { date: "desc" },
          take: 20,
          include: { operator: { select: { id: true, fullName: true } } },
        },
        fuelTransactions: {
          where: withScope({ type: FuelTransactionType.ISSUE }, fuelTransactionScope),
          orderBy: { date: "desc" },
          take: 20,
        },
        _count: {
          select: {
            maintenanceRecords: { where: maintenanceScope },
            assetLogs: { where: assetLogScope },
            fuelTransactions: { where: fuelTransactionScope },
          },
        },
      },
    });

    if (!asset) {
      return NextResponse.json({ success: false, error: "Asset not found" }, { status: 404 });
    }

    const visibleEmployees = await db.employee.findMany({
      where: employeeScope,
      select: { id: true },
    });
    const visibleEmployeeIds = new Set(visibleEmployees.map((employee) => employee.id));
    const safeAsset = {
      ...asset,
      assignedTo: asset.assignedTo && visibleEmployeeIds.has(asset.assignedTo.id)
        ? asset.assignedTo
        : null,
      assetLogs: asset.assetLogs.map((log) => ({
        ...log,
        operator: log.operator && visibleEmployeeIds.has(log.operator.id)
          ? log.operator
          : null,
      })),
    };

    return NextResponse.json({ success: true, data: safeAsset });
  } catch (error) {
    console.error("Get asset error:", error);
    return NextResponse.json({ success: false, error: "Failed to fetch asset" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "assets:edit");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const existing = await db.asset.findFirst({
      where: withScope({ id }, await buildAccessScope(user, "asset")),
      select: { id: true },
    });
    if (!existing) return NextResponse.json({ success: false, error: "Asset not found" }, { status: 404 });

    const body = await request.json();
    const parsed = updateAssetSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: parsed.error.issues.map((i) => i.message).join(", ") }, { status: 400 });
    }

    const data = parsed.data;
    const updateData: Record<string, unknown> = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.category !== undefined) updateData.category = data.category;
    if (data.purchaseDate !== undefined) updateData.purchaseDate = new Date(data.purchaseDate);
    if (data.purchasePrice !== undefined) updateData.purchasePrice = data.purchasePrice;
    if (data.currentValue !== undefined) updateData.currentValue = data.currentValue;
    if (data.quantity !== undefined) updateData.quantity = data.quantity;
    if (data.serialNumber !== undefined) updateData.serialNumber = data.serialNumber ?? null;
    if (data.plateNumber !== undefined) updateData.plateNumber = data.plateNumber ?? null;
    if (data.assignedToId !== undefined) updateData.assignedToId = data.assignedToId ?? null;
    if (data.status !== undefined) updateData.status = data.status;
    if (data.notes !== undefined) updateData.notes = data.notes ?? null;
    if (data.images !== undefined) updateData.images = data.images ?? null;
    if (data.fuelType !== undefined) updateData.fuelType = data.fuelType ?? null;
    if (data.fuelCapacity !== undefined) updateData.fuelCapacity = data.fuelCapacity ?? null;
    if (data.fuelLocation !== undefined) updateData.fuelLocation = data.fuelLocation ?? null;
    if (data.isMainContainer !== undefined) updateData.isMainContainer = data.isMainContainer;

    const employeeScope = await buildAccessScope(user, "employee");
    const asset = await db.$transaction(async (tx) => {
      if (data.assignedToId) {
        const employee = await tx.employee.findFirst({
          where: withScope({ id: data.assignedToId }, employeeScope),
          select: { id: true },
        });
        if (!employee) throw new AssetReferenceScopeError("Assigned employee not found");
      }
      const updated = await tx.asset.update({
        where: { id },
        data: updateData,
        include: { assignedTo: { select: { id: true, fullName: true, jobTitle: true } } },
      });
      await tx.auditLog.create({
        data: { action: "UPDATE", entity: "Asset", entityId: id, details: `Updated asset: ${updated.name}`, userId: user.id },
      });
      return updated;
    });

    const visibleEmployees = await db.employee.findMany({
      where: employeeScope,
      select: { id: true },
    });
    const visibleEmployeeIds = new Set(visibleEmployees.map((employee) => employee.id));
    const safeAsset = {
      ...asset,
      assignedTo: asset.assignedTo && visibleEmployeeIds.has(asset.assignedTo.id)
        ? asset.assignedTo
        : null,
    };

    return NextResponse.json({ success: true, data: safeAsset, message: "Asset updated successfully" });
  } catch (error) {
    if (error instanceof AssetReferenceScopeError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    }
    console.error("Update asset error:", error);
    return NextResponse.json({ success: false, error: "Failed to update asset" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requirePermission(request, "assets:delete");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const assetScope = await buildAccessScope(user, "asset");
    const deleted = await db.$transaction(async (tx) => {
      const existing = await tx.asset.findFirst({
        where: withScope({ id }, assetScope),
        select: { id: true, name: true },
      });
      if (!existing) return false;

      await tx.asset.delete({ where: { id: existing.id } });
      await tx.auditLog.create({
        data: {
          action: "DELETE",
          entity: "Asset",
          entityId: existing.id,
          details: `Deleted asset: ${existing.name}`,
          userId: user.id,
        },
      });
      return true;
    });
    if (!deleted) return NextResponse.json({ success: false, error: "Asset not found" }, { status: 404 });

    return NextResponse.json({ success: true, message: "Asset deleted successfully" });
  } catch (error) {
    console.error("Delete asset error:", error);
    return NextResponse.json({ success: false, error: "Failed to delete asset" }, { status: 500 });
  }
}
