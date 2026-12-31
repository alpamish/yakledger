import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  LEGACY_TOKEN_COOKIE,
  getSetCookieHeaders,
  rustApiUrl,
} from "@/lib/bff-auth";

function clearAuthCookies(): string[] {
  const secure = process.env.NODE_ENV === "production" ? " Secure" : "";
  return [
    `${ACCESS_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`,
    `${REFRESH_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/api/bff; Max-Age=0`,
    `${REFRESH_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`,
    `${LEGACY_TOKEN_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`,
  ];
}

export async function POST() {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(REFRESH_COOKIE)?.value;
  const forwardedCookies = [
    accessToken ? `${ACCESS_COOKIE}=${accessToken}` : null,
    refreshToken ? `${REFRESH_COOKIE}=${refreshToken}` : null,
  ].filter((value): value is string => Boolean(value));

  let upstreamCookies: string[] = [];
  let status = 204;
  if (forwardedCookies.length > 0) {
    try {
      const upstream = await fetch(rustApiUrl("/api/v1/auth/logout"), {
        method: "POST",
        headers: { cookie: forwardedCookies.join("; ") },
        cache: "no-store",
      });
      upstreamCookies = getSetCookieHeaders(upstream.headers);
      if (!upstream.ok) status = upstream.status;
    } catch {
      status = 502;
    }
  }

  const response = new NextResponse(null, { status });
  for (const cookie of upstreamCookies) {
    response.headers.append("Set-Cookie", cookie);
  }
  for (const cookie of clearAuthCookies()) {
    response.headers.append("Set-Cookie", cookie);
  }
  return response;
}
