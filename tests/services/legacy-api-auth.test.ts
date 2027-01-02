import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { employeesApi } from "@/services/employee-api";
import { payrollApi } from "@/services/payroll-api";

describe("legacy API authentication for Rust-only sessions", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    vi.stubGlobal("window", { location: { href: "/" } });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not navigate to login when payroll summary has no legacy bearer token", async () => {
    const currentLocation = window.location.href;

    await expect(payrollApi.summary()).rejects.toMatchObject({ status: 401 });

    expect(window.location.href).toBe(currentLocation);
  });

  it("does not navigate to login when employee dashboard has no legacy bearer token", async () => {
    const currentLocation = window.location.href;

    await expect(employeesApi.getDashboard()).rejects.toMatchObject({ status: 401 });

    expect(window.location.href).toBe(currentLocation);
  });

  it("uses the shared refresh path instead of navigating when a legacy bearer is present", async () => {
    localStorage.setItem("auth_token", "legacy-token");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(payrollApi.summary()).rejects.toMatchObject({ status: 401 });

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/payroll/summary",
      "/api/bff/auth/refresh",
      "/api/auth/me",
    ]);
    expect(window.location.href).toBe("/");
  });
});
