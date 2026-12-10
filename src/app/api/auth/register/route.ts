import { NextResponse } from "next/server";

/**
 * Legacy-only registration is disabled. Canonical identities, company
 * membership, and role grants must be provisioned in Rust/PostgreSQL.
 * This endpoint intentionally does not create SQLite-only users.
 */
export async function POST() {
  return NextResponse.json(
    {
      success: false,
      error: "Self-registration is disabled. Ask your company administrator to provision your account.",
    },
    { status: 410 }
  );
}
