# Phase A8 — assets and asset-log authorization/security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/assets/route.ts` | `01d738bb21b1e23b936ed29f3b9aff5911bd6acb` |
| `src/app/api/assets/[id]/route.ts` | `b60fe560223dcccfc216e822e3602989ce0ae9d1` |
| `src/app/api/assets/dashboard/route.ts` | `f329d1bc16e504f050ebd2fcf877e2c0c8ae588c` |
| `src/app/api/assets/upload/route.ts` | `50d2ddccbd56d3479df21fb3ca654e0ffd6b3841` |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` |
| `src/app/api/asset-logs/[id]/route.ts` | `31e301eae5b9ac2c818b7f40e30941f6ddc609ef` |
| `src/app/api/asset-logs/stats/route.ts` | `c385075a9535efff4de112403eb06825fc6d8ecb` |
| `tests/api/assets-upload.test.ts` | `3676196f9766e5a0601c99ae6431870353c5d7d1` |

## 2. Positive controls to preserve

- Asset list/detail/create use asset permission and asset scope for primary asset rows.
- Asset create groups asset creation, audit and optional purchase-expense creation in one transaction.
- Asset dashboard scopes assets, maintenance and fuel transactions separately.
- Asset-log list and per-ID read/update/delete use list/access scope for assetLog.
- Asset-log approval status is derived from user role on create/edit; explicit review route records approver.
- Asset upload delegates to the shared upload helper rather than writing arbitrary filenames directly.
- Existing assets-upload test covers image resize, size/type validation and authentication (test execution not performed).

## 3. Confirmed residual findings

### P0 — asset-log create accepts unscoped asset and operator references

- `POST /api/asset-logs` accepts assetId and operatorId and directly creates an assetLog without resolving asset under asset scope or operator under employee/user scope.
- A caller with assets:create can create logs for a foreign asset and attribute them to a foreign operator if IDs are known.
- The list route scopes assetLog rows, but that does not authorize the create references. Validate asset/operator/project relationship in the same transaction as log creation.

### P0 — asset create/update accepts unscoped assignee

- Asset POST accepts assignedToId and writes it without checking that the target user/employee belongs to the caller's company/project scope.
- Asset PUT likewise accepts replacement assignedToId after scoping only the asset row.
- Validate assignee under employee/user access scope and enforce tenant membership before create/update.

### P1 — asset detail exposes unscoped nested records

- Asset detail scopes the parent asset but includes maintenanceRecords, assetLogs and fuelTransactions without child-specific scope predicates.
- If child records have independent visibility/approval scope or inconsistent tenant relationships, an otherwise visible asset can expose child records outside the caller's permitted list.
- Intersect each nested relation with its corresponding maintenance/assetLog/fuelTransaction scope or prove that parent asset visibility implies child visibility.

### P1 — asset list includes expenses without expense scope

- Asset list includes related expenses selecting amount, approvalStatus and walletId with no expense list/aggregate scope.
- A caller with assets:view may receive linked expense/payment metadata they are not permitted to view under expense scope. Apply expense list scope to the relation and minimize fields (walletId especially).

### P1 — asset log stats resolves asset names without asset scope

- Stats aggregates assetLog rows under assetLog aggregate scope, then resolves asset IDs with `asset.findMany({ id: { in: assetIds } })` without asset scope.
- This can disclose asset names where assetLog aggregate visibility is broader than asset visibility or relationships are inconsistent. Intersect asset IDs with asset scope.

### P1 — asset and asset-log mutation audit is not atomic

- Asset PUT updates then audits separately; DELETE deletes then audits separately.
- Asset-log POST creates then audits separately; PUT/PATCH update then audit separately; DELETE deletes then audits separately.
- Audit failure can leave committed mutations without audit. Use transactions or durable outbox. Asset POST already demonstrates the desired transaction pattern.

### P1 — asset upload requires create permission for every upload

- Asset upload accepts only assets:create and has no assetId/parent lookup. It may be intended for pre-create uploads, but it does not distinguish new-asset temporary upload from attaching a document to an existing asset.
- The shared helper stores the asset upload; verify whether returned paths are public and whether document retrieval is authenticated. Existing upload security review already records asset upload remediation as an open gate.

### P2 — asset-log stats silently converts query errors to zero/empty

- Each independent stats query catches errors and substitutes 0/[]; endpoint can return a plausible but incomplete report with success:true.
- Prefer a clear error/partial-status contract and observability; do not silently present failed aggregates as true zero values.

## 4. Existing tests inspected (not run)

- `tests/api/assets-upload.test.ts` was identified in the API test tree; its test body was not opened in this pass.
- No asset-log API test was found in the top-level `tests/api` listing.
- Missing explicit evidence: foreign asset/operator IDs on log create, foreign assignee on asset create/update, child relation scope in asset detail, expense relation scope, stats asset-name scope, audit-failure rollback and private asset document retrieval.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check assetId/operatorId and assignee IDs on all create/update paths; validate same-company/project membership.
2. Apply child-specific scopes to asset detail relations and expense list scope to linked expenses.
3. Intersect asset-log stats asset IDs with asset scope.
4. Make asset and asset-log mutation + audit atomic or use durable outbox.
5. Define pre-create vs existing-asset upload authorization and private retrieval policy.
6. Return explicit failure/partial status from asset-log stats rather than silently substituting zeros.
7. Add foreign-reference, nested-scope, upload privacy and audit-failure tests.

## 6. Evidence boundary

- Listed route files were fetched and inspected; one asset-upload test file was inventoried but its body was not inspected. Tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
