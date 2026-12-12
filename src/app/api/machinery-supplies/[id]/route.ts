import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { getSupply } from "@/services/machinery-supply.service";
import { InventoryError } from "@/services/inventory.service";

type Params = { params: Promise<{ id: string }> };

// GET /api/machinery-supplies/[id] — supply detail with settlement + installation.
export async function GET(_request: NextRequest, { params }: Params) {
  try {
    const result = await requirePermission(_request, "machinerySupplies:view");
    if ("status" in result) return result;

    const { id } = await params;
    const supply = await getSupply(id, result.user);
    return NextResponse.json({ success: true, data: supply });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("GET /api/machinery-supplies/[id] error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
