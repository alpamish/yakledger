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

async function requireRustSuperAdmin() {
  const headers = await rustAuthHeaders();
  const response = await fetch(rustApiUrl("/api/v1/auth/me"), {
    headers,
    cache: "no-store",
  });
  if (!response.ok) {
    return {
      headers,
      error: NextResponse.json(
        { success: false, error: "A valid canonical Rust session is required" },
        { status: response.status === 401 ? 401 : 502 },
      ),
    };
  }
  const actor = await response.json().catch(() => null);
  if (!actor?.is_super_admin) {
    return {
      headers,
      error: NextResponse.json(
        { success: false, error: "Only a company super administrator can link identities" },
        { status: 403 },
      ),
    };
  }
  return { headers, error: null };
}

/**
 * List only unmapped legacy principals. The canonical Rust session is checked
 * before querying Prisma so unauthenticated callers cannot enumerate IDs.
 */
export async function GET() {
  const auth = await requireRustSuperAdmin();
  if (auth.error) return auth.error;

  const response = await fetch(
    rustApiUrl("/api/v1/auth/legacy-identity-mappings"),
    { headers: auth.headers, cache: "no-store" },
  );
  const mappings = await response.json().catch(() => null);
  if (!response.ok) {
    return NextResponse.json(mappings ?? {}, { status: response.status });
  }

  const mappedIds = new Set(
    (Array.isArray(mappings) ? mappings : []).map(
      (mapping: { legacy_user_id: string }) => mapping.legacy_user_id,
    ),
  );
  const allLegacyUsers = await db.user.findMany({
    select: { id: true, email: true, name: true, role: true },
    orderBy: { createdAt: "desc" },
  });
  const legacyUsers = allLegacyUsers
    .filter((user) => !mappedIds.has(user.id))
    .map((user) => ({ ...user, role: user.role }));

  return NextResponse.json({ mappings, legacy_users: legacyUsers });
}

/**
 * Link an existing Prisma CUID to an existing Rust UUID. The mapping is
 * explicit; no email matching or automatic linking is performed.
 */
export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return NextResponse.json(
      { success: false, error: "Invalid request origin" },
      { status: 403 },
    );
  }

  const auth = await requireRustSuperAdmin();
  if (auth.error) return auth.error;

  const parsed = mappingSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "A valid legacy_user_id and rust_user_id are required" },
      { status: 400 },
    );
  }

  const legacyUser = await db.user.findUnique({
    where: { id: parsed.data.legacy_user_id },
    select: { id: true, role: true },
  });
  if (!legacyUser) {
    return NextResponse.json(
      { success: false, error: "Legacy user was not found" },
      { status: 404 },
    );
  }
  const legacyRole = legacyRoleSchema.safeParse(legacyUser.role);
  if (!legacyRole.success) {
    return NextResponse.json(
      { success: false, error: "Legacy user's role is not supported for identity migration" },
      { status: 400 },
    );
  }

  const permissionOverrides = await db.userPermission.findMany({
    where: { userId: legacyUser.id },
    select: {
      granted: true,
      permission: { select: { name: true } },
    },
  });

  const response = await fetch(
    rustApiUrl("/api/v1/auth/legacy-identity-mappings"),
    {
      method: "POST",
      headers: { ...auth.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        ...parsed.data,
        legacy_role: legacyRole.data,
        permission_overrides: permissionOverrides.map((override) => ({
          permission_code: override.permission.name,
          granted: override.granted,
        })),
      }),
      cache: "no-store",
    },
  );
  const body = await response.json().catch(() => ({}));
  return NextResponse.json(body, { status: response.status });
}
