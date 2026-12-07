import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifyToken } from "@/lib/auth";
import { ACCESS_COOKIE, REFRESH_COOKIE, LEGACY_TOKEN_COOKIE, rustApiUrl } from "@/lib/bff-auth";
import { matchesRoutePrefix } from "@/lib/bff-routing";

/**
 * BFF smart-routing catch-all (strangler-fig migration).
 *
 * Paths under a Rust-known prefix -> http://127.0.0.1:8080/api/v1*
 * with the configured HttpOnly access cookie forwarded (Rust uses cookie auth).
 * All other paths -> legacy http://localhost:3000/api* with Bearer auth.
 *
 * Legacy fallback is preserved so services not yet migrated keep working.
 * JavaScript never sees tokens; the browser sends the HttpOnly cookie to the
 * same-origin BFF route automatically.
 *
 * Static routes (e.g. /api/bff/auth/login) take precedence over this
 * catch-all and are not proxied here.
 */
export async function GET(request: NextRequest) {
  return proxy(request);
}
export async function POST(request: NextRequest) {
  return proxy(request);
}
export async function PUT(request: NextRequest) {
  return proxy(request);
}
export async function PATCH(request: NextRequest) {
  return proxy(request);
}
export async function DELETE(request: NextRequest) {
  return proxy(request);
}

// Modules whose backend now lives in Rust. Anything under these prefixes is
// smart-routed to the Rust API; everything else stays on legacy Next.js.
const RUST_PREFIXES = [
  "/wallets",
  "/auth",
  "/me",
  "/accounts",
  "/assets",
  "/claims",
  "/company",
  "/contracts",
  "/contractors",
  "/expenses",
  "/inventory",
  "/journals",
  "/payments",
  "/payroll",
  "/procurement",
  "/projects",
  "/reports",
  "/employees",
  "/loans",
  "/reimbursement",
  "/machinery",
  "/settings",
  "/backup",
  "/sync",
];

async function proxy(request: NextRequest) {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(REFRESH_COOKIE)?.value;
  const legacyToken = cookieStore.get(LEGACY_TOKEN_COOKIE)?.value;

  const url = new URL(request.url);
  const pathSegments = url.pathname.slice("/api/bff".length);

  // Route Rust-known prefixes to the Rust API (cookie auth); everything else
  // to legacy Next.js (Bearer auth).
  const isRust = RUST_PREFIXES.some((p) => matchesRoutePrefix(pathSegments, p));
  const upstreamUrl = isRust
    ? `${rustApiUrl(pathSegments)}${url.search}`
    : `http://localhost:3000/api${pathSegments}${url.search}`;

  const headers: Record<string, string> = {};
  for (const [key, value] of request.headers.entries()) {
    if (["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers", "transfer-encoding", "upgrade", "cookie", "host", "content-length"].includes(key.toLowerCase())) {
      continue;
    }
    headers[key] = value;
  }
  // Rust uses cookie auth: forward the session cookie (same-origin, automatic).
  // Legacy uses Bearer auth.
  // Rust access tokens are opaque server-side sessions, not legacy JWTs.
  // Forward them only to Rust; validate the separate legacy JWT only when
  // proxying to a legacy Next.js API route.
  if (!isRust && legacyToken && verifyToken(legacyToken)) {
    headers["authorization"] = `Bearer ${legacyToken}`;
  }
  if (isRust) {
    const rustCookies: string[] = [];
    if (accessToken) rustCookies.push(`${ACCESS_COOKIE}=${accessToken}`);
    // Refresh credentials are forwarded only to the two Rust auth operations
    // that need them; they are never sent to legacy routes or business APIs.
    if (refreshToken && (pathSegments === "/auth/refresh" || pathSegments === "/auth/logout")) {
      rustCookies.push(`${REFRESH_COOKIE}=${refreshToken}`);
    }
    if (rustCookies.length > 0) headers["cookie"] = rustCookies.join("; ");
  }

  const body = request.body ? await request.arrayBuffer() : null;

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body: body ? new Uint8Array(body) : undefined,
      redirect: "manual",
    });
  } catch (error) {
    console.error("BFF proxy upstream error:", error);
    return NextResponse.json(
      { success: false, error: "Upstream unavailable" },
      { status: 502 }
    );
  }

  // Preserve separate Set-Cookie headers. Combining them into one comma-
  // separated value can cause browsers to drop or misparse the refresh cookie.
  const responseHeaders = new Headers();
  for (const [key, value] of upstreamResponse.headers.entries()) {
    if (["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers", "transfer-encoding", "upgrade", "set-cookie"].includes(key.toLowerCase())) {
      continue;
    }
    responseHeaders.append(key, value);
  }

  const getSetCookie = (upstreamResponse.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const setCookieHeaders = getSetCookie
    ? getSetCookie.call(upstreamResponse.headers)
    : [upstreamResponse.headers.get("set-cookie")].filter((value): value is string => Boolean(value));
  for (const cookie of setCookieHeaders) {
    responseHeaders.append("set-cookie", cookie);
  }

  const bodyText = await upstreamResponse.text();
  return new NextResponse(bodyText, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders,
  });
}
