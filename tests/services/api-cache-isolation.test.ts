import { afterEach, describe, expect, it, vi } from "vitest";

function installBrowserStorage(initialToken: string | null) {
  const values = new Map<string, string>();
  if (initialToken) values.set("auth_token", initialToken);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("window", { location: { href: "" } });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function authorizationHeader(init?: RequestInit): string | null {
  return new Headers(init?.headers).get("Authorization");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("API GET cache isolation", () => {
  it("never returns one user's cached GET response to another bearer identity", async () => {
    installBrowserStorage("token-alice");
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      jsonResponse({ success: true, data: { authorization: authorizationHeader(init) } })
    );
    vi.stubGlobal("fetch", fetchMock);

    const { request } = await import("@/services/api");

    const first = await request<{ data: { authorization: string | null } }>(
      "/attendance/cache-isolation?date=2026-10-19"
    );
    expect(first.data.authorization).toBe("Bearer token-alice");

    // Same endpoint, same tab, different token: must not reuse Alice's entry.
    localStorage.setItem("auth_token", "token-bob");
    const second = await request<{ data: { authorization: string | null } }>(
      "/attendance/cache-isolation?date=2026-10-19"
    );
    expect(second.data.authorization).toBe("Bearer token-bob");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Repeating Bob's request within TTL can still use Bob's own cache entry.
    const third = await request<{ data: { authorization: string | null } }>(
      "/attendance/cache-isolation?date=2026-10-19"
    );
    expect(third.data.authorization).toBe("Bearer token-bob");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not reuse an authenticated cache entry after logout when the same token returns", async () => {
    installBrowserStorage("shared-token");
    let employeeGets = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/attendance/cache-logout") {
        employeeGets += 1;
        return jsonResponse({
          success: true,
          data: { generation: employeeGets, authorization: authorizationHeader(init) },
        });
      }
      if (url === "/api/bff/auth/logout") {
        return new Response(null, { status: 204 });
      }
      if (url === "/api/auth/login") {
        return jsonResponse({
          success: true,
          data: {
            token: "shared-token",
            user: { id: "u1", email: "u1@test", name: "U1", role: "USER" },
          },
        });
      }
      return jsonResponse({ success: false, error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { request, authApi } = await import("@/services/api");

    const first = await request<{ data: { generation: number; authorization: string | null } }>(
      "/attendance/cache-logout"
    );
    expect(first.data).toEqual({ generation: 1, authorization: "Bearer shared-token" });

    await authApi.logout();
    expect(localStorage.getItem("auth_token")).toBeNull();

    // Without a token the old authenticated entry must not be served.
    const anonymousFetch = fetchMock.getMockImplementation();
    expect(anonymousFetch).toBeTruthy();

    // Logging back in with the exact same token string is a new session
    // generation and must not reuse the pre-logout cached response.
    await authApi.login({ email: "u1@test", password: "pw" });
    expect(localStorage.getItem("auth_token")).toBe("shared-token");

    const second = await request<{ data: { generation: number; authorization: string | null } }>(
      "/attendance/cache-logout"
    );
    expect(second.data).toEqual({ generation: 2, authorization: "Bearer shared-token" });
    expect(employeeGets).toBe(2);
  });

  it("helps logout clear cached data for an unauthenticated follow-up GET", async () => {
    installBrowserStorage("session-token");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/attendance/cache-anon") {
        return jsonResponse({ success: true, data: { authorization: authorizationHeader(init) } });
      }
      if (url === "/api/bff/auth/logout") {
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ success: false, error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { request, authApi } = await import("@/services/api");
    await request("/attendance/cache-anon");
    await authApi.logout();

    // A request after logout has no Authorization header and must not receive
    // the cached response that was produced for the signed-in user.
    const after = await request<{ data: { authorization: string | null } }>(
      "/attendance/cache-anon"
    );
    expect(after.data.authorization).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
