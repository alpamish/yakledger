import { NextRequest } from "next/server";
import { verifyToken } from "./auth";
import { db } from "./db";
import { ACCESS_COOKIE, LEGACY_TOKEN_COOKIE, rustApiUrl } from "./bff-auth";

/**
 * Legacy Next.js routes are compatibility-only. Every legacy JWT must still
 * be backed by a live canonical Rust session and an explicit identity link.
 * This makes Rust revocation/status changes effective immediately and keeps
 * legacy role claims aligned with the canonical account.
 */
export async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get(LEGACY_TOKEN_COOKIE)?.value;
  if (!token) return null;

  const payload = verifyToken(token);
  if (!payload) return null;

  const accessToken = request.cookies.get(ACCESS_COOKIE)?.value;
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
    payload.role !== canonicalRole ||
    (payload.role === "ADMIN") !== Boolean(canonical.is_super_admin)
  ) {
    return null;
  }

  const user = await db.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, email: true, name: true, role: true, avatar: true, status: true, authVersion: true },
  }).catch((error) => {
    console.error("Legacy user lookup failed during canonical auth validation", error);
    return null;
  });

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
