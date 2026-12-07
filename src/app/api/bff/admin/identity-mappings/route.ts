import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { ACCESS_COOKIE, rustApiUrl } from "@/lib/bff-auth";
import { db } from "@/lib/db";

const mappingSchema = z.object({
  legacy_user_id: z.string().trim().min(1).max(128),
  rust_user_id: z.string().uuid(),
});

const legacyRoleSchema = z.enum([
  "ADMIN",
  "MANAGER",
  "USER",
  "WATCHER",
  "TIMESHEET_USER",
  "EXPENSE_USER",
  "DATA_ENTRY",
]);

async function rustAuthHeaders(json = false): Promise<Record<string, string>> {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  const headers: Record<string, string> = {};
  if (accessToken) headers.cookie = `${ACCESS_COOKIE}=${accessToken}`;
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

/**
 * List mappings in the authenticated administrator's company.
 * Rust enforces the super-administrator requirement and tenant boundary.
 */
export async function GET() {
  const headers = await rustAuthHeaders();
  const response = await fetch(
    rustApiUrl("/api/v1/auth/legacy-identity-mappings"),
    { headers, cache: "no-store" }
  );
  const body = await response.json().catch(() => ({}));
  return NextResponse.json(body, { status: response.status });
}

/**
 * Link an existing Prisma CUID to an existing Rust UUID.
 * The mapping is explicit; this route never searches by email.
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== request.nextUrl.origin) {
    return NextResponse.json(
      { success: false, error: "Invalid request origin" },
      { status: 403 }
    );
  }

  const parsed = mappingSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "A valid legacy_user_id and rust_user_id are required" },
      { status: 400 }
    );
  }

  const legacyUser = await db.user.findUnique({
    where: { id: parsed.data.legacy_user_id },
    select: { id: true, role: true },
  });
  if (!legacyUser) {
    return NextResponse.json(
      { success: false, error: "Legacy user was not found" },
      { status: 404 }
    );
  }
  const legacyRole = legacyRoleSchema.safeParse(legacyUser.role);
  if (!legacyRole.success) {
    return NextResponse.json(
      { success: false, error: "Legacy user's role is not supported for identity migration" },
      { status: 400 }
    );
  }
  const permissionOverrides = await db.userPermission.findMany({
    where: { userId: legacyUser.id },
    select: {
      granted: true,
      permission: { select: { name: true } },
    },
  });

  const headers = await rustAuthHeaders(true);
  const response = await fetch(
    rustApiUrl("/api/v1/auth/legacy-identity-mappings"),
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...parsed.data,
        legacy_role: legacyRole.data,
        permission_overrides: permissionOverrides.map((override) => ({
          permission_code: override.permission.name,
          granted: override.granted,
        })),
      }),
      cache: "no-store",
    }
  );
  const body = await response.json().catch(() => ({}));
  return NextResponse.json(body, { status: response.status });
}
