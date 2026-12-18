import type { EquipmentAssetOption, EquipmentIssue, EquipmentStockMoveOption } from "@/services/equipment-issues-api";

export interface EquipmentIssueReport {
  totalCost: number;
  projectCost: number;
  contractorRecoverable: number;
  settledRecoverable: number;
  grouped: Array<[string, { count: number; cost: number; recoverable: number; usageDelta: number }]>;
}

/** Build report totals from linked stock-ledger movements and equipment issues.
 * Stock ISSUE movements carry negative quantities and values, so costs are
 * presented as positive amounts while the ledger retains its signed values.
 */
export function buildEquipmentIssueReport(
  items: Pick<EquipmentIssue, "stock_move_id" | "fixed_asset_id" | "recoverable_minor" | "settled_claim_id" | "usage_delta">[],
  moves: Pick<EquipmentStockMoveOption, "id" | "value_minor" | "project_id">[],
  assets: Pick<EquipmentAssetOption, "id" | "asset_no">[],
): EquipmentIssueReport {
  const moveById = new Map(moves.map((move) => [move.id, move]));
  const assetNumberById = new Map(assets.map((asset) => [asset.id, asset.asset_no]));
  let totalCost = 0;
  let projectCost = 0;
  let contractorRecoverable = 0;
  let settledRecoverable = 0;
  const grouped = new Map<string, { count: number; cost: number; recoverable: number; usageDelta: number }>();

  for (const issue of items) {
    const move = moveById.get(issue.stock_move_id);
    const cost = Math.abs(Number(move?.value_minor ?? 0));
    totalCost += cost;
    if (move?.project_id != null) projectCost += cost;
    contractorRecoverable += issue.recoverable_minor;
    if (issue.settled_claim_id) settledRecoverable += issue.recoverable_minor;

    const key = assetNumberById.get(issue.fixed_asset_id) ?? issue.fixed_asset_id;
    const current = grouped.get(key) ?? { count: 0, cost: 0, recoverable: 0, usageDelta: 0 };
    current.count += 1;
    current.cost += cost;
    current.recoverable += issue.recoverable_minor;
    current.usageDelta += Number(issue.usage_delta ?? 0);
    grouped.set(key, current);
  }

  return { totalCost, projectCost, contractorRecoverable, settledRecoverable, grouped: [...grouped.entries()] };
}
