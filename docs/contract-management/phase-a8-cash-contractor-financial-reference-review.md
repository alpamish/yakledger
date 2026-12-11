# Phase A8 — cash transactions, contractor advances and payments review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/cash-transactions/route.ts` | `290a8c35c0abddb34d6f947d6f8f7e08c30e0757` |
| `src/app/api/cash-transactions/[id]/route.ts` | `2cf9bc77a26b55ddd2ead510b73dba9a8b7a0744` |
| `src/services/wallet.service.ts` | `2bfd1c633452cdc3cb8978118d0677298d8c3f51` |
| `src/app/api/contractor-advances/route.ts` | `24bb8eff599b793a035161b37d8cc79ddb8ab045` |
| `src/app/api/contractor-advances/[id]/route.ts` | `ac0954411a07a2b6df2f93ff8ff510ac1ee7325b` |
| `src/app/api/contractor-advances/[id]/write-off/route.ts` | `01d3bc6bb54ed155416768637998e0369a4ce915` |
| `src/services/contractor-advance.service.ts` | `5707878b9e2e31e9563fd19fd146783daf718438` |
| `src/app/api/contractor-payments/route.ts` | `262f9deab4e6c666084169f6422e7a47faf68c19` |
| `src/app/api/contractor-payments/[id]/route.ts` | `f7817804ad31e8c8f74c837265de5382a8aceabd` |
| `src/app/api/contractor-payments/[id]/allocations/route.ts` | `8898897cf00fe8afca8cd534f859156f54f82264` |
| `src/app/api/contractor-payments/[id]/reverse/route.ts` | `b5f833d5d736bd5939563f133abcae5a20c684e0` |
| `src/services/contractor-payment.service.ts` | `f478e8dea0bb12c8458bf8025eedac968efc9178` |
| `tests/api/cash-advance-duedate.test.ts` | `182b340bfa3d7c5db13049c3d4c44eb3525e6f4d` |
| `tests/api/cash-advance-edit.test.ts` | `3d8efe28d4fee17cb38e298c1aa91e7f82ac4ca4` |
| `tests/api/wallet-transactions.test.ts` | `aeb7b52c4e0684a1d7e2a09e61a63530405ffc8b` |
| `tests/services/wallet.service.test.ts` | `d48d141e5054827c6c0f25297bbfc07548c4275b` |

## 2. Positive controls to preserve

- Cash-transaction GET applies cashTransaction list scope; ID detail/edit/delete routes resolve records through cashTransaction scope.
- Contractor advance list/detail/edit/write-off routes scope through the parent contractor. Advance create scopes the contractor before invoking its service.
- Contractor payment list/detail, allocation and reversal routes scope the payment through its parent contractor.
- Contractor payment creation is idempotent when an Idempotency-Key is supplied; payment, expense, wallet deduction, contractor ledger entry and audit are transactionally coordinated.
- Payment allocation service validates that each referenced claim belongs to the payment's contractor; allocation/reversal use transactions.
- Contractor advance disbursement creates expense, wallet deduction, advance, contractor ledger entry and audit in a transaction.
- Contractor advance edits are transaction-wrapped with audit; written-off advances cannot be edited.
- Wallet service preserves approval lifecycle, payroll recalculation and no-double-counting behavior. Existing tests cover due dates, edit rules, wallet posting and replay.

## 3. Residual findings

### Cash transaction create does not scope employee or company wallet references

- `POST /api/cash-transactions` requires cashAdvance:create but passes body employeeId directly to walletService.createAdvance/createReturn/createAdjustment. No visible employee scope lookup is performed in the route.
- The advance branch accepts walletId and passes it into walletService; no visible company-wallet authorization check occurs before the wallet is used for a company cash-out.
- walletService.createAdvance loads/creates the employee cash account by employeeId, writes the cash transaction and possibly marks it paid in a transaction, then writes the audit event after the transaction. A failed audit can leave the financial transaction committed without its audit.
- Cash GET's payrollAdvanceAllocation.groupBy reads allocations globally. Only allocations keyed to the already scoped transaction IDs are returned, but the query itself is broader than necessary; constrain it to the scoped advance IDs to reduce cross-tenant processing and preserve least-data access.
- ID edit/delete routes do pre-scope the cash transaction, but service-level methods re-read/update by ID only. Keep the scoped route gate and revalidate the same scope within the mutation transaction to close the time-of-check/time-of-use gap.

### Contractor advance create validates contractor but not all related IDs

- Route verifies contractorId under contractor scope. It does not visibly validate contractId belongs to that same contractor/company/project or walletId is a wallet the caller may use.
- `createAdvance` service independently loads contractor by ID only, then writes the supplied contractId and walletId into expense/advance/ledger flows. It has no actor/scope argument, so it cannot enforce caller's project access.
- Write-off route scopes the advance via contractor before calling the service, but service loads advance by ID only. Revalidate the expected contractor/tenant in the write-off transaction.
- Contractor advance detail/edit are positively scoped; preserve their transactional audit behavior.

### Contractor payment create has related-ID and service-scope gaps

- Route scopes contractorId before calling recordPayment, but does not visibly scope contractId, walletId or authorizedById/payment authorization relationship to the same contractor/company/project.
- Payment service re-loads contractor by ID only; checks payment authorization using authorizedById and creates expense/payment/ledger/audit in one transaction. It does not receive caller scope or prove the selected contract/wallet/authorization is valid for that contractor and project.
- Idempotency lookup occurs before the contractor scope check in the service. The route checks contractor scope first, but an existing key may belong to another contractor if keys are not actor/tenant-bound; service should ensure replay result is bound to the same authorized request identity and contractor.
- Allocation and reverse routes scope parent payment first. Service then re-reads payment by ID and loads claims by ID; allocation checks claim.contractorId equals payment.contractorId. Preserve this invariant and add transaction-level parent revalidation to avoid TOCTOU.
- Contractor payment allocation delete route passes both paymentId and allocationId to service; verify service checks allocation belongs to payment (source service does query allocation with both keys).

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/cash-advance-duedate.test.ts` | `182b340bfa3d7c5db13049c3d4c44eb3525e6f4d` | Due-date persistence, allocation display and invalid date. |
| `tests/api/cash-advance-edit.test.ts` | `3d8efe28d4fee17cb38e298c1aa91e7f82ac4ca4` | Payroll recalculation, paid-advance adjustment, permission denial, wallet posting and no-double-counting. |
| `tests/api/wallet-transactions.test.ts` | `aeb7b52c4e0684a1d7e2a09e61a63530405ffc8b` | Pagination, filters and basic authorization. |
| `tests/services/wallet.service.test.ts` | `d48d141e5054827c6c0f25297bbfc07548c4275b` | Balance signs, advance/return, transfers and deductions. |

No inspected tests cover foreign employeeId/walletId on cash-transaction creation; foreign contractId/walletId/authorizedById on contractor advance/payment creation; cross-contractor idempotency replay; or service-level scope revalidation. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check employeeId and walletId before cash transaction creation; move audit into the same transaction as the cash transaction.
2. Restrict allocation aggregation to the scoped transaction IDs.
3. Pass an authorized actor/scope into contractor advance/payment services or enforce scoped relationship validation at the transaction boundary.
4. Validate contractId belongs to the selected contractor and authorized company/project; validate walletId and authorizedById/payment authorization similarly.
5. Bind idempotency replay to contractor and tenant/request identity.
6. Revalidate advance/payment/claim/allocation parent relationships inside mutation transactions; preserve financial ledger, wallet, approval and idempotency invariants.
7. Add cross-company/project adversarial tests and audit-failure rollback tests.

## 6. Evidence boundary

- Source and test files were fetched and inspected; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
