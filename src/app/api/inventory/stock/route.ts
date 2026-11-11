import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import {
  getBalances,
  getStockCard,
  recomputeBalances,
} from "@/services/stock-transaction.service";
import { InventoryError } from "@/services/inventory.service";

/**
 * GET /api/inventory/stock
 *   ?itemId=...&warehouseId=...  → per item+warehouse balances
 *   ?stockCardItemId=...[&cardWarehouseId=...] → stock card for one item
 * POST /api/inventory/stock  { itemId?, warehouseId? } → reconcile (inventory:approve)
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const { searchParams } = new URL(request.url);
    const stockCardItemId = searchParams.get("stockCardItemId");
    if (stockCardItemId) {
      const card = await getStockCard(stockCardItemId, searchParams.get("cardWarehouseId") || undefined);
      return NextResponse.json({ success: true, data: card });
    }

    const balances = await getBalances({
      itemId: searchParams.get("itemId") || undefined,
      warehouseId: searchParams.get("warehouseId") || undefined,
    });
    return NextResponse.json({ success: true, data: balances });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Get stock balances error:", error);
    return NextResponse.json({ success: false, error: "Failed to load stock balances" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:approve");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json().catch(() => ({}));
    const recomputed = await recomputeBalances(
      {
        itemId: typeof body?.itemId === "string" ? body.itemId : undefined,
        warehouseId: typeof body?.warehouseId === "string" ? body.warehouseId : undefined,
      },
      user.id
    );
    return NextResponse.json({
      success: true,
      data: recomputed,
      message: `Recomputed ${recomputed.length} balance row(s) from the ledger`,
    });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Reconcile stock balances error:", error);
    return NextResponse.json({ success: false, error: "Failed to reconcile balances" }, { status: 500 });
  }
}
