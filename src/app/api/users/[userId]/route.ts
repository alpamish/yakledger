import { NextResponse } from "next/server";

/**
 * Legacy Prisma-only user mutation is disabled. User profile, role, password,
 * and lifecycle changes must be performed by canonical Rust/PostgreSQL admin
 * endpoints so the two identity stores cannot silently diverge.
 */
export async function PUT() {
  return NextResponse.json(
    {
      success: false,
      error: "Legacy user updates are disabled. Use canonical Rust user administration.",
    },
    { status: 410 }
  );
}

export async function DELETE() {
  return NextResponse.json(
    {
      success: false,
      error: "Legacy user deletion is disabled. Use canonical Rust user administration.",
    },
    { status: 410 }
  );
}
