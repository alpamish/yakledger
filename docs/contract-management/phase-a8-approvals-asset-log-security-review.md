# Phase A8 — generic approvals queue and asset-log lifecycle review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/approvals/route.ts` | `b4931c37827b772b82c559a8b318b678d1de5847` |
| `src/app/api/approvals/[entity]/[id]/route.ts` | `4c57b2cef901f840f632c64d063b99501c3ca217` |
| `src/app/api/approvals/bulk/route.ts` | `ac182bcf262e08977d540bde8a3c2194fea5f8b5` |
| `src/lib/approvals.ts` | `96f4c86a22d17efe83ca81b1cbfa1e4f493ccb43` |
| `src/lib/access-control.ts` | `7f9c6289e5350243093377bf5351b86b6960e4ae` |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` |
| `src/app/api/asset-logs/[id]/route.ts` | `31e301eae5b9ac2c818b7f40e30941f6ddc609ef` |
| `src/app/api/asset-logs/stats/route.ts` | `c385075a9535efff4de112403eb06825fc6d8ecb` |
| `tests/api/approvals-list.test.ts` | `76c52096b0a7f66b67d6619bb224807705d790bf` |
| `tests/api/approvals-bulk.test.ts` | `1d314adef47aaf25c2cce221e830fa7c3e0c6f4b` |

## 2. Positive controls to preserve

- Approval entity allowlist and per-entity permission checks exist for individual and bulk actions.
- Claim approvals use the dedicated claim posting/rejection service rather than generic approval status mutation.
- Generic approval status mutation, audit row and wallet effect execute in one database transaction.
- Attendance approval triggers best-effort payroll recalculation after the approval commits; a recalculation failure does not roll back or misreport the committed approval.
- Asset-log list/detail/update/delete use asset-log list/access scopes; stats uses aggregate scope for asset logs.
- Asset-log edit re-evaluates approval state based on caller permissions.

## 3. Residual findings

### Generic approval queue GET is globally unscoped

- `GET /api/approvals` accepts any one of the configured approve permissions, then queries all nine entity models using only approvalStatus (and claim workflow status). It does not use buildListScope or equivalent entity-specific scopes.
- A user allowed to approve one class of record can see pending records and creator/employee/contractor/asset summaries from other companies/projects and other approval domains in the combined queue. entityFilter limits the model selected but does not add record scope.
- The endpoint should query only entities for which the user has the corresponding permission, and apply that entity's list/approval scope to both count and row queries. Cross-domain aggregation must not expand visibility.

### Individual and bulk approval mutate arbitrary IDs

- `POST /api/approvals/[entity]/[id]` checks the entity-specific approve permission, then loads the record by ID only and updates it by ID. It does not visibly verify record scope or parent-company/project scope.
- `POST /api/approvals/bulk` repeats the same ID-only read and update for every submitted entity/id pair. Per-entity permission is checked, but no record-level scope is applied.
- For contractor claims, both paths delegate to approveAndPostClaim/rejectClaim with ID and user ID only; the earlier claim-service review identified missing complete scope at that service boundary.
- Wallet side effects are transactionally coupled for generic approvals. Preserve this; add scope-aware record resolution and in-transaction revalidation before state transition/effects.
- Bulk errors echo entity and record IDs. Prefer generic errors for inaccessible records to avoid identifier disclosure.

### Asset-log create/edit relationship validation and audit atomicity

- Asset-log GET list/detail, PUT precheck and DELETE precheck are scoped by assetLog scope; stats uses aggregate scope.
- Asset-log POST requires assets:create but directly creates using body assetId and operatorId. It does not visibly resolve the asset under asset scope or operator under employee scope before writing.
- Asset-log PUT resolves the log under access scope, but accepts operatorId and writes it without visible employee scope validation. It updates the row then writes audit separately.
- Asset-log POST likewise creates the log and writes audit as separate operations. A failed audit can leave an unaudited log.
- Asset-log stats first aggregates scoped assetLog IDs, then loads asset names by those IDs. The input IDs originate from scoped log rows; still retain a same-company asset relationship invariant at schema/service level.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/approvals-list.test.ts` | `76c52096b0a7f66b67d6619bb224807705d790bf` | Pagination, last-page clamping and rejection without any approve permission. No company/project or per-entity scope tests. |
| `tests/api/approvals-bulk.test.ts` | `1d314adef47aaf25c2cce221e830fa7c3e0c6f4b` | Empty payload, multiple approvals, already-approved skip and per-record audit creation. No out-of-scope ID tests. |

No dedicated asset-log test file was found in the inspected `tests/api` directory listing. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Build a permission-filtered approval queue and apply the matching entity list scope to every count/read query.
2. Scope individual and bulk approval records before transition; revalidate inside the transaction and bind claim approvals to authorized claim/contract/project scope.
3. Keep audit, wallet effects and approval status in the same transaction; add cross-tenant and replay/concurrency tests.
4. Scope-check assetId and operatorId on asset-log create; scope-check operatorId on update.
5. Make asset-log mutation and audit atomic; add foreign asset/operator tests and audit-failure rollback tests.

## 6. Evidence boundary

- Source and test files were fetched and inspected; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
