import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { updateWarehouseSchema } from "@/lib/validation/inventory";
import { updateWarehouse, InventoryError } from "@/services/inventory.service";

// PUT /api/inventory/warehouses/[id]
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "inventory:edit");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const body = await request.json();
    const parsed = updateWarehouseSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid data" },
        { status: 400 }
      );
    }

    const warehouse = await updateWarehouse(id, parsed.data, user.id);
    return NextResponse.json({ success: true, data: warehouse, message: "Warehouse updated" });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Update warehouse error:", error);
    return NextResponse.json({ success: false, error: "Failed to update warehouse" }, { status: 500 });
  }
}
