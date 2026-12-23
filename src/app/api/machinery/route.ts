import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireAnyPermission, requirePermission } from "@/lib/permissions";
import { Prisma, MachineryStatus, FuelType } from "@prisma/client";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { createInitialAssignment } from "@/services/machinery-assignment.service";

const createMachinerySchema = z.object({
  machineryName: z.string().min(1, "Machinery name is required"),
  machineryType: z.string().min(1, "Machinery type is required"),
  plateNumber: z.string().optional().nullable(),
  model: z.string().optional().nullable(),
  driverName: z.string().optional().nullable(),
  driverFatherName: z.string().optional().nullable(),
  driverPhoneNumber: z.string().optional().nullable(),
  driverNationalId: z.string().optional().nullable(),
  status: z.nativeEnum(MachineryStatus).refine((value) => value !== MachineryStatus.ARCHIVED, "New machinery cannot be archived").default(MachineryStatus.OPERATIONAL),
  assignedContractorId: z.string().min(1, "Contractor is required"),
  fuelType: z.nativeEnum(FuelType).default(FuelType.DIESEL),
  hourlyConsumptionRate: z.number().min(0).default(0),
  hourlyRate: z.number().min(0).default(0),
  dailyRate: z.number().min(0).default(0),
  monthlyRate: z.number().min(0).default(0),
  contractDaysPerMonth: z.number().int().min(1).max(31).default(28),
  workHoursPerDay: z.number().int().min(1).max(24).default(9),
  contractStartDate: z.string().optional().nullable(),
  contractEndDate: z.string().optional().nullable(),
  ownershipType: z
    .enum(["COMPANY", "CONTRACTOR_OWNED", "RENTED", "LEASED"])
    .default("COMPANY"),
  rentalRate: z.number().min(0).optional().nullable(),
  rentalRateType: z.enum(["DAILY", "MONTHLY"]).optional().nullable(),
  rentalStartDate: z.string().optional().nullable(),
  rentalEndDate: z.string().optional().nullable(),
  meterJumpThreshold: z.number().min(0).optional().nullable(),
}).superRefine((data, ctx) => {
  if (data.hourlyRate <= 0 && data.dailyRate <= 0 && data.monthlyRate <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["monthlyRate"],
      message: "At least one rate (hourly, daily, or monthly) is required",
    });
  }
});

// GET /api/machinery - List machinery with filtering, pagination, sorting
export async function GET(request: NextRequest) {
  try {
    const result = await requireAnyPermission(request, ["machinery:view", "content:machinery"]);
    if ("status" in result) return result;
    const user = result.user;

    const { searchParams } = new URL(request.url);

    const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
    const pageSize = Math.min(1000, Math.max(1, parseInt(searchParams.get("pageSize") || "10")));

    const search = searchParams.get("search") || undefined;
    const statusesParam = searchParams.get("statuses");
    const statusFilters = statusesParam ? statusesParam.split(",").filter(Boolean) : undefined;
    const statuses = statusFilters?.filter((value): value is MachineryStatus => Object.values(MachineryStatus).includes(value as MachineryStatus));
    if (statusFilters && statuses?.length !== statusFilters.length) {
      return NextResponse.json({ success: false, error: "Invalid machinery status filter" }, { status: 400 });
    }
    const assignedContractorId = searchParams.get("assignedContractorId") || undefined;
    const machineryType = searchParams.get("machineryType") || undefined;
    const fuelTypesParam = searchParams.get("fuelTypes");
    const fuelTypeFilters = fuelTypesParam ? fuelTypesParam.split(",").filter(Boolean) : undefined;
    const fuelTypes = fuelTypeFilters?.filter((value): value is FuelType => Object.values(FuelType).includes(value as FuelType));
    if (fuelTypeFilters && fuelTypes?.length !== fuelTypeFilters.length) {
      return NextResponse.json({ success: false, error: "Invalid fuel type filter" }, { status: 400 });
    }

    const sortBy = searchParams.get("sortBy") || "createdAt";
    const sortOrder = searchParams.get("sortOrder") || "desc";

    // Build dynamic where clause
    const where: Prisma.MachineryWhereInput = {};

    if (search) {
      where.OR = [
        { machineryName: { contains: search } },
        { plateNumber: { contains: search } },
        { model: { contains: search } },
        { driverName: { contains: search } },
        { assignedContractor: { contractorName: { contains: search } } },
      ];
    }

    if (statuses && statuses.length > 0) {
      where.status = { in: statuses };
    }

    if (assignedContractorId) {
      where.assignedContractorId = assignedContractorId;
    }

    if (machineryType) {
      where.machineryType = machineryType;
    }

    if (fuelTypes && fuelTypes.length > 0) {
      where.fuelType = { in: fuelTypes };
    }

    // Validate sort field
    const validSortFields = ["createdAt", "machineryName", "machineryType", "status", "updatedAt"];
    const sortField = validSortFields.includes(sortBy) ? sortBy : "createdAt";
    const order = sortOrder === "asc" ? "asc" : "desc";

    const scopedWhere = withScope(where, await buildAccessScope(user, "machinery"));

    const [machinery, total] = await Promise.all([
      db.machinery.findMany({
        where: scopedWhere,
        include: {
          assignedContractor: {
            select: { id: true, contractorName: true, contractorType: true },
          },
          _count: {
            select: { timesheets: true, fuelUsages: true },
          },
        },
        orderBy: { [sortField]: order },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.machinery.count({ where: scopedWhere }),
    ]);

    const totalPages = Math.ceil(total / pageSize);

    return NextResponse.json({
      success: true,
      data: {
        data: machinery,
        total,
        page,
        pageSize,
        totalPages,
      },
    });
  } catch (error) {
    console.error("Get machinery error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch machinery" },
      { status: 500 }
    );
  }
}

// POST /api/machinery - Create a new machinery
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "machinery:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = createMachinerySchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const data = parsed.data;

    const machinery = await db.$transaction(async (tx) => {
      const created = await tx.machinery.create({
        data: {
          machineryName: data.machineryName,
          machineryType: data.machineryType,
          plateNumber: data.plateNumber ?? null,
          model: data.model ?? null,
          driverName: data.driverName ?? null,
          driverFatherName: data.driverFatherName ?? null,
          driverPhoneNumber: data.driverPhoneNumber ?? null,
          driverNationalId: data.driverNationalId ?? null,
          status: data.status,
          assignedContractorId: data.assignedContractorId,
          fuelType: data.fuelType,
          hourlyConsumptionRate: data.hourlyConsumptionRate,
          hourlyRate: data.hourlyRate,
          dailyRate: data.dailyRate,
          monthlyRate: data.monthlyRate,
          contractDaysPerMonth: data.contractDaysPerMonth,
          workHoursPerDay: data.workHoursPerDay,
          contractStartDate: data.contractStartDate ? new Date(data.contractStartDate) : null,
          contractEndDate: data.contractEndDate ? new Date(data.contractEndDate) : null,
          ownershipType: data.ownershipType,
          rentalRate: data.rentalRate ?? null,
          rentalRateType: data.rentalRateType ?? null,
          rentalStartDate: data.rentalStartDate ? new Date(data.rentalStartDate) : null,
          rentalEndDate: data.rentalEndDate ? new Date(data.rentalEndDate) : null,
          meterJumpThreshold: data.meterJumpThreshold ?? null,
          createdBy: user.id,
          machineryRates: {
            create: {
              rateName: "Default",
              monthlyRate: data.monthlyRate,
              dailyRate: data.dailyRate,
              hourlyRate: data.hourlyRate,
              contractDaysPerMonth: data.contractDaysPerMonth,
              workHoursPerDay: data.workHoursPerDay,
              isDefault: true,
              createdBy: user.id,
            },
          },
        },
        include: {
          assignedContractor: {
            select: { id: true, contractorName: true, contractorType: true },
          },
          machineryRates: true,
          _count: {
            select: { timesheets: true, fuelUsages: true },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "Machinery",
          entityId: created.id,
          details: `Created machinery: ${created.machineryName} (${created.machineryType})`,
          userId: user.id,
        },
      });

      // Phase 3: every machine gets an initial assignment row so the
      // transfer history is complete from day one.
      await createInitialAssignment(
        tx,
        {
          id: created.id,
          assignedContractorId: created.assignedContractorId,
          contractStartDate: created.contractStartDate,
        },
        { userId: user.id, userName: user.name }
      );

      return created;
    });

    return NextResponse.json(
      {
        success: true,
        data: machinery,
        message: "Machinery created successfully",
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Create machinery error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create machinery" },
      { status: 500 }
    );
  }
}
