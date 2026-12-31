import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ACCESS_COOKIE, clearLegacyTokenCookie, rustApiUrl } from "@/lib/bff-auth";
import { db } from "@/lib/db";

/**
 * Auth me — proxies to the Rust API (`GET /api/v1/auth/me`), forwarding the
 * HttpOnly `yl_at` session cookie. The token never touches JavaScript; only
 * the server reads it and forwards it to Rust.
 *
 * Returns the shape the client store expects: { data: { user, permissions } }.
 */
export async function GET(request: NextRequest) {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;

  const headers: Record<string, string> = {};
  if (accessToken) headers["cookie"] = `${ACCESS_COOKIE}=${accessToken}`;

  const rustResponse = await fetch(rustApiUrl("/api/v1/auth/me"), {
    headers,
    cache: "no-store",
  });

  if (rustResponse.status === 401) {
    return NextResponse.json(
      { success: false, error: "Not authenticated" },
      { status: 401 }
    );
  }
  if (!rustResponse.ok) {
    // A Rust outage is not proof that the user's session expired.
    return NextResponse.json(
      { success: false, error: "Authentication service is unavailable" },
      { status: 502 }
    );
  }

  const body = (await rustResponse.json()) as {
    user_id: string;
    email: string;
    company_id: string;
    is_super_admin: boolean;
    permissions: string[];
    projects_all: boolean;
    project_ids: string[];
    legacy_user_id: string | null;
    role_code: string | null;
  };

  const mappedLegacyUser = body.legacy_user_id
    ? await db.user.findUnique({
        where: { id: body.legacy_user_id },
        select: { id: true, email: true, name: true, role: true, avatar: true, status: true, authVersion: true },
      }).catch((error) => {
        console.error("Legacy compatibility lookup failed during Rust session check", error);
        return null;
      })
    : null;
  const canonicalRole = body.is_super_admin ? "ADMIN" : body.role_code;
  const legacyUser =
    mappedLegacyUser &&
    mappedLegacyUser.status === "ACTIVE" &&
    canonicalRole &&
    mappedLegacyUser.role === canonicalRole &&
    (mappedLegacyUser.role === "ADMIN") === body.is_super_admin &&
    mappedLegacyUser.email.toLowerCase() === body.email.toLowerCase()
      ? mappedLegacyUser
      : null;

  const permissions: Record<string, boolean> = {};
  for (const p of body.permissions) permissions[p] = true;
  if (body.is_super_admin) permissions["*"] = true;

  const response = NextResponse.json({
    success: true,
    data: {
      user: {
        id: legacyUser?.id ?? body.user_id,
        rust_user_id: body.user_id,
        email: body.email,
        name: legacyUser?.name ?? body.email,
        role: body.is_super_admin ? "ADMIN" : body.role_code ?? "USER",
        avatar: legacyUser?.avatar ?? null,
        company_id: body.company_id,
        projectsAll: body.projects_all,
        projectIds: body.project_ids,
        legacy_compatibility: Boolean(legacyUser),
      },
      permissions,
    },
  });
  if (!legacyUser) {
    response.headers.append("set-cookie", clearLegacyTokenCookie()["Set-Cookie"]);
  }
  return response;
}
