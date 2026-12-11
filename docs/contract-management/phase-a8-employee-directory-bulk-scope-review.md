# Phase A8 — employee directory, bulk action and upload scope revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/employees/route.ts` | `cc736b467b2e84f4f4a135215e82e855f251efe6` |
| `src/app/api/employees/alerts/route.ts` | `527f31bd7b0a5ce99eaea7b2ed4465f796f72565` |
| `src/app/api/employees/bulk-action/route.ts` | `eee36f131245f4a82841c2b7558dda2f1be5c7a0` |
| `src/app/api/employees/dashboard/route.ts` | `b3fdb6b85892811e6b420d993ed855228cbd48dd` |
| `src/app/api/employees/financial-summary/route.ts` | `ed426c8ad9fc9a49972d06a614033b0fbb8aa94d` |
| `src/app/api/employees/list/route.ts` | `d471bed94468e0bd66ab6316a3167e3101e48373` |
| `src/app/api/employees/upload/route.ts` | `ebd49e638bcd25f6ecf75bb4fae4a18743d3acb5` |
| `src/app/api/employees/[id]/route.ts` | `82f8c64aa5626d6519a3953115251fb29f6c7012` |

## 2. Positive controls to preserve

- Main employee GET uses employee scope and strips salary-derived fields unless employees:salary:view is granted.
- Employee dashboard, alerts and financial-summary routes use employee scope and the relevant expense/cash/attendance aggregate scopes.
- Employee detail GET/PATCH/DELETE resolves the employee under caller scope.
- Employee create is transaction-wrapped with audit.
- Salary visibility tests confirm salary is hidden for roles without employees:salary:view and manager own-employee detail behavior.

## 3. Residual findings

### Employee list endpoint bypasses scope

- `GET /api/employees/list` requires either employees:view or content:employees but does not call buildAccessScope.
- Both lite and full employee picker queries return all employees globally. Lite includes employee IDs, full names, job titles, departments, status and working hours; full mode includes personal identifiers/contact/address and salary fields (salary sanitization is applied, but other PII remains).
- This route is used for dropdowns/selectors, so it can bypass the scoped main employee list and expose cross-project/company employee data to a user who only has content:employees.
- Apply employee scope in both branches; ensure related supervisor lookup also remains within authorized scope.

### Employee bulk action bypasses scope and audit atomicity

- `POST /api/employees/bulk-action` requires employees:edit but directly deleteMany/updateManys by supplied IDs without employee scope.
- Delete, activate and deactivate can therefore affect employees outside the caller's permitted scope.
- Each action writes one generic audit event after the mutation, not one record per employee, and mutation plus audit are not transactional. A failure can leave bulk changes without an audit record.
- Deletion has no visible preflight for payroll/loan/advance/contract/attendance/asset relationships; FK errors may block some rows, but that is not a deliberate business-safe deletion policy.
- Scope IDs first, define allowed lifecycle/deletion behavior, and atomically record target IDs/results with audit.

### Employee upload

- Employee ID upload requires employees:create even when an existing employeeId is supplied; it does not resolve that employee under scope before writing to a public path based on employeeId.
- The upload is re-encoded by Sharp and checks declared MIME/size, but ID images are stored under public/uploads and can be fetched without parent employee authorization (covered by upload catch-all review).
- For existing employees, require employees:edit plus scoped employee lookup; keep temporary upload path separate for new employee creation; move identity documents to private authenticated storage.

### Employee alerts and dashboard

- These routes apply employee scope to primary employee/child relations and are positive controls. The overdue advance query filters through scoped employee relation; retain that.
- Employee financial summary scopes the requested IDs. It is distinct from employee picker list and should remain scoped.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/employee-bulk-deactivation.test.ts` | `c0b935f30ef03881325bd8e220bc5d1a35536426` | Date persistence, repeat deactivation, activation clearing and payroll gross behavior. No out-of-scope bulk ID test. |
| `tests/api/employee-uploads.test.ts` | `3c722f1ff845b8729ecdbad4aef4e883f9f6c6fc` | Image/PDF upload, resize, type/size checks and role denial. No foreign employeeId test. |
| `tests/api/employee-salary-visibility.test.ts` | `9fae765573fef323c5e17740a7f2b40e1e96b7f8` | Salary visibility by role and own employee detail. |

No dedicated employee list scope test was identified in the inspected `tests/api` listing. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Apply employee scope to both employee list branches and all related selectors.
2. Apply employee scope to bulk-action IDs; make action plus per-record audit transactional and preserve business-safe deletion rules.
3. Require edit permission and scoped employee lookup for uploads targeting existing employees; move identity documents to private storage.
4. Add cross-company/project list, bulk action and upload tests; preserve salary visibility and payroll lifecycle tests.

## 6. Evidence boundary

- Listed source/test files were fetched and inspected; tests were not executed.
- This supplements the prior employee nested-resource and upload reviews. No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
