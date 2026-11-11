import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/permissions";
import { InventoryError } from "@/services/inventory.service";
import {
  installationSchema,
  recordInstallation,
  reverseMachinerySupply,
} from "@/services/machinery-supply.service";

type Params = { params: Promise<{ id: string }> };

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("REVERSE"),
    reason: z.string().min(3, "A reversal reason is required").max(500),
  }),
  z.object({
    action: z.literal("INSTALL"),
    // The installation belongs to THIS supply; machinerySupplyId must match.
    installDate: z.string(),
    meterReading: z.number().min(0),
    meterType: z.enum(["HOURS", "KM"]).default("HOURS"),
    expectedIntervalValue: z.number().min(0).max(1_000_000).nullish(),
    expectedIntervalUnit: z.enum(["HOURS", "KM", "DAYS"]).nullish(),
    technician: z.string().max(120).nullish(),
    workOrderRef: z.string().max(120).nullish(),
    notes: z.string().max(1000).nullish(),
  }),
]);

// POST /api/machinery-supplies/[id]/actions — REVERSE | INSTALL.
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;

    const body = await request.json();
    const parsed = actionSchema.safeParse(body);
    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      return NextResponse.json({ success: false, error: errors.join(", ") }, { status: 400 });
    }

    if (parsed.data.action === "REVERSE") {
      // Reversals restore ledger stock — approval-level action.
      const result = await requirePermission(request, "machinerySupplies:approve");
      if ("status" in result) return result;
      const data = await reverseMachinerySupply(id, parsed.data.reason, result.user.id);
      return NextResponse.json({ success: true, data });
    }

    // INSTALL: the act of issuing someone is tracked; installation bookkeeping.
    const result = await requirePermission(request, "machinerySupplies:create");
    if ("status" in result) return result;
    const record = await recordInstallation(
      installationSchema.parse({ machinerySupplyId: id, ...parsed.data }),
      result.user.id
    );
    return NextResponse.json({ success: true, data: record }, { status: 201 });
  } catch (error) {
    if (error instanceof InventoryError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("POST /api/machinery-supplies/[id]/actions error:", error);
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
