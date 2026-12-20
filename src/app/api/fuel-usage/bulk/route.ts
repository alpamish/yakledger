import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { resolveApprovalStatusOnCreate, APPROVED, buildAccessScope, withScope } from "@/lib/access-control";
import { ensureSufficientStock, ensureContainerFuelTypeMatches, lockFuelContainer, InsufficientStockError } from "@/lib/fuel-stock";
import { InventoryError } from "@/services/machinery-charge.service";

const FUEL_TYPE_VALUES = [
  "DIESEL", "GASOLINE", "LPG", "CNG", "OTHER",
] as const;

const bulkRecordSchema = z.object({
  contractorId: z.string().min(1, "Contractor is required"),
  machineryId: z.string().min(1, "Machinery is required"),
  fuelType: z.enum(FUEL_TYPE_VALUES),
  quantity: z.number().positive("Quantity must be positive"),
  unitPrice: z.number().min(0, "Unit price must be non-negative"),
  date: z.string().min(1, "Date is required"),
  fuelStation: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

const bulkCreateSchema = z.object({
  records: z.array(bulkRecordSchema).min(1, "At least one record is required"),
  containerId: z.string().min(1, "Source container is required"),
});

export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "fuelUsage:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = bulkCreateSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const { records, containerId } = parsed.data;

    const includes = {
      contractor: {
        select: { id: true, contractorName: true, contractorType: true },
      },
      machinery: {
        select: { id: true, machineryName: true, machineryType: true, plateNumber: true },
      },
    } as const;

    const created = await db.$transaction(async (tx) => {
      // Enforce the caller's record ownership on every referenced resource:
      // the bulk path must not bypass the per-record scope checks that
      // POST /api/fuel-usage performs.
      const [assetScope, contractorScope, machineryScope] = await Promise.all([
        buildAccessScope(user, "asset"),
        buildAccessScope(user, "contractor"),
        buildAccessScope(user, "machinery"),
      ]);
      const container = await tx.asset.findFirst({
        where: withScope({ id: containerId }, assetScope),
        select: { id: true },
      });
      if (!container) throw new InventoryError("Fuel container not found", 404);

      const contractorIds = Array.from(new Set(records.map((r) => r.contractorId)));
      const machineryIds = Array.from(new Set(records.map((r) => r.machineryId)));
      const contractors: { id: string }[] = await tx.contractor.findMany({
        where: withScope({ id: { in: contractorIds } }, contractorScope),
        select: { id: true },
      });
      const machineries: { id: string; assignedContractorId: string | null }[] =
        await tx.machinery.findMany({
          where: withScope({ id: { in: machineryIds } }, machineryScope),
          select: { id: true, assignedContractorId: true },
        });
      const allowedContractors = new Set(contractors.map((c) => c.id));
      const machineryById = new Map(machineries.map((m) => [m.id, m]));
      for (const record of records) {
        if (!allowedContractors.has(record.contractorId)) {
          throw new InventoryError("Contractor not found", 404);
        }
        const machinery = machineryById.get(record.machineryId);
        if (!machinery) throw new InventoryError("Machinery not found", 404);
        if (machinery.assignedContractorId !== record.contractorId) {
          throw new InventoryError(
            "Machinery does not belong to the selected contractor",
            400
          );
        }
      }

      // Every record draws on the same container, so take its row lock once up
      // front: the whole batch is serialized against concurrent issues.
      await lockFuelContainer(tx, containerId);

      // Resolve the average purchase price per fuel type (records may mix fuel types).
      const fuelTypes = Array.from(new Set(records.map((r) => r.fuelType)));
      const avgPriceByType: Record<string, number> = {};
      if (fuelTypes.length > 0) {
        const aggregations = await tx.fuelTransaction.groupBy({
          by: ["fuelType"],
          where: { type: 'PURCHASE', containerId, fuelType: { in: fuelTypes } },
          _sum: { quantity: true, totalCost: true },
        });
        for (const a of aggregations) {
          const totalQty = a._sum?.quantity || 0;
          const purchaseCost = a._sum?.totalCost || 0;
          avgPriceByType[a.fuelType] = totalQty > 0 ? purchaseCost / totalQty : 0;
        }
      }

      const results: Awaited<ReturnType<typeof tx.fuelUsage.create>>[] = [];
      const approvalStatus = resolveApprovalStatusOnCreate(user);
      const approvedById = approvalStatus === APPROVED ? user.id : null;
      const approvedAt = approvalStatus === APPROVED ? new Date() : null;
      for (const record of records) {
        const totalCost = record.quantity * record.unitPrice;

        await ensureContainerFuelTypeMatches(tx, containerId, record.fuelType);
        await ensureSufficientStock(tx, containerId, record.quantity, record.fuelType);

        const avgPrice = avgPriceByType[record.fuelType] ?? 0;
        const fuelTxn = await tx.fuelTransaction.create({
          data: {
            type: 'ISSUE',
            fuelType: record.fuelType,
            quantity: record.quantity,
            unitPrice: avgPrice || record.unitPrice,
            totalCost: (avgPrice || record.unitPrice) * record.quantity,
            containerId,
            contractorId: record.contractorId,
            machineryId: record.machineryId ?? null,
            date: new Date(record.date),
            createdBy: user.id,
          },
        });

        const fuelUsage = await tx.fuelUsage.create({
          data: {
            contractorId: record.contractorId,
            machineryId: record.machineryId,
            fuelType: record.fuelType,
            quantity: record.quantity,
            unitPrice: record.unitPrice,
            totalCost,
            date: new Date(record.date),
            fuelStation: record.fuelStation ?? null,
            fuelTransactionId: fuelTxn.id,
            notes: record.notes ?? null,
            createdBy: user.id,
            approvalStatus,
            approvedById,
            approvedAt,
          },
          include: includes,
        });
        results.push(fuelUsage);
      }

      // One audit log for the bulk operation, committed atomically with it.
      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "FuelUsage",
          entityId: `bulk-${results[0]?.id ?? "unknown"}`,
          details: `Bulk created ${results.length} fuel usage records (deducted from container)`,
          userId: user.id,
        },
      });

      return results;
    });

    return NextResponse.json(
      {
        success: true,
        data: { created: created.length, records: created },
        message: `${created.length} fuel usage records created successfully`,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof InsufficientStockError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Bulk create fuel usage error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create fuel usage records" },
      { status: 500 }
    );
  }
}
