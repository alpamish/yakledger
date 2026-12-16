import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { InventoryError } from "@/services/inventory.service";
import { requestAdjustment } from "@/services/stock-transaction.service";
import { adjustmentSchema } from "@/lib/validation/stock";
import type { Prisma } from "@prisma/client";

/**
 * POST /api/inventory/adjustments          → request a stock adjustment (DRAFT; retained as APPROVED after approval)
 * GET  /api/inventory/adjustments?pending=1 → pending adjustments for approval
 */
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:adjust");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = adjustmentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid data" },
        { status: 400 }
      );
    }
    const draft = await requestAdjustment(parsed.data, user.id);
    return NextResponse.json(
      { success: true, data: draft, message: "Adjustment requested — pending approval" },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Request stock adjustment error:", error);
    return NextResponse.json({ success: false, error: "Failed to request adjustment" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const { searchParams } = new URL(request.url);
    const pendingOnly = searchParams.get("pending") === "1";

    const where: Prisma.StockTransactionWhereInput = { type: "ADJUSTMENT", adjustmentRequest: null };
    if (pendingOnly) where.status = "DRAFT";

    const rows = await db.stockTransaction.findMany({
      where,
      include: {
        item: { select: { itemCode: true, name: true, baseUom: { select: { code: true } } } },
        warehouse: { select: { code: true, name: true } },
        approvedPosting: { select: { id: true, txnNumber: true, postedAt: true } },
      },
      orderBy: { postedAt: "desc" },
      take: 200,
    });
    return NextResponse.json({ success: true, data: rows });
  } catch (error) {
    console.error("List stock adjustments error:", error);
    return NextResponse.json({ success: false, error: "Failed to list adjustments" }, { status: 500 });
  }
}
