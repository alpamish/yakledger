# A8 — Attendance, Payroll, Loans and Wallet Security Review

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Review type:** Phase A targeted current-source evidence  
**Review date:** 2026-12-11  
**Status:** Source review only; remediation and runtime verification remain open  
**Authorization:** A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.

## 1. Evidence boundary

The following handlers and service files were fetched from the branch and inspected. Blob SHAs are recorded below. This is a targeted review, not an exhaustive audit of every HR, payroll, employee-finance or wallet path. Tests were not executed. No application code, tests, migrations, workflows, database or production/legacy data were changed.

## 2. Attendance

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/attendance/route.ts` | `cd3923b75bd315df4e86efbd3b444498c37eb5b1` | GET uses attendance list scope. Existing-row POST upsert performs a scoped attendance lookup before update. The create branch writes a new attendance row using the supplied employeeId without first resolving that employee under caller company/project scope. |
| `src/app/api/attendance/[id]/route.ts` | `3a68bd62b71f28b9241e373eda1051d353935dc2` | PUT/DELETE first find the attendance row with `buildAccessScope(user, "attendance")`; this is a positive record-scope control. Mutations then address the row by ID after the scoped pre-check. |
| `src/app/api/attendance/bulk/route.ts` | `47d3ba5d6811ada7908a3b36ef1d67b397cd073f` | Bulk handler loads employees by ID without a company/project scope predicate. Existing attendance rows are scoped; however, rows with no scoped existing match can be created for any employee ID that resolves in the database. The subsequent duplicate-outside-scope check prevents overwriting an inaccessible existing row, but does not establish authorization to create for a new employee. |

Positive controls to preserve: date/status validation, a 500-row cap, duplicate employee/day de-duplication, edit permission checks for existing attendance, transaction-wrapped bulk writes, and recalculation of affected payrolls after approved attendance changes.

Required follow-up: scope employee resolution before computing or writing attendance, make the bulk request all-or-nothing for mixed-scope IDs, and ensure the write transaction cannot race a parent reassignment. Payroll recalculation currently occurs after the attendance transaction and failures are logged rather than returned; define a durable retry/outbox or reconciliation policy before treating the attendance/payroll relationship as reliable.

## 3. Payroll

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/payroll/route.ts` | `17401a541f12b6e9f6eb2b52930cc12a69e8a131` | List route derives employee IDs from employee access scope before building payroll filters. This is a positive list-scope control. |
| `src/app/api/payroll/[id]/route.ts` | `c4f85bc93ae01d3d80176c39cd69165146932fdd` | PATCH accepts a payroll line ID and delegates to `updatePayrollLine`; DELETE delegates payroll ID to `deletePayroll`. The route itself does not bind the URL payroll ID to the supplied line ID or resolve payroll under caller scope. |
| `src/app/api/payroll/bulk-approve/route.ts` | `5f5673fc8996b90c61e5bb5d6b197d028692f83c` | Finds DRAFT payrolls by supplied IDs without applying employee/company/project scope, then approves each. Permission is checked, but per-record scope is not visible in this handler. |
| `src/app/api/payroll/[id]/payments/route.ts` | `a93cec43378f7726fe4ce87edf640d670ba4f003` | POST delegates to a service by payroll ID without route-level scope. GET reads payments by payrollId, then loads payroll by ID; neither query applies caller employee scope. |
| `src/app/api/payroll/[id]/allocations/route.ts` | `cfebb1ea656792194a8813bf2ea1d50745d3b53a` | GET/POST delegate by payroll ID; no route-level payroll scope check is visible. Service-level checks must be added/verified before accepting the boundary. |
| `src/app/api/payroll/[id]/audit/route.ts` | `a934576b8f64bebfa031a36dbf8c02222ddbe882` | Reads audit rows by payrollId without resolving payroll through caller scope. |
| `src/app/api/payroll/adjustments/route.ts` | `9bef34e4e84b77be727833a725038943f2f847c3` | GET scopes adjustments by employee access. POST delegates employeeId from validated input to a service without a visible scoped employee lookup in the route. |
| `src/app/api/payroll/adjustments/[id]/route.ts` | `bbff6bc3b0a580441cbbe3dcff460700e10aa741` | DELETE delegates adjustment ID to service; route has no employee/company/project scope check. |
| `src/app/api/payroll/period-expenses/route.ts` | `563b517a6c68ba335a2e226942403b749029f29f` | Requires payroll-view permission but calls the period expense service with caller-supplied employeeId and date range without resolving employee under caller scope. |
| `src/app/api/payroll/reconcile-payments/route.ts` | `9058c1ace44c66ec0041e5435d2124e6060d24a7` | Requires payroll-manage permission, accepts optional payroll IDs, and calls reconciliation service without passing actor identity or scope. The service selects and mutates reconciliation candidates; tenant/project/action scoping must be reviewed and enforced there. |

The service review also fetched:
- `src/services/hr.service.ts`, blob `da4cc7de684826a9a8b8227d315dae37ecf2534d`: `approvePayroll` loads payroll by ID alone; `recordPayrollPayment` loads target and chronological open payroll queue by employee ID; `updatePayrollLine` loads line by ID and its payroll; `setProjectAllocations` loads payroll by ID. These service signatures do not carry a caller scope object. Business-state checks and financial recalculation are present, but they do not replace authorization scope.
- `src/services/payroll-reconcile.service.ts`, blob `f55aec18014aa3d666e32fdf691efe58154cf963`: fetched for service-level reconciliation review; the route currently supplies no actor/scope context.

Important financial controls to preserve: payroll approval refreshes attendance and adjustments, recalculates figures, allocates advances and loan repayments within a transaction, and records payment history separately; payroll line editing blocks non-editable paid/cancelled states; adjustment deletion refuses already-posted adjustments. These controls are not proof of caller authorization.

## 4. Employee loans and cash advances

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/loans/route.ts` | `63bc0e8bb11b347dc541336c4158948e616db4b6` | GET applies `buildListScope(user, "loan")`. POST validates fields but passes supplied employeeId to `loanService.create` without a visible scoped employee lookup. |
| `src/app/api/loans/[id]/route.ts` | `ce91ff184bef2152e87065ea3cedfb60a3a31688` | PATCH loads and updates loan by ID alone after checking a general cashAdvance edit permission; no caller/company/project scope check is visible. |
| `src/app/api/cash-transactions/route.ts` | `290a8c35c0abddb34d6f947d6f8f7e08c30e0757` | GET scopes cash transactions. POST validates type/amount but passes employeeId to walletService create methods without a scoped employee lookup. |
| `src/app/api/cash-transactions/[id]/route.ts` | `2cf9bc77a26b55ddd2ead510b73dba9a8b7a0744` | GET/PATCH/DELETE first resolve the cash transaction through a caller scope. PATCH then calls service by ID alone, creating a service-boundary/TOCTOU requirement. Paid advance deletion is correctly blocked. |
| `src/services/wallet.service.ts` | `2bfd1c633452cdc3cb8978118d0677298d8c3f51` | createAdvance/createReturn/createAdjustment accept employeeId and create/update financial rows without a scope parameter. updateAdvance re-reads by transaction ID alone. |

Repayment-specific routes and all loan-service internals remain to be enumerated in the next targeted pass; this review does not claim loan lifecycle coverage is complete.

## 5. Company wallets and transfers

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/wallets/route.ts` | `dbd5e601a4cfad2e3ad690a5ac681a75dcd3e674` | GET with employeeId calls `listActiveForEmployee(employeeId)` without a visible employee scope check. POST accepts employeeIds/userIds and passes them to wallet creation without route-level validation that all assigned identities belong to the same company. |
| `src/app/api/wallets/[id]/route.ts` | `11d114900c9fda2dcd1505bb594ebac800270c22` | GET/PATCH/DELETE verify wallet access. PATCH can replace employeeIds/userIds; route/service must validate each assignment against wallet company/tenant. |
| `src/app/api/wallets/transactions/route.ts` | `80a774a101da9fd483ce43e387da63fcda67ceec` | When walletId is supplied, verifies access; without it, derives allowed wallet IDs for the user and passes them to transaction listing. Positive list-scope control. |
| `src/app/api/wallets/transfer/route.ts` | `ca313ea38a5313bed61d3d496221fc1606a9d46f` | Verifies access to both source and target wallets before calling transfer service. Preserve this two-sided check; confirm service transactionality and same-company invariant at service/database boundary. |
| `src/services/company-wallet.service.ts` | `01418a45a04c20ba1286928355abbb3b89772e71` | Wallet create/update persists employee/user assignments from supplied ID arrays; these IDs need same-company validation and tenant-safe relationship constraints. |

## 6. Required tests and remediation sequence

Add isolated PostgreSQL/API and browser tests for:
1. attendance create and bulk create using an employee in another company/project; assert no row is created;
2. bulk attendance containing both allowed and disallowed employee IDs; assert documented all-or-nothing behavior;
3. payroll ID and line ID belonging to different payrolls; reject mismatched nested identifiers;
4. cross-project payroll approval, payment history, payment posting, allocations, audit, adjustment deletion and reconciliation;
5. read-only payroll viewer attempting every mutation;
6. loan creation/edit/repayment against an out-of-scope employee/loan;
7. cash advance create/edit/delete with cross-company employee and wallet IDs;
8. wallet lookup by out-of-scope employee, wallet assignment to foreign employee/user, and cross-company transfer;
9. concurrent scope reassignment between authorization and write;
10. approved attendance payroll recalculation failure/retry and exactly-once behavior.

Remediation order when authorized:
1. Define a common actor/company/project scope contract for HR and finance services.
2. Resolve employee/payroll/loan/wallet parents under that scope before all writes and reads.
3. Bind payroll line operations to both URL payroll ID and line.payrollId.
4. Add per-record scope to bulk approval and reconciliation; never rely on a broad permission alone.
5. Validate wallet/employee/user assignments against wallet company and enforce tenant-safe database relationships after read-only profiling.
6. Make financial mutations atomic with audit/ledger side effects and idempotent retries.
7. Add adversarial tests and run same-head isolated PostgreSQL, Rust/frontend and browser CI only after explicit authorization.

## 7. Disposition

This is current-source evidence for selected attendance, payroll, loan, cash-advance and company-wallet paths. It is not runtime exploit verification, exhaustive route coverage or a passing test report. The next Phase A pass must inspect the remaining employee loan repayment/transfer routes, approval endpoints, aggregate/report reads, and relevant tests.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.** No migration 0038, Phase B code/test/workflow change, deployment, production import, merge or frontend cutover is authorized.


## 10. Loan route-tree and service-boundary revalidation

Current route tree contains loan list/create, ID PATCH and repayment. Exact files:

| Path | Blob SHA |
|---|---|
| `src/app/api/loans/route.ts` | `63bc0e8bb11b347dc541336c4158948e616db4b6` |
| `src/app/api/loans/[id]/route.ts` | `ce91ff184bef2152e87065ea3cedfb60a3a31688` |
| `src/app/api/loans/[id]/repayment/route.ts` | `37e72c9b94dba931b1403070df7723f7ccebb45f` |
| `src/services/loan.service.ts` | `a2271fa495cb56e5da7d9e20983b2a716ac74d8e` |
| `tests/api/loans.test.ts` | `df087e434bd03e1f13bd1a4a17bbfbb0f1dd3b71` |

### Positive controls

- Loan list uses loan list scope; employee details are included only for returned scoped loans.
- Loan service validates employee existence; loan disbursement and cash transaction are created in one transaction when approved.
- Pending loans are held for approval; generic approval pipeline applies wallet effect within its transaction.
- Repayment amount is capped at outstanding balance; payroll allocations restore/reallocate loans and avoid double deduction.
- Existing tests cover approval lifecycle, term edits, repayment amounts, pending repayment and balance behavior.

### Confirmed residual findings

- Loan POST route requires cashAdvance:create but does not resolve employeeId under employee scope; loan service checks employee existence by ID only. A caller can create a loan for a foreign employee.
- PATCH /loans/[id] requires cashAdvance:edit but loads and updates loan by ID only, with no loan/employee scope and no audit event.
- Repayment route requires cashAdvance:create but passes loanId to service without scoped loan resolution. Service loads loan by ID only and can create a repayment for a foreign employee's loan.
- `recordRepayment` creates cashTransaction first, then separately updates loan balance/status and recomputes employee wallet. These writes are not one transaction; a failure can leave a repayment row without matching loan balance or wallet. No audit event is visible for manual repayment.
- Loan create's approved path writes loan + disbursement cash transaction in a transaction, but wallet recompute and audit occur after commit. Pending loan creation does not visibly write an audit event. Define consistent audit lifecycle for pending and approved loan creation.
- `applyRepaymentApproval` loads loan by ID from cash transaction loanId without checking that cashTransaction.employeeId matches loan.employeeId; ensure relationship integrity in approval transaction.

Tests were inspected, not executed. Existing loan tests cover financial behavior but no foreign employee/loan IDs, direct service scope, audit rollback or partial repayment failure.
