import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";

/**
 * Retired legacy SQLite-to-Neon row-copy endpoint.
 * YakLedger now uses one PostgreSQL database; cross-database table copying
 * is not a supported synchronization or migration mechanism.
 */
export async function GET(request: NextRequest) {
  const result = await requirePermission(request, "settings:edit");
  if ("status" in result) return result;
  return NextResponse.json(
    { success: false, error: "Database synchronization has been retired; YakLedger uses PostgreSQL directly." },
    { status: 410 },
  );
}

export async function POST(request: NextRequest) {
  const result = await requirePermission(request, "settings:edit");
  if ("status" in result) return result;
  return NextResponse.json(
    { success: false, error: "Database synchronization has been retired; use the controlled PostgreSQL migration and backup procedures." },
    { status: 410 },
  );
}
