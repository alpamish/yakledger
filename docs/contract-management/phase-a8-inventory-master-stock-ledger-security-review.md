# A8 — Inventory Master Data, Stock Ledger and Valuation Security Review

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Review type:** Phase A targeted current-source evidence  
**Review date:** 2026-12-11  
**Status:** Source review only; remediation and runtime verification remain open  
**Authorization:** A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.

## 1. Evidence boundary

Inventory API handlers, validation schemas and selected services were fetched and inspected. Exact blob SHAs are recorded. The nested transaction detail path was not resolved in this fetch and remains unreviewed. Tests were not executed. No code, tests, migrations, workflows or databases were changed.

## 2. Inventory master data

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/inventory/items/route.ts` | `015fd8f3862ba2e7752cad476125ff550a319717` | GET requires inventory:view but item list/count queries have no visible company/project scope. POST delegates create to service; no tenant context is passed. |
| `src/app/api/inventory/items/[id]/route.ts` | `1627c42b62fceb1b05d596d12df1fecd16cfef69` | GET uses findUnique by item ID; PUT delegates update by ID. No company/project scope is visible in the route. |
| `src/app/api/inventory/warehouses/route.ts` | `53b54772aa7fa3b311c6a315a53a8e654a7569b1` | GET lists warehouses globally; POST delegates creation without company/project context. |
| `src/app/api/inventory/warehouses/[id]/route.ts` | `21c4318511a002f6ad0b7db7a583871f9d56ddac` | PUT delegates update by warehouse ID; no caller scope is visible. |
| `src/services/inventory.service.ts` | `f87f906fc2b6aa62049922aee872ca0aa69f5f0f` | Master-data services validate category/UOM existence and activity, unique codes, billable pricing and lifecycle rules, but their function signatures do not carry company/project/actor scope beyond audit user ID. |

The current source therefore behaves as a globally shared inventory master-data surface in these reviewed paths. Whether categories, units and item catalog are intentionally global while warehouses/items are company/project-owned requires an explicit architecture decision. Until that decision exists, do not assume a global query is tenant-safe.

## 3. Stock ledger and reconciliation

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/inventory/transactions/route.ts` | `fccf7ba09a617202de1d239dd7b77b8ba6088c08` | POST applies per-movement permissions (receive, issue, transfer) and validates movement shape, then calls posting services with user ID only. GET queries ledger by item/warehouse/type/status/date without visible company/project scope. |
| `src/app/api/inventory/stock/route.ts` | `579d7999bd982f5e01d332801594db0eac264710` | GET calls stock-card/balance services with caller-supplied item/warehouse IDs without visible scope. POST requires inventory:approve and recomputes balances by optional IDs, again without scope context. |
| `src/app/api/inventory/adjustments/route.ts` | `13b8f4cfbad64304ff3c3ac6af223272af48e22f` | POST requires inventory:adjust and creates draft through service. GET requires inventory:view but queries adjustment transactions globally without company/project scope. |
| `src/services/stock-transaction.service.ts` | `3058440993e4893ba7de7abb229fba38edf1cbbc` | Service documents append-only posted rows, reversal-only corrections, derived balances updated with ledger rows in one transaction, negative-stock prevention, moving-average cost, two-step adjustments, paired transfers and idempotency replay. Its movement common shape includes item, warehouse, optional machinery/project IDs and idempotency key; no actor scope object is present in the service contract. |

Preserve these strong stock invariants: ledger append, balance mutation and audit in one transaction; no negative stock; immutable posted transactions with linked reversal; moving weighted-average cost in integer minor units; idempotency replay; and paired transfer legs. These do not replace company/project authorization on item, warehouse, machinery, project and transaction references.

## 4. Valuation and aggregation

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/inventory/valuation/route.ts` | `2c931f9fcf7acb7db699a70acb2ca15ff095c6fb` | Requires inventory:view but passes optional warehouse/category/useArea/date filters to valuation service without caller scope. |
| `src/services/inventory-valuation.service.ts` | `309562312541b693a4e1f61433928d5e2ea2a20f` | Loads all matching inventory balances and aggregates stock value. Settlement recoverability separately groups supply settlements and machinery supply rows globally. No company/project scope is accepted by the valuation or settlement functions. |

The valuation page can therefore return global inventory and supply settlement totals in the current source unless global visibility is an explicit approved policy. Warehouse/category filters are not authorization boundaries. The same scoped population must feed detail rows, warehouse/category subtotals, stock value and settlement recoverability.

## 5. Validation and reference consistency

`src/lib/validation/stock.ts`, blob `b313b9e0920e454bbe22a01df6f1c30bfad54135`, validates positive quantities, integer minor-unit costs, movement type shapes and optional idempotency keys. It accepts `machineryId` and `projectId` as strings but does not prove those IDs are authorized or belong to the selected warehouse/item.

`src/lib/validation/inventory.ts`, blob `7c5adfc0ededa659e7d5a7db7228db89bb669e4b`, validates item/category/UOM and warehouse field formats. Service-level existence checks exist for category/UOM; tenant and project relationship checks are not represented in the inspected service signatures.

Required relationship invariants:
- item, warehouse, balance, transaction and reversal belong to the same company;
- warehouse/project assignment and any movement projectId are mutually consistent;
- optional machineryId is in the same company/project and is compatible with the item where compatibility rules apply;
- transfer source and destination warehouses belong to the same company and transfer group;
- settlement rows reference the correct source movement and supply issue exactly once;
- idempotency keys are scoped to the correct company/domain so one tenant cannot collide with or replay another tenant's operation.

## 6. Required acceptance tests

1. Company A cannot list, read, update, reconcile or value Company B items, warehouses, balances, transactions or adjustments.
2. Project-scoped users cannot read or post movements for warehouses outside authorized projects.
3. Receipt/issue/return/consumption/transfer rejects item, warehouse, machinery and project references that do not share the required company/project.
4. Transfer with one unauthorized side posts neither leg and changes no balance.
5. Idempotent retry returns the original posting only within the authorized company/domain; cross-company replay is denied.
6. Reversal is authorized against the original transaction's company/project and remains exactly once.
7. Stock reconciliation cannot recompute or expose out-of-scope balance rows.
8. Valuation item rows, warehouse/category totals and recoverability/settlement totals use the same authorized scope.
9. Adjustment list and approval are scoped; only authorized inventory approvers can apply a draft.
10. Read-only inventory users cannot post, adjust, approve, reverse or reconcile.
11. Category/UOM global-vs-company ownership policy is tested explicitly and consistently.

## 7. Disposition

Positive controls to preserve: item/warehouse master-data validation, billable pricing checks, per-movement action permissions, typed movement schemas, append-only ledger, reversal link, atomic balance/audit updates, negative-stock prevention, moving-average valuation and idempotency.

Confirmed source-level gap: reviewed inventory master-data, stock, adjustment, transaction and valuation routes/services do not carry visible caller company/project scope. This may reflect an unfinished single-company legacy domain rather than a demonstrated exploit in a multi-tenant deployment; nevertheless, it does not satisfy the target tenant-safe ERP acceptance criteria without an explicit global-master-data policy and company/project-scoped operational records.

This is source evidence, not runtime exploit verification or passing test evidence. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.** No Phase B implementation, migration, test/workflow change, deployment, production import, merge or frontend cutover is authorized.
