import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { InventoryError } from "@/services/inventory.service";
import {
  reverseStockTransaction,
  approveAdjustment,
  rejectAdjustment,
} from "@/services/stock-transaction.service";

/**
 * POST /api/inventory/transactions/[id]/actions
 *   { action: "REVERSE", reason }  → inventory:approve
 *   { action: "APPROVE_ADJUSTMENT" } → inventory:approve
 *   { action: "REJECT_ADJUSTMENT", reason } → inventory:approve
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "inventory:approve");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action ?? "").toUpperCase();

    if (action === "REVERSE") {
      const reason = typeof body?.reason === "string" ? String(body.reason) : "";
      const outcome = await reverseStockTransaction(id, reason, user.id);
      return NextResponse.json({ success: true, data: outcome, message: "Transaction reversed" });
    }
    if (action === "APPROVE_ADJUSTMENT") {
      const posted = await approveAdjustment(id, user.id);
      return NextResponse.json({ success: true, data: posted, message: "Adjustment approved and applied" });
    }
    if (action === "REJECT_ADJUSTMENT") {
      const reason = typeof body?.reason === "string" ? body.reason : "";
      const rejected = await rejectAdjustment(id, reason, user.id);
      return NextResponse.json({ success: true, data: rejected, message: "Adjustment rejected" });
    }
    return NextResponse.json(
      { success: false, error: "action must be REVERSE, APPROVE_ADJUSTMENT, or REJECT_ADJUSTMENT" },
      { status: 400 }
    );
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Stock transaction action error:", error);
    return NextResponse.json({ success: false, error: "Failed to apply action" }, { status: 500 });
  }
}
