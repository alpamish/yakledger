import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { getStockAlerts } from "@/services/inventory-alerts.service";

/**
 * GET /api/inventory/alerts — stock-health snapshot for the Overview screen:
 * low-stock queue (incl. never-received items), dead stock, pending approvals,
 * month movement count and total stock value. All figures are computed
 * server-side in minor units (DESIGN.md: no money math in components).
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "inventory:view");
    if ("status" in result) return result;

    const data = await getStockAlerts();
    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("Get inventory alerts error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch inventory alerts" },
      { status: 500 }
    );
  }
}
