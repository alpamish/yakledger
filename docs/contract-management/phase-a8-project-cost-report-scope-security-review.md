# Phase A8 — project-cost report scope and payroll privacy review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/project-cost/route.ts` | `a04bf9f0a65439173145c05c4133356e7e273105` |
| `src/app/api/project-cost/summary/route.ts` | `a021a9f596d4016d96f4759b86a71204a74ce20a` |
| `tests/api/project-cost.test.ts` | `fcb562ab2a705950e10dea82d5cc32c0b423b4d2` |

## 2. Positive controls to preserve

- Both endpoints require projectCost:view.
- Main project-cost route separately scopes expenses, fuel transactions, timesheets, cash transactions, assets, employees, attendance, machinery and machinery rates.
- Main route filters approved expenses/cash/timesheets and derives machinery list from machinery scope before pricing work.
- Summary scopes expenses, fuel, machinery, machinery rates and timesheets; approved timesheets are used for machinery cost.
- Existing tests cover rate-tier cost calculation, no double-counting, paid/unpaid arithmetic and pending-timesheet exclusion.

## 3. Confirmed residual findings

### P0 — project-cost summary loads every employee without employee scope

- `GET /api/project-cost/summary` loads `db.employee.findMany({ select: { id, fullName, salary, status, hireDate } })` with no employee scope.
- It then returns employee salary details derived from those rows, including names, status and accrued salary totals.
- A user with projectCost:view but narrower employee visibility can receive names and salary information for all employees, including inactive employees, regardless of employee scope.
- Build employeeScope and filter allEmployees under it; also ensure paid salary expense grouping is restricted to the same visible employee IDs.

### P1 — project-cost summary includes contractor relation without contractor scope

- Machinery timesheets are filtered under timesheetScope and include `contractor.contractorName` without a separate contractor visibility check.
- If timesheet visibility is broader than contractor visibility or a cross-tenant relationship exists, contractor names can leak in machineryDetails.
- Intersect contractor IDs with contractor scope or enforce a schema-level same-company relationship.

### P1 — project-cost main route includes related employee/contractor names from expense relations

- Main route scopes expense rows but selects paidToEmployee.fullName and paidToContractor.contractorName for per-entity detail rows. Expense scope may not be equivalent to employee/contractor visibility.
- Verify relational access policy; if expense scope can be broader, intersect the related employee/contractor details with their own scopes or redact names.

### P1 — main project-cost cash/transfer scopes are separate from employee/contractor scope

- Advances and returns are filtered by cashTransaction scope and joined to employee name; wallet transfers use transfer scope. Confirm those aggregate scopes are consistent with employee/company wallet visibility and do not disclose foreign employee identities or balances.
- The project-cost summary currently does not include advances/transfers, so keep the endpoint behavior explicit and consistent.

### P2 — project-cost date filters are permissive

- Main route parses dateFrom/dateTo using new Date without checking invalid dates or from > to. The summary endpoint has no date filter and computes active salary accrual from hire date to now.
- Reject invalid date windows and label cumulative salary accrual semantics clearly.

## 4. Existing tests inspected (not run)

- `tests/api/project-cost.test.ts` covers authentication, canonical machinery rates, arithmetic tie-out, no double-counting and approved/pending timesheet behavior.
- No test names cover employee-scope isolation of salary details, inactive/foreign employee redaction, or contractor relation visibility under broader timesheet scope.
- Tests were inspected by name, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Apply employee access scope to allEmployees and restrict salary aggregation/details to the same visible employee IDs.
2. Apply contractor scope to contractor names included through timesheet/expense relations.
3. Confirm cash/transfer scopes align with employee/company wallet visibility before returning per-employee details.
4. Validate date windows and label summary salary accrual as cumulative-to-date or date-windowed, according to product policy.
5. Add adversarial project-cost tests for cross-scope employees/contractors and aggregate scope mismatch.

## 6. Evidence boundary

- Listed route/test files were fetched and inspected; test names were reviewed, tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
