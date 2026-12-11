# Phase A8 — contractor detail, compliance, ledger and lifecycle service-boundary review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/contractors/[id]/route.ts` | `f7393a43013f6b12cb712c50956a841f6da6dc99` |
| `src/app/api/contractors/[id]/compliance/route.ts` | `0b3b114e0f27c6b58a6a860136b309203c696d29` |
| `src/app/api/contractors/[id]/ledger/route.ts` | `3cbfaaa97146191bbab9faf5ef622db5a04b7c5e` |
| `src/app/api/contractors/[id]/lifecycle/route.ts` | `a1c768c14c45182774d60bf811dbb4e6c3548cce` |
| `src/app/api/contractors/[id]/outstanding/route.ts` | `1f888b72ef20268f58fd8b94fb9ae89267981340` |
| `src/services/contractor-ledger.service.ts` | `c5672a79a6aebe5bb2ed481755911c92e7e16725` |
| `src/services/contractor-compliance.service.ts` | `1277042c1cea05d7a7355e201ee63f559cdebdaa` |
| `src/services/contractor-lifecycle.service.ts` | `9cfe7e234f58f07520e72a1ebd164cb1ef52e1d6` |
| `tests/api/contractor-compliance.test.ts` | `6f224c515cba1963c669b2a0f0df07ee876d57c1` |
| `tests/api/contractor-financials.test.ts` | `c8d069f74313e9e3ff15367d40dac63f880d5686` |
| `tests/api/contractors-delete.test.ts` | `ca68f279f96f9c3f2de88b43eb85ab4b63bfcc0b` |

## 2. Positive controls to preserve

- Contractor detail GET resolves contractor under contractor scope; expenses, machinery, counts, and machinery rates use the relevant list/aggregate scopes.
- Contractor compliance, ledger, outstanding and lifecycle routes resolve contractor under contractor scope before calling services.
- Contractor delete/archive uses contractor scope, history-aware archive guard, and one transaction for archive/delete plus audit.
- Contractor lifecycle service performs guarded status transitions and transactionally writes status and audit.
- Contractor ledger uses signed entries and recomputes balance in the same transaction as each ledger write; statement and outstanding calculations are contractorId-specific.
- Compliance gate checks lifecycle state, expired blocking documents and live payment authorizations before payment posting; payment authorization snapshot/idempotency controls are tested.
- Existing tests cover claim/advance/payment financial lifecycle, exactly-once claim posting, concurrent double-approve, watcher empty list/404, compliance/lifecycle guards and contractor archive behavior.

## 3. Residual findings

### Contractor detail update and service boundary

- Contractor PUT resolves contractor under scope, then performs update by ID and writes audit in a separate operation. A failed audit can leave an unaudited contractor update; mutation should be transactionally coupled with audit and revalidate scope in the transaction.
- Detail GET's related expense/machinery collections and aggregate counts are scoped. Preserve these positive controls.

### Compliance service is ID-only

- Compliance GET route resolves contractor under scope, then `getComplianceStatus(contractorId)` reloads contractor/documents/bank accounts/authorizations by contractorId only. The payment gate `checkPaymentAllowed` is also contractorId-only by design and receives no actor scope.
- Keep the compliance service reusable for payment posting, but make its service contract explicitly internal/trusted and ensure every caller has already authorized the contractor; for user-facing GET, pass scope or use a scoped service entry point.
- The service's own ID-only queries do not independently protect direct service calls or route/service TOCTOU.

### Ledger and outstanding service boundary

- Ledger and outstanding routes resolve contractor under scope, then call `getStatement`, `getOutstandingByContractor`, `getAging` and `recomputeBalance` by contractorId only. Their queries are correctly restricted to that contractor ID but do not carry actor scope; keep them behind scoped service entry points and revalidate the contractor inside the query boundary if exposed to multiple callers.
- Preserve signed-ledger balance derivation and AFN receivable adjustment policy.

### Lifecycle service boundary and race

- Lifecycle route checks contractor scope before calling `changeLifecycle`; service loads contractor by ID and checks status before opening its transaction, then updates status/audit transactionally. It does not revalidate scope or the expected prior status inside the transaction.
- Concurrent lifecycle requests can both pass the pre-transaction status check. Use conditional status transition or in-transaction re-read/compare to prevent stale status overwrites; preserve audit atomicity.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Relevant coverage |
|---|---|---|
| `tests/api/contractor-compliance.test.ts` | `6f224c515cba1963c669b2a0f0df07ee876d57c1` | Payment compliance gates, lifecycle status transitions, authorization visibility, role denial and archive rules. |
| `tests/api/contractor-financials.test.ts` | `c8d069f74313e9e3ff15367d40dac63f880d5686` | Claim/advance/payment ledger lifecycle, exactly-once and concurrent double approval, watcher empty list/404. |
| `tests/api/contractors-delete.test.ts` | `ca68f279f96f9c3f2de88b43eb85ab4b63bfcc0b` | Archive vs hard-delete history guard and contractor detail update response. |

Tests cover lifecycle/financial invariants but do not establish audit-failure rollback for contractor PUT, cross-company direct service-call denial, or concurrent conflicting lifecycle transitions. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Make contractor PUT + audit atomic and revalidate scoped contractor inside transaction.
2. Define trusted internal vs user-facing compliance/ledger/outstanding service entry points; carry actor scope for user-facing calls.
3. Revalidate lifecycle status and contractor scope inside transaction with conditional transition to prevent concurrent stale updates.
4. Add audit rollback, direct service boundary, cross-company/project and concurrent lifecycle tests while preserving existing financial lifecycle tests.

## 6. Evidence boundary

- Listed route/service/test files were fetched and inspected; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
