/**
 * Typed client for the canonical Rust equipment-issue endpoints.
 *
 * Kept separate from the legacy machinery-supplies API: equipment issues
 * represent asset-linked stock consumption and claim settlement, not the
 * legacy machinery supply record contract.
 */
import { request } from "./api";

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
  usage_reading: number | null;
  usage_delta: number | null;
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

export interface EquipmentIssueFilters {
  fixed_asset_id?: string;
  contractor_id?: string;
  from?: string;
  to?: string;
  limit?: number;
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
  list: (filters: EquipmentIssueFilters = {}): Promise<EquipmentIssue[]> =>
    request<EquipmentIssue[]>(`/bff/inventory/equipment-issues${toQuery(filters)}`),

  create: (payload: CreateEquipmentIssuePayload): Promise<EquipmentIssue> =>
    request<EquipmentIssue>("/bff/inventory/equipment-issues", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
