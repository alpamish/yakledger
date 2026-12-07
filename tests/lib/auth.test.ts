import jwt from "jsonwebtoken";
import { hashPassword, verifyPassword, generateToken, verifyToken, getTokenFromHeaders } from "@/lib/auth";

describe("auth.hashPassword / verifyPassword", () => {
  it("produces a bcrypt hash that verifies against the original password", async () => {
    const hash = await hashPassword("correct-horse-battery");
    expect(hash).not.toBe("correct-horse-battery");
    expect(await verifyPassword("correct-horse-battery", hash)).toBe(true);
    expect(await verifyPassword("wrong-password", hash)).toBe(false);
  });
});

describe("auth.generateToken / verifyToken", () => {
  const payload = { userId: "u_123", email: "admin@local", role: "ADMIN" };

  it("signs a token that verifies with the configured secret", () => {
    const token = generateToken(payload);
    const verified = verifyToken(token);
    expect(verified).toMatchObject(payload);
  });

  it("preserves the legacy account token version for revocation", () => {
    const token = generateToken({ ...payload, tokenVersion: 7 });
    expect(verifyToken(token)?.tokenVersion).toBe(7);
  });

  it("limits transition-era legacy tokens to the same 15-minute lifetime as their cookie", () => {
    const token = generateToken(payload);
    const decoded = jwt.decode(token) as { iat: number; exp: number };
    expect(decoded.exp - decoded.iat).toBe(15 * 60);
  });

  it("returns null for a token signed with the historical hard-coded fallback", () => {
    const token = jwt.sign(payload, "yakhshi-ledger-secret-key-2024");
    expect(verifyToken(token)).toBeNull();
  });

  it("returns null for a tampered token", () => {
    const token = generateToken(payload);
    const tampered = token.slice(0, -2) + "00";
    expect(verifyToken(tampered)).toBeNull();
  });

  it("returns null for a garbage string", () => {
    expect(verifyToken("not.a.jwt")).toBeNull();
    expect(verifyToken("")).toBeNull();
  });

  it("fails closed when JWT_SECRET is missing", () => {
    const original = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    try {
      expect(() => generateToken(payload)).toThrow(/JWT_SECRET must be configured/);
      expect(() => verifyToken("not.a.jwt")).toThrow(/JWT_SECRET must be configured/);
    } finally {
      if (original === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = original;
    }
  });

  it("fails closed when JWT_SECRET is too short", () => {
    const original = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "short-secret";
    try {
      expect(() => generateToken(payload)).toThrow(/at least 32 characters/);
    } finally {
      if (original === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = original;
    }
  });
});

describe("auth.getTokenFromHeaders", () => {
  it("extracts a Bearer token", () => {
    const headers = new Headers({ authorization: "Bearer abc123" });
    expect(getTokenFromHeaders(headers)).toBe("abc123");
  });

  it("returns null when authorization header is missing", () => {
    expect(getTokenFromHeaders(new Headers())).toBeNull();
  });

  it("returns null for non-Bearer headers", () => {
    const headers = new Headers({ authorization: "Basic abc123" });
    expect(getTokenFromHeaders(headers)).toBeNull();
  });

  it("reads the legacy JWT from its HttpOnly cookie when no Bearer token is supplied", () => {
    const headers = new Headers({ cookie: "other=value; auth_token=cookie-jwt; theme=dark" });
    expect(getTokenFromHeaders(headers)).toBe("cookie-jwt");
  });

  it("prefers an explicit Bearer token over the compatibility cookie", () => {
    const headers = new Headers({
      authorization: "Bearer header-jwt",
      cookie: "auth_token=cookie-jwt",
    });
    expect(getTokenFromHeaders(headers)).toBe("header-jwt");
  });

  it("ignores an empty legacy cookie", () => {
    const headers = new Headers({ cookie: "auth_token=; theme=dark" });
    expect(getTokenFromHeaders(headers)).toBeNull();
  });
});
