import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ACCESS_COOKIE, REFRESH_COOKIE, rustApiUrl, clearAuthCookies } from "@/lib/bff-auth";

/**
 * Auth logout — proxies to the Rust API (`POST /api/v1/auth/logout`) to
 * revoke the server-side session, then clears the HttpOnly `yl_at`, `yl_rt`
 * and legacy `auth_token` cookies.
 */
export async function POST(request: NextRequest) {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(REFRESH_COOKIE)?.value;

  const headers: Record<string, string> = {};
  const authCookies = [
    accessToken ? `${ACCESS_COOKIE}=${accessToken}` : null,
    refreshToken ? `${REFRESH_COOKIE}=${refreshToken}` : null,
  ].filter((value): value is string => Boolean(value));
  if (authCookies.length > 0) headers["cookie"] = authCookies.join("; ");

  // Fire-and-forget the Rust logout (revoke server-side session). Don't fail
  // the client logout if Rust is unreachable.
  try {
    await fetch(rustApiUrl("/api/v1/auth/logout"), {
      method: "POST",
      headers,
      cache: "no-store",
    });
  } catch {
    // ignore
  }

  const response = NextResponse.json({ success: true, message: "Logged out" });
  for (const cookie of clearAuthCookies()["Set-Cookie"].split(", ")) {
    response.headers.append("set-cookie", cookie);
  }
  return response;
}
