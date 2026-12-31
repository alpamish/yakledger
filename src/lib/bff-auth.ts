/**
 * BFF authentication helpers.
 *
 * Security model (docs/architecture/08 + 11):
 *   - Access tokens live ONLY in HttpOnly cookies, never in JavaScript.
 *   - The browser cannot read them; only the server-side BFF can.
 *   - This eliminates the XSS-token-theft class of bugs present in the
 *     legacy localStorage-JWT flow.
 *
 * Migration state: the BFF now proxies auth to the Rust API
 * (http://127.0.0.1:8080/api/v1/auth/*), which issues HttpOnly `yl_at`
 * (access, short-lived) and `yl_rt` (refresh, long-lived) cookies. During the
 * transition the BFF also mints a short-lived legacy JWT so existing client
 * services that still call the legacy Next.js `/api/*` routes keep working.
 * Once every service is migrated to the Rust backend, `mintLegacyToken` and
 * the localStorage token flow can be removed.
 */

import { cookies } from "next/headers";
import { verifyToken } from "@/lib/auth";

export const ACCESS_COOKIE = process.env.YL_SESSION_COOKIE || "yl_at";
export const REFRESH_COOKIE = "yl_rt";
export const CSRF_COOKIE = "yl_csrf";
export const LEGACY_TOKEN_COOKIE = "auth_token";

const RUST_API_URL = (
  process.env.NEXT_PUBLIC_RUST_API_URL || "http://127.0.0.1:8080"
).replace(/\/+$/, "");

function positiveSeconds(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value || "", 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const ACCESS_MAX_AGE = positiveSeconds(process.env.YL_SESSION_TTL, 900); // must match Rust server-side access expiry
const REFRESH_MAX_AGE = positiveSeconds(process.env.YL_REFRESH_TTL, 2_592_000);
const LEGACY_MAX_AGE = 60 * 15; // 15 minutes legacy JWT (transition only)

/** Base URL of the Rust YakhshiLedger API. */
export function rustApiUrl(path: string): string {
  const versionedBase = RUST_API_URL.endsWith("/api/v1")
    ? RUST_API_URL
    : `${RUST_API_URL}/api/v1`;
  const normalizedPath = path.startsWith("/api/v1/")
    ? path.slice("/api/v1".length)
    : path === "/api/v1"
      ? "/"
      : path;
  return `${versionedBase}${normalizedPath.startsWith("/") ? normalizedPath : `/${normalizedPath}`}`;
}

/**
 * Set both auth cookies on a response. Returns the headers to apply.
 *
 * the configured access cookie covers the whole site so the browser sends it to same-origin BFF
 * routes; `yl_rt` is scoped to `/api/bff`; the BFF forwards it only to Rust refresh/logout operations.
 */
export function setAuthCookies(accessToken: string): Record<string, string> {
  const secure = process.env.NODE_ENV === "production" ? " Secure" : "";
  return {
    "Set-Cookie": [
      `${ACCESS_COOKIE}=${accessToken}; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=${ACCESS_MAX_AGE}`,
      `${REFRESH_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/api/bff; Max-Age=0`,
    ].join(", "),
  };
}

/** Set a refreshed access + refresh cookie pair (used after rotation). */
export function setAuthCookiePair(
  accessToken: string,
  refreshToken: string,
): Record<string, string> {
  const secure = process.env.NODE_ENV === "production" ? " Secure" : "";
  return {
    "Set-Cookie": [
      `${ACCESS_COOKIE}=${accessToken}; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=${ACCESS_MAX_AGE}`,
      `${REFRESH_COOKIE}=${refreshToken}; HttpOnly${secure}; SameSite=Lax; Path=/api/bff; Max-Age=${REFRESH_MAX_AGE}`,
    ].join(", "),
  };
}

/** Set a short-lived legacy JWT so transition-era clients keep working. */
export function setLegacyTokenCookie(token: string): Record<string, string> {
  const secure = process.env.NODE_ENV === "production" ? " Secure" : "";
  return {
    "Set-Cookie": [
      `${LEGACY_TOKEN_COOKIE}=${token}; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=${LEGACY_MAX_AGE}`,
    ].join(", "),
  };
}

/** Clear only the legacy compatibility JWT cookie. */
export function clearLegacyTokenCookie(): Record<string, string> {
  const secure = process.env.NODE_ENV === "production" ? " Secure" : "";
  return {
    "Set-Cookie": `${LEGACY_TOKEN_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`,
  };
}

/**
 * Clear a refresh cookie left at the root path by an older release. Without
 * this the browser sends two `yl_rt` values to /api/bff and rotation can read
 * the stale one.
 */
export function clearStaleRefreshCookie(): string {
  const secure = process.env.NODE_ENV === "production" ? " Secure" : "";
  return `${REFRESH_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`;
}

/** Clear auth cookies (logout). */
export function clearAuthCookies(): Record<string, string> {
  const secure = process.env.NODE_ENV === "production" ? " Secure" : "";
  return {
    "Set-Cookie": [
      `${ACCESS_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`,
      `${REFRESH_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/api/bff; Max-Age=0`,
      `${REFRESH_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`,
      `${LEGACY_TOKEN_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`,
    ].join(", "),
  };
}

/** Read the access token from the request's cookies. */
export function getAccessTokenFromRequest(
  headers: Headers,
): string | null {
  const cookieHeader = headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${ACCESS_COOKIE}=`)) {
      return trimmed.slice(ACCESS_COOKIE.length + 1);
    }
  }
  return null;
}

/** Read the refresh token from the request's cookies. */
export function getRefreshTokenFromRequest(
  headers: Headers,
): string | null {
  const cookieHeader = headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${REFRESH_COOKIE}=`)) {
      return trimmed.slice(REFRESH_COOKIE.length + 1);
    }
  }
  return null;
}

/** Read the legacy JWT from the request's cookies. */
export function getLegacyTokenFromRequest(
  headers: Headers,
): string | null {
  const cookieHeader = headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${LEGACY_TOKEN_COOKIE}=`)) {
      return trimmed.slice(LEGACY_TOKEN_COOKIE.length + 1);
    }
  }
  return null;
}

/** Verify the bearer token and return its payload, or null. */
export function decodeAccessToken(token: string | null) {
  if (!token) return null;
  return verifyToken(token);
}

/**
 * Build a forwarded Authorization header value from the cookie token so the
 * BFF can call upstream APIs (Rust) using the session cookie.
 */
export function bearerFromCookie(headers: Headers): string | null {
  const token = getAccessTokenFromRequest(headers);
  return token ? `Bearer ${token}` : null;
}


/** Return each upstream Set-Cookie header separately (never comma-join them). */
export function getSetCookieHeaders(headers: Headers): string[] {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === "function") {
    return withGetSetCookie.getSetCookie();
  }
  const fallback = headers.get("set-cookie");
  return fallback ? [fallback] : [];
}
