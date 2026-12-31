import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { generateToken } from "@/lib/auth";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  LEGACY_TOKEN_COOKIE,
  clearStaleRefreshCookie,
  getSetCookieHeaders,
  rustApiUrl,
  setLegacyTokenCookie,
} from "@/lib/bff-auth";

function clearLegacyCookie(): string {
  const secure = process.env.NODE_ENV === "production" ? " Secure" : "";
  return `${LEGACY_TOKEN_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`;
}

function clearRustCookies(): string[] {
  const secure = process.env.NODE_ENV === "production" ? " Secure" : "";
  return [
    `${ACCESS_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`,
    `${REFRESH_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/api/bff; Max-Age=0`,
    clearStaleRefreshCookie(),
  ];
}

function isSameOrigin(request: NextRequest, origin: string): boolean {
  try {
    const originUrl = new URL(origin);
    const host = request.headers.get("host");
    if (!host) return origin === request.nextUrl.origin;
    const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const protocol = forwardedProto || request.nextUrl.protocol.replace(/:$/, "");
    return originUrl.protocol === `${protocol}:` && originUrl.host === host;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && !isSameOrigin(request, origin)) {
    return NextResponse.json(
      { success: false, error: "Invalid request origin" },
      { status: 403 }
    );
  }

  const cookieStore = await cookies();
  const refreshToken = cookieStore.get(REFRESH_COOKIE)?.value;
  if (!refreshToken) {
    const response = NextResponse.json(
      { success: false, error: "Refresh session is unavailable" },
      { status: 401 }
    );
    for (const cookie of [...clearRustCookies(), clearLegacyCookie()]) {
      response.headers.append("Set-Cookie", cookie);
    }
    return response;
  }

  let rustResponse: Response;
  try {
    rustResponse = await fetch(rustApiUrl("/api/v1/auth/refresh"), {
      method: "POST",
      headers: { cookie: `${REFRESH_COOKIE}=${refreshToken}` },
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      { success: false, error: "Authentication service is unavailable" },
      { status: 502 }
    );
  }

  const rustCookies = getSetCookieHeaders(rustResponse.headers);
  const rustBody = await rustResponse.json().catch(() => ({}));
  if (!rustResponse.ok) {
    const response = NextResponse.json(rustBody, { status: rustResponse.status });
    for (const cookie of [...clearRustCookies(), clearLegacyCookie()]) {
      response.headers.append("Set-Cookie", cookie);
    }
    return response;
  }

  const accessCookie = rustCookies.find((cookie) =>
    cookie.startsWith(`${ACCESS_COOKIE}=`)
  );
  const accessToken = accessCookie
    ?.split(";", 1)[0]
    ?.slice(ACCESS_COOKIE.length + 1);

  if (!accessToken) {
    const response = NextResponse.json(
      { success: false, error: "Authentication service did not rotate the access cookie" },
      { status: 502 }
    );
    for (const cookie of [...clearRustCookies(), clearLegacyCookie()]) {
      response.headers.append("Set-Cookie", cookie);
    }
    return response;
  }

  let legacyToken: string | null = null;
  let legacyCompatibility = false;
  try {
    const meResponse = await fetch(rustApiUrl("/api/v1/auth/me"), {
      headers: { cookie: `${ACCESS_COOKIE}=${accessToken}` },
      cache: "no-store",
    });
    if (meResponse.ok) {
      const me = await meResponse.json();
      const canonicalRole = me.is_super_admin ? "ADMIN" : me.role_code;
      if (me.legacy_user_id && canonicalRole) {
        const legacyUser = await db.user.findUnique({
          where: { id: me.legacy_user_id },
          select: { id: true, email: true, name: true, role: true, status: true, authVersion: true },
        });
        if (
          legacyUser &&
          legacyUser.status === "ACTIVE" &&
          legacyUser.role === canonicalRole &&
          (legacyUser.role === "ADMIN") === me.is_super_admin &&
          legacyUser.email.toLowerCase() === String(me.email ?? "").toLowerCase()
        ) {
          legacyToken = generateToken({
            userId: legacyUser.id,
            email: legacyUser.email,
            role: legacyUser.role,
            tokenVersion: legacyUser.authVersion,
          });
          legacyCompatibility = true;
        }
      }
    }
  } catch {
    // Rust session rotation is still valid; legacy compatibility can be
    // re-established on a later login if the Prisma compatibility store is
    // temporarily unavailable.
  }

  const response = NextResponse.json({
    success: true,
    legacy_compatibility: legacyCompatibility,
    user_id: rustBody.user_id,
    company_id: rustBody.company_id,
  });

  response.headers.append("Set-Cookie", clearStaleRefreshCookie());
  for (const cookie of rustCookies) {
    response.headers.append("Set-Cookie", cookie);
  }
  if (legacyToken) {
    response.headers.append("Set-Cookie", setLegacyTokenCookie(legacyToken)["Set-Cookie"]);
  } else {
    response.headers.append("Set-Cookie", clearLegacyCookie());
  }
  return response;
}
