import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { updateUnitOfMeasureSchema } from "@/lib/validation/inventory";
import { updateUnit, InventoryError } from "@/services/inventory.service";

// PUT /api/inventory/units/[id]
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
    const parsed = updateUnitOfMeasureSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid data" },
        { status: 400 }
      );
    }

    const unit = await updateUnit(id, parsed.data, user.id);
    return NextResponse.json({ success: true, data: unit, message: "Unit updated" });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Update unit of measure error:", error);
    return NextResponse.json({ success: false, error: "Failed to update unit" }, { status: 500 });
  }
}
