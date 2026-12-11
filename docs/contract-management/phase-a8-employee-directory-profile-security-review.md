# Phase A8 — employee directory, profile and HR action security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/employees/route.ts` | `cc736b467b2e84f4f4a135215e82e855f251efe6` |
| `src/app/api/employees/[id]/route.ts` | `82f8c64aa5626d6519a3953115251fb29f6c7012` |
| `src/app/api/employees/[id]/assignments/route.ts` | `4f8b0da8125f371bc622e3ae4fd05037016c52d2` |
| `src/app/api/employees/[id]/audit/route.ts` | `d7d9c7acd37f8b6bb485638ecb7b6f946735089a` |
| `src/app/api/employees/[id]/financial-summary/route.ts` | `1ed757ccf78ed6cdd3e4c94a6eb8d4e207be2b8b` |
| `src/app/api/employees/[id]/payroll/route.ts` | `c54e70f352b010b477089c2646020bc063b08adb` |
| `src/app/api/employees/[id]/reimbursements/route.ts` | `3c24e90b35a02c4604c84339075e4fe22ccf7927` |
| `src/app/api/employees/[id]/salary-history/route.ts` | `a091f0646bcd303569e9f015daef5755c2a6915e` |
| `src/app/api/employees/[id]/statement/route.ts` | `99aafae92e814fbbbecbf587b2b7486a9d15387a` |
| `src/app/api/employees/alerts/route.ts` | `527f31bd7b0a5ce99eaea7b2ed4465f796f72565` |
| `src/app/api/employees/bulk-action/route.ts` | `eee36f131245f4a82841c2b7558dda2f1be5c7a0` |
| `src/app/api/employees/dashboard/route.ts` | `b3fdb6b85892811e6b420d993ed855228cbd48dd` |
| `src/app/api/employees/financial-summary/route.ts` | `ed426c8ad9fc9a49972d06a614033b0fbb8aa94d` |
| `src/app/api/employees/list/route.ts` | `d471bed94468e0bd66ab6316a3167e3101e48373` |
| `src/app/api/employees/upload/route.ts` | `ebd49e638bcd25f6ecf75bb4fae4a18743d3acb5` |
| `src/services/reimbursement.service.ts` | `39c25420a9581c61a4d13fb3c0493c981f3edd6d` |
| `src/services/hr.service.ts` | `da4cc7de684826a9a8b8227d315dae37ecf2534d` |
| `tests/api/employee-bulk-deactivation.test.ts` | `c0b935f30ef03881325bd8e220bc5d1a35536426` |
| `tests/api/employee-salary-visibility.test.ts` | `9fae765573fef323c5e17740a7f2b40e1e96b7f8` |
| `tests/api/employee-statement.test.ts` | `050ea8b5e44eee01d30b3e880150e856b3e8f175` |
| `tests/api/employee-uploads.test.ts` | `3c722f1ff845b8729ecdbad4aef4e883f9f6c6fc` |

## 2. Positive controls to preserve

- Employee main list and profile GET scope employee rows; salary fields are sanitized according to employees:salary:view.
- Employee profile GET scopes related expense lists and attendance aggregates; financial-summary routes scope employee rows and related expense/cash/attendance aggregates.
- Employee audit, salary-history GET, statement and assignments GET resolve employee under employee scope.
- Alerts scope employee-linked contracts/documents/salary changes/advances through employee relation.
- Salary history create uses a transaction for salary history, base salary update and employee audit event.
- Reimbursement service verifies all selected expenses belong to the requested employee, are approved and not already reimbursed; cash, company wallet deduction, expense flags, accounting and audit are transactional.
- Existing tests cover salary-field hiding on profile/detail, bulk deactivation date behavior, statement calculations and upload type/size handling.

## 3. Confirmed residual findings

### P0 — employee picker/list endpoint bypasses employee scope and exposes sensitive PII

- `GET /api/employees/list` permits either employees:view or content:employees but never calls buildAccessScope.
- Both lite and full queries are global. The full response includes DOB, national ID, address, phone, email, emergency contacts, employment/termination fields, supervisor, salary-related fields (salary sanitized only if no salary:view), and other HR data.
- content:employees is not a safe substitute for employee visibility. Even lite mode returns every employee name, job title, department and work schedule across companies/projects.
- Apply employee scope for both modes and split a minimal picker permission from private HR roster access; full PII requires explicit employee scope and field permissions.

### P0 — employee bulk-action mutates arbitrary IDs without scope

- bulk-action requires employees:edit but calls employee.deleteMany/updateMany using only caller-supplied IDs.
- Delete/activate/deactivate can target employees outside the caller's employee/project scope.
- Mutations and audit are separate operations, not one transaction. Bulk delete also bypasses the single-delete financial-link guard.
- Scope IDs first, preserve single-delete financial-link policy, then perform mutation and audit in one transaction.

### P0 — employee salary changes bypass salary-manage permission

- Employee POST accepts salary and creates the employee with supplied salary under employees:create; no employees:salary:manage check is visible.
- Employee PUT schema accepts salary, but route requires only employees:edit and never checks employees:salary:manage before updating it.
- This bypasses the separate salary visibility/management permission model. Gate salary creation/update independently and prevent response/log disclosure to users lacking salary permission.

### P0 — employee payroll subroute is not bound to URL employee ID or employee scope

- GET /employees/[id]/payroll queries payroll by employeeId directly, without resolving employee under scope.
- POST accepts payrollId from request body and calls approvePayroll/revertPayroll by that ID, without verifying payroll.employeeId equals URL id or is within caller employee scope.
- A payroll manager can read, approve or revert another employee's payroll through an arbitrary ID.

### P0 — reimbursement POST accepts foreign employee ID and lacks wallet authorization

- Reimbursement GET resolves employee under scope, but POST uses employee.findUnique by URL ID only.
- Service validates selected expenses belong to the supplied employee, but does not validate caller's employee scope or company-wallet hasUserAccess/active state.
- A user with expenses:approve can reimburse a foreign employee's expenses and attempt deduction from a wallet outside their access list.

### P1 — salary-history POST does not scope-check employee

- GET salary history resolves employee under scope; POST calls createSalaryChange directly with URL employee ID.
- Service verifies employee exists by ID only. Permission employees:salary:manage does not establish that the caller can manage this employee in their project/company scope.

### P1 — employee project assignment POST does not scope-check parent or project relationship

- GET assignments scopes employee; POST creates EmployeeProjectAssignment using URL employeeId without scoped parent lookup.
- project is stored as a free-form string and is not validated against company/project access or a relational Project row.
- No audit event is visible for assignment create.

### P1 — employee dashboard exposes salary aggregates under employees:view

- Dashboard requires employees:view and scopes employee rows, but returns totalPayroll and averageSalary without checking employees:salary:view.
- A user who can view employee directory but not salary data can still infer total and average payroll.

### P1 — employee profile update and audit are separate writes

- Employee PUT scopes employee before update, but updates the row and writes audit in separate operations.
- Salary/employee data can commit without audit if audit write fails. Date parsing also converts strings without strict validity checks.
- Preserve the scoped precheck but make update + audit atomic and validate dates.

### P1 — employee upload repeats public-ID-file issue

- Employee upload accepts employeeId and writes ID images under public/uploads/employees/{employeeId}/id without scoped employee lookup; requires employees:create even when attaching to an existing employee.
- Files are publicly addressable by returned URL. This repeats the earlier upload/nested-resource finding; sensitive ID images need private authenticated storage and parent authorization.

### P1 — profile financial summary and reimbursement service boundaries rely on route checks

- Employee financial summary route scopes employees and its aggregate queries; the single employee financial-summary route scopes parent.
- However getEmployeeFinancialSummary and reimbursement list/service functions accept employeeId without actor scope. Keep internal or require authorized employee context to prevent direct service bypass.
- Employee detail _count of expensesPaidBy/expensesPaidTo is not filtered by expense scope even though displayed expense lists are; verify that count does not reveal out-of-scope activity.

## 4. Existing tests inspected (not run)

- employee-bulk-deactivation tests cover quitingDate and reactivation behavior, not foreign employee IDs or bulk financial-link guard.
- employee-salary-visibility tests cover salary field hiding on list/detail; they do not cover /employees/list or dashboard totalPayroll/averageSalary.
- employee-statement tests cover calculations and permission gates.
- employee-uploads tests cover image compression, type/size and role denial; they do not cover foreign employeeId, public access or private retrieval.
- Tests were inspected by name, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope both lite and full employee list endpoints; enforce field-level PII/salary permissions.
2. Scope all bulk employee IDs and preserve financial-link deletion guards; transact mutation and audit.
3. Enforce employees:salary:manage on salary fields in create/update and return sanitized response.
4. Scope employee payroll GET and bind approve/revert payrollId to URL employee and caller scope.
5. Scope reimbursement POST and enforce company-wallet access/active state in service transaction.
6. Scope salary-history POST and assignment POST; replace free-form project with relational company-scoped project reference.
7. Gate dashboard salary aggregates with employees:salary:view.
8. Make profile update + audit atomic and validate dates.
9. Move employee ID images to private authenticated storage and authorize parent before upload.
10. Add adversarial tests for foreign employee IDs, salary permission bypass, content:employees picker isolation, wallet access and audit failure.

## 6. Evidence boundary

- Listed route/service/test files were fetched and inspected; test names were reviewed, tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
