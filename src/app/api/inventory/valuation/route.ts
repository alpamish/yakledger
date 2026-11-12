import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { getValuation } from "@/services/inventory-valuation.service";

/**
 * GET /api/inventory/valuation — cost-based stock valuation with the
 * recoverable (chargeable) side derived from machinery charge settlements.
 *
 * Scope: inventory only. Fuel has its own reports and is never included here.
 * All money is integer minor units; nothing is converted in the component.
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const { searchParams } = new URL(request.url);
    const params = {
      warehouseId: searchParams.get("warehouseId") || undefined,
      categoryId: searchParams.get("categoryId") || undefined,
      useArea: searchParams.get("useArea") || undefined,
      from: searchParams.get("from") || undefined,
      to: searchParams.get("to") || undefined,
    };

    const data = await getValuation(params);
    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("Get inventory valuation error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch inventory valuation" },
      { status: 500 }
    );
  }
}
