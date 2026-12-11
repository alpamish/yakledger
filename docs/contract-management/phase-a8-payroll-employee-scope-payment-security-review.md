# Phase A8 — payroll employee scope, payment and audit security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/payroll/route.ts` | `17401a541f12b6e9f6eb2b52930cc12a69e8a131` |
| `src/app/api/payroll/[id]/route.ts` | `c4f85bc93ae01d3d80176c39cd69165146932fdd` |
| `src/app/api/payroll/[id]/allocations/route.ts` | `cfebb1ea656792194a8813bf2ea1d50745d3b53a` |
| `src/app/api/payroll/[id]/audit/route.ts` | `a934576b8f64bebfa031a36dbf8c02222ddbe882` |
| `src/app/api/payroll/[id]/payments/route.ts` | `a93cec43378f7726fe4ce87edf640d670ba4f003` |
| `src/app/api/payroll/adjustments/route.ts` | `9bef34e4e84b77be727833a725038943f2f847c3` |
| `src/app/api/payroll/adjustments/[id]/route.ts` | `bbff6bc3b0a580441cbbe3dcff460700e10aa741` |
| `src/app/api/payroll/bulk-approve/route.ts` | `5f5673fc8996b90c61e5bb5d6b197d028692f83c` |
| `src/app/api/payroll/export/route.ts` | `3f9ca6366cb6a0aedf973613a6205a856553f5fe` |
| `src/app/api/payroll/period-expenses/route.ts` | `563b517a6c68ba335a2e226942403b749029f29f` |
| `src/app/api/payroll/reconcile-payments/route.ts` | `9058c1ace44c66ec0041e5435d2124e6060d24a7` |
| `src/app/api/payroll/summary/route.ts` | `4dfdf4bbe0831cdcfd4138b4f07f2aefc99828c0` |
| `src/services/hr.service.ts` | `da4cc7de684826a9a8b8227d315dae37ecf2534d` |
| `src/services/payroll-reconcile.service.ts` | `f55aec18014aa3d666e32fdf691efe58154cf963` |
| `tests/api/payroll-adjustments.test.ts` | `550e25379e864f7611fece53ae4adcbd4f9d8a38` |
| `tests/api/payroll-allocations.test.ts` | `ecc3df2d139796c15435d1f04b771d5c4ef8318f` |
| `tests/api/payroll-audit.test.ts` | `04805f0e90a6a7bec60518adf196194f1983c98a` |
| `tests/api/payroll-bulk-approve.test.ts` | `b792960d42a3af90a4d2eccd38c3c5736f4c1f9b` |
| `tests/api/payroll-payment.test.ts` | `49da08c187b36b97e0c6bc46c857099f5cb90bcb` |
| `tests/api/payroll-reconcile.test.ts` | `c7f36355a70fbfe8119cf2d1adfe936e1ef47398` |
| `tests/api/payroll-summary.test.ts` | `32bce804caa996e3378e900cfbc894094e09238a` |

## 2. Positive controls to preserve

- Payroll list, summary, adjustments list and export derive visible employee IDs from employee scope.
- Payroll generation without explicit employeeIds uses employee scope.
- Payroll payment posting groups company-wallet deduction, PayrollPayment, cash transaction, salary expense, accounting entry, payroll status and audit into one transaction.
- Approval/revert use transactionally coordinated accounting, advance/loan allocations, payroll lines and audit history.
- Payroll-generated salary expenses cannot be manually edited/deleted; payroll correction must use revert.
- Adjustment list is employee-scoped; payroll summary and export use employee scope.
- Existing tests cover payment arithmetic, partial payments, audit history, payroll permission gates, adjustment lifecycle, allocation normalization and summary calculations.

## 3. Confirmed residual findings

### P0 — payroll generation accepts explicit employeeIds without employee scope

- POST /api/payroll uses employee scope only when employeeIds is omitted/empty. If caller supplies employeeIds, the IDs are passed directly to generatePayroll.
- generatePayroll loads employee, salary, attendance, adjustments, advances and loans by employeeId without actor scope.
- A user with employees:payroll:manage can attempt payroll generation for an employee outside their employee/project scope by supplying the ID.
- Scope-check every requested employee ID before generation and revalidate within service transaction.

### P0 — payroll detail mutation and child endpoints are ID-only

- PATCH /api/payroll/[id] ignores the URL payroll ID and passes body lineId to updatePayrollLine. Service loads payrollLine by ID only, then updates the owning payroll. A caller can target a line belonging to a different payroll/employee than the URL.
- DELETE /api/payroll/[id] calls deletePayroll by payroll ID; service loads and deletes by ID with role-based state checks but no employee scope.
- Allocation GET/POST call getProjectAllocations/setProjectAllocations by payroll ID with no payroll/employee scope.
- Audit GET reads payrollAuditLog by payrollId with no payroll/employee scope.
- Payment GET reads payrollPayment by payrollId and then payroll by ID, with no employee scope. Payment POST calls recordPayrollPayment by payroll ID without scope.
- All these routes need to resolve payroll under employee scope and bind child line/payment/allocation/audit IDs to the URL payroll ID before service calls.

### P0 — bulk approval and reconciliation operate on arbitrary/global payroll IDs

- bulk-approve fetches DRAFT payroll IDs directly from caller-provided IDs without employee scope, then calls approvePayroll by ID.
- reconcile-payments route accepts optional payrollIds, but when omitted calls reconciliation service over every APPROVED/PARTIALLY_PAID payroll globally. Service has no actor scope and updates all matching payroll counters/statuses.
- Scope both operations to caller-visible employee IDs; service methods must enforce scope/capability rather than trust routes.

### P0 — payroll payment and line edit wallet references lack caller wallet authorization

- recordPayrollPayment accepts caller walletId or payroll.walletId and calls companyWalletService.deductForPayroll without hasUserAccess check.
- updatePayrollLine can change payroll.walletId without validating caller wallet access.
- Payroll generation accepts walletId and persists it without visible wallet access validation.
- Validate wallet existence, active state and caller access in the service transaction for generation, line edit and payment.

### P0 — payroll adjustment create/delete and period expense lookup lack employee scope

- POST /payroll/adjustments accepts employeeId and createPayrollAdjustment only verifies employee exists by ID; no employee scope.
- DELETE /payroll/adjustments/[id] deletes by adjustment ID without verifying adjustment.employeeId is in caller scope.
- GET /payroll/period-expenses accepts employeeId and returns total/count from getPeriodExpensesMinor without employee scope.
- These endpoints expose or mutate salary/financial records for arbitrary employees with the payroll permission.

### P1 — payroll reconciliation and service mutations are not consistently actor-aware

- generatePayroll, approvePayroll, updatePayrollLine, deletePayroll, recordPayrollPayment, create/delete adjustment, allocation helpers and reconciliation service accept IDs/userId but no actor scope.
- Current list/export filters do not secure these direct service entry points.
- Add scope-aware service context or internal capability boundaries; every mutation must revalidate employee/payroll ownership inside transaction.

### P1 — payroll payment and approval concurrency needs stronger state claims

- approvePayroll pre-reads status and later updates payroll by ID in a transaction without conditional DRAFT state transition; concurrent approvals can both proceed into accounting/allocation effects.
- recordPayrollPayment calculates open balances/allocations before transaction, then writes fixed totalPaidMinor values. Concurrent payments can race on the same remaining balance unless transaction isolation/row locks/conditional updates serialize them.
- Add conditional state/remaining-balance updates and concurrency tests to preserve exactly-once payroll posting and prevent overpayment.

### P1 — payroll adjustment audit is not atomic

- createPayrollAdjustment creates adjustment, employee audit event and payroll change log as separate operations.
- deletePayrollAdjustment deletes adjustment, then writes audit events/log separately.
- Failure can leave a committed adjustment mutation without complete audit. Group adjustment + employee audit + payroll audit + recalculation into a transaction/outbox.

### P1 — payment history evidenceUrl is unvalidated

- Payment schema accepts evidenceUrl as arbitrary string and stores it in PayrollPayment. Define allowed storage references and validate ownership/private retrieval, not arbitrary external URLs.

## 4. Existing tests inspected (not run)

- payroll-adjustments tests cover validation, permissions, creation/listing and posted-adjustment deletion guard.
- payroll-allocations tests cover allocation normalization, audit, payment lock and permissions.
- payroll-audit tests cover audit history and delete/revert policy.
- payroll-bulk-approve tests cover selected draft approval, skipped non-drafts, duplicate IDs and permission.
- payroll-payment tests cover approval/payment accounting, partial payments, overpayment rejection, draft rejection and payment history.
- payroll-reconcile tests cover auth, expense-linked reconciliation and dry-run.
- Tests do not show explicit foreign employee/payroll/line/payment/adjustment ID scope denial, wallet access denial, global reconciliation scope, direct service scope or concurrent approval/payment behavior.
- Tests were inspected by name, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check explicit employeeIds during payroll generation; revalidate in generation service.
2. Scope payroll parent on every detail, line, allocation, audit, payment, adjustment, period-expense, bulk-approve and reconciliation endpoint.
3. Bind lineId/paymentId/allocation IDs to the payroll URL ID.
4. Validate company wallet access/active state inside payroll generation, line edit and payment transactions.
5. Add actor-aware service boundaries for all payroll mutations and financial reads.
6. Make approval/payment concurrency safe with conditional state/balance updates, locks or serializable transaction policy.
7. Make adjustment mutation and audit/recalculation durable and atomic.
8. Validate payment evidenceUrl as owned private document reference.
9. Add adversarial cross-employee/payroll IDs, wallet access, global reconciliation and concurrency tests.

## 6. Evidence boundary

- Listed route/service/test files were fetched and inspected; test names were reviewed, tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
