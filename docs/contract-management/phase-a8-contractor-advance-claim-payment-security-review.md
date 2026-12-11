# Phase A8 — contractor advance, claim, payment and authorization security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/contractor-advances/route.ts` | `24bb8eff599b793a035161b37d8cc79ddb8ab045` |
| `src/app/api/contractor-advances/[id]/route.ts` | `ac0954411a07a2b6df2f93ff8ff510ac1ee7325b` |
| `src/app/api/contractor-advances/[id]/write-off/route.ts` | `01d3bc6bb54ed155416768637998e0369a4ce915` |
| `src/app/api/contractor-claims/route.ts` | `ac5645ecb04639c9c3530c8b080256bfcdebb249` |
| `src/app/api/contractor-claims/[id]/route.ts` | `e7155d511deee033556f448c71b03fb606d7436f` |
| `src/app/api/contractor-claims/[id]/deductions/route.ts` | `50592be30e5f121da23ed0feb7fa3b239cd12818` |
| `src/app/api/contractor-claims/[id]/supply-settlements/route.ts` | `b941a50f4551f408bd011ec2edd67eca49411a8c` |
| `src/app/api/contractor-payments/route.ts` | `262f9deab4e6c666084169f6422e7a47faf68c19` |
| `src/app/api/contractor-payments/[id]/route.ts` | `f7817804ad31e8c8f74c837265de5382a8aceabd` |
| `src/app/api/contractor-payments/[id]/allocations/route.ts` | `8898897cf00fe8afca8cd534f859156f54f82264` |
| `src/app/api/contractor-payments/[id]/reverse/route.ts` | `b5f833d5d736bd5939563f133abcae5a20c684e0` |
| `src/app/api/payment-authorizations/route.ts` | `115058f403c959a89eaf04c8463880cc1f568464` |
| `src/app/api/payment-authorizations/[id]/route.ts` | `08f05b8883aa7f5600913f4e3b1f75597185173d` |
| `src/app/api/payment-authorizations/[id]/revoke/route.ts` | `abb18b607c246845ff1a4c51d01991071c2cf20` |
| `src/services/contractor-advance.service.ts` | `5707878b9e2e31e9563fd19fd146783daf718438` |
| `src/services/contractor-claim.service.ts` | `76d8d457e1c7050090ae974c6f96cbbc3d4c51e` |
| `src/services/contractor-payment.service.ts` | `f478e8dea0bb12c8458bf8025eedac968efc9178` |
| `src/app/api/contractors/route.ts` | `44f10136995397b6809670cd1076f5987b948724` |
| `src/app/api/contractors/[id]/route.ts` | `f7393a43013f6b12cb712c50956a841f6da6dc99` |
| `src/app/api/contractors/bulk-action/route.ts` | `56c8b98e4c8cbe6165c9e461709e73190b5795a3` |

## 2. Positive controls to preserve

- Contractor advance, claim and payment list/detail routes generally scope through contractor visibility.
- Advance create route resolves the contractor under contractor scope; payment create route does likewise.
- Claim workflow POST resolves the claim under contractor scope before invoking lifecycle actions.
- Advance disbursement and write-off use database transactions for expense, wallet deduction, advance/ledger and audit writes.
- Contractor payment creation uses one transaction for expense, wallet deduction, payment, contractor ledger and audit; it has an idempotency key.
- Payment allocation and reversal use transactions; allocation validates claim contractor matches payment contractor and checks claim payable status/outstanding amount.
- Claim approval/posting is transactional and checks postedAt before posting; it groups advance recovery, liability ledger, retention, settlement posting, schedule update and audit.
- Payment authorization create checks contractor scope and validates validity dates; edit/revoke resolve authorization under contractor scope; revoked records are immutable.

## 3. Confirmed residual findings

### P0 — claim creation accepts foreign contract and timesheet IDs

- `POST /api/contractor-claims` does not scope-check the requested contract before calling the service.
- `createClaimFromTimesheets` loads contract and timesheets by ID only. It checks timesheet.contractId matches contractId and timesheet approval status, but does not prove the contract/contractor/timesheets are within caller scope.
- `createManualClaim` loads contract by ID only and schedule items by ID + contractId. It does not prove the contract is visible to caller.
- A user with claims:create can therefore attempt to create a claim against a foreign contractor's contract when they know its ID. Service calls also have no actor/scope parameter.

### P0 — contractor advance contract and wallet references are not authorized

- Advance POST scopes contractorId, but does not verify contractId belongs to that contractor or is within caller's contract scope.
- It accepts walletId without checking caller access to that company wallet. The service checks wallet deduction conditions, but does not pass the actor or check hasUserAccess.
- The service itself loads contractor by ID only, so direct service callers bypass route scoping.
- Write-off route scopes advance before service call, but writeOffAdvance reloads advance by ID only; service boundary has no actor/scope. Route precheck and mutation are separate, leaving a scope TOCTOU gap.

### P0 — contractor payment idempotency key can return an unrelated payment

- Payment route scopes the requested contractor, then passes the caller-supplied Idempotency-Key to recordPayment.
- recordPayment performs a global lookup by idempotencyKey and returns the existing payment immediately, before validating that the existing payment belongs to the requested contractor or caller's visible scope.
- If a caller reuses/guesses a key belonging to another contractor, the endpoint can return that unrelated payment record. Bind idempotency to contractor + actor/tenant + request fingerprint and re-check visibility before returning an existing result.

### P0 — contractor payment accepts unvalidated contract and wallet references

- Payment POST scopes contractorId but does not prove optional contractId belongs to that contractor.
- Cash payment accepts walletId without caller hasUserAccess or explicit active-wallet check at the route/service boundary. Wallet deduction validates balance/state, not necessarily caller authorization.
- `recordPayment` loads contractor by ID only. Direct service calls have no actor/scope input.
- Payment allocation checks same contractor but does not visibly require claim.contractId to match payment.contractId where payment is contract-bound. Decide whether cross-contract allocation for one contractor is permitted and enforce the rule explicitly.

### P1 — claim service methods trust caller route prechecks

- Claim edit, deduction, transition, approve/post, reverse and retention-release service methods load claim by ID only. Current HTTP handlers precheck claim scope, but the service boundary does not carry actor/scope and is vulnerable to future direct callers or check/use races.
- `removeDeduction` deletes the deduction and recomputes totals in a transaction but has no visible audit event, unlike addDeduction.
- `approveAndPostClaim` uses transactional postedAt protection, but concurrency/unique exactly-once behavior still needs database-level verification under simultaneous approvals.

### P1 — payment authorization audit gaps and non-atomic revoke

- Authorization POST creates the authorization in a transaction but has no visible audit event.
- Authorization PUT updates after scoped precheck but has no visible audit event and no transaction tying audit to the update.
- Revoke updates revokedAt, then writes audit in a separate operation; audit failure leaves a revoked authorization without its audit event.
- Payment authorization route is contractor-scoped; retain this positive control and add atomic audit coverage.

### P1 — contractor profile update audit is separate

- Contractor PUT scopes the contractor before update, then performs update and audit as separate writes. Audit failure can leave a successful profile change without its audit record.
- Bulk contractor activate/suspend/delete does use a transaction for mutation and audit; preserve that pattern.

## 4. Existing tests inspected (not run)

- The API test tree contains contractor scoping, contractor financials, compliance, contractor reports, contractor operations reports, contractor deletion, and expense-contractor tests.
- No dedicated service tests for contractor advance, claim or contractor payment services were present in the inspected `tests/services` directory.
- Existing source tests were not opened in full or executed during this pass. Their presence does not establish coverage for foreign contract/timesheet IDs, cross-contractor idempotency replay, unauthorized wallet IDs, service-direct-call scope, contract-bound allocation, or audit-failure rollback.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope contract and every referenced timesheet/schedule item before claim creation; validate same contractor/company/project relationships inside the write transaction.
2. Scope-check walletId for advance/payment and validate contractId belongs to the selected contractor.
3. Bind payment idempotency key to tenant/company, contractor, actor or safe replay principal, and request fingerprint; never return an existing payment without reauthorizing it.
4. Add actor/scope-aware service entry points or enforce repository-level tenant predicates for advance, claim and payment mutations.
5. Make payment authorization create/update/revoke audit atomic.
6. Add audit to deduction removal and make contractor profile update + audit atomic.
7. Add DB-level exactly-once and concurrent approval tests; define cross-contract payment allocation policy.

## 6. Evidence boundary

- Listed route/service files were fetched and source-inspected. Tests were not executed; existing tests were not fully inspected in this pass.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
