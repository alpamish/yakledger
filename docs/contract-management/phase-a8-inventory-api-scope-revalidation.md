# Phase A8 — legacy inventory API and stock-ledger scope revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/inventory/adjustments/route.ts` | `13b8f4cfbad64304ff3c3ac6af223272af48e22f` |
| `src/app/api/inventory/alerts/route.ts` | `9d60e216390e23654a8a3c80a5a95f408b73b6e9` |
| `src/app/api/inventory/categories/route.ts` | `01e309834b6ff91b99974f7242dea05059c63338` |
| `src/app/api/inventory/categories/[id]/route.ts` | `d196e28bbcd9af5fa9670af415fc7335c5f98564` |
| `src/app/api/inventory/items/route.ts` | `015fd8f3862ba2e7752cad476125ff550a319717` |
| `src/app/api/inventory/items/[id]/route.ts` | `1627c42b62fceb1b05d596d12df1fecd16cfef69` |
| `src/app/api/inventory/stock/route.ts` | `579d7999bd982f5e01d332801594db0eac264710` |
| `src/app/api/inventory/transactions/route.ts` | `fccf7ba09a617202de1d239dd7b77b8ba6088c08` |
| `src/app/api/inventory/transactions/[id]/actions/route.ts` | `e1eca7214a5cfb78b4cac86ecf30bc2f18286718` |
| `src/app/api/inventory/units/route.ts` | `9dac2a4f1051baeafd2989ec9ab54d3884a91e46` |
| `src/app/api/inventory/units/[id]/route.ts` | `bafb120e7aa3dfe62187aab54b2cdb42b945f7ae` |
| `src/app/api/inventory/valuation/route.ts` | `2c931f9fcf7acb7db699a70acb2ca15ff095c6fb` |
| `src/app/api/inventory/warehouses/route.ts` | `53b54772aa7fa3b311c6a315a53a8e654a7569b1` |
| `src/app/api/inventory/warehouses/[id]/route.ts` | `21c4318511a002f6ad0b7db7a583871f9d56ddac` |
| `src/services/stock-transaction.service.ts` | `3058440993e4893ba7de7abb229fba38edf1cbbc` |
| `src/services/inventory.service.ts` | `f87f906fc2b6aa62049922aee872ca0aa69f5f0f` |
| `src/services/inventory-alerts.service.ts` | `5a5886bef71997a7756a6dfbc838ae95ee541148` |
| `src/services/inventory-valuation.service.ts` | `309562312541b693a4e1f61433928d5e2ea2a20f` |

## 2. Positive controls to preserve

- Stock movement posting uses a single typed endpoint with per-kind permissions for receipt, issue, return, consumption and transfer.
- Stock transaction services use transactions for posting, reversal and adjustment approval; audit events and balance updates are coordinated with ledger writes.
- Negative stock is rejected; movement type and item/warehouse checks are validated; transfers preserve custody; adjustment is DRAFT then approval.
- Stock ledger has idempotency-key handling and reversal linkage; balances can be recomputed from ledger.
- Inventory billing behavior preserves moving-average cost, billable-item sale price, contractor deduction rules, free issue company cost and settlement snapshots.
- Existing tests cover permission gating, receipt/issue/transfer, adjustment approval, reversal, billing, cost valuation and settlement snapshots. Preserve these financial and stock invariants.

## 3. Residual findings

### API routes have permission checks but no visible tenant/project scope

- Inventory categories, items, units and warehouses list/detail/create/update routes use inventory permissions but no company/project access scope.
- Inventory transaction list and adjustment list query stock transactions without scope.
- Stock balance, stock card, stock alerts and valuation endpoints return aggregates without caller company/project scope.
- Stock transaction reverse/approve action route requires inventory:approve but passes transaction ID to service without scoped parent resolution.
- Inventory transaction POST selects per-kind permission but passes request itemId, warehouseId, transfer destination and optional projectId into service without caller scope/relationship validation.
- These findings may reflect an intentionally global inventory master/catalog in the legacy single-company deployment. They are not acceptable as implicit assumptions for a multi-company/multi-project ERP: define whether catalog data is global, company-shared or project-specific and encode that policy.

### Service-level relationships and project dimension

- Stock transaction service loads inventory item and warehouse by ID only. It accepts optional projectId and stores it on the ledger transaction, but does not visibly verify that the project belongs to the caller's company or that the user may operate in it.
- Transfer validates source/destination warehouse existence and stock sufficiency, but same-company/project membership of both warehouses is not established in the service.
- InventoryBalance lookups and `getBalances` are keyed by item/warehouse and do not filter projectId; stock card is item/warehouse-based; alerts and valuation aggregate balances globally. Confirm whether inventory is intentionally pooled across projects. If project-owned stock is required, balance keys/queries and reconciliation must include project and company.
- Inventory master-data services load categories, units, warehouses and items by ID without a caller scope. Item category/UOM and parent category relationships need same-company policy and integrity constraints.
- Adjustment create and approval services accept IDs and user ID without caller scope; preserve transactionality and ensure adjustment approval cannot apply a foreign warehouse/item.

### Audit and mutation boundaries

- Inventory item/category/unit/warehouse mutations use services; inspect all public service callers before adding scope contracts to avoid alternate unscoped entry points.
- Stock adjustment list returns up to 200 rows and related item/warehouse names; it should use same scope as transaction ledger.
- Alert and valuation services need explicit scope parameters or a documented global-inventory permission that cannot be assigned to project-limited users.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/inventory.test.ts` | `92310a66bac248096eed72ec7dfb3ce4b109314a` | Unit/category/warehouse CRUD permission gating and duplicate codes. |
| `tests/api/stock.test.ts` | `e3142be9a124a91222ea0632bcf236f1cf6fab46` | Receipt, stock balance, invalid payloads, permission gating, adjustment approval and movement reversal. |
| `tests/api/inventory-billing.test.ts` | `eb9f47f8b16585ec85a4fdb0c7982f242bd708f2` | Billable item validation, sale vs cost, free issue, snapshots, valuation and settlement. |

The inspected tests do not include cross-company/project item, warehouse, stock transaction, adjustment, balance, alert or valuation isolation. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Decide inventory catalog and stock ownership model: global reference catalog, company catalog, project stock, or a controlled combination.
2. Add company/project scope to stock transaction, adjustment, balance, stock-card, alert and valuation queries.
3. Validate item, category, UOM, warehouse, transfer destination and project IDs under the same authorized company/project.
4. Add same-company/same-project constraints for transfer source/destination and ledger relationships.
5. If project stock is supported, include projectId/companyId in balance derivation/recompute keys and stock valuation/alerts; otherwise explicitly define pooled warehouse policy and prevent cross-company access.
6. Preserve ledger idempotency, negative-stock prohibition, moving-average cost, reversal, approval and audit transactionality.
7. Add adversarial cross-company/project tests for all inventory read/write endpoints and aggregate reports.

## 6. Evidence boundary

- Source and test files were fetched and inspected; tests were not executed.
- This is a legacy inventory API revalidation and complements the earlier master-data/stock-ledger/valuation reconciliation. No code, tests, migrations, workflows, databases or inventory data were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
