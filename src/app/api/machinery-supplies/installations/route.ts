import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { listInstallations } from "@/services/machinery-supply.service";

// GET /api/machinery-supplies/installations — installation history; supply
// `machineryId` to filter, `dueBefore` (ISO date) for due-replacement preview.
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "machinerySupplies:view");
    if ("status" in result) return result;

    const p = new URL(request.url).searchParams;
    const resultPage = await listInstallations({
      machineryId: p.get("machineryId") ?? undefined,
      dueBefore: p.get("dueBefore") ?? undefined,
      page: Math.max(1, Number(p.get("page")) || 1),
      pageSize: Math.min(100, Math.max(1, Number(p.get("pageSize")) || 25)),
    }, result.user);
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
    console.error("GET /api/machinery-supplies/installations error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
