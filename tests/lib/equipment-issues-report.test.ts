import { describe, expect, it } from "vitest";
import { buildEquipmentIssueReport, buildEquipmentIssueReportCsv } from "@/lib/equipment-issues-report";

describe("buildEquipmentIssueReport", () => {
  it("reports positive issued and project costs from signed negative stock issues", () => {
    const report = buildEquipmentIssueReport(
      [
        { stock_move_id: "move-1", fixed_asset_id: "asset-1", recoverable_minor: 250_000, settled_claim_id: "claim-1", usage_delta: "12.5" },
        { stock_move_id: "move-2", fixed_asset_id: "asset-1", recoverable_minor: 75_000, settled_claim_id: null, usage_delta: "3.5" },
        { stock_move_id: "move-3", fixed_asset_id: "asset-2", recoverable_minor: 0, settled_claim_id: null, usage_delta: null },
      ],
      [
        { id: "move-1", value_minor: -125_000, project_id: "project-1" },
        { id: "move-2", value_minor: -50_000, project_id: null },
        { id: "move-3", value_minor: -25_000, project_id: "project-2" },
      ],
      [
        { id: "asset-1", asset_no: "EQ-001" },
        { id: "asset-2", asset_no: "EQ-002" },
      ],
    );

    expect(report).toMatchObject({
      totalCost: 200_000,
      projectCost: 150_000,
      contractorRecoverable: 325_000,
      settledRecoverable: 250_000,
    });
    expect(report.grouped).toEqual([
      ["EQ-001", { count: 2, cost: 175_000, recoverable: 325_000, usageDelta: 16 }],
      ["EQ-002", { count: 1, cost: 25_000, recoverable: 0, usageDelta: 0 }],
    ]);
  });

  it("keeps missing linked movements at zero and falls back to the asset id", () => {
    const report = buildEquipmentIssueReport(
      [{ stock_move_id: "missing", fixed_asset_id: "asset-x", recoverable_minor: 0, settled_claim_id: null, usage_delta: null }],
      [],
      [],
    );
    expect(report.totalCost).toBe(0);
    expect(report.projectCost).toBe(0);
    expect(report.grouped).toEqual([
      ["asset-x", { count: 1, cost: 0, recoverable: 0, usageDelta: 0 }],
    ]);
  });

  it("exports quoted UTF-8 CSV and neutralizes spreadsheet formulas in text fields", () => {
    const csv = buildEquipmentIssueReportCsv([{
      fixed_asset_id: "asset-1",
      asset_no: '=HYPERLINK("https://bad.invalid")',
      project_id: "project-1",
      project_code: "P,01",
      project_name: 'Road "A"',
      contractor_id: "contractor-1",
      contractor_code: "+CMD",
      contractor_name: "Builder",
      issue_count: 2,
      issued_cost_minor: 125000,
      project_cost_minor: 100000,
      recoverable_minor: 25000,
      recovered_minor: 10000,
      usage_delta: "12.5",
    }], {
      asset: "Asset", project: "Project", contractor: "Contractor",
      issueCount: "Issues", issuedCostMinor: "Issued cost (AFN minor)",
      projectCostMinor: "Project cost (AFN minor)",
      recoverableMinor: "Recoverable (AFN minor)",
      recoveredMinor: "Recovered (AFN minor)", usageDelta: "Usage",
    });

    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=HYPERLINK(""https://bad.invalid"")"');
    expect(csv).toContain('"P,01 — Road ""A"""');
    expect(csv).toContain('"\'+CMD — Builder"');
    expect(csv).toContain('"125000","100000","25000","10000","12.5"');
  });
});
