import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { InventoryError } from "@/services/inventory.service";
import {
  issueMachinerySupply,
  listSupplies,
  supplyIssueSchema,
} from "@/services/machinery-supply.service";

// GET /api/machinery-supplies — paginated supply ledger with aggregates.
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "machinerySupplies:view");
    if ("status" in result) return result;

    const p = new URL(request.url).searchParams;
    const data = await listSupplies({
      machineryId: p.get("machineryId") ?? undefined,
      contractorId: p.get("contractorId") ?? undefined,
      supplyType: p.get("supplyType") ?? undefined,
      settlementStatus: p.get("settlementStatus") ?? undefined,
      status: p.get("status") ?? undefined,
      search: p.get("search") ?? undefined,
      from: p.get("from") ?? undefined,
      to: p.get("to") ?? undefined,
      page: p.get("page") ? Number(p.get("page")) : undefined,
      pageSize: p.get("pageSize") ? Number(p.get("pageSize")) : undefined,
    }, result.user);
    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("GET /api/machinery-supplies error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}

// POST /api/machinery-supplies — issue stock to a machine (create permission).
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "machinerySupplies:create");
    if ("status" in result) return result;
    const user = result.user;
    const canViewInventory = await checkUserPermission(user.id, user.role, "inventory:view");
    const canIssueInventory = await checkUserPermission(user.id, user.role, "inventory:issue");
    if (!canViewInventory || !canIssueInventory) {
      return NextResponse.json(
        { success: false, error: "Forbidden: inventory view and issue permissions are required" },
        { status: 403 }
      );
    }

    const body = await request.json();
    const parsed = supplyIssueSchema.safeParse(body);
    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      return NextResponse.json({ success: false, error: errors.join(", ") }, { status: 400 });
    }

    const supply = await issueMachinerySupply(parsed.data, user);
    return NextResponse.json({ success: true, data: supply }, { status: 201 });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("POST /api/machinery-supplies error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
