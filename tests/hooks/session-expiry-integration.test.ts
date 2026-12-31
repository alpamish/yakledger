import { afterEach, describe, expect, it, vi } from "vitest";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("session expiry integration", () => {
  it("moves the store to logged out without navigating the document", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    vi.stubGlobal("window", { location: { href: "/" } });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/bff/auth/refresh") return jsonResponse({ error: "rejected" }, 401);
      if (url === "/api/auth/me") return jsonResponse({ error: "not authenticated" }, 401);
      return jsonResponse({ error: "expired" }, 401);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { request } = await import("@/services/api");
    const { useExpenseStore } = await import("@/hooks/use-expense-store");
    useExpenseStore.setState({
      isAuthenticated: true,
      isLoadingAuth: false,
      user: { id: "user-1", email: "user@example.invalid", name: "User", role: "USER" } as never,
      userPermissions: { "expenses:view": true },
    });

    await expect(request("/bff/accounts")).rejects.toMatchObject({ status: 401 });

    expect(useExpenseStore.getState()).toMatchObject({
      isAuthenticated: false,
      isLoadingAuth: false,
      user: null,
      userPermissions: {},
    });
    expect(window.location.href).toBe("/");
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/bff/accounts",
      "/api/bff/auth/refresh",
      "/api/auth/me",
    ]);
  });
});
