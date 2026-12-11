# Phase A8 — inventory master data, stock ledger and valuation security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source/schema review and documentation only; A8 HOLD / Phase B FROZEN.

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
| `src/services/inventory-valuation.service.ts` | `309562312541b693a4e1f61433928d5e2ea2a20f` |
| `src/services/inventory-alerts.service.ts` | `5a5886bef71997a7756a6dfbc838ae95ee541148` |
| `prisma/schema.pg.prisma` | `c70ca90e9bc93b8e7bde6d2b6719a1e325f18907` |
| `tests/api/inventory.test.ts` | `92310a66bac248096eed72ec7dfb3ce4b109314a` |
| `tests/api/stock.test.ts` | `e3142be9a124a91222ea0632bcf236f1cf6fab46` |
| `tests/api/inventory-billing.test.ts` | `eb9f47f8b16585ec85a4fdb0c7982f242bd708f2` |

## 2. Positive controls to preserve

- Stock movements use a single posting service with positive-quantity validation and conditional balance decrement to prevent negative stock.
- Receipt/issue/return/consumption and transfer pair posting run in database transactions; transfer requires different source/destination warehouses.
- Stock transaction rows are immutable history; reversals create compensating movement rows, mark original reversed and link reversalOfId.
- Adjustments are DRAFT until inventory:approve; approval applies the stock movement and audit in a transaction.
- Idempotency keys prevent duplicate movement posting; transfer replay validates movement type and returns both transfer halves.
- Inventory item/category/unit/warehouse service operations use transactions and audit; moving-average cost and valuation use integer minor units.
- Existing tests cover permission gates, receipt/issue/transfer, negative stock, adjustment approval, reversal, billable issue/settlement and valuation behavior.

## 3. Confirmed critical tenant/scope gap

### P0 — inventory schema has no company/tenant ownership on master or stock tables

The inspected PostgreSQL Prisma schema models `InventoryCategory`, `InventoryItem`, `Warehouse`, `UnitOfMeasure`, `InventoryBalance` and `StockTransaction` without companyId/tenantId. Warehouse has a free-form projectName; StockTransaction has an optional free-form projectId, but neither establishes a relational tenant/project boundary. Item/category/unit codes are globally unique.

### P0 — inventory API and services have no company/project access predicates

- Inventory list/detail/create/update, warehouse/category/unit, stock balance/card, transaction list/post, adjustment and valuation routes gate only on broad inventory permissions.
- Service functions load items, warehouses, balances and transactions by global IDs with no company/project scope or actor context.
- GET transaction, adjustments, stock, alerts and valuation endpoints aggregate global inventory records.
- `recomputeBalances` can replay/reconcile all stock transaction rows, with optional itemId/warehouseId filters but no tenant restriction.
- Therefore the current subsystem is a global/single-ledger inventory implementation. It cannot safely support multiple companies or project-isolated stores without a tenant model and enforcement layer. If production is currently single-company, record that as an explicit limitation; it must not be mistaken for multi-tenant readiness.

### P0 — stock transaction idempotency replay is global

- `ensureNotReplayed` looks up a global unique idempotencyKey and returns the existing transaction to the caller without verifying actor, company, item, warehouse or request fingerprint.
- Transfer replay similarly loads by global idempotencyKey and returns the linked transfer pair.
- Bind replay keys to tenant/company + safe principal + request fingerprint and reauthorize the existing movement before returning it.

### P1 — project references are opaque/free-form

- StockTransaction.projectId is a nullable string, not a foreign key to Project; Warehouse.projectName is a free-form string.
- Movement inputs can set projectId without validating that the selected project exists, belongs to the warehouse/company, or is within the caller's scope.
- For project-level inventory, use a relational project/company reference and validate item/warehouse/project compatibility on every movement.

### P1 — master-data updates rely on global IDs

- Item update accepts categoryId/baseUomId and service loads those by ID only. Category create/update accepts parentId and service loads parent by ID only. These are globally shared tables today, but become cross-tenant reference injection points if tenant partitioning is added without composite ownership constraints.
- Inventory item detail includes machinery compatibility rows and machinery names without machinery scope. Since item detail is global today, this is consistent with global inventory but not acceptable for a future tenant-isolated design.

## 4. Existing tests inspected (not run)

- `tests/api/inventory.test.ts` covers units/categories/warehouses permission gating and duplicate codes.
- `tests/api/stock.test.ts` covers receipt, movement validation, permission gates, adjustment approval and reversal.
- `tests/api/inventory-billing.test.ts` covers billable pricing, contractor settlement, stock valuation and permission gates.
- Existing tests do not establish company/tenant isolation, project-level warehouse authorization, cross-company stock transfer denial or tenant-bound idempotency replay.
- Test names were inspected, not test bodies; tests were not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Decide whether inventory is intentionally global single-company or must be multi-company/project scoped. For the final multi-company ERP, do not carry this global schema forward.
2. Add company ownership to item/category/warehouse/unit and derived balance/transaction tables as appropriate; use composite unique keys and foreign keys to enforce same-company relationships.
3. Replace free-form projectName/projectId with relational, company-scoped project references where stock is project allocated.
4. Pass authorized actor/company/project scope into all inventory service entry points; apply it to list/detail/post/adjust/approve/reverse/stock-card/valuation/alerts/reconcile.
5. Bind idempotency keys to tenant/principal/request identity and prevent cross-tenant replay disclosure.
6. Add cross-company item/warehouse/project movement, transfer, adjustment, valuation, alerts, reconciliation and replay tests.
7. Preserve current stock invariants: no negative stock, atomic transfer pair, immutable reversal history, moving-average valuation and audit.

## 6. Evidence boundary

- Listed API/service/schema files were fetched and source-inspected. Test names were inventoried; test bodies were not inspected and tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
