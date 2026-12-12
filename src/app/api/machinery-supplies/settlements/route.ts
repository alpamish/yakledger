import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { listPendingSettlements } from "@/services/machinery-supply.service";

// GET /api/machinery-supplies/settlements — pending supply deductions,
// optionally by contractor (used by the claim screen to pick deductions).
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "machinerySupplies:view");
    if ("status" in result) return result;

    const contractorId = new URL(request.url).searchParams.get("contractorId") ?? undefined;
    const data = await listPendingSettlements(contractorId, result.user);
    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("GET /api/machinery-supplies/settlements error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
