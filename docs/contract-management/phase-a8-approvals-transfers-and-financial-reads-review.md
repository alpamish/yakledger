# A8 — Generic Approvals, Employee Wallet Transfers and Financial Read Surfaces

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Review type:** Phase A targeted current-source evidence  
**Review date:** 2026-12-11  
**Status:** Source review only; remediation and runtime verification remain open  
**Authorization:** A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.

## 1. Evidence boundary

The files below were fetched from the current branch and inspected. Exact blob SHAs are recorded. This is a targeted review, not an exhaustive audit of all approval entity configurations, service internals, exports or tests. Tests were not executed. No application code, test, migration, workflow or database was changed.

## 2. Generic approval queue and actions

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/approvals/route.ts` | `b4931c37827b772b82c559a8b318b678d1de5847` | GET accepts any one permission from the approval permission list, then queries pending records across expenses, timesheets, fuel, cash transactions, transfers, attendance, asset logs, loans and contractor claims. The model queries use approval status but do not visibly add caller company/project/record scope. A permission to approve one entity type therefore appears to unlock the combined queue data for other entity types as well. |
| `src/app/api/approvals/[entity]/[id]/route.ts` | `4c57b2cef901f840f632c64d063b99501c3ca217` | POST correctly resolves the entity configuration and checks that entity's permission. For non-claim records it then loads by ID alone and updates approval status by ID; no caller company/project/record scope is visible. Contractor claims delegate to the dedicated posting service, whose independent authorization/scope controls must be verified. |
| `src/app/api/approvals/bulk/route.ts` | `ac182bcf262e08977d540bde8a3c2194fea5f8b5` | Checks the permission per item/entity, which is a positive action-specific control. It loads each target by ID alone and updates by ID; no company/project/record scope is visible. It processes items one by one and returns per-item skipped/errors, so behavior is intentionally partial rather than all-or-nothing. Preserve that response contract only if the security policy explicitly accepts partial bulk approval. |

The generic approval queue and both action routes require per-record scope and workflow authorization in addition to action permission. A role's approval permission must not allow cross-project queue visibility or approval of a record outside its authorized scope.

## 3. Employee wallet and transfer paths

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/employee-wallet/route.ts` | `d91ddcc9981c1048c9d3a3d743b98cbb1fc99dff` | GET with employeeId resolves employee through `buildAccessScope/withScope`. The all-accounts branch filters returned accounts by scoped employee lookups. These are positive read-scope controls. |
| `src/app/api/employee-wallet/ledger/[employeeId]/route.ts` | `c0a2c66598092b049c993567d2f9e1a44d33db85` | Resolves employee under caller scope before reading ledger; positive control. |
| `src/app/api/employee-wallet/transfer/route.ts` | `bc8ed8418b8341a1d63ff373b8106b060c70cf6` | GET uses transfer access scope. POST validates IDs and amount but does not visibly resolve both employee records under caller scope before calling the transfer service. |
| `src/app/api/employee-wallet/transfer-to-wallet/route.ts` | `0ecc933b0d0203836d15ac93989ecd9ff9b83dd8` | Requires both cashAdvance:create and wallets:manage, but does not visibly scope-check employeeId or walletId before calling the service. |
| `src/app/api/loans/[id]/repayment/route.ts` | `37e72c9b94dba931b1403070df7723f7ccebb45f` | Requires cashAdvance:create and validates positive minor units, then delegates loanId to service without a route-level scoped loan/employee lookup. |

Service evidence:
- `src/services/loan.service.ts`, blob `a2271fa495cb56e5da7d9e20983b2a716ac74d8e`: create verifies that employee ID exists but not that it is within caller company/project scope. recordRepayment loads loan by ID alone, creates a cash transaction, and applies the repayment in separate operations when approval is immediate; concurrency/atomicity and scope must be addressed. Approval/disbursement uses a transaction in the dedicated approval path, a positive financial-integrity control.
- `src/services/wallet.service.ts`, blob `2bfd1c633452cdc3cb8978118d0677298d8c3f51`: createTransfer obtains both employee accounts and creates transfer, then recalculates balances separately; no actor scope is passed and the flow is not enclosed in one visible transaction. transferToCompanyWallet does use a database transaction for employee debit/return and company wallet credit, but it loads employee account and company wallet by ID without proving the employee and wallet share an authorized company.
- `src/services/company-wallet.service.ts`, blob `01418a45a04c20ba1286928355abbb3b89772e71`: company-wallet transfer posts both wallet legs inside one transaction, a positive atomicity control. The route checks user access to both wallets; service-level same-company validation still needs proof.

## 4. Financial summary, statement, employee payroll and reimbursements

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/employees/financial-summary/route.ts` | `ed426c8ad9fc9a49972d06a614033b0fbb8aa94d` | Bulk financial summary resolves employee IDs under employee scope and applies aggregate scopes to expenses, cash transactions and attendance. This is a positive aggregate-scope design to preserve and test. |
| `src/app/api/employees/[id]/financial-summary/route.ts` | `1ed757ccf78ed6cdd3e4c94a6eb8d4e207be2b8b` | Resolves the employee through access scope before calling financial-summary service; positive parent-scope control. |
| `src/app/api/employees/[id]/statement/route.ts` | `99aafae92e814fbbbecbf587b2b7486a9d15387a` | Resolves employee through access scope before generating the statement; positive parent-scope control. |
| `src/app/api/employees/[id]/payroll/route.ts` | `c54e70f352b010b477089c2646020bc063b08adb` | GET lists payroll by URL employeeId without first resolving employee under caller scope. POST accepts payrollId in the body and calls approve/revert without binding that payroll to the URL employee ID or resolving either under caller scope. |
| `src/app/api/employees/[id]/reimbursements/route.ts` | `3c24e90b35a02c4604c84339075e4fe22ccf7927` | GET uses scoped employee lookup. POST only checks employee existence with findUnique, not caller scope, before recording reimbursements for supplied expense IDs. |

## 5. Required acceptance tests

1. A user with only one approval permission cannot see unrelated entity types in the generic queue.
2. Approval and rejection by direct ID deny records outside the user's company/project/record scope.
3. Bulk approval enforces per-record scope as well as entity permission and records no unauthorized side effects.
4. Employee-to-employee transfer rejects either employee outside scope and rejects cross-company transfers; both legs and balances remain consistent on failure/retry.
5. Employee-to-company-wallet transfer rejects an out-of-scope employee, inaccessible wallet and cross-company employee/wallet pair; verify transaction rollback.
6. Loan repayment rejects a loan outside scope and concurrent repayments cannot overdraw or double-apply the balance.
7. Employee payroll GET and approve/revert require the employee and payroll to match the URL and caller scope.
8. Reimbursement POST rejects an out-of-scope employee and expense IDs belonging to another employee/company/project.
9. Financial summary and statement tests prove aggregate rows and totals do not leak out-of-scope data.
10. Read-only roles cannot approve, reject, transfer, repay, reimburse or mutate payroll.

## 6. Disposition and next work

Positive controls to preserve: entity-specific permission checks in approval actions; per-item permission checks in bulk approvals; scoped employee wallet reads/ledger; scoped employee financial summary/statement; aggregate filters; and transactional company-wallet transfer legs.

Confirmed gaps or unresolved service-boundary requirements: approval queue visibility across entity types, ID-only generic approval mutations, employee transfer create, employee-to-company-wallet transfer, loan repayment, employee payroll nested route, and reimbursement create. Scope must be carried into services and bound to both parent and child identifiers. Transfer and repayment operations need atomic, concurrency-safe ledger effects.

This is source evidence, not runtime exploit verification or passing test evidence. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.** No Phase B implementation, migration, test/workflow change, deployment, production import, merge or frontend cutover is authorized.
