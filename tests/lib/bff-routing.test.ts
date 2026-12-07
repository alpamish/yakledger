import { matchesRoutePrefix } from "@/lib/bff-routing";

describe("matchesRoutePrefix", () => {
  it("matches the exact route prefix", () => {
    expect(matchesRoutePrefix("/expenses", "/expenses")).toBe(true);
  });

  it("matches Rust contracts routes without matching lookalike paths", () => {
    expect(matchesRoutePrefix("/contracts", "/contracts")).toBe(true);
    expect(matchesRoutePrefix("/contracts/123", "/contracts")).toBe(true);
    expect(matchesRoutePrefix("/contracts-archive", "/contracts")).toBe(false);
  });

  it("matches nested routes", () => {
    expect(matchesRoutePrefix("/expenses/123/reverse", "/expenses")).toBe(true);
  });

  it("rejects lookalike prefixes without a segment boundary", () => {
    expect(matchesRoutePrefix("/expenses-archive", "/expenses")).toBe(false);
    expect(matchesRoutePrefix("/expenses2", "/expenses")).toBe(false);
  });

  it("normalizes a missing leading slash", () => {
    expect(matchesRoutePrefix("expenses/123", "/expenses")).toBe(true);
  });
});
