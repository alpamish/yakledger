import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { InventoryUseArea } from "@prisma/client";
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
    const useAreaParam = searchParams.get("useArea") || undefined;
    if (useAreaParam && !Object.values(InventoryUseArea).includes(useAreaParam as InventoryUseArea)) {
      return NextResponse.json({ success: false, error: "Invalid inventory use area" }, { status: 400 });
    }
    const params = {
      warehouseId: searchParams.get("warehouseId") || undefined,
      categoryId: searchParams.get("categoryId") || undefined,
      useArea: useAreaParam as InventoryUseArea | undefined,
      asOf: searchParams.get("asOf") || undefined,
    };

    if (params.asOf) {
      const date = new Date(`${params.asOf}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(params.asOf) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== params.asOf) {
        return NextResponse.json({ success: false, error: "asOf must be a valid YYYY-MM-DD date" }, { status: 400 });
      }
    }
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
