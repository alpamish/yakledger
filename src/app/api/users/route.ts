import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { hashPassword } from "@/lib/auth";
import { ROLES } from "@/lib/permission-catalog";
import { z } from "zod";

const createUserSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1),
  password: z.string().min(6),
  role: z.enum(ROLES).default("USER"),
});

const updateUserSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  role: z.enum(ROLES).optional(),
  password: z.string().min(6).optional(),
});

export async function GET(request: NextRequest) {
  try {
    const auth = await requirePermission(request, "users:view");
    if ("status" in auth) return auth;

    const users = await db.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        avatar: true,
        createdAt: true,
        updatedAt: true,
        userPermissions: {
          include: { permission: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json({ success: true, data: users });
  } catch (error) {
    console.error("Get users error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch users" },
      { status: 500 }
    );
  }
}

/**
 * Legacy SQLite-only user creation is disabled. New company users must be
 * provisioned through the canonical Rust/PostgreSQL admin endpoint.
 */
export async function POST() {
  return NextResponse.json(
    {
      success: false,
      error: "Legacy user creation is disabled. Use canonical company user provisioning.",
    },
    { status: 410 }
  );
}
