import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authApi, request } from "@/services/api";

describe("API response cache session isolation", () => {
  const values = new Map<string, string>();
  let dashboardCalls = 0;
  let attendanceCalls = 0;
  let loginToken = "user-a-token";

  beforeEach(() => {
    values.clear();
    dashboardCalls = 0;
    attendanceCalls = 0;
    const localStorageStub = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    vi.stubGlobal("localStorage", localStorageStub);
    vi.stubGlobal("window", {
      localStorage: localStorageStub,
      location: { href: "" },
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/login")) {
        return new Response(JSON.stringify({ success: true, data: { token: loginToken } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/dashboard")) {
        dashboardCalls += 1;
        return new Response(JSON.stringify({ snapshot: dashboardCalls }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/attendance")) {
        attendanceCalls += 1;
        return new Response(JSON.stringify({ snapshot: attendanceCalls }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does not reuse a cached GET response after switching users", async () => {
    loginToken = "user-a-token";
    await authApi.login({ email: "a@example.test", password: "test" });
    const first = await request<{ snapshot: number }>("/dashboard");
    expect(first.snapshot).toBe(1);

    loginToken = "user-b-token";
    await authApi.login({ email: "b@example.test", password: "test" });
    const second = await request<{ snapshot: number }>("/dashboard");

    expect(second.snapshot).toBe(2);
    expect(dashboardCalls).toBe(2);
  });

  it("never caches attendance GET responses, even within the same session", async () => {
    loginToken = "attendance-user-token";
    await authApi.login({ email: "attendance@example.test", password: "test" });

    const first = await request<{ snapshot: number }>("/api/attendance");
    const second = await request<{ snapshot: number }>("/api/attendance");

    expect(first.snapshot).toBe(1);
    expect(second.snapshot).toBe(2);
    expect(attendanceCalls).toBe(2);
  });

  it("does not reuse a cached GET response when a new session has the same bearer token", async () => {
    loginToken = "reused-token";
    await authApi.login({ email: "first@example.test", password: "test" });
    const first = await request<{ snapshot: number }>("/dashboard");
    expect(first.snapshot).toBe(1);

    // A session rotation or account re-authentication may preserve the
    // compatibility token; the monotonic generation still partitions cache.
    await authApi.login({ email: "second@example.test", password: "test" });
    const second = await request<{ snapshot: number }>("/dashboard");

    expect(second.snapshot).toBe(2);
    expect(dashboardCalls).toBe(2);
  });
});
