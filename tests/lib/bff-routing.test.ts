import { isRustRoute, matchesRoutePrefix } from "@/lib/bff-routing";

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


describe("isRustRoute", () => {
  it("routes AI assistant conversation endpoints to Rust without matching lookalikes", () => {
    expect(isRustRoute("/ai/conversations")).toBe(true);
    expect(isRustRoute("/ai/conversations/conversation-id/messages")).toBe(true);
    expect(isRustRoute("/ai-archive")).toBe(false);
  });

  it("routes canonical contracts and company settings endpoints to Rust", () => {
    expect(isRustRoute("/contracts")).toBe(true);
    expect(isRustRoute("/contracts/contract-id")).toBe(true);
    expect(isRustRoute("/contracts-archive")).toBe(false);
    expect(isRustRoute("/cost-centers")).toBe(true);
    expect(isRustRoute("/cost-centers/center-id")).toBe(true);
    expect(isRustRoute("/cost-centers-archive")).toBe(false);
    expect(isRustRoute("/company")).toBe(true);
    expect(isRustRoute("/company/settings/import")).toBe(true);
    expect(isRustRoute("/company-archive")).toBe(false);
    expect(isRustRoute("/settings")).toBe(false);
  });

  it("routes every registered supplier procurement resource to Rust", () => {
    expect(isRustRoute("/suppliers")).toBe(true);
    expect(isRustRoute("/suppliers/supplier-id")).toBe(true);
    expect(isRustRoute("/purchase-orders/po-id/approve")).toBe(true);
    expect(isRustRoute("/goods-receipts/grn-id/reverse")).toBe(true);
    expect(isRustRoute("/supplier-invoices/invoice-id/post")).toBe(true);
    expect(isRustRoute("/procurement")).toBe(false);
  });

  it("does not route aliases that have no matching Rust top-level resource", () => {
    for (const path of [
      "/me",
      "/employees",
      "/loans",
      "/reimbursement",
      "/machinery",
      "/backup",
      "/sync",
    ]) {
      expect(isRustRoute(path)).toBe(false);
    }
    expect(isRustRoute("/auth/me")).toBe(true);
    expect(isRustRoute("/payroll/employees")).toBe(true);
    expect(isRustRoute("/payroll/loans")).toBe(true);
    expect(isRustRoute("/wallets/wallet-id/reimburse")).toBe(true);
  });

  it("does not classify unrelated legacy endpoints as Rust routes", () => {
    expect(isRustRoute("/contractor-claims")).toBe(false);
    expect(isRustRoute("/contractor-payments")).toBe(false);
  });
});
