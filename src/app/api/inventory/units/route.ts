import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { unitOfMeasureSchema } from "@/lib/validation/inventory";
import { createUnit, InventoryError } from "@/services/inventory.service";
import { Prisma } from "@prisma/client";

// GET /api/inventory/units
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const { searchParams } = new URL(request.url);
    const includeInactive = searchParams.get("includeInactive") === "true";
    const where: Prisma.UnitOfMeasureWhereInput = includeInactive ? {} : { isActive: true };

    const units = await db.unitOfMeasure.findMany({
      where,
      orderBy: { code: "asc" },
    });
    return NextResponse.json({ success: true, data: units });
  } catch (error) {
    console.error("List units of measure error:", error);
    return NextResponse.json({ success: false, error: "Failed to list units" }, { status: 500 });
  }
}

// POST /api/inventory/units
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = unitOfMeasureSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid data" },
        { status: 400 }
      );
    }
    const code =
      typeof body?.code === "string" && body.code.trim()
        ? String(body.code).trim().toUpperCase()
        : undefined;

    const unit = await createUnit(parsed.data, code, user.id);
    return NextResponse.json({ success: true, data: unit, message: "Unit created" }, { status: 201 });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Create unit of measure error:", error);
    return NextResponse.json({ success: false, error: "Failed to create unit" }, { status: 500 });
  }
}
