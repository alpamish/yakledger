# Phase A8 — fuel usage, container stock and bulk issue security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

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
| `tests/api/fuel-purchase-expense.test.ts` | `d2d3f64554be050a1882b677ed464b7aa15594b8` |

## 2. Positive controls to preserve

- Fuel usage list uses list scope; detail/update/delete resolve existing usage under access/list scope.
- Fuel usage create and bulk create group stock checks, fuel transaction issue and usage row in a transaction.
- Single issue validates container fuel type and sufficient stock; linked billable settlement is created in the same transaction.
- Edit updates fuel usage, linked fuel transaction and pending settlement together; applied/posted settlement locking is preserved.
- Delete voids linked settlement and deletes fuel transaction + usage in a transaction.
- Summary uses aggregate scope for fuel usage and fuel transaction; monthly analysis scopes machinery, fuel usage and timesheets.
- Existing fuel tests cover stock arithmetic, fuel type mismatch, issue overdraw, billing snapshots, pending settlement resync/void and applied-settlement lock behavior.

## 3. Confirmed residual findings

### P0 — fuel usage create and bulk create accept unscoped foreign references

- Single POST accepts contractorId, machineryId, containerId and linkedExpenseId without resolving contractor/machinery/container/expense under the caller's scopes.
- It creates an ISSUE fuel transaction and usage row linking the supplied IDs. Stock helpers check fuel type and quantity but do not establish caller authorization or same-company/project relationships.
- Bulk POST accepts a shared containerId and per-record contractorId/machineryId, but has no asset/contractor/machinery scope checks. A user with fuelUsage:create can create usage against foreign employees' machinery/contractors and consume a container outside their asset scope if IDs are known.
- Both create paths need parent and reference validation inside the same transaction as stock deduction.

### P0 — fuel container content-reference permission bypasses asset and transaction scope

- `GET /api/fuel-containers` allows either assets:view or content:fuel-containers.
- When content:fuel-containers is the permission that grants access, code intentionally skips asset scope and also sets fuel transaction scope to unrestricted.
- Response includes all active fuel assets plus notes, current balance, purchased/transferred/issued totals and capacity utilization. If content:fuel-containers is meant only to supply UI reference choices, this leaks operational stock data across access boundaries.
- Split reference metadata from live stock balances, or enforce asset and fuel transaction scope even for content-reference callers.

### P1 — fuel usage update accepts replacement references without validating relationships

- Existing fuel usage is scoped, but update payload can change contractorId, machineryId, fuelType and linkedExpenseId. Those replacement references are written without verifying caller scope or that machinery belongs to contractor/project.
- Linked fuel transaction is updated with contractorId/machineryId in the same transaction, but source/destination/container relationship and ownership are not revalidated for replacement values.
- Preserve atomic usage + fuel transaction + pending settlement update while validating every replacement reference inside transaction.

### P1 — fuel usage summary resolves machinery IDs without machinery scope

- Summary first aggregates fuel usage under aggregate scope and derives machineryIds from that result, then calls machinery.findMany with only `id IN (...)`, no machinery scope.
- If a scoped usage row references a machinery row outside caller machinery visibility (including inconsistent/cross-tenant relationships), machineryType is returned and included in grouped output. Intersect with scoped machinery IDs before resolving names/types.

### P1 — audit is outside fuel usage transactions

- Single POST commits fuel transaction + usage + settlement, then writes audit separately.
- Single PUT commits usage + linked fuel transaction + settlement, then writes audit separately.
- Bulk POST commits all rows, then writes one audit record separately.
- DELETE writes audit before the deletion transaction; if deletion fails, an audit may claim a deletion that did not occur.
- Align mutation and audit atomically or use durable outbox semantics; move DELETE audit into the same transaction as settlement void and deletion.

### P1 — bulk fuel issue has no visible linked-settlement workflow

- Bulk endpoint creates fuel transaction and fuel usage rows but does not expose the billable/billingUnitPrice fields present on single POST and does not create fuel settlements. This may be an intentional capability limit, but document it explicitly and test that bulk-created usage cannot accidentally be treated as billable.
- The bulk endpoint's all-or-nothing transaction is a positive control; retain it.

### P1 — summary and stock consistency

- Fuel-container stock uses scoped fuel transactions only when caller has assets:view; content-reference callers currently see global transaction totals.
- Fuel usage summary's stockAgg applies fuelTransaction scope, but its filters do not carry contractorId/machineryId/approvalStatus in the same way as the fuelUsage aggregate, so `totalIssuedFromStock` may not represent the same filtered population. Define whether this is a global stock metric or filtered usage metric and label it accordingly.
- Monthly analysis scopes machinery and usage/timesheets, which is a positive control; verify the distinct machinery, fuel usage and timesheet scopes are intentionally compatible.

## 4. Existing tests inspected (not run)

- `tests/api/fuel.test.ts` covers purchase/transfer stock math, issue/transfer overdraw, same-container transfer rejection, usage quantity recalculation, fuel type mismatch and detail retrieval.
- `tests/api/fuel-billing.test.ts` covers billing snapshots, pending settlement resync/void, applied settlement lock and delete lock.
- `tests/api/fuel-purchase-expense.test.ts` covers purchase expense/wallet behavior and basic billable usage creation/update.
- None of the inspected test names establish foreign contractor/machinery/container/expense ID denial, content-reference stock privacy, update replacement-reference authorization, summary machinery scope, or audit-failure rollback.
- Tests were inspected by names, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check contractor, machinery, container and linked expense IDs on single and bulk create; validate their company/project relationship inside transaction.
2. Remove global stock visibility from content:fuel-containers or split metadata and stock endpoints with separate permissions.
3. Scope-check replacement references on fuel usage update; enforce contractor-machinery/container consistency.
4. Intersect summary machinery IDs with caller's machinery scope.
5. Put create/update/delete/bulk audit into the corresponding transaction or durable outbox.
6. Define bulk billable policy and filtered-vs-global stock summary semantics.
7. Add adversarial tests for foreign IDs, permission variants, update substitution, summary scope and audit failure.

## 6. Evidence boundary

- Listed route/test files were fetched and inspected; test names were reviewed, tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
