import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { supplyConsumptionReport } from "@/services/machinery-supply.service";

// GET /api/machinery-supplies/reports/consumption — machinery-wise totals
// (server-aggregated minor units; components never do money math).
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "machinerySupplies:view");
    if ("status" in result) return result;

    const p = new URL(request.url).searchParams;
    const data = await supplyConsumptionReport({
      machineryId: p.get("machineryId") ?? undefined,
      from: p.get("from") ?? undefined,
      to: p.get("to") ?? undefined,
    }, result.user);
    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("GET /api/machinery-supplies/reports/consumption error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
