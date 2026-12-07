import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const JWT_SECRET_MIN_LENGTH = 32;

/**
 * Resolve the legacy JWT signing key only when signing or verifying.
 * Never fall back to a repository-known secret. Deployments must provide a
 * unique, high-entropy JWT_SECRET (at least 32 characters).
 */
function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < JWT_SECRET_MIN_LENGTH) {
    throw new Error(
      `JWT_SECRET must be configured with at least ${JWT_SECRET_MIN_LENGTH} characters`
    );
  }
  return secret;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(
  password: string,
  hashedPassword: string
): Promise<boolean> {
  return bcrypt.compare(password, hashedPassword);
}

export function generateToken(payload: {
  userId: string;
  email: string;
  role: string;
  tokenVersion?: number;
}): string {
  return jwt.sign(payload, getJwtSecret(), { expiresIn: "15m" });
}

export function verifyToken(token: string): {
  userId: string;
  email: string;
  role: string;
  tokenVersion?: number;
} | null {
  const secret = getJwtSecret();
  try {
    return jwt.verify(token, secret, { algorithms: ["HS256"] }) as {
      userId: string;
      email: string;
      role: string;
      tokenVersion?: number;
    };
  } catch {
    return null;
  }
}

export function getTokenFromHeaders(
  headers: Headers
): string | null {
  const authHeader = headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.substring(7);
  }

  // The legacy compatibility JWT is also held in an HttpOnly cookie. This
  // fallback allows server-side legacy routes to authenticate without making
  // JavaScript read the cookie or relying on localStorage surviving reloads.
  const cookieHeader = headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const cookie = part.trim();
    if (cookie.startsWith("auth_token=")) {
      const value = cookie.slice("auth_token=".length);
      return value || null;
    }
  }
  return null;
}
