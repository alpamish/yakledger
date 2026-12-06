import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import {
  rustApiUrl,
  setLegacyTokenCookie,
  clearAuthCookies,
} from "@/lib/bff-auth";
import { generateToken } from "@/lib/auth";

const loginSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
});

/**
 * Auth login — proxies to the Rust API (`POST /api/v1/auth/login`), which
 * issues HttpOnly `yl_at` (access) and `yl_rt` (refresh) cookies. The BFF
 * forwards those `Set-Cookie` headers to the browser so JavaScript never
 * sees the session tokens.
 *
 * During the transition the BFF also mints a short-lived legacy JWT and
 * returns it in `data.token` (and sets the `auth_token` cookie) so existing
 * client services that still call the legacy Next.js `/api/*` routes keep
 * working. Once every service is migrated to the Rust backend, the legacy
 * token flow can be removed.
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

    const { email, password } = result.data;

    // Call the Rust API for cookie-based session auth.
    const rustResponse = await fetch(rustApiUrl("/api/v1/auth/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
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
    };

    // Forward the Rust HttpOnly cookies (yl_at, yl_rt).
    const rustSetCookie = rustResponse.headers.get("set-cookie");

    // Mint a short-lived legacy JWT for transition-era clients.
    const legacyToken = generateToken({
      userId: rustBody.user_id,
      email: rustBody.email,
      role: "user",
    });

    const response = NextResponse.json({
      success: true,
      data: {
        token: legacyToken,
        user: {
          id: rustBody.user_id,
          email: rustBody.email,
          name: rustBody.email,
          role: "user",
        },
      },
      message: "Login successful",
    });

    if (rustSetCookie) {
      response.headers.append("set-cookie", rustSetCookie);
    }
    response.headers.append(
      "set-cookie",
      setLegacyTokenCookie(legacyToken)["Set-Cookie"]
    );

    return response;
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to login" },
      { status: 500 }
    );
  }
}
