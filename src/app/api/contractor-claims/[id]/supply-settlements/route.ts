import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission, type AuthUser } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { db } from "@/lib/db";
import { ClaimError } from "@/services/contractor-claim.service";
import { InventoryError } from "@/services/inventory.service";
import {
  applySettlementToClaim,
  removeSettlementFromClaim,
} from "@/services/machinery-supply.service";

type Params = { params: Promise<{ id: string }> };

const applySchema = z.object({
  settlementId: z.string().min(1, "Settlement is required"),
});

async function findClaim(user: AuthUser, id: string) {
  const contractorScope = await buildAccessScope(user, "contractor");
  return db.contractorClaim.findFirst({
    where: withScope({ id }, { contractor: contractorScope }),
    select: { id: true, claimNumber: true, contractorId: true, status: true },
  });
}

/**
 * POST /api/contractor-claims/[id]/supply-settlements — materialize a pending
 * machinery-supply settlement as a MATERIALS deduction on a DRAFT claim.
 */
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const result = await requirePermission(request, "machinerySupplies:settlement");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const claim = await findClaim(user, id);
    if (!claim) {
      return NextResponse.json({ success: false, error: "Claim not found" }, { status: 404 });
    }

    const parsed = applySchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }

    const updated = await applySettlementToClaim(parsed.data.settlementId, id, user.id);
    return NextResponse.json({ success: true, data: updated }, { status: 201 });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    if (error instanceof ClaimError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("POST /api/contractor-claims/[id]/supply-settlements error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}

// DELETE /api/contractor-claims/[id]/supply-settlements?settlementId= — detach
// a supply deduction from the draft claim (settlement falls back to PENDING).
export async function DELETE(request: NextRequest, { params }: Params) {
  try {
    const result = await requirePermission(request, "machinerySupplies:settlement");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const claim = await findClaim(user, id);
    if (!claim) {
      return NextResponse.json({ success: false, error: "Claim not found" }, { status: 404 });
    }

    const settlementId = new URL(request.url).searchParams.get("settlementId");
    if (!settlementId) {
      return NextResponse.json(
        { success: false, error: "settlementId query parameter is required" },
        { status: 400 }
      );
    }

    const updated = await removeSettlementFromClaim(settlementId, id, user.id);
    return NextResponse.json({ success: true, data: updated });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("DELETE /api/contractor-claims/[id]/supply-settlements error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
