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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("API session refresh", () => {
  it("rotates the session and retries an expired legacy request", async () => {
    installBrowserStorage("expired-legacy-token");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ success: true, token: "new-legacy-token" }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { id: "expense-1" } }));
    vi.stubGlobal("fetch", fetchMock);

    const { expensesApi } = await import("@/services/api");
    await expensesApi.getById("refresh-retry-unique-1");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/bff/auth/refresh");
    const retryHeaders = new Headers(fetchMock.mock.calls[2][1]?.headers);
    expect(retryHeaders.get("Authorization")).toBe("Bearer new-legacy-token");
    expect(localStorage.getItem("auth_token")).toBe("new-legacy-token");
  });

  it("does not hard-reload the login page when the initial session check is unauthenticated", async () => {
    installBrowserStorage(null);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "not authenticated" }, 401));
    vi.stubGlobal("fetch", fetchMock);

    const { authApi } = await import("@/services/api");
    await expect(authApi.me({ skipRefresh: true })).rejects.toMatchObject({ status: 401 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.location.href).toBe("");
  });

  it("does not redirect to login when an explicit session refresh has no cookie", async () => {
    installBrowserStorage(null);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "refresh session unavailable" }, 401));
    vi.stubGlobal("fetch", fetchMock);

    const { authApi } = await import("@/services/api");
    await expect(authApi.refresh()).rejects.toMatchObject({ status: 401 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.location.href).toBe("");
  });

  it("shares one rotation between session restoration and an automatic 401 retry", async () => {
    installBrowserStorage(null);
    let refreshCalls = 0;
    let expenseCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/bff/auth/refresh") {
        refreshCalls += 1;
        await Promise.resolve();
        return jsonResponse({
          success: true,
          token: null,
          user_id: "rust-user",
          company_id: "company-1",
        });
      }
      if (url === "/api/auth/me") {
        return jsonResponse({ success: true, data: { user: { id: "rust-user" } } });
      }
      if (url === "/api/expenses/refresh-explicit-race") {
        expenseCalls += 1;
        return expenseCalls === 1
          ? jsonResponse({ error: "expired" }, 401)
          : jsonResponse({ success: true, data: { id: "refresh-explicit-race" } });
      }
      return jsonResponse({ success: true, data: {} });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { authApi, expensesApi } = await import("@/services/api");
    await Promise.all([
      authApi.refresh(),
      expensesApi.getById("refresh-explicit-race"),
    ]);

    expect(refreshCalls).toBe(1);
    expect(localStorage.getItem("auth_token")).toBeNull();
  });

  it("retries Rust-only requests without inventing a legacy bearer token", async () => {
    installBrowserStorage(null);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ success: true, token: null, legacy_compatibility: false }))
      .mockResolvedValueOnce(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    const { projectExpensesApi } = await import("@/services/api");
    await projectExpensesApi.listAccounts();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const retryHeaders = new Headers(fetchMock.mock.calls[2][1]?.headers);
    expect(retryHeaders.has("Authorization")).toBe(false);
    expect(localStorage.getItem("auth_token")).toBeNull();
  });

  it("does not rotate twice when an old request returns 401 after a newer refresh", async () => {
    installBrowserStorage(null);
    let resolveStaleRequest!: (response: Response) => void;
    let refreshCalls = 0;
    let expenseCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/expenses/stale-response-after-refresh") {
        expenseCalls += 1;
        if (expenseCalls === 1) {
          return new Promise<Response>((resolve) => { resolveStaleRequest = resolve; });
        }
        return Promise.resolve(jsonResponse({ success: true, data: { id: "stale-response-after-refresh" } }));
      }
      if (url === "/api/bff/auth/refresh") {
        refreshCalls += 1;
        return Promise.resolve(jsonResponse({
          success: true,
          token: null,
          user_id: "rust-user",
          company_id: "company-1",
        }));
      }
      return Promise.resolve(jsonResponse({ error: "unexpected request" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);

    const { authApi, expensesApi } = await import("@/services/api");
    const staleRequest = expensesApi.getById("stale-response-after-refresh");
    await authApi.refresh();
    resolveStaleRequest(jsonResponse({ error: "stale access cookie" }, 401));
    await staleRequest;

    expect(refreshCalls).toBe(1);
    expect(expenseCalls).toBe(2);
    expect(window.location.href).toBe("");
  });

  it("does not redirect a valid Rust-only session when a legacy endpoint is unavailable", async () => {
    installBrowserStorage(null);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "legacy endpoint requires compatibility auth" }, 401))
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        token: null,
        user_id: "rust-user",
        company_id: "company-1",
      }))
      .mockResolvedValueOnce(jsonResponse({ error: "legacy endpoint requires compatibility auth" }, 401));
    vi.stubGlobal("fetch", fetchMock);

    const { expensesApi } = await import("@/services/api");
    await expect(expensesApi.getAll()).rejects.toMatchObject({ status: 401 });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(window.location.href).toBe("");
  });

  it("shares one refresh request across concurrent calls in the same tab", async () => {
    installBrowserStorage("expired-legacy-token");
    const originalCalls = new Map<string, number>();
    let refreshCalls = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/bff/auth/refresh") {
        refreshCalls += 1;
        await Promise.resolve();
        return jsonResponse({ success: true, token: "rotated-legacy-token" });
      }

      const count = (originalCalls.get(url) ?? 0) + 1;
      originalCalls.set(url, count);
      if (count === 1) return jsonResponse({ error: "expired" }, 401);
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer rotated-legacy-token");
      return jsonResponse({ success: true, data: { id: url } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { expensesApi } = await import("@/services/api");
    await Promise.all([
      expensesApi.getById("refresh-concurrent-a"),
      expensesApi.getById("refresh-concurrent-b"),
    ]);

    expect(refreshCalls).toBe(1);
    expect(localStorage.getItem("auth_token")).toBe("rotated-legacy-token");
  });
});
