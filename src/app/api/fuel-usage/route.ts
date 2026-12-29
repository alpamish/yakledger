import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { Prisma, FuelType } from "@prisma/client";
import { buildAccessScope, buildListScope, withScope, resolveApprovalStatusOnCreate, APPROVED } from "@/lib/access-control";
import { ensureSufficientStock, ensureContainerFuelTypeMatches, InsufficientStockError, lockFuelContainers } from "@/lib/fuel-stock";
import { computeFuelCharge, createFuelSettlement, InventoryError } from "@/services/machinery-charge.service";
import { fromMinor } from "@/lib/money";

const createFuelUsageSchema = z.object({
  contractorId: z.string().min(1, "Contractor is required"),
  machineryId: z.string().min(1, "Machinery is required"),
  fuelType: z.nativeEnum(FuelType),
  quantity: z.number().positive("Quantity must be positive"),
  unitPrice: z.number().min(0, "Unit price must be non-negative"),
  totalCost: z.number().min(0).optional(),
  date: z.string().min(1, "Date is required"),
  fuelStation: z.string().optional().nullable(),
  receiptAttachment: z.string().optional().nullable(),
  linkedExpenseId: z.string().optional().nullable(),
  containerId: z.string().min(1, "Source container is required"),
  billable: z.boolean().optional().default(false),
  // Optional per-unit charge override for a billable issue (defaults to cost).
  billingUnitPrice: z.number().min(0).optional().nullable(),
  notes: z.string().optional().nullable(),
});

// GET /api/fuel-usage - List fuel usage with filtering, pagination, sorting
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "fuelUsage:view");
    if ("status" in result) return result;
    const user = result.user;

    const { searchParams } = new URL(request.url);

    const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
    const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get("pageSize") || "10")));

    const search = searchParams.get("search") || undefined;
    const contractorId = searchParams.get("contractorId") || undefined;
    const machineryId = searchParams.get("machineryId") || undefined;
    const machineryType = searchParams.get("machineryType") || undefined;
    const fuelTypesParam = searchParams.get("fuelTypes");
    const fuelTypeFilters = fuelTypesParam ? fuelTypesParam.split(",").filter(Boolean) : undefined;
    const fuelTypes = fuelTypeFilters?.filter((value): value is FuelType => Object.values(FuelType).includes(value as FuelType));
    if (fuelTypeFilters && fuelTypes?.length !== fuelTypeFilters.length) {
      return NextResponse.json({ success: false, error: "Invalid fuel type filter" }, { status: 400 });
    }
    const approvalStatusParam = searchParams.get("approvalStatus");
    const approvalStatus = approvalStatusParam || undefined;
    const dateFrom = searchParams.get("dateFrom") || undefined;
    const dateTo = searchParams.get("dateTo") || undefined;

    const sortBy = searchParams.get("sortBy") || "date";
    const sortOrder = searchParams.get("sortOrder") || "desc";

    // Build dynamic where clause
    const where: Prisma.FuelUsageWhereInput = {};

    if (search) {
      where.OR = [
        { fuelStation: { contains: search } },
        { notes: { contains: search } },
        { contractor: { contractorName: { contains: search } } },
        { machinery: { machineryType: { contains: search } } },
        { machinery: { plateNumber: { contains: search } } },
      ];
    }

    if (contractorId) {
      where.contractorId = contractorId;
    }

    if (machineryId) {
      where.machineryId = machineryId;
    }

    if (machineryType) {
      where.machinery = { machineryType };
    }

    if (fuelTypes && fuelTypes.length > 0) {
      where.fuelType = { in: fuelTypes };
    }

    if (approvalStatus) {
      where.approvalStatus = approvalStatus as Prisma.StringFilter["equals"];
    }

    if (dateFrom || dateTo) {
      where.date = {};
      if (dateFrom) (where.date as Prisma.DateTimeFilter).gte = new Date(dateFrom);
      if (dateTo) (where.date as Prisma.DateTimeFilter).lte = new Date(dateTo + "T23:59:59.999Z");
    }

    // Validate sort field
    const validSortFields = ["date", "totalCost", "quantity", "createdAt"];
    const sortField = validSortFields.includes(sortBy) ? sortBy : "date";
    const order = sortOrder === "asc" ? "asc" : "desc";

    const [usageScope, contractorScope, machineryScope, expenseScope, fuelTransactionScope] = await Promise.all([
      buildListScope(user, "fuelUsage"),
      buildAccessScope(user, "contractor"),
      buildAccessScope(user, "machinery"),
      buildAccessScope(user, "expense"),
      buildAccessScope(user, "fuelTransaction"),
    ]);
    const scopedWhere = withScope(
      withScope(where, usageScope),
      {
        AND: [
          { contractor: { is: withScope({}, contractorScope) } },
          { OR: [{ machineryId: null }, { machinery: { is: withScope({}, machineryScope) } }] },
          { OR: [{ linkedExpenseId: null }, { linkedExpense: { is: withScope({}, expenseScope) } }] },
          { OR: [{ fuelTransactionId: null }, { fuelTransaction: { is: withScope({}, fuelTransactionScope) } }] },
        ],
      }
    );

    const [fuelUsages, total] = await Promise.all([
      db.fuelUsage.findMany({
        where: scopedWhere,
        include: {
          contractor: {
            select: { id: true, contractorName: true, contractorType: true },
          },
          machinery: {
            select: { id: true, machineryName: true, machineryType: true, plateNumber: true },
          },
          linkedExpense: {
            select: { id: true, title: true, amount: true, category: true },
          },
        },
        orderBy: { [sortField]: order },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.fuelUsage.count({ where: scopedWhere }),
    ]);

    const totalPages = Math.ceil(total / pageSize);

    return NextResponse.json({
      success: true,
      data: {
        data: fuelUsages,
        total,
        page,
        pageSize,
        totalPages,
      },
    });
  } catch (error) {
    console.error("Get fuel usage error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch fuel usage records" },
      { status: 500 }
    );
  }
}

// POST /api/fuel-usage - Create a new fuel usage record
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "fuelUsage:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = createFuelUsageSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Auto-calculate totalCost if not provided
    const totalCost = data.totalCost ?? (data.quantity * data.unitPrice);

    const includes = {
      contractor: {
        select: { id: true, contractorName: true, contractorType: true },
      },
      machinery: {
        select: { id: true, machineryName: true, machineryType: true, plateNumber: true },
      },
      linkedExpense: {
        select: { id: true, title: true, amount: true, category: true },
      },
      fuelTransaction: {
        select: { id: true, type: true, quantity: true, unitPrice: true, totalCost: true },
      },
    } as const;

    const fuelUsage = await db.$transaction(async (tx) => {
      const approvalStatus = resolveApprovalStatusOnCreate(user);

      const [contractor, machinery, container] = await Promise.all([
        tx.contractor.findFirst({
          where: withScope({ id: data.contractorId }, await buildAccessScope(user, "contractor")),
          select: { id: true },
        }),
        tx.machinery.findFirst({
          where: withScope({ id: data.machineryId }, await buildAccessScope(user, "machinery")),
          select: { id: true, assignedContractorId: true },
        }),
        tx.asset.findFirst({
          where: withScope({ id: data.containerId }, await buildAccessScope(user, "asset")),
          select: { id: true },
        }),
      ]);
      if (!contractor) throw new InventoryError("Contractor not found", 404);
      if (!machinery) throw new InventoryError("Machinery not found", 404);
      if (!container) throw new InventoryError("Fuel container not found", 404);
      if (machinery.assignedContractorId !== data.contractorId) {
        throw new InventoryError("Machinery does not belong to the selected contractor", 400);
      }
      await lockFuelContainers(tx, [data.containerId]);
      if (data.linkedExpenseId) {
        const expense = await tx.expense.findFirst({
          where: withScope({ id: data.linkedExpenseId }, await buildAccessScope(user, "expense")),
          select: { id: true },
        });
        if (!expense) throw new InventoryError("Linked expense not found", 404);
      }

      await ensureContainerFuelTypeMatches(tx, data.containerId, data.fuelType);
      await ensureSufficientStock(tx, data.containerId, data.quantity, data.fuelType);

      const aggregation = await tx.fuelTransaction.aggregate({
        where: { type: 'PURCHASE', fuelType: data.fuelType, containerId: data.containerId },
        _sum: { quantity: true, totalCost: true },
      });
      const totalQty = aggregation._sum?.quantity || 0;
      const purchaseCost = aggregation._sum?.totalCost || 0;
      const avgPrice = totalQty > 0 ? purchaseCost / totalQty : data.unitPrice;

      // A billable issue carries its charge snapshot on the fuel row and
      // materializes one PENDING settlement for the contractor claim.
      const charge = data.billable
        ? computeFuelCharge(
            data.billingUnitPrice,
            null,
            avgPrice,
            data.quantity,
            avgPrice * data.quantity
          )
        : null;

      const fuelTxn = await tx.fuelTransaction.create({
        data: {
          type: 'ISSUE',
          fuelType: data.fuelType,
          quantity: data.quantity,
          unitPrice: avgPrice,
          totalCost: avgPrice * data.quantity,
          billingUnitPrice:
            charge && data.billingUnitPrice != null && data.billingUnitPrice > 0
              ? data.billingUnitPrice
              : charge
                ? avgPrice
                : null,
          billingTotal: charge ? fromMinor(charge.chargeMinor) : null,
          containerId: data.containerId,
          contractorId: data.contractorId,
          machineryId: data.machineryId ?? null,
          date: new Date(data.date),
          createdBy: user.id,
        },
      });

      if (charge && data.machineryId) {
        await createFuelSettlement(
          {
            fuelTransactionId: fuelTxn.id,
            machineryId: data.machineryId,
            contractorId: data.contractorId,
            chargeMinor: charge.chargeMinor,
            userId: user.id,
          },
          tx
        );
      }

      const createdUsage = await tx.fuelUsage.create({
        data: {
          contractorId: data.contractorId,
          machineryId: data.machineryId,
          fuelType: data.fuelType,
          quantity: data.quantity,
          unitPrice: data.unitPrice,
          totalCost,
          date: new Date(data.date),
          fuelStation: data.fuelStation ?? null,
          receiptAttachment: data.receiptAttachment ?? null,
          linkedExpenseId: data.linkedExpenseId ?? null,
          fuelTransactionId: fuelTxn.id,
          billable: data.billable,
          notes: data.notes ?? null,
          createdBy: user.id,
          approvalStatus,
          approvedById: approvalStatus === APPROVED ? user.id : null,
          approvedAt: approvalStatus === APPROVED ? new Date() : null,
        },
        include: includes,
      });
      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "FuelUsage",
          entityId: createdUsage.id,
          details: `Created fuel usage record: ${data.quantity} ${data.fuelType} for AFN ${totalCost} (deducted from container)`,
          userId: user.id,
        },
      });
      return createdUsage;
    });

    return NextResponse.json(
      {
        success: true,
        data: fuelUsage,
        message: "Fuel usage record created successfully",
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
    console.error("Create fuel usage error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create fuel usage record" },
      { status: 500 }
    );
  }
}
