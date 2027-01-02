import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  rustApiUrl,
  setLegacyTokenCookie,
  clearLegacyTokenCookie,
  clearStaleRefreshCookie,
  getSetCookieHeaders,
} from "@/lib/bff-auth";
import { generateToken } from "@/lib/auth";
import { db } from "@/lib/db";

const loginSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
  company_code: z.string().trim().min(1).max(64).optional(),
});

/**
 * Auth login — proxies to the Rust API (`POST /api/v1/auth/login`), which
 * issues HttpOnly `yl_at` (access) and `yl_rt` (refresh) cookies. The BFF
 * forwards those `Set-Cookie` headers to the browser so JavaScript never
 * sees the session tokens.
 *
 * During the transition the BFF may mint a short-lived legacy JWT, but it is
 * kept only in an HttpOnly cookie. It is never returned in JSON or exposed to
 * browser JavaScript. Legacy routes additionally validate the live Rust
 * session and explicit identity mapping.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const result = loginSchema.safeParse(body);

    if (!result.success) {
      const errors = result.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const { email, password, company_code } = result.data;

    // Call the Rust API for cookie-based session auth.
    const rustResponse = await fetch(rustApiUrl("/api/v1/auth/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, ...(company_code ? { company_code } : {}) }),
    });

    if (!rustResponse.ok) {
      let message = "Invalid email or password";
      try {
        const rustBody = await rustResponse.json();
        if (rustBody.error || rustBody.message)
          message = rustBody.error || rustBody.message;
      } catch {
        // ignore
      }
      return NextResponse.json(
        { success: false, error: message },
        { status: rustResponse.status }
      );
    }

    const rustBody = (await rustResponse.json()) as {
      user_id: string;
      email: string;
      company_id: string;
      legacy_user_id: string | null;
      is_super_admin: boolean;
      role_code: string | null;
    };

    // Forward the Rust HttpOnly cookies (yl_at, yl_rt).
    const rustSetCookies = getSetCookieHeaders(rustResponse.headers);

    // Legacy endpoints use Prisma CUIDs, not Rust UUIDs. Only issue a
    // compatibility JWT when an explicit, administrator-created mapping
    // resolves to an existing legacy user. Never fall back to email matching.
    const legacyUser = rustBody.legacy_user_id
      ? await db.user.findUnique({
          where: { id: rustBody.legacy_user_id },
          select: { id: true, email: true, name: true, role: true, status: true, authVersion: true },
        }).catch((error) => {
          console.error("Legacy compatibility lookup failed during Rust login", error);
          return null;
        })
      : null;

    const canonicalRole = rustBody.is_super_admin ? "ADMIN" : rustBody.role_code;
    const legacyRoleMatches = Boolean(
      legacyUser &&
      legacyUser.status === "ACTIVE" &&
      canonicalRole &&
      legacyUser.role === canonicalRole &&
      (legacyUser.role === "ADMIN") === rustBody.is_super_admin &&
      legacyUser.email.toLowerCase() === rustBody.email.toLowerCase()
    );
    const compatibleLegacyUser = legacyRoleMatches ? legacyUser : null;
    const legacyToken = compatibleLegacyUser
      ? generateToken({
          userId: compatibleLegacyUser.id,
          email: compatibleLegacyUser.email,
          role: compatibleLegacyUser.role,
          tokenVersion: compatibleLegacyUser.authVersion,
        })
      : null;

    const response = NextResponse.json({
      success: true,
      data: {
        legacy_compatibility: Boolean(compatibleLegacyUser),
        user: {
          id: compatibleLegacyUser?.id ?? rustBody.user_id,
          rust_user_id: rustBody.user_id,
          email: rustBody.email,
          name: compatibleLegacyUser?.name ?? rustBody.email,
          role: rustBody.is_super_admin ? "ADMIN" : rustBody.role_code ?? "USER",
        },
      },
      message: "Login successful",
    });

    response.headers.append("set-cookie", clearStaleRefreshCookie());
    for (const cookie of rustSetCookies) {
      response.headers.append("set-cookie", cookie);
    }
    if (legacyToken) {
      response.headers.append(
        "set-cookie",
        setLegacyTokenCookie(legacyToken)["Set-Cookie"]
      );
    } else {
      response.headers.append(
        "set-cookie",
        clearLegacyTokenCookie()["Set-Cookie"]
      );
    }

    return response;
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to login" },
      { status: 500 }
    );
  }
}
