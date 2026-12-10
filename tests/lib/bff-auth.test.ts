import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearAuthCookies,
  getSetCookieHeaders,
  setAuthCookiePair,
} from "@/lib/bff-auth";

describe("BFF auth cookie forwarding", () => {
  it("preserves each upstream Set-Cookie header independently", () => {
    const headers = new Headers();
    Object.defineProperty(headers, "getSetCookie", {
      value: () => [
        "yl_at=access; HttpOnly; Path=/",
        "yl_rt=refresh; HttpOnly; Path=/api/bff",
      ],
    });

    expect(getSetCookieHeaders(headers)).toEqual([
      "yl_at=access; HttpOnly; Path=/",
      "yl_rt=refresh; HttpOnly; Path=/api/bff",
    ]);
  });

  it("returns no cookies when the upstream response has none", () => {
    expect(getSetCookieHeaders(new Headers())).toEqual([]);
  });

  it("scopes refresh-cookie issuance and clearing to the BFF auth route", () => {
    const issued = setAuthCookiePair("access", "refresh")["Set-Cookie"];
    const cleared = clearAuthCookies()["Set-Cookie"];

    expect(issued).toContain("yl_rt=refresh; HttpOnly");
    expect(issued).toContain("Path=/api/bff");
    expect(cleared).toContain("yl_rt=; HttpOnly");
    expect(cleared).toContain("Path=/api/bff");
    expect(cleared).not.toContain("Path=/api/v1/auth");
  });
});


describe("Rust API URL normalization", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("adds the API version when configured with an origin only", async () => {
    vi.stubEnv("NEXT_PUBLIC_RUST_API_URL", "http://127.0.0.1:8080/");
    vi.resetModules();
    const { rustApiUrl } = await import("@/lib/bff-auth");

    expect(rustApiUrl("/company/settings/import")).toBe(
      "http://127.0.0.1:8080/api/v1/company/settings/import",
    );
  });

  it("does not duplicate an existing API version prefix", async () => {
    vi.stubEnv("NEXT_PUBLIC_RUST_API_URL", "https://ledger.example/api/v1/");
    vi.resetModules();
    const { rustApiUrl } = await import("@/lib/bff-auth");

    expect(rustApiUrl("/company")).toBe("https://ledger.example/api/v1/company");
  });

  it("accepts callers that already include the API version prefix", async () => {
    vi.stubEnv("NEXT_PUBLIC_RUST_API_URL", "http://127.0.0.1:8081");
    vi.resetModules();
    const { rustApiUrl } = await import("@/lib/bff-auth");

    expect(rustApiUrl("/api/v1/auth/me")).toBe(
      "http://127.0.0.1:8081/api/v1/auth/me",
    );
  });

  it("normalizes an API-version-only path to the version root", async () => {
    vi.stubEnv("NEXT_PUBLIC_RUST_API_URL", "http://127.0.0.1:8081");
    vi.resetModules();
    const { rustApiUrl } = await import("@/lib/bff-auth");

    expect(rustApiUrl("/api/v1")).toBe("http://127.0.0.1:8081/api/v1/");
  });
});
