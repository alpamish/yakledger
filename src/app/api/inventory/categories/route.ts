import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { inventoryCategorySchema } from "@/lib/validation/inventory";
import { createCategory, InventoryError } from "@/services/inventory.service";
import { Prisma } from "@prisma/client";

// GET /api/inventory/categories — full tree (parents + children + counts).
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const { searchParams } = new URL(request.url);
    const includeInactive = searchParams.get("includeInactive") === "true";

    const where: Prisma.InventoryCategoryWhereInput = includeInactive ? {} : { isActive: true };

    const categories = await db.inventoryCategory.findMany({
      where,
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      include: {
        parent: { select: { id: true, name: true, code: true } },
        _count: { select: { items: true, children: true } },
      },
    });

    return NextResponse.json({ success: true, data: categories });
  } catch (error) {
    console.error("List inventory categories error:", error);
    return NextResponse.json({ success: false, error: "Failed to list categories" }, { status: 500 });
  }
}

// POST /api/inventory/categories
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = inventoryCategorySchema.safeParse(body);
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

    const category = await createCategory(parsed.data, code, user.id);
    return NextResponse.json({ success: true, data: category, message: "Category created" }, { status: 201 });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Create inventory category error:", error);
    return NextResponse.json({ success: false, error: "Failed to create category" }, { status: 500 });
  }
}
