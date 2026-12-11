# Phase A8 — payroll lifecycle, export and employee/project scope review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/payroll/route.ts` | `17401a541f12b6e9f6eb2b52930cc12a69e8a131` |
| `src/app/api/payroll/[id]/route.ts` | `c4f85bc93ae01d3d80176c39cd69165146932fdd` |
| `src/app/api/payroll/adjustments/route.ts` | `9bef34e4e84b77be727833a725038943f2f847c3` |
| `src/app/api/payroll/adjustments/[id]/route.ts` | `bbff6bc3b0a580441cbbe3dcff460700e10aa741` |
| `src/app/api/payroll/bulk-approve/route.ts` | `5f5673fc8996b90c61e5bb5d6b197d028692f83c` |
| `src/app/api/payroll/export/route.ts` | `3f9ca6366cb6a0aedf973613a6205a856553f5fe` |
| `src/app/api/payroll/period-expenses/route.ts` | `563b517a6c68ba335a2e226942403b749029f29f` |
| `src/app/api/payroll/reconcile-payments/route.ts` | `9058c1ace44c66ec0041e5435d2124e6060d24a7` |
| `src/app/api/payroll/summary/route.ts` | `4dfdf4bbe0831cdcfd4138b4f07f2aefc99828c0` |
| `src/app/api/payroll/[id]/allocations/route.ts` | `cfebb1ea656792194a8813bf2ea1d50745d3b53a` |
| `src/app/api/payroll/[id]/audit/route.ts` | `a934576b8f64bebfa031a36dbf8c02222ddbe882` |
| `src/app/api/payroll/[id]/payments/route.ts` | `a93cec43378f7726fe4ce87edf640d670ba4f003` |
| `src/app/api/employees/[id]/payroll/route.ts` | `c54e70f352b010b477089c2646020bc063b08adb` |
| `src/services/hr.service.ts` | `<fetched current blob; exact SHA not emitted in this pass>` |
| `src/services/payroll-reconcile.service.ts` | `not fetched in this pass` |

## 2. Positive controls to preserve

- Main payroll list and generation routes derive employee IDs under employee scope. The payroll list restricts returned payrolls to those employee IDs.
- Payroll export derives employee IDs under employee scope before returning JSON/CSV rows.
- Payroll adjustment list applies employee scope; payroll adjustment create uses employee identity and permission validation.
- Payroll summary scopes employee IDs before querying payrolls.
- Payroll approval and payment remain separate workflows. Existing payment service records individual partial payments and preserves the payment history model; approval must not create cash payments.
- Payroll bulk approval caps batches, deduplicates IDs, processes only DRAFT rows and reports skipped/failed separately. Preserve this documented partial-result behavior.
- Existing payroll payment tests cover partial payment methods, overpayment/draft rejection, and separate accounting/cash effects.

## 3. Residual findings

### Payroll detail and line editing

- `PATCH /api/payroll/[id]` ignores the URL payroll ID after parsing it. It accepts a body `lineId` and calls `updatePayrollLine(lineId, ...)`; the service loads the line by ID and its payroll without caller employee scope or checking that the line belongs to the URL payroll ID. A user with payroll-manage permission may edit another employee's line by ID.
- `DELETE /api/payroll/[id]` calls `deletePayroll(id, ...)` without visible route-level employee scope. The service must be audited for actor/role gating and row scope; a role check alone is not an employee-scope substitute.

### Employee-nested payroll routes

- `GET /api/employees/[id]/payroll` requires payroll-view permission but queries by employeeId directly without resolving the employee under caller scope.
- `POST /api/employees/[id]/payroll` accepts a payrollId and invokes approve/revert service using that ID; the route does not prove the payroll belongs to the URL employee ID or caller scope. The path employee ID is not used to bind the payroll.
- The payroll service approval/revert methods load payroll by ID; scope/actor authorization needs to be enforced at service boundary and inside the transaction.

### Adjustments

- Payroll adjustment GET is employee-scoped, but DELETE `/api/payroll/adjustments/[id]` calls `deletePayrollAdjustment(id)` without visible employee scope. The service loads the adjustment by ID, deletes it, then writes employee audit/payroll change and recalculates payrolls. These writes are not visibly one transaction, and the route does not verify that the adjustment belongs to an accessible employee.

### Bulk approval and reconciliation

- Payroll bulk approve requires payroll-manage permission and limits the batch to 50, but its initial query selects DRAFT payrolls by IDs without employee scope. Each ID is then approved through the service by ID.
- Payroll reconciliation endpoint requires payroll-manage permission but has no explicit scope or payroll ID limit in the route; the service call can reconcile all candidates globally. Confirm whether payroll-manage is intentionally global admin-only; otherwise pass a scoped employee/payroll set.
- Preserve dry-run and no-double-post behavior of reconciliation.

### Period expenses and allocations

- Period-expenses endpoint accepts arbitrary employeeId and calls the HR service without employee scope. It can return expense totals for an employee outside the caller's scope.
- Payroll allocations GET/POST accept payrollId and delegate to services that load by ID without visible employee scope. Project labels/IDs are free text in this API, so company/project membership and allowed project identifiers need explicit validation.
- Payroll audit and payment-history GET query by payrollId without first resolving payroll under employee scope. Payment POST likewise delegates by payroll ID without visible scope. This exposes another employee's salary/payment/audit details to a user holding broad payroll-view/manage permission.

### Payroll export/summary and employee access policy

- Export and summary apply employee scope, but their security depends on correct employee scope policy and on all related records remaining tied to that employee. Keep those positive filters and add cross-company regression cases.
- Payroll route main GET uses scoped employee IDs, but every detail/nested route must use the same policy; do not infer detail authorization from the list endpoint.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/payroll-bulk-approve.test.ts` | `b792960d42a3af90a4d2eccd38c3c5736f4c1f9b` | Batch approval, skip non-draft, dedup IDs, max size/empty input, permission. No employee-scope tests in inspected names. |
| `tests/api/payroll-export.test.ts` | `0625399d4d2d93ee06eb4ec5858a12abcefa2975` | JSON/CSV formats and filters, permission. No explicit foreign employee scope case in inspected names. |
| `tests/api/payroll-adjustments.test.ts` | `550e25379e864f7611fece53ae4adcbd4f9d8a38` | Validation, permission, create/list, delete unposted vs posted. No out-of-scope adjustment ID case in inspected names. |
| `tests/api/payroll-allocations.test.ts` | `ecc3df2d139796c15435d1f04b771d5c4ef8318f` | Allocation normalization, totals, audit and paid-payroll guard, permission. No foreign payroll/project scope case in inspected names. |
| `tests/api/payroll-reconcile.test.ts` | `c7f36355a70fbfe8119cf2d1adfe936e1ef47398` | Authentication, linked salary expense reconciliation, dry run. |
| `tests/api/payroll-payment.test.ts` | `49da08c187b36b97e0c6bc46c857099f5cb90bcb` | Approval/payment separation, partial payments, overpayment, draft rejection, payment history, permission. |
| `tests/api/payroll-summary.test.ts` | `32bce804caa996e3378e900cfbc894094e09238a` | Summary balance logic, status exclusions, view permission. |

The source service and payroll-reconcile service require a separate complete service-method pass before this domain can be marked fully reconciled. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Apply employee scope to every payroll detail/nested route and bind child IDs to URL parent IDs.
2. Require payroll lineId to belong to the scoped URL payroll ID before editing; validate wallet IDs under wallet authorization.
3. Scope payroll delete, adjustment delete, bulk approve, period expenses, reconciliation, allocations, audit and payment history/mutation.
4. Validate project allocations against allowed project IDs/company context, not only free-text names.
5. Move adjustment delete + audit + recalculation coordination to a safe transaction/outbox or explicitly recoverable workflow.
6. Add adversarial cross-company employee/payroll/line/adjustment/payment IDs to every route family, including bulk mixed-scope payloads and export filters.
7. Preserve payroll arithmetic, no-double-deduction, partial payment chronology, approval/payment separation, audit snapshots and dry-run reconciliation.

## 6. Evidence boundary

- The listed routes and test files were fetched and inspected. The full HR service method and payroll reconciliation service inventory is not yet complete.
- No tests were executed.
- No runtime code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Service-level reconciliation — HR and payroll reconciliation

Additional exact service evidence:

| Path | Blob SHA |
|---|---|
| `src/services/hr.service.ts` | `da4cc7de684826a9a8b8227d315dae37ecf2534d` |
| `src/services/payroll-reconcile.service.ts` | `f55aec18014aa3d666e32fdf691efe58154cf963` |

### Service findings

- `updatePayrollLine` loads a payroll line by ID and includes its payroll, but receives no actor scope or expected payroll ID. It does guard editable status, preserve already-paid amounts, recompute salary/debt/loan figures and audit the edit; these business safeguards must be retained. The route's unused payroll ID means line-to-parent binding is missing.
- `deletePayroll` correctly distinguishes Admin from non-Admin behavior: non-admin can delete only draft payrolls and cannot delete linked-expense/payment records; Admin deletion of non-drafts writes compensating accounting reversals. The delete and audit/reversal work is transaction-wrapped, with wallet recomputation afterward. It still loads payroll by ID without employee scope.
- `approvePayroll` refreshes attendance/adjustments, recomputes debt/loan deductions and posts approval work in a transaction. It loads payroll and employee by ID without actor scope; preserve exactly-once/ledger logic while adding an authorization contract.
- `revertPayroll` transactionally restores advance/loan allocations, unposts adjustments, reverses active accounting approvals, preserves payment history, and audits the revert. It also loads payroll by ID without scope; wallet recomputation/repricing follow the transaction.
- `recordPayrollPayment` checks payroll status and amount, builds the chronological open-payroll queue, then writes wallet deduction, PayrollPayment, CashTransaction, Expense and accounting rows inside one transaction. This is a strong financial atomicity control. It has no caller employee scope parameter and can be invoked for any payroll ID by the route.
- `deletePayrollAdjustment` loads adjustment by ID, deletes it, writes employee/payroll audit records and triggers recalculation in separate operations. A failure after delete can leave missing audit/recalculation. It has no actor employee scope.
- `getProjectAllocations` and `setProjectAllocations` use payroll ID only. Set is transaction-wrapped for allocation rows and audit but has no caller scope and accepts free-text project labels without company/project registry validation.
- `getPeriodExpensesMinor` filters expenses by supplied employeeId and date range but has no caller scope; route must authorize the employee before service call.
- `reconcilePayrollPaymentsFromExpenses` queries all APPROVED/PARTIALLY_PAID payrolls (or supplied IDs) and their linked approved salary expenses. It is idempotent by taking max(stored paid counter, expense total), supports dry-run, and transactionally updates counters/line statuses plus audit. It has no actor scope and the route can invoke global reconciliation with no payrollIds. Preserve idempotency/dry-run/no-double-write semantics while restricting the candidate set and recording actor identity.

### Revised assessment

The earlier route-level gaps are confirmed by service code: the core HR methods accept IDs and user IDs for audit, but not an employee scope or authorized employee set. The financial lifecycle logic has valuable transaction and reversal safeguards; remediation must add access control without weakening those controls.

No tests were executed. The full service source was fetched and the listed methods were inspected; other HR service functions remain outside this pass.


## 8. Payroll route-tree and service-boundary current-source revalidation

All current payroll route families were enumerated and the following handlers fetched:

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

### Positive controls

- Payroll list, create, export, summary and adjustment list scope employee IDs; payroll create builds rows only for scoped active employees.
- Payroll payment history, adjustment listing and main summary retain useful read functionality; preserve payment chronology, partial payments and no-double-posting semantics.
- Approval remains distinct from payment; bulk approval does not create PayrollPayment.
- Existing tests cover adjustment lifecycle, project allocation arithmetic, audit history, bulk approval, export, filters, payment and reconciliation behavior.

### Confirmed residual findings

- `PATCH /payroll/[id]` ignores URL payroll ID for line mutation and passes body lineId to updatePayrollLine; no employee/payroll scope or line-to-URL-parent binding. DELETE calls deletePayroll(id) without scope.
- Allocation GET/POST call getProjectAllocations/setProjectAllocations by payroll ID without scope. Audit GET queries payrollAuditLog by payrollId without scope. Payments GET queries payrollPayment by payrollId before checking payroll exists and does not scope payroll; payment POST calls recordPayrollPayment by ID without scope.
- Adjustment POST accepts employeeId without employee scope; adjustment DELETE calls deletePayrollAdjustment by adjustment ID without employee/payroll scope.
- Bulk approve queries all DRAFT payroll IDs globally and calls approvePayroll without employee scope. A user with employees:payroll:manage can approve another company's payrolls.
- Period-expenses endpoint accepts arbitrary employeeId and calls getPeriodExpensesMinor without employee scope, exposing paid-expense totals/counts.
- Reconcile-payments endpoint can reconcile all eligible payrolls when payrollIds omitted; service is called without actor scope. It can mutate payroll payment state across all companies/projects.
- Existing positive scoped routes do not make these nested routes safe. Scope must be applied to payroll parent and associated employee on every read/write, and revalidated in the service transaction.
- Payroll export/summary and adjustment list remain positive scoped controls; do not label the whole payroll domain unscoped.

### Existing tests inspected (not run)

The current API test inventory includes:
- `payroll-adjustments.test.ts` — adjustment creation, recalculation and deletion behavior.
- `payroll-allocations.test.ts` — project allocation arithmetic and validation.
- `payroll-audit.test.ts` — audit history behavior.
- `payroll-bulk-approve.test.ts` — bulk approval state handling.
- `payroll-export.test.ts` and `payroll-filters.test.ts` — export and filtering.
- `payroll-payment.test.ts` — partial payments and payment history.
- `payroll-reconcile.test.ts` — dry-run and payment reconciliation.
- `payroll-summary.test.ts` — summary calculations.

These tests were inspected, not executed. The inspected tests do not establish cross-company/project isolation for the nested payroll handlers, lineId/URL mismatch, bulk approval, period-expenses or global reconciliation.
