import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { inventoryItemSchema } from "@/lib/validation/inventory";
import { createItem, InventoryError } from "@/services/inventory.service";
import { Prisma, InventoryNature, InventoryUseArea } from "@prisma/client";

// GET /api/inventory/items — paginated item list with search/filters.
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const { searchParams } = new URL(request.url);
    const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
    const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get("pageSize") || "20")));
    const search = searchParams.get("search") || undefined;
    const categoryId = searchParams.get("categoryId") || undefined;
    const nature = searchParams.get("nature") || undefined;
    const useArea = searchParams.get("useArea") || undefined;
    const isActiveParam = searchParams.get("isActive");
    const isActive = isActiveParam === "true" ? true : isActiveParam === "false" ? false : undefined;
    const sortBy = searchParams.get("sortBy") || "createdAt";
    const sortOrder = searchParams.get("sortOrder") === "asc" ? "asc" : "desc";

    const where: Prisma.InventoryItemWhereInput = {};
    if (search) {
      where.OR = [
        { name: { contains: search } },
        { itemCode: { contains: search } },
        { partNumber: { contains: search } },
        { brand: { contains: search } },
      ];
    }
    if (categoryId) where.categoryId = categoryId;
    if (nature) {\n      if (!Object.values(InventoryNature).includes(nature as InventoryNature)) return NextResponse.json({ success: false, error: "Invalid inventory nature" }, { status: 400 });\n      where.nature = nature as InventoryNature;\n    }
    if (useArea) {\n      if (!Object.values(InventoryUseArea).includes(useArea as InventoryUseArea)) return NextResponse.json({ success: false, error: "Invalid inventory use area" }, { status: 400 });\n      where.useArea = useArea as InventoryUseArea;\n    }
    if (isActive !== undefined) where.isActive = isActive;

    const sortableFields: Prisma.InventoryItemScalarFieldEnum[] = [
      "itemCode", "name", "nature", "useArea", "isActive", "createdAt", "updatedAt",
    ];
    const orderField = sortableFields.includes(sortBy as Prisma.InventoryItemScalarFieldEnum)
      ? (sortBy as Prisma.InventoryItemScalarFieldEnum)
      : "createdAt";

    const [total, items] = await Promise.all([
      db.inventoryItem.count({ where }),
      db.inventoryItem.findMany({
        where,
        include: {
          category: { select: { id: true, code: true, name: true, parentId: true, defaultNature: true } },
          baseUom: { select: { id: true, code: true, name: true, precision: true } },
        },
        orderBy: { [orderField]: sortOrder },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        data: items,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (error) {
    console.error("List inventory items error:", error);
    return NextResponse.json({ success: false, error: "Failed to list inventory items" }, { status: 500 });
  }
}

// POST /api/inventory/items — create an item.
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = inventoryItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid data" },
        { status: 400 }
      );
    }
    const itemCode = typeof body?.itemCode === "string" && body.itemCode.trim() ? String(body.itemCode).trim().toUpperCase() : undefined;

    const item = await createItem(parsed.data, itemCode, user.id);
    return NextResponse.json({ success: true, data: item, message: "Item created" }, { status: 201 });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Create inventory item error:", error);
    return NextResponse.json({ success: false, error: "Failed to create item" }, { status: 500 });
  }
}
