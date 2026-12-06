import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { updateInventoryItemSchema } from "@/lib/validation/inventory";
import { updateItem, InventoryError } from "@/services/inventory.service";

// GET /api/inventory/items/[id]
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const { id } = await params;
    const item = await db.inventoryItem.findUnique({
      where: { id },
      include: {
        category: {
          select: {
            id: true, code: true, name: true, parentId: true, defaultNature: true,
            parent: { select: { name: true } },
          },
        },
        baseUom: { select: { id: true, code: true, name: true, precision: true } },
        compatibilities: {
          include: { machinery: { select: { id: true, machineryName: true, machineryType: true } } },
        },
      },
    });
    if (!item) {
      return NextResponse.json({ success: false, error: "Item not found" }, { status: 404 });
    }
    return NextResponse.json({ success: true, data: item });
  } catch (error) {
    console.error("Get inventory item error:", error);
    return NextResponse.json({ success: false, error: "Failed to load item" }, { status: 500 });
  }
}

// PUT /api/inventory/items/[id]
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
    const parsed = updateInventoryItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid data" },
        { status: 400 }
      );
    }

    const item = await updateItem(id, parsed.data, user.id);
    return NextResponse.json({ success: true, data: item, message: "Item updated" });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Update inventory item error:", error);
    return NextResponse.json({ success: false, error: "Failed to update item" }, { status: 500 });
  }
}
