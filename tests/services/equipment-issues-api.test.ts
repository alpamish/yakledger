import { beforeEach, describe, expect, it, vi } from "vitest";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock("@/services/api", () => ({ request: requestMock }));

import { equipmentIssuesApi } from "@/services/equipment-issues-api";

describe("equipmentIssuesApi", () => {
  beforeEach(() => requestMock.mockReset());

  it("lists equipment issues with only supplied filters", async () => {
    requestMock.mockResolvedValue([]);
    await equipmentIssuesApi.list({
      fixed_asset_id: "asset-1",
      from: "2026-01-01",
      limit: 50,
    });
    expect(requestMock).toHaveBeenCalledWith(
      "/bff/inventory/equipment-issues?fixed_asset_id=asset-1&from=2026-01-01&limit=50"
    );
  });

  it("omits empty filters and supports an unfiltered list", async () => {
    requestMock.mockResolvedValue([]);
    await equipmentIssuesApi.list({ contractor_id: "", to: undefined });
    expect(requestMock).toHaveBeenCalledWith("/bff/inventory/equipment-issues");
  });

  it("loads canonical fixed assets for the selector", async () => {
    requestMock.mockResolvedValue([]);
    await equipmentIssuesApi.listAssets();
    expect(requestMock).toHaveBeenCalledWith("/bff/assets?limit=500");
  });

  it("loads inventory stock movements across every page for the selector", async () => {
    requestMock
      .mockResolvedValueOnce(Array.from({ length: 500 }, (_, index) => ({ id: `move-${index}` })))
      .mockResolvedValueOnce([{ id: "move-500" }]);
    const rows = await equipmentIssuesApi.listStockMoves();
    expect(rows).toHaveLength(501);
    expect(requestMock).toHaveBeenNthCalledWith(
      1,
      "/bff/inventory/moves?limit=500&offset=0",
      { cache: "no-store" },
    );
    expect(requestMock).toHaveBeenNthCalledWith(
      2,
      "/bff/inventory/moves?limit=500&offset=500",
      { cache: "no-store" },
    );
  });

  it("stops if offset pagination repeats a stock movement", async () => {
    requestMock
      .mockResolvedValueOnce([{ id: "move-1" }, { id: "move-2" }])
      .mockResolvedValueOnce([{ id: "move-2" }, { id: "move-3" }]);
    await expect(equipmentIssuesApi.listStockMoves({ limit: 2 })).rejects.toThrow(
      "Stock movement list changed while loading",
    );
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(requestMock).toHaveBeenLastCalledWith(
      "/bff/inventory/moves?limit=2&offset=2",
      { cache: "no-store" },
    );
  });

  it("rejects invalid stock movement page sizes", async () => {
    await expect(equipmentIssuesApi.listStockMoves({ limit: 501 })).rejects.toThrow("between 1 and 500");
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("loads active contractors for deduction settlement", async () => {
    requestMock.mockResolvedValue([]);
    await equipmentIssuesApi.listContractors();
    expect(requestMock).toHaveBeenCalledWith("/bff/contractors?status=ACTIVE&limit=500");
  });

  it("loads journal-reconciled equipment report totals with the selected filters", async () => {
    requestMock.mockResolvedValue({ rows: [], total_count: 0, totals: { issue_count: 0, issued_cost_minor: 0, project_cost_minor: 0, recoverable_minor: 0, recovered_minor: 0, usage_delta: 0 } });
    await equipmentIssuesApi.report({
      fixed_asset_id: "asset-1",
      contractor_id: "contractor-1",
      from: "2026-02-01",
      to: "2026-02-28",
    });
    expect(requestMock).toHaveBeenCalledWith(
      "/bff/inventory/equipment-issues/report?fixed_asset_id=asset-1&contractor_id=contractor-1&from=2026-02-01&to=2026-02-28"
    );
  });

  it("requests stable report pages with the requested limit and offset", async () => {
    requestMock.mockResolvedValue({ rows: [], total_count: 9, totals: { issue_count: 9, issued_cost_minor: 900, project_cost_minor: 800, recoverable_minor: 700, recovered_minor: 600, usage_delta: "12.5" } });
    const page = await equipmentIssuesApi.report({ limit: 4, offset: 4 });
    expect(requestMock).toHaveBeenCalledWith("/bff/inventory/equipment-issues/report?limit=4&offset=4");
    expect(page.total_count).toBe(9);
    expect(page.totals.issued_cost_minor).toBe(900);
  });

  it("fetches every report page for complete exports", async () => {
    requestMock
      .mockResolvedValueOnce({ rows: [{ asset_no: "EQ-001" }, { asset_no: "EQ-002" }], total_count: 3, totals: { issue_count: 3, issued_cost_minor: 300, project_cost_minor: 250, recoverable_minor: 200, recovered_minor: 100, usage_delta: 6 } })
      .mockResolvedValueOnce({ rows: [{ asset_no: "EQ-003" }], total_count: 3, totals: { issue_count: 3, issued_cost_minor: 300, project_cost_minor: 250, recoverable_minor: 200, recovered_minor: 100, usage_delta: 6 } });
    const rows = await equipmentIssuesApi.reportAll({ fixed_asset_id: "asset-1" }, 2);
    expect(rows.map((row) => row.asset_no)).toEqual(["EQ-001", "EQ-002", "EQ-003"]);
    expect(requestMock).toHaveBeenNthCalledWith(
      1,
      "/bff/inventory/equipment-issues/report?fixed_asset_id=asset-1&limit=2&offset=0",
      { cache: "no-store" },
    );
    expect(requestMock).toHaveBeenNthCalledWith(
      2,
      "/bff/inventory/equipment-issues/report?fixed_asset_id=asset-1&limit=2&offset=2",
      { cache: "no-store" },
    );
  });

  it("rejects an incomplete export if a later report page is empty", async () => {
    requestMock
      .mockResolvedValueOnce({ rows: [{ asset_no: "EQ-001" }], total_count: 2, totals: { issue_count: 2, issued_cost_minor: 200, project_cost_minor: 150, recoverable_minor: 100, recovered_minor: 50, usage_delta: 2 } })
      .mockResolvedValueOnce({ rows: [], total_count: 2, totals: { issue_count: 2, issued_cost_minor: 200, project_cost_minor: 150, recoverable_minor: 100, recovered_minor: 50, usage_delta: 2 } });
    await expect(equipmentIssuesApi.reportAll({}, 1)).rejects.toThrow("changed while it was being exported");
    expect(requestMock).toHaveBeenCalledWith(
      "/bff/inventory/equipment-issues/report?limit=1&offset=0",
      { cache: "no-store" },
    );
  });

  it("creates an equipment issue using the Rust snake_case contract", async () => {
    const payload = {
      stock_move_id: "move-1",
      fixed_asset_id: "asset-1",
      usage_kind: "HOURS" as const,
      usage_reading: 125.5,
      settlement_mode: "CONTRACTOR_DEDUCTION" as const,
      contractor_id: "contractor-1",
      recoverable_minor: 250000,
      notes: "Excavator hydraulic oil",
    };
    requestMock.mockResolvedValue({ id: "issue-1", ...payload });
    await equipmentIssuesApi.create(payload);
    expect(requestMock).toHaveBeenCalledWith(
      "/bff/inventory/equipment-issues",
      { method: "POST", body: JSON.stringify(payload) }
    );
  });
});
