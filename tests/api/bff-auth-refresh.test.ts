import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { seedUsers } from "../helpers";

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => name === "yl_rt" ? { value: "test-refresh-cookie" } : undefined,
  })),
}));

import { POST } from "@/app/api/bff/auth/refresh/route";

let tokens: Awaited<ReturnType<typeof seedUsers>>;

beforeAll(async () => {
  tokens = await seedUsers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function rustRefreshResponse() {
  const headers = new Headers();
  Object.defineProperty(headers, "getSetCookie", {
    value: () => [
      "yl_at=rotated-access; HttpOnly; Path=/",
      "yl_rt=rotated-refresh; HttpOnly; Path=/api/bff",
    ],
  });
  return {
    ok: true,
    status: 200,
    headers,
    json: async () => ({ user_id: "rust-admin", company_id: "company-a" }),
  } as unknown as Response;
}

describe("POST /api/bff/auth/refresh", () => {
  it("accepts same-origin refresh when the internal request URL differs from the public Host", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(rustRefreshResponse())
      .mockResolvedValueOnce(new Response(JSON.stringify({
        legacy_user_id: null,
        email: tokens.admin.email,
        role_code: "ADMIN",
        is_super_admin: true,
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const request = new NextRequest("http://0.0.0.0:3000/api/bff/auth/refresh", {
      method: "POST",
      headers: { origin: "http://localhost:3000", host: "localhost:3000" },
    });
    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalled();
  });

  it("rejects a cross-origin refresh request", async () => {
    const request = new NextRequest("http://localhost:3000/api/bff/auth/refresh", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "localhost:3000" },
    });
    const response = await POST(request);

    expect(response.status).toBe(403);
  });

  it("keeps the legacy compatibility JWT in HttpOnly cookies and never returns it in JSON", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(rustRefreshResponse())
      .mockResolvedValueOnce(new Response(JSON.stringify({
        legacy_user_id: tokens.admin.id,
        email: tokens.admin.email,
        role_code: "ADMIN",
        is_super_admin: true,
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const request = new NextRequest("http://localhost/api/bff/auth/refresh", {
      method: "POST",
      headers: { origin: "http://localhost" },
    });
    const response = await POST(request);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.legacy_compatibility).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(body, "token")).toBe(false);
    const cookies = response.headers.get("set-cookie") ?? "";
    expect(cookies).toContain("yl_at=rotated-access");
    expect(cookies).toContain("yl_rt=rotated-refresh");
    expect(cookies).toContain("auth_token=");
    expect(cookies).toContain("HttpOnly");
  });
});
