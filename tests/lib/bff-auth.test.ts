import { describe, expect, it } from "vitest";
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
