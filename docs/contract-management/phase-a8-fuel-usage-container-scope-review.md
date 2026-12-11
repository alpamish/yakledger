# Phase A8 — fuel usage, container reference and settlement route revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/fuel-containers/route.ts` | `c3f7f75aa4e28614bb8a1e09f988b681bd4304a7` |
| `src/app/api/fuel-usage/route.ts` | `395de3a3b1b39f5953393d6ba02dc7060ad135d9` |
| `src/app/api/fuel-usage/[id]/route.ts` | `5a09c4d3a9d47d9f74490c891ab303ca0795e985` |
| `src/app/api/fuel-usage/bulk/route.ts` | `36112d93e3a572be19c72fafeb64f2142fae7cea` |
| `src/app/api/fuel-usage/summary/route.ts` | `3360793931343bb36f65907d0757b6083611e632` |
| `src/app/api/fuel-usage/monthly-analysis/route.ts` | `b8689e266c5115220eab260b8c037ebcc7a8c17f` |
| `tests/api/fuel.test.ts` | `a908db06f7ce9245de3ae7aa73f2b29aaa8571aa` |
| `tests/api/fuel-billing.test.ts` | `7fa3f56324da22e436207a371eee97b4589ef295` |

## 2. Positive controls to preserve

- Fuel-usage list/detail/update/delete use fuelUsage list/access scopes.
- Fuel summary and monthly analysis apply aggregate scopes to fuel usage and related fuel transactions/timesheets; machinery list in monthly analysis is scoped.
- Fuel stock checks enforce container fuel type and sufficient stock; the fuel transaction issue and usage row are created in one transaction.
- Billable fuel issue creates a settlement snapshot; existing lifecycle tests cover pending settlement repricing/voiding and locking after claim application.
- Fuel-container results scope assets and fuel transactions for users with asset permissions. Container stock is derived from purchase/transfer/issue ledger rows.
- Existing tests cover insufficient stock, mismatched fuel type, issue balance changes, cost calculation and billing settlement lifecycle.

## 3. Residual findings

### Single fuel-usage create accepts foreign relationship IDs

- `POST /api/fuel-usage` requires fuelUsage:create and validates payload shape, but does not visibly resolve contractorId under contractor scope or machineryId under machinery scope before writing.
- containerId is passed to stock helper functions that validate type/stock, but the route does not visibly verify that the container asset is accessible to the caller or belongs to the same company/project as the selected contractor/machinery.
- linkedExpenseId is accepted but not visibly resolved under expense scope or checked for relationship consistency.
- The transaction correctly groups stock issue, settlement creation and usage row. Audit is written after that transaction, so an audit failure leaves committed stock/usage/settlement without the audit row.

### Bulk fuel usage lacks scope and audit atomicity

- `POST /api/fuel-usage/bulk` requires fuelUsage:create but does not visibly scope contractorId, machineryId or containerId for any record.
- The transaction checks stock and creates fuel issue/usage rows, but there is no visible caller scope or same-company/project validation for those related IDs.
- One bulk audit event is written after the transaction; it can fail after all stock and usage rows commit. Preserve batch transactionality but move audit into the same transaction and record all target IDs or a stable batch reference.
- Bulk route does not create the billable settlement snapshot path present in single create; clarify whether bulk intentionally excludes billable usage or whether this is a functional parity gap.

### Fuel-container content permission path

- `GET /api/fuel-containers` accepts either assets:view or content:fuel-containers. When the latter permission is present, it intentionally uses empty asset/fuel-transaction scopes and returns all active fuel-container assets and their stock transactions.
- This may be intended as a global selector/reference-data permission. It must be explicitly classified as global and restricted to trusted roles; it should not silently override project-limited access if containers can be project/company-owned.
- When assets:view is used, the endpoint scopes both assets and fuel transactions. Preserve that positive path.

### Fuel summary enrichment

- Fuel summary aggregates fuelUsage with aggregate scope and fuel transactions with fuelTransaction access scope. It then resolves machinery names by IDs originating from scoped usage groups, but the enrichment query itself is ID-only. Add a same-company/project relation invariant or reuse machinery scope to keep the service boundary explicit.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/fuel.test.ts` | `a908db06f7ce9245de3ae7aa73f2b29aaa8571aa` | Stock purchase/transfer/issue, insufficient stock, same-container transfer, fuel type mismatch, fuel usage GET. |
| `tests/api/fuel-billing.test.ts` | `7fa3f56324da22e436207a371eee97b4589ef295` | Billing override snapshots, reprice, delete/void, claim-lock behavior. |

No inspected tests cover cross-company/project contractor, machinery, container or linked expense IDs on single/bulk usage; content:fuel-containers global access policy; or audit-failure rollback. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check contractorId, machineryId, containerId and linkedExpenseId in single create; validate same-company/project relationships.
2. Apply the same checks to every bulk record and the shared container; bind bulk records to authorized caller scope.
3. Move single/bulk audit writes inside the stock/usage/settlement transaction.
4. Decide whether bulk usage supports billable settlements; preserve the same pricing/snapshot invariants if enabled.
5. Explicitly classify content:fuel-containers as global reference access or scope it to company/project; test privilege boundaries.
6. Scope machinery summary enrichment and add adversarial cross-company/project tests.

## 6. Evidence boundary

- Source and test files were fetched and inspected; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
