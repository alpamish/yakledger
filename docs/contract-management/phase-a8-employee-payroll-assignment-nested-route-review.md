# Phase A8 — employee payroll, assignment and financial-summary nested-route review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/employees/[id]/assignments/route.ts` | `4f8b0da8125f371bc622e3ae4fd05037016c52d2` |
| `src/app/api/employees/[id]/audit/route.ts` | `d7d9c7acd37f8b6bb485638ecb7b6f946735089a` |
| `src/app/api/employees/[id]/financial-summary/route.ts` | `1ed757ccf78ed6cdd3e4c94a6eb8d4e207be2b8b` |
| `src/app/api/employees/[id]/payroll/route.ts` | `c54e70f352b010b477089c2646020bc063b08adb` |
| `src/app/api/employees/[id]/statement/route.ts` | `99aafae92e814fbbbecbf587b2b7486a9d15387a` |
| `src/services/hr.service.ts` | `da4cc7de684826a9a8b8227d315dae37ecf2534d` |
| `tests/api/employee-statement.test.ts` | `050ea8b5e44eee01d30b3e880150e856b3e8f175` |

## 2. Positive controls to preserve

- Employee audit, financial-summary and statement routes resolve the employee under employee scope before returning details.
- Employee statement test covers debit/credit totals, date-range opening balance, pending corrections as memo rows and permission denial.
- Employee assignment GET resolves the parent employee under scope before listing assignments.
- Financial-summary and statement service methods compute employee-specific rows by employeeId and preserve payroll/advance/loan/transfer accounting semantics.

## 3. Residual findings

### Employee assignment create has no scoped parent lookup

- `POST /api/employees/[id]/assignments` requires employees:edit but does not resolve URL employee ID under employee scope before creating EmployeeProjectAssignment.
- The route accepts free-text project and position. If project assignments must reference registered company/project entities, this endpoint currently does not enforce that relationship.
- Assignment GET is parent-scoped; preserve it.

### Employee payroll list is unscoped

- `GET /api/employees/[id]/payroll` requires employees:payroll:view but queries payroll rows by employeeId only. It does not resolve the URL employee under employee scope.
- The route returns payroll lines and wallet details; a caller can query a foreign employee's payroll by changing the URL ID.

### Employee payroll action is not bound to URL employee or scope

- `POST /api/employees/[id]/payroll` requires employees:payroll:manage but accepts body payrollId and calls approvePayroll/revertPayroll directly.
- It does not verify the payroll belongs to the URL employee ID, nor that the employee/payroll is within caller scope.
- HR service approvePayroll/revertPayroll load and mutate payroll by ID only and accept no actor scope. A caller with payroll:manage can target a different employee's payroll through this endpoint.
- Keep payroll approval/payment separation, transactionality, reversals, advance/loan allocation restoration and accounting invariants while adding target payroll + employee scope inside service transaction.

### Financial summary and statement service boundary

- Financial-summary and statement routes scope-check employee before calling HR service. The service methods then reload employee and related transactions/payroll rows by employeeId without actor scope. This is a positive route-level gate, but not a service-level authorization contract; preserve route precheck and revalidate employee scope within service/query transaction.
- Employee audit GET is correctly scoped to the parent employee and child events are filtered by employeeId.

## 4. Existing tests inspected (not run)

`tests/api/employee-statement.test.ts` covers statement arithmetic, date filters, pending corrections and permission enforcement. It does not cover foreign employee IDs or direct service calls. No dedicated employee payroll nested-route or employee project-assignment API test was identified in the inspected API test listing. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check employee parent before assignment create; define registered project reference policy and validate project ownership.
2. Scope-check employee for payroll list; scope payrollId and verify payroll.employeeId equals URL employee ID for approve/revert.
3. Add actor/scope to approvePayroll/revertPayroll and revalidate payroll+employee in the same transaction.
4. Add employee scope context to financial-summary/statement service methods or make their caller authorization contract explicit and transactionally revalidated.
5. Add cross-company/project employee ID, URL/body payroll mismatch, direct-service, assignment create and audit/statement isolation tests.

## 6. Evidence boundary

- Listed route/service/test files were fetched and inspected; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
