import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { reverseAdvance, AdvanceError } from "@/services/contractor-advance.service";

type Params = { params: Promise<{ id: string }> };
const reverseSchema = z.object({ reason: z.string().trim().min(1, "Reason is required").max(2000) });

// POST /api/contractor-advances/[id]/reverse - reverse an unrecovered disbursement
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const result = await requirePermission(request, "contractors:advances:reverse");
    if ("status" in result) return result;
    const user = result.user;
    const { id } = await params;
    const contractorScope = await buildAccessScope(user, "contractor");
    const advance = await db.contractorAdvance.findFirst({ where: withScope({ id }, { contractor: contractorScope }), select: { id: true } });
    if (!advance) return NextResponse.json({ success: false, error: "Advance not found" }, { status: 404 });
    const parsed = reverseSchema.safeParse(await request.json());
    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
      return NextResponse.json({ success: false, error: errors.join(", ") }, { status: 400 });
    }
    const updated = await reverseAdvance({
      advanceId: id, reason: parsed.data.reason, userId: user.id,
      authorize: async (tx, contractorId) => {
        const currentScope = await buildAccessScope(user, "contractor", tx);
        const visible = await tx.contractor.findFirst({ where: withScope({ id: contractorId }, currentScope), select: { id: true } });
        return !!visible;
      },
    });
    return NextResponse.json({ success: true, data: updated });
  } catch (error) {
    if (error instanceof AdvanceError) return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    console.error("POST /api/contractor-advances/[id]/reverse error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
