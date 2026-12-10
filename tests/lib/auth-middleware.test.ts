import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth-middleware";
import { verifyToken } from "@/lib/auth";
import { db } from "@/lib/db";

vi.mock("@/lib/auth", () => ({
  verifyToken: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    user: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/lib/bff-auth", () => ({
  ACCESS_COOKIE: "yl_at",
  LEGACY_TOKEN_COOKIE: "auth_token",
  rustApiUrl: (path: string) => `http://rust.test${path}`,
}));

const legacyUser = {
  id: "legacy-cuid",
  email: "user@example.com",
  name: "Test User",
  role: "USER",
  avatar: null,
  status: "ACTIVE",
  authVersion: 0,
};

const canonicalUser = {
  email: "USER@example.com",
  is_super_admin: false,
  role_code: "USER",
  legacy_user_id: "legacy-cuid",
  company_id: "company-1",
  projects_all: true,
};

const fetchMock = vi.fn();

function request(withAccessCookie = true) {
  return new NextRequest("http://localhost/api/expenses", {
    headers: {
      cookie: withAccessCookie
        ? "yl_at=rust-access-token; auth_token=legacy-token"
        : "auth_token=legacy-token",
    },
  });
}

describe("legacy route canonical identity enforcement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(verifyToken).mockReturnValue({
      userId: "legacy-cuid",
      email: "user@example.com",
      role: "USER",
      tokenVersion: 0,
    });
    vi.mocked(db.user.findUnique).mockResolvedValue(legacyUser as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("rejects legacy JWTs without a live Rust access cookie", async () => {
    const result = await getAuthenticatedUser(request(false));
    expect(result).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects requests when the canonical Rust session is revoked or expired", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 401 }));
    expect(await getAuthenticatedUser(request())).toBeNull();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an explicit legacy identity mapping mismatch", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ...canonicalUser, legacy_user_id: "another-user" }), { status: 200 }),
    );
    expect(await getAuthenticatedUser(request())).toBeNull();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a stale JWT role when canonical role has changed", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ...canonicalUser, role_code: "MANAGER" }), { status: 200 }),
    );
    expect(await getAuthenticatedUser(request())).toBeNull();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an ADMIN legacy claim when the Rust account is not a super administrator", async () => {
    vi.mocked(verifyToken).mockReturnValue({
      userId: "legacy-cuid",
      email: "admin@example.com",
      role: "ADMIN",
      tokenVersion: 0,
    });
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          ...canonicalUser,
          email: "admin@example.com",
          role_code: "ADMIN",
          is_super_admin: false,
        }),
        { status: 200 },
      ),
    );
    expect(await getAuthenticatedUser(request())).toBeNull();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a legacy JWT issued before the account token version changed", async () => {
    vi.mocked(verifyToken).mockReturnValue({
      userId: "legacy-cuid",
      email: "user@example.com",
      role: "USER",
      tokenVersion: 1,
    });
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(canonicalUser), { status: 200 }),
    );
    expect(await getAuthenticatedUser(request())).toBeNull();
  });

  it("rejects a disabled legacy compatibility account", async () => {
    vi.mocked(db.user.findUnique).mockResolvedValue({
      ...legacyUser,
      status: "DISABLED",
    } as never);
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(canonicalUser), { status: 200 }),
    );
    expect(await getAuthenticatedUser(request())).toBeNull();
  });

  it("allows legacy compatibility only for the configured company with full project scope in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("YL_LEGACY_COMPANY_ID", "company-1");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(canonicalUser), { status: 200 }),
    );
    expect(await getAuthenticatedUser(request())).toEqual(legacyUser);
  });

  it("rejects legacy compatibility for a different company in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("YL_LEGACY_COMPANY_ID", "company-2");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(canonicalUser), { status: 200 }),
    );
    expect(await getAuthenticatedUser(request())).toBeNull();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects project-scoped users from legacy routes in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("YL_LEGACY_COMPANY_ID", "company-1");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ...canonicalUser, projects_all: false }), { status: 200 }),
    );
    expect(await getAuthenticatedUser(request())).toBeNull();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("fails closed when the legacy company is not configured in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("YL_LEGACY_COMPANY_ID", "");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(canonicalUser), { status: 200 }),
    );
    expect(await getAuthenticatedUser(request())).toBeNull();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("accepts only a matching mapped identity, role, and email", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(canonicalUser), { status: 200 }),
    );
    expect(await getAuthenticatedUser(request())).toEqual(legacyUser);
    expect(db.user.findUnique).toHaveBeenCalledWith({
      where: { id: "legacy-cuid" },
      select: { id: true, email: true, name: true, role: true, avatar: true, status: true, authVersion: true },
    });
  });
});
