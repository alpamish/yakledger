import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { warehouseSchema } from "@/lib/validation/inventory";
import { createWarehouse, InventoryError } from "@/services/inventory.service";
import { Prisma } from "@prisma/client";

// GET /api/inventory/warehouses
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const { searchParams } = new URL(request.url);
    const includeInactive = searchParams.get("includeInactive") === "true";
    const where: Prisma.WarehouseWhereInput = includeInactive ? {} : { isActive: true };

    const warehouses = await db.warehouse.findMany({
      where,
      orderBy: [{ name: "asc" }],
    });
    return NextResponse.json({ success: true, data: warehouses });
  } catch (error) {
    console.error("List warehouses error:", error);
    return NextResponse.json({ success: false, error: "Failed to list warehouses" }, { status: 500 });
  }
}

// POST /api/inventory/warehouses
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = warehouseSchema.safeParse(body);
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

    const warehouse = await createWarehouse(parsed.data, code, user.id);
    return NextResponse.json({ success: true, data: warehouse, message: "Warehouse created" }, { status: 201 });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Create warehouse error:", error);
    return NextResponse.json({ success: false, error: "Failed to create warehouse" }, { status: 500 });
  }
}
