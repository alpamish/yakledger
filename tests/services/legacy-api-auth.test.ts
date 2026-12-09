import { beforeEach, describe, expect, it, vi } from "vitest";
import { employeesApi } from "@/services/employee-api";
import { payrollApi } from "@/services/payroll-api";

describe("legacy API authentication for Rust-only sessions", () => {
  beforeEach(() => {
    localStorage.removeItem("auth_token");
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
});
