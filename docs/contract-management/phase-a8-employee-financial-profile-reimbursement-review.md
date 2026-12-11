# Phase A8 — employee financial profile, salary history and reimbursements review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/employees/[id]/financial-summary/route.ts` | `1ed757ccf78ed6cdd3e4c94a6eb8d4e207be2b8b` |
| `src/app/api/employees/[id]/reimbursements/route.ts` | `3c24e90b35a02c4604c84339075e4fe22ccf7927` |
| `src/app/api/employees/[id]/statement/route.ts` | `99aafae92e814fbbbecbf587b2b7486a9d15387a` |
| `src/app/api/employees/[id]/salary-history/route.ts` | `a091f0646bcd303569e9f015daef5755c2a6915e` |
| `src/app/api/employees/[id]/audit/route.ts` | `d7d9c7acd37f8b6bb485638ecb7b6f946735089a` |
| `src/app/api/expenses/[id]/route.ts` | `540e0bb2470e88f40a6da8cb9fa963f5941a28e2` |
| `src/services/reimbursement.service.ts` | `39c25420a9581c61a4d13fb3c0493c981f3edd6d` |
| `src/services/hr.service.ts` | `da4cc7de684826a9a8b8227d315dae37ecf2534d` |

## 2. Positive controls to preserve

- Employee financial-summary, statement, salary-history GET and employee audit routes resolve the employee under caller employee scope before calling service/read operations.
- Reimbursement GET resolves employee under scope before listing paid-by expenses.
- Expense detail/edit/delete routes apply expense scope before accessing the requested expense.
- Reimbursement service verifies every selected expense belongs to the specified employee, is approved, has a positive amount and has not already been reimbursed.
- Reimbursement writes one cash transaction and, for each expense, wallet deduction, reimbursement marker, accounting entry and audit event inside one transaction. Preserve this atomic batch and per-expense accounting trace.
- Existing reimbursement tests include a caller-scope negative test for GET; preserve it.

## 3. Residual findings

### Salary history POST

- Salary-history GET scopes the employee, but POST does not call the scoped employee lookup before `createSalaryChange`.
- The service loads employee by ID, creates salary history, updates current base salary when effective, and writes employee audit event in one transaction. It has no actor scope parameter. The route only checks `employees:salary:manage`.
- Require employee scope and bind the target employee before service invocation, then revalidate the employee inside the transaction. Preserve the atomic salary history/current salary/audit update.

### Reimbursement POST

- Reimbursement GET scopes employee; POST only uses unscoped `employee.findUnique({id})`. It does not apply employee scope before calling `recordReimbursement`.
- The service correctly verifies expense ownership by `paidById === employeeId`, approved state and not-yet-reimbursed status, but it cannot establish that the caller may reimburse this employee.
- The route requires `expenses:approve`, but a COMPANY_WALLET reimbursement accepts walletId and service calls `deductForExpense` without a visible `wallets:manage` permission or `hasUserAccess` check. A user authorized to approve expenses should not automatically gain access to every company wallet.
- Expense ownership checks and transactionality are strong controls; add employee scope and wallet authorization without weakening them.

### Statement and financial-summary service boundary

- The statement and financial-summary routes correctly scope the employee before calling HR service methods. The service methods then query all associated records by employeeId. This is acceptable as a route-protected call path, but service functions have no scope contract and should not be exposed to other callers without a prior scoped employee resolution.
- Employee statement includes employee transfers in/out, cash transactions, payroll lines and adjustments; tenant-safe relationship invariants should ensure the referenced transfer counterpart employee and linked rows are from the same company/project.

### Employee audit

- Employee audit route scopes the employee before querying audit events. Preserve this parent-first access pattern.
- Review whether audit rows can include foreign related entities via JSON payloads; no such cross-entity payload audit was performed in this pass.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/reimbursements.test.ts` | `c92bd6aa5296c394bc93b2205cb0d96d41421a69` | List/totals, successful payment, status filter, pre-approval rejection, foreign expense ownership rejection, company-wallet requirement, permission denial and caller-scope negative GET. |
| `tests/api/employee-salary-visibility.test.ts` | `9fae765573fef323c5e17740a7f2b40e1e96b7f8` | Salary visibility by role and own employee detail; no salary-history POST foreign employee test. |
| `tests/api/employee-statement.test.ts` | `050ea8b5e44eee01d30b3e880150e856b3e8f175` | Debit/credit totals, date filters, opening balance, pending corrections as memo rows and permission. |
| `tests/api/employee-expenses-tab.test.ts` | `e47ec96d0ac6e2333f25ac8e3ca466b71ee1ae2d` | Employee expense filtering/pagination. |

The reimbursement GET scope-negative test is a positive control. The inspected tests do not establish POST rejection for foreign employee IDs or foreign wallet IDs, nor salary-history POST employee scope. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check employee before salary-history create and reimbursement POST; revalidate in services/transactions.
2. Require wallet authorization for COMPANY_WALLET reimbursements; validate wallet active and same-company policy.
3. Add foreign employee and foreign wallet ID tests for reimbursement POST and salary-history POST.
4. Preserve reimbursement atomicity, per-expense accounting entries, expense ownership, approved/unpaid checks and caller-scope GET regression.
5. Validate same-company transfer counterpart relationships for employee statement data.

## 6. Evidence boundary

- Listed source and test files were fetched and inspected; tests were not executed.
- This is a targeted employee financial-profile review; employee profile subresources and all service callers remain subject to full repository-wide inventory.
- No application code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
