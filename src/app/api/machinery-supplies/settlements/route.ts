import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { listPendingSettlements } from "@/services/machinery-supply.service";

// GET /api/machinery-supplies/settlements — pending supply deductions,
// optionally by contractor (used by the claim screen to pick deductions).
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "machinerySupplies:view");
    if ("status" in result) return result;

    const p = new URL(request.url).searchParams;
    const contractorId = p.get("contractorId") ?? undefined;
    const resultPage = await listPendingSettlements(contractorId, result.user, {
      page: Math.max(1, Number(p.get("page") ?? 1)),
      pageSize: Math.min(100, Math.max(1, Number(p.get("pageSize") ?? 25))),
    });
    return NextResponse.json({
      success: true,
      data: resultPage.data,
      pagination: {
        total: resultPage.total,
        page: resultPage.page,
        pageSize: resultPage.pageSize,
        totalPages: resultPage.totalPages,
      },
    });
  } catch (error) {
    console.error("GET /api/machinery-supplies/settlements error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
