# Phase A8 — contractor contracts, claims and supply-settlement relationship review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/contracts/route.ts` | `d151bb6cd6cfd53a0601ccd2156abaaa118a2393` |
| `src/app/api/contracts/[id]/route.ts` | `5d5f139f5928de72cbf6bcbdd4af67c4b82eae20` |
| `src/app/api/contracts/[id]/rates/route.ts` | `fe3531ced64cc49e7bbb0cb85fd4146d939084ae` |
| `src/app/api/contracts/[id]/rates/[rateId]/route.ts` | `8775f07fafdb59b82efed99b3e00f54eb4321391` |
| `src/app/api/contracts/[id]/variations/route.ts` | `a44332d1e25030c03cae074ea9960d9ea8aa50d2` |
| `src/app/api/contracts/[id]/variations/[variationId]/route.ts` | `5d4cecd00ddebdae361764c94a714b45b5e8fef8` |
| `src/app/api/contractor-claims/route.ts` | `ac5645ecb04639c9c3530c8b080256bfcdebb249` |
| `src/app/api/contractor-claims/[id]/route.ts` | `e7155d511deee033556f448c71b03fb606d7436f` |
| `src/app/api/contractor-claims/[id]/deductions/route.ts` | `50592be30e5f121da23ed0feb7fa3b239cd12818` |
| `src/app/api/contractor-claims/[id]/supply-settlements/route.ts` | `b941a50f4551f408bd011ec2edd67eca49411a8c` |
| `src/services/contractor-claim.service.ts` | `76d8d457e1c7050090ae9741f6c96cbbc3d4c51e` |
| `src/services/machinery-supply.service.ts` | `2066dd3d74c2f9c0a1c8c57b146ff14ea25165d8` |

## 2. Contract positive controls to preserve

- Contract list/detail/create/update/delete use contract scope; create additionally resolves contractor under contractor scope.
- Completed/terminated contracts are frozen from content edits; contracts with timesheets cannot be deleted and must be terminated instead.
- Contract update, create, schedule synchronization and audit are transaction-wrapped.
- Contract rate list/create/update/delete resolve the parent contract under scope and constrain rate IDs by contractId. Prospective effective-dated rate snapshots and re-approval rules are important business controls.
- Contract variation list/create/approval resolves the parent contract under scope; approval constrains variation by both variation ID and contract ID.
- Contract tests cover sequential contract numbering, date validation, types, rate approval/effective dates/snapshots, variation approval, delete guards and schedule behavior.

## 3. Contractor claim positive controls to preserve

- Claim list/detail/edit/delete/workflow routes resolve claims under contractor scope; a watcher test verifies empty list and 404 for foreign claim IDs.
- Claim detail route returns lines, deductions, allocations, advance recoveries and retention history only after scoped claim resolution.
- Deduction create/remove binds deduction ID to the URL claim ID and enforces DRAFT-only mutation.
- Claim workflow transitions and financial posting methods use database transactions. Claim posting checks postedAt to prevent duplicate liability, performs FIFO advance recovery, writes ledger entries and audit records, and supports concurrent double-approve exactly-once tests.
- Reversal requires posted claim and no remaining payments, writes compensating ledger entries, restores advance recovery and releases schedule/supply settlement links in a transaction.
- Retention release is capped by remaining held amount and ledger/audit writes are transactional.
- Tests cover unapproved/foreign-contract timesheets, draft/approval transitions, concurrent double-post, advance recovery/write-off, payment allocations/reversal, claim reversal and retention.

## 4. Residual findings

### Claim creation has no caller contract scope

- `POST /api/contractor-claims` requires claims:create but does not resolve the supplied contractId under caller contractor/contract scope before calling the service.
- `createClaimFromTimesheets` loads contract by ID and timesheets by ID without actor scope. It verifies timesheets belong to that contract, are approved and are not already claimed, but does not prove the caller can access that contract/timesheets.
- `createManualClaim` similarly loads contract and schedule items by ID without caller scope. The service enforces contract type, schedule item belongs to contract, and duplicate-billing guard, but not actor authorization.
- This allows a user with claims:create to create claims against a contract outside their contractor/project scope if they can supply valid IDs. Add scoped contract resolution before and within the transaction and require every timesheet/schedule item to belong to that scoped contract.

### Claim service boundary

- Workflow routes first call scoped `findClaim`, but the service methods re-read claims by ID without scope. This is a TOCTOU/service-boundary issue; pass authorized contractor/company/project scope or an immutable authorization context into the transaction and revalidate the claim.
- `approveAndPostClaim` loads contractor advances by contractorId and writes financial records by claimId; it has no actor scope contract. Preserve exactly-once posting and FIFO recovery while enforcing the scope/tenant boundary in the transaction.
- Service methods `updateClaimDraft`, `voidClaim`, `addDeduction`, `removeDeduction`, `transition`, `rejectClaim`, `reverseClaim` and `releaseRetention` accept IDs/user IDs but no caller scope. Route checks are useful but do not protect direct/alternate service callers.

### Supply settlement cross-claim binding

- Supply-settlement POST scopes the URL claim, then calls `applySettlementToClaim(settlementId, claimId, userId)`. Service validates settlement is pending and claim is draft and checks contractorId equality. It does not scope-check the settlement/source supply/fuel transaction under caller access or verify same project/company. Same contractor equality is not enough when one contractor operates across projects.
- Supply-settlement DELETE scopes the URL claim, but calls `removeSettlementFromClaim(settlementId, userId)` without passing the URL claim ID. The service loads settlement by ID and then mutates the settlement's own claimId, not necessarily the claim from the URL. A caller can pass an accessible claim ID and a settlement ID from a different claim; the URL claim check does not bind the settlement to that claim.
- Change the service signature to include expected claimId, assert settlement.claimId === expectedClaimId in the transaction, and scope settlement/source entities to the same company/project as claim. Preserve DRAFT-only behavior and settlement status transitions.

### Contract rates/variations transaction review

- Parent scope and child-to-parent binding are present in the inspected rate/variation routes. Some route-level prechecks occur before transaction; revalidate parent/child IDs in transaction for race safety.
- The contract and claim services use multiple related financial records; ensure database tenant relationship invariants prevent a scoped contract from linking to foreign contractor/project records.

## 5. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/contracts.test.ts` | `04be08ebd8b51cb9634b43449d3ee6f569f30bd2` | Contract CRUD, numbering, rates, effective dates, snapshots, approvals, variations and delete guards. No explicit restricted contractor/project scope case in inspected names. |
| `tests/api/contractor-financials.test.ts` | `c8d069f74313e9e3ff15367d40dac63f880d5686` | Claim creation from approved timesheets, contract mismatch rejection, draft deductions, lifecycle, exactly-once posting, advance recovery, payments, reversal, retention and watcher 404 scope. |
| `tests/api/contract-types-schedule.test.ts` | `ee32d80b207cdc69f271a56461212c618736b170` | Contract type/schedule generation, manual claim lines, schedule-item billing/duplicate prevention and schedule release/repricing. |
| `tests/api/contractors-scoping.test.ts` | `46f60e15d4bff2119299806fbc9933333ed3cdf3` | Contractor list scope, out-of-scope mutation filtering, restricted watcher and admin bulk scope. |

Tests were inspected, not executed. Existing claim scope tests cover list/detail ID access, not claim creation against a foreign contract/timesheet. No explicit cross-project supply settlement apply/unapply or cross-claim URL/settlement mismatch test was visible in the inspected tests.

## 6. Required Phase B remediation and verification (not authorized)

1. Scope-check contract and all timesheet/schedule item IDs before claim creation; repeat checks in the transaction.
2. Add scope/tenant authorization context to claim service methods and revalidate claim/contract relationships in transactions.
3. Bind settlement detach to expected URL claim ID; reject mismatched settlement.claimId.
4. Scope-check settlement, supply, fuel transaction and claim relationships under one company/project, not contractor equality alone.
5. Preserve transactionality, postedAt exactly-once, FIFO advance recovery, ledger signs, reversal, payment/retention and schedule lifecycle.
6. Add foreign contract/timesheet/schedule IDs, cross-project same-contractor settlements, mismatched URL claim/settlement IDs, direct service-call and concurrent apply/unapply tests.

## 7. Evidence boundary

- Source and test files were fetched and inspected; tests were not executed.
- No application code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 8. Contractor-claim service and nested-route full-path revalidation

Additional current-source evidence:

| Path | Blob SHA |
|---|---|
| `src/app/api/contractor-claims/route.ts` | `ac5645ecb04639c9c3530c8b080256bfcdebb249` |
| `src/app/api/contractor-claims/[id]/route.ts` | `e7155d511deee033556f448c71b03fb606d7436f` |
| `src/app/api/contractor-claims/[id]/deductions/route.ts` | `50592be30e5f121da23ed0feb7fa3b239cd12818` |
| `src/app/api/contractor-claims/[id]/supply-settlements/route.ts` | `b941a50f4551f408bd011ec2edd67eca49411a8c` |
| `src/services/contractor-claim.service.ts` | `76d8d457e1c7050090ae9741f6c96cbbc3d4c51e` |
| `src/services/machinery-supply.service.ts` | `2066dd3d74c2f9c0a1c8c57b146ff14ea25165d8` |

### Positive controls confirmed

- Claim list/detail and nested deduction/supply-settlement routes resolve claim through contractor scope.
- Claim draft update, deduction add/remove, status transitions, claim posting, reversal, retention release and audit/ledger effects are transaction-wrapped.
- Timesheet-generated claim service checks each timesheet belongs to the selected contract and is approved.
- Manual claim service constrains scheduled periods to the selected contract and prevents periods already billed.
- Claim posting has postedAt exactly-once guard, FIFO advance recovery, ledger sign discipline, retention posting and settlement lifecycle transition.
- Deduction removal binds deductionId to claimId. Settlement apply checks contractor equality and draft status.

### Additional residual findings

- Claim POST route does not resolve contractId under contractor scope before calling createClaimFromTimesheets/createManualClaim. Service loads contract by ID only and accepts userId but no actor/scope context.
- Timesheet IDs are loaded by ID only; contract equality is checked, but there is no caller employee/machinery/project scope. Checks happen before the claim-creation transaction and are not repeated inside it, leaving both authorization and TOCTOU gaps.
- Manual schedule IDs are constrained to contractId, but contract itself is not caller-scoped; schedule validation occurs before the claim transaction and must be repeated/revalidated transactionally.
- Claim lifecycle services (submit/verify/finance review/reject/void/approve/post/reverse/retention) accept claimId/userId without actor scope. Routes pre-resolve claim under contractor scope, but services do not revalidate caller authorization in their own transaction.
- Supply-settlement DELETE route scopes the URL claim but calls `removeSettlementFromClaim(settlementId, userId)` without passing expected URL claimId. The service follows settlement.claimId, so a settlement attached to a different draft claim may be detached through a different authorized claim URL if the actor can see the URL claim. Bind settlement to expected claimId in service.
- Supply-settlement apply route checks claim scope, then service checks only contractor equality. Same-contractor cross-project settlement remains possible unless company/project source relationships are validated.
- Claim creation has no dedicated test file in the inspected `tests/api` or `tests/services` directory listings. Existing contractor financial tests do not prove claim create/service authorization coverage.

Tests were not executed. This is source-only revalidation; no runtime changes or CI occurred.


## 9. Contract root, rates and variation nested-route revalidation

Current contract route tree was enumerated and all seven route handlers fetched:

| Path | Blob SHA |
|---|---|
| `src/app/api/contracts/route.ts` | `d151bb6cd6cfd53a0601ccd2156abaaa118a2393` |
| `src/app/api/contracts/[id]/route.ts` | `5d5f139f5928de72cbf6bcbdd4af67c4b82eae20` |
| `src/app/api/contracts/[id]/rates/route.ts` | `fe3531ced64cc49e7bbb0cb85fd4146d939084ae` |
| `src/app/api/contracts/[id]/rates/[rateId]/route.ts` | `8775f07fafdb59b82efed99b3e00f54eb4321391` |
| `src/app/api/contracts/[id]/rates/[rateId]/approve/route.ts` | `d58ec3aeaaef9622a9be61df995de254f795b4a1` |
| `src/app/api/contracts/[id]/variations/route.ts` | `a44332d1e25030c03cae074ea9960d9ea8aa50d2` |
| `src/app/api/contracts/[id]/variations/[variationId]/route.ts` | `5d4cecd00ddebdae361764c94a714b45b5e8fef8` |
| `tests/api/contracts.test.ts` | `04be08ebd8b51cb9634b43449d3ee6f569f30bd2` |

Positive evidence: contract list/detail/update/delete use contract scope; contract create resolves contractor under contractor scope; nested rates and variations resolve scoped contract and bind child IDs to that contract; rate mutations/approval and variation proposal/decision write audit in the same transaction; completed/terminated contract/rate edits are guarded; rates are effective-dated and historical timesheet snapshots are preserved; deletion refuses contracts with timesheets. Existing tests cover sequential contract numbers, role denial, rate approval, historical snapshots, variation approval/rejection and deletion guards.

No material cross-tenant scope bypass was found in the fetched contract/rate/variation route handlers. Remaining hardening is in-transaction scope/status revalidation after route prechecks, especially contract update/delete and rate/variation transitions, to close TOCTOU if company/project grants or contract state change concurrently. Tests were inspected, not executed.
