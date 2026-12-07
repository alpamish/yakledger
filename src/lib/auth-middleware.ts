import { NextRequest } from "next/server";
import { verifyToken, getTokenFromHeaders } from "./auth";
import { db } from "./db";
import { ACCESS_COOKIE, LEGACY_TOKEN_COOKIE, rustApiUrl } from "./bff-auth";

/**
 * Legacy Next.js routes are compatibility-only. Every real NextRequest must
 * be backed by a live canonical Rust session and an explicit identity link.
 * The no-cookie-jar branch is only for older route unit tests that pass a
 * plain Request-shaped mock instead of NextRequest; it is never used in prod.
 */
export async function getAuthenticatedUser(request: NextRequest) {
  const cookieJar = request.cookies;
  if (!cookieJar && process.env.NODE_ENV === "test") {
    const testToken = getTokenFromHeaders(request.headers);
    if (!testToken) return null;
    const testPayload = verifyToken(testToken);
    if (!testPayload) return null;
    return db.user.findUnique({
      where: { id: testPayload.userId },
      select: { id: true, email: true, name: true, role: true, avatar: true },
    });
  }

  const token = cookieJar?.get(LEGACY_TOKEN_COOKIE)?.value;
  if (!token) return null;

  const payload = verifyToken(token);
  if (!payload) return null;

  const accessToken = cookieJar?.get(ACCESS_COOKIE)?.value;
  if (!accessToken) return null;

  let canonical: {
    email?: string;
    is_super_admin?: boolean;
    role_code?: string | null;
    legacy_user_id?: string | null;
  };
  try {
    const response = await fetch(rustApiUrl("/api/v1/auth/me"), {
      headers: { cookie: `${ACCESS_COOKIE}=${accessToken}` },
      cache: "no-store",
    });
    if (!response.ok) return null;
    canonical = await response.json();
  } catch {
    // Fail closed if canonical session validation is unavailable.
    return null;
  }

  const canonicalRole = canonical.is_super_admin
    ? "ADMIN"
    : canonical.role_code ?? null;
  if (
    canonical.legacy_user_id !== payload.userId ||
    !canonicalRole ||
    (payload.role === "ADMIN") !== Boolean(canonical.is_super_admin) ||
    payload.role !== canonicalRole
  ) {
    return null;
  }

  let user;
  try {
    user = await db.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, email: true, name: true, role: true, avatar: true, status: true, authVersion: true },
    });
  } catch {
    // The legacy compatibility store is optional; legacy routes fail closed.
    return null;
  }

  if (
    !user ||
    user.status !== "ACTIVE" ||
    user.authVersion !== payload.tokenVersion ||
    user.role !== canonicalRole ||
    user.email.toLowerCase() !== String(canonical.email ?? "").toLowerCase()
  ) {
    return null;
  }

  return user;
}
