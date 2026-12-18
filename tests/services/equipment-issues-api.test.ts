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

  it("loads inventory stock movements for the selector", async () => {
    requestMock.mockResolvedValue([]);
    await equipmentIssuesApi.listStockMoves();
    expect(requestMock).toHaveBeenCalledWith("/bff/inventory/moves?limit=500");
  });

  it("loads active contractors for deduction settlement", async () => {
    requestMock.mockResolvedValue([]);
    await equipmentIssuesApi.listContractors();
    expect(requestMock).toHaveBeenCalledWith("/bff/contractors?status=ACTIVE&limit=500");
  });

  it("loads journal-reconciled equipment report totals with the selected filters", async () => {
    requestMock.mockResolvedValue([]);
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
