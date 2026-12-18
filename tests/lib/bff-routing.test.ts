import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isRustRoute, matchesRoutePrefix, RUST_ROUTE_PREFIXES } from "@/lib/bff-routing";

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


  it("keeps every BFF Rust prefix aligned with a registered Axum route", () => {
    const routerSource = readFileSync(
      resolve(process.cwd(), "backend/crates/api/src/routes/mod.rs"),
      "utf8"
    );
    const registeredPaths = [
      ...routerSource.matchAll(/\.route\(\s*"([^"]+)"/g),
    ].map((match) => match[1]);

    for (const prefix of RUST_ROUTE_PREFIXES) {
      expect(
        registeredPaths.some(
          (path) => path === prefix || path.startsWith(`${prefix}/`)
        ),
        `BFF prefix ${prefix} has no registered Axum route`
      ).toBe(true);
    }
  });

  it("does not classify unrelated legacy endpoints as Rust routes", () => {
    expect(isRustRoute("/contractor-claims")).toBe(false);
    expect(isRustRoute("/contractor-payments")).toBe(false);
  });
  it("registers the equipment-issues list/create endpoint used by the typed adapter", () => {
    const routerSource = readFileSync(
      resolve(process.cwd(), "backend/crates/api/src/routes/mod.rs"),
      "utf8"
    );
    expect(routerSource).toContain('"/inventory/equipment-issues"');
    expect(routerSource).toMatch(
      /"\/inventory\/equipment-issues"[\s\S]{0,180}get\(inventory::list_equipment_issues\)\.post\(inventory::create_equipment_issue\)/
    );
    expect(isRustRoute("/inventory/equipment-issues")).toBe(true);
    expect(isRustRoute("/inventory/equipment-issues?fixed_asset_id=asset-1")).toBe(true);
    expect(isRustRoute("/inventory/equipment-issues-archive")).toBe(true);
  });

});