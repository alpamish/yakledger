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
  // The API module has an in-memory GET cache; isolate each test's module state.
  vi.resetModules();
});

describe("API session refresh", () => {
  it("rotates the session and retries an expired legacy request", async () => {
    installBrowserStorage("expired-legacy-token");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ success: true, legacy_compatibility: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: { id: "expense-1" } }));
    vi.stubGlobal("fetch", fetchMock);

    const { expensesApi } = await import("@/services/api");
    await expensesApi.getById("refresh-retry-unique-1");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/bff/auth/refresh");
    const retryHeaders = new Headers(fetchMock.mock.calls[2][1]?.headers);
    expect(retryHeaders.has("Authorization")).toBe(false);
    expect(localStorage.getItem("auth_token")).toBeNull();
  });

  it("refreshes a legacy same-origin API request from HttpOnly cookies without a localStorage token", async () => {
    installBrowserStorage(null);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "expired cookie session" }, 401))
      .mockResolvedValueOnce(jsonResponse({ success: true, legacy_compatibility: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const { employeesApi } = await import("@/services/api");
    await employeesApi.list();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/bff/auth/refresh");
    const retryHeaders = new Headers(fetchMock.mock.calls[2][1]?.headers);
    expect(retryHeaders.has("Authorization")).toBe(false);
    expect(localStorage.getItem("auth_token")).toBeNull();
  });

  it("does not reuse authorization-sensitive employee GET responses across session changes", async () => {
    installBrowserStorage("session-token-user-a");
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      return jsonResponse({
        success: true,
        data: [{ session: headers.get("Authorization") }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { employeesApi } = await import("@/services/api");
    const first = await employeesApi.list();
    const sameSession = await employeesApi.list();
    localStorage.setItem("auth_token", "session-token-user-b");
    const second = await employeesApi.list();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(first).not.toEqual(second);
    expect(sameSession).not.toEqual(second);
  });

  it("keys cacheable GET responses by authenticated bearer session", async () => {
    installBrowserStorage("session-token-user-a");
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      return jsonResponse({
        success: true,
        data: [{ session: headers.get("Authorization") }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { expensesApi } = await import("@/services/api");
    const first = await expensesApi.getAll();
    const sameSession = await expensesApi.getAll();
    localStorage.setItem("auth_token", "session-token-user-b");
    const second = await expensesApi.getAll();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sameSession).toEqual(first);
    expect(second).not.toEqual(first);
  });

  it("does not cache cookie-only GET responses without a stable client session identity", async () => {
    installBrowserStorage(null);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ success: true, data: [{ value: 1 }] }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: [{ value: 2 }] }));
    vi.stubGlobal("fetch", fetchMock);

    const { employeesApi } = await import("@/services/api");
    const first = await employeesApi.list();
    const second = await employeesApi.list();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(first).not.toEqual(second);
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
    let accountCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/bff/auth/refresh") {
        refreshCalls += 1;
        await Promise.resolve();
        return jsonResponse({
          success: true,
          user_id: "rust-user",
          company_id: "company-1",
        });
      }
      if (url === "/api/auth/me") {
        return jsonResponse({ success: true, data: { user: { id: "rust-user" } } });
      }
      if (url === "/api/bff/accounts") {
        accountCalls += 1;
        return accountCalls === 1
          ? jsonResponse({ error: "expired" }, 401)
          : jsonResponse([]);
      }
      return jsonResponse({ success: true, data: {} });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { authApi, projectExpensesApi } = await import("@/services/api");
    await Promise.all([
      authApi.refresh(),
      projectExpensesApi.listAccounts(),
    ]);

    expect(refreshCalls).toBe(1);
    expect(accountCalls).toBe(2);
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
    let accountCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/bff/accounts") {
        accountCalls += 1;
        if (accountCalls === 1) {
          return new Promise<Response>((resolve) => { resolveStaleRequest = resolve; });
        }
        return Promise.resolve(jsonResponse([]));
      }
      if (url === "/api/bff/auth/refresh") {
        refreshCalls += 1;
        return Promise.resolve(jsonResponse({
          success: true,
          user_id: "rust-user",
          company_id: "company-1",
        }));
      }
      return Promise.resolve(jsonResponse({ error: "unexpected request" }, 500));
    });
    vi.stubGlobal("fetch", fetchMock);

    const { authApi, projectExpensesApi } = await import("@/services/api");
    const staleRequest = projectExpensesApi.listAccounts();
    await authApi.refresh();
    resolveStaleRequest(jsonResponse({ error: "stale access cookie" }, 401));
    await staleRequest;

    expect(refreshCalls).toBe(1);
    expect(accountCalls).toBe(2);
    expect(window.location.href).toBe("");
  });

  it("does not invent a legacy bearer or redirect a Rust-only session for an unavailable legacy endpoint", async () => {
    installBrowserStorage(null);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "legacy endpoint requires compatibility auth" }, 401))
      // The canonical refresh succeeds but the session stays Rust-only: no
      // legacy compatibility token is issued.
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        token: null,
        legacy_compatibility: false,
        user_id: "rust-user",
        company_id: "company-1",
      }))
      .mockResolvedValueOnce(jsonResponse({ error: "legacy endpoint requires compatibility auth" }, 401));
    vi.stubGlobal("fetch", fetchMock);

    const { expensesApi } = await import("@/services/api");
    await expect(expensesApi.getAll()).rejects.toMatchObject({ status: 401 });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/bff/auth/refresh");
    const retryHeaders = new Headers(fetchMock.mock.calls[2][1]?.headers);
    expect(retryHeaders.has("Authorization")).toBe(false);
    expect(localStorage.getItem("auth_token")).toBeNull();
    // A refreshed session must not bounce to the login page.
    expect(window.location.href).toBe("");
  });

  it("notifies expiry once without navigating when refresh is definitively rejected", async () => {
    installBrowserStorage(null);
    const onExpired = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/bff/accounts") return jsonResponse({ error: "expired" }, 401);
      if (url === "/api/bff/auth/refresh") return jsonResponse({ error: "refresh rejected" }, 401);
      if (url === "/api/auth/me") return jsonResponse({ error: "not authenticated" }, 401);
      return jsonResponse({ error: "unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { projectExpensesApi, setSessionExpiredListener } = await import("@/services/api");
    setSessionExpiredListener(onExpired);

    await expect(projectExpensesApi.listAccounts()).rejects.toMatchObject({ status: 401 });
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(window.location.href).toBe("");
  });

  it("shares one refresh and one expiry notification across concurrent 401 responses", async () => {
    installBrowserStorage(null);
    const onExpired = vi.fn();
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/bff/auth/refresh") {
        refreshCalls += 1;
        await Promise.resolve();
        return jsonResponse({ error: "refresh rejected" }, 401);
      }
      if (url === "/api/auth/me") return jsonResponse({ error: "not authenticated" }, 401);
      return jsonResponse({ error: "expired" }, 401);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { projectExpensesApi, setSessionExpiredListener } = await import("@/services/api");
    setSessionExpiredListener(onExpired);

    await Promise.allSettled([
      projectExpensesApi.listAccounts(),
      projectExpensesApi.listAccounts(),
    ]);
    expect(refreshCalls).toBe(1);
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(window.location.href).toBe("");
  });

  it("does not expire a newer login when an older expiry probe finishes late", async () => {
    installBrowserStorage(null);
    const onExpired = vi.fn();
    let resolveProbe!: (response: Response) => void;
    let probeStarted!: () => void;
    const probeReady = new Promise<void>((resolve) => { probeStarted = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/bff/accounts") return jsonResponse({ error: "expired" }, 401);
      if (url === "/api/bff/auth/refresh") return jsonResponse({ error: "refresh rejected" }, 401);
      if (url === "/api/auth/me") {
        probeStarted();
        return new Promise<Response>((resolve) => { resolveProbe = resolve; });
      }
      if (url === "/api/auth/login") {
        return jsonResponse({ success: true, data: { user: { id: "new-user" } } });
      }
      return jsonResponse({ error: "unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { authApi, projectExpensesApi, setSessionExpiredListener } = await import("@/services/api");
    setSessionExpiredListener(onExpired);

    const request = projectExpensesApi.listAccounts();
    await probeReady;
    await authApi.login({ email: "new@example.invalid", password: "test-password" });
    resolveProbe(jsonResponse({ error: "not authenticated" }, 401));
    await expect(request).rejects.toMatchObject({ status: 401 });

    expect(onExpired).not.toHaveBeenCalled();
    expect(window.location.href).toBe("");
  });

  it("keeps the session when refresh succeeds but a business endpoint still returns 401", async () => {
    installBrowserStorage(null);
    const onExpired = vi.fn();
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/bff/accounts") return jsonResponse({ error: "forbidden by policy" }, 401);
      if (url === "/api/bff/auth/refresh") {
        refreshCalls += 1;
        return jsonResponse({ success: true });
      }
      if (url === "/api/auth/me") return jsonResponse({ success: true, data: { user: {}, permissions: {} } });
      return jsonResponse({ error: "unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { projectExpensesApi, setSessionExpiredListener } = await import("@/services/api");
    setSessionExpiredListener(onExpired);

    await expect(projectExpensesApi.listAccounts()).rejects.toMatchObject({ status: 401 });
    expect(refreshCalls).toBe(1);
    expect(onExpired).not.toHaveBeenCalled();
    expect(window.location.href).toBe("");
  });

  it("does not refresh or expire the session for a 403 permission error", async () => {
    installBrowserStorage("valid-token");
    const onExpired = vi.fn();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "Forbidden" }, 403));
    vi.stubGlobal("fetch", fetchMock);

    const { projectExpensesApi, setSessionExpiredListener } = await import("@/services/api");
    setSessionExpiredListener(onExpired);

    await expect(projectExpensesApi.listAccounts()).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onExpired).not.toHaveBeenCalled();
    expect(localStorage.getItem("auth_token")).toBe("valid-token");
    expect(window.location.href).toBe("");
  });

  it("does not expire the session or navigate when refresh is unavailable", async () => {
    installBrowserStorage("valid-token");
    const onExpired = vi.fn();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ error: "upstream unavailable" }, 503));
    vi.stubGlobal("fetch", fetchMock);

    const { projectExpensesApi, setSessionExpiredListener } = await import("@/services/api");
    setSessionExpiredListener(onExpired);

    await expect(projectExpensesApi.listAccounts()).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onExpired).not.toHaveBeenCalled();
    expect(localStorage.getItem("auth_token")).toBe("valid-token");
    expect(window.location.href).toBe("");
  });

  it("does not attempt refresh recursion for login or logout", async () => {
    installBrowserStorage(null);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/login") {
        return jsonResponse({ success: true, data: { user: { id: "u" } } });
      }
      if (url === "/api/bff/auth/logout") return new Response(null, { status: 204 });
      return jsonResponse({ error: "unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { authApi } = await import("@/services/api");
    await authApi.login({ email: "user@example.invalid", password: "test-password" });
    await authApi.logout();

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/auth/login",
      "/api/bff/auth/logout",
    ]);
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
        return jsonResponse({ success: true, legacy_compatibility: true });
      }

      const count = (originalCalls.get(url) ?? 0) + 1;
      originalCalls.set(url, count);
      if (count === 1) return jsonResponse({ error: "expired" }, 401);
      const headers = new Headers(init?.headers);
      expect(headers.has("Authorization")).toBe(false);
      return jsonResponse({ success: true, data: { id: url } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { expensesApi } = await import("@/services/api");
    await Promise.all([
      expensesApi.getById("refresh-concurrent-a"),
      expensesApi.getById("refresh-concurrent-b"),
    ]);

    expect(refreshCalls).toBe(1);
    expect(localStorage.getItem("auth_token")).toBeNull();
  });
});
