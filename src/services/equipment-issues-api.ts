/**
 * Typed client for the canonical Rust equipment-issue endpoints.
 *
 * Kept separate from the legacy machinery-supplies API: equipment issues
 * represent asset-linked stock consumption and claim settlement, not the
 * legacy machinery supply record contract.
 */
import { request } from "./api";


export interface EquipmentAssetOption { id: string; asset_no: string; name: string; status: string; }
export interface EquipmentStockMoveOption { id: string; move_no: string; move_date: string; item_id: string; warehouse_id: string; movement_type: string; quantity: number | string; value_minor: number; project_id: string | null; journal_id: string | null; }
export interface EquipmentContractorOption { id: string; code: string; name: string; status: string; }

export type EquipmentUsageKind = "NONE" | "HOURS" | "ODOMETER" | "CYCLES";
export type EquipmentSettlementMode =
  | "PROJECT_COST"
  | "CONTRACTOR_DEDUCTION"
  | "FREE_ISSUE";

export interface EquipmentIssue {
  id: string;
  company_id: string;
  stock_move_id: string;
  fixed_asset_id: string;
  issue_date: string;
  usage_kind: EquipmentUsageKind;
  usage_reading: number | string | null;
  usage_delta: number | string | null;
  contractor_id: string | null;
  settlement_mode: EquipmentSettlementMode;
  /** Integer minor units (100 minor units = 1 AFN). */
  recoverable_minor: number;
  settled_claim_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  version: number;
}

export interface EquipmentIssueReportRow {
  fixed_asset_id: string;
  asset_no: string;
  project_id: string | null;
  project_code: string | null;
  project_name: string | null;
  contractor_id: string | null;
  contractor_code: string | null;
  contractor_name: string | null;
  issue_count: number;
  issued_cost_minor: number;
  project_cost_minor: number;
  recoverable_minor: number;
  recovered_minor: number;
  usage_delta: number | string;
}

export interface EquipmentIssueFilters {
  fixed_asset_id?: string;
  contractor_id?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface EquipmentIssueReportTotals {
  issue_count: number;
  issued_cost_minor: number;
  project_cost_minor: number;
  recoverable_minor: number;
  recovered_minor: number;
  usage_delta: number | string;
}

export interface EquipmentIssueReportPage {
  rows: EquipmentIssueReportRow[];
  total_count: number;
  totals: EquipmentIssueReportTotals;
}

export interface CreateEquipmentIssuePayload {
  stock_move_id: string;
  fixed_asset_id: string;
  usage_kind?: EquipmentUsageKind;
  usage_reading?: number;
  contractor_id?: string;
  settlement_mode?: EquipmentSettlementMode;
  /** Required and positive only for CONTRACTOR_DEDUCTION. */
  recoverable_minor?: number;
  notes?: string;
}

function toQuery(filters: EquipmentIssueFilters = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

export const equipmentIssuesApi = {
  listAssets: (): Promise<EquipmentAssetOption[]> => request<EquipmentAssetOption[]>("/bff/assets?limit=500"),
  listStockMoves: async (filters: Pick<EquipmentIssueFilters, "from" | "to" | "limit"> = {}): Promise<EquipmentStockMoveOption[]> => {
    const pageSize = filters.limit ?? 500;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
      throw new Error("Stock movement page size must be between 1 and 500");
    }
    const rows: EquipmentStockMoveOption[] = [];
    const seenIds = new Set<string>();
    for (let offset = 0; ; offset += pageSize) {
      const page = await request<EquipmentStockMoveOption[]>(
        `/bff/inventory/moves${toQuery({ from: filters.from, to: filters.to, limit: pageSize, offset })}`,
        { cache: "no-store" },
      );
      // The API clamps offsets. If a caller advances beyond that cap, the
      // same page can be returned forever; concurrent inserts can also shift
      // offset pages. Never silently return duplicates or loop indefinitely.
      if (page.some((move) => seenIds.has(move.id))) {
        throw new Error("Stock movement list changed while loading; narrow the date range and retry");
      }
      for (const move of page) seenIds.add(move.id);
      rows.push(...page);
      if (page.length < pageSize) return rows;
    }
  },
  listContractors: (): Promise<EquipmentContractorOption[]> => request<EquipmentContractorOption[]>("/bff/contractors?status=ACTIVE&limit=500"),
  list: (filters: EquipmentIssueFilters = {}): Promise<EquipmentIssue[]> =>
    request<EquipmentIssue[]>(`/bff/inventory/equipment-issues${toQuery(filters)}`),

  report: (filters: EquipmentIssueFilters = {}): Promise<EquipmentIssueReportPage> =>
    request<EquipmentIssueReportPage>(`/bff/inventory/equipment-issues/report${toQuery(filters)}`),

  reportAll: async (filters: EquipmentIssueFilters = {}, pageSize = 200): Promise<EquipmentIssueReportRow[]> => {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
      throw new Error("Equipment report page size must be between 1 and 500");
    }
    const fetchPage = (offset: number) => request<EquipmentIssueReportPage>(
      `/bff/inventory/equipment-issues/report${toQuery({ ...filters, limit: pageSize, offset })}`,
      { cache: "no-store" },
    );
    const first = await fetchPage(0);
    const rows = [...first.rows];
    while (rows.length < first.total_count) {
      const page = await fetchPage(rows.length);
      if (page.rows.length === 0) throw new Error("Equipment report changed while it was being exported");
      rows.push(...page.rows);
    }
    if (rows.length !== first.total_count) throw new Error("Equipment report changed while it was being exported");
    return rows;
  },

  create: (payload: CreateEquipmentIssuePayload): Promise<EquipmentIssue> =>
    request<EquipmentIssue>("/bff/inventory/equipment-issues", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
