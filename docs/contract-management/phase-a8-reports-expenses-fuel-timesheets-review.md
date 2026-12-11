# A8 — Operational Reports, Expenses, Fuel Usage and Timesheet Scope Review

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Review type:** Phase A targeted current-source evidence  
**Review date:** 2026-12-11  
**Status:** Source review only; remediation and runtime verification remain open  
**Authorization:** A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.

## 1. Evidence boundary

The handlers and selected report service were fetched from the current branch and inspected. Exact blob SHAs are recorded below. This is a targeted source pass, not an exhaustive audit of every operational report, expense mutation, fuel transaction or timesheet child route. Tests were not executed. No application code, tests, migrations, workflows or databases were changed.

## 2. Reports and aggregate reads

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/project-cost/route.ts` | `a04bf9f0a65439173145c05c4133356e7e273105` | Builds separate scopes for expenses, fuel transactions, timesheets, cash transactions, assets, employees, attendance, machinery and machinery rates. Most underlying reads/aggregates visibly use the corresponding scope. |
| `src/app/api/project-cost/summary/route.ts` | `a021a9f596d4016d96f4759b86a71204a74ce20a` | Builds scopes for expenses, fuel, machinery, machinery rates and timesheets. However, the employee salary section loads all employees with an unfiltered `db.employee.findMany({ select: ... })` and then calculates salary totals. This is a confirmed aggregate scope omission in that section; other scoped report components are not a substitute. |
| `src/app/api/contractor-ops-reports/downtime/route.ts` | `d6776db7ec2de26995c0c3281cfb4669c525f19b` | Builds machinery access scope and passes it to report service. |
| `src/app/api/contractor-ops-reports/project-cost/route.ts` | `b346fc86c83f50b8779d6b8ce4023ec6848e8eaf` | Builds contractor access scope and passes it to report service. |
| `src/app/api/contractor-ops-reports/utilization/route.ts` | `81546d1386e815c5798b0dda78b6aad3c276cab5` | Builds machinery access scope and passes it to report service. |
| `src/services/contractor-ops-report.service.ts` | `e6446be28962bc2236b1585650969d10087183bb` | Applies supplied machinery scope to machine, daily-log and downtime queries; project-cost report is designed around supplied contractor scope. Positive service-level scope propagation in these reviewed functions. |
| `src/app/api/expenses/dashboard/route.ts` | `3f596f40bfb666c3301b3e7615f40ca99a4e6cfe` | Uses aggregate and list scopes consistently across dashboard totals, categories, trend and recent rows. Positive aggregate-scope control. |

Required follow-up: fix and test the unscoped employee query in project-cost summary. Verify the remaining half of the report service and any report/export routes not fetched here. Test that every detail row and every total is calculated from the same authorized population.

## 3. Expenses

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/expenses/route.ts` | `4ceddfb96cf523e7d9e749b0c53c9078958d34dd` | GET applies expense list scope to rows and count. POST validates the shape and amount, and atomically creates the expense/audit and company-wallet deduction when approved. It does not visibly resolve supplied paidById, paidToId, paidToContractorId, paidByContractorId or walletId through caller scope before create. |
| `src/app/api/expenses/bulk/route.ts` | `f394ebc3dfcbb3d3d4c995bbf66534855188ee94` | Bulk create explicitly gathers employee, contractor and wallet references and checks their visibility before writing. This is a positive control to preserve and align the single-create path with. |
| `src/app/api/expenses/bulk-delete/route.ts` | `9b895e84ec37c6d1fb7f9f11814dd6f2e9f607b1` | Resolves selected expenses under expense access scope; prevents bulk deletion of payroll-generated salary expenses; reverses company-wallet deductions and deletes rows within a transaction; then reconciles employee wallets. This is a positive scope and financial-integrity pattern, with post-transaction reconciliation remaining best-effort. |

The single-create route's transaction protects the expense row, audit and company-wallet debit, but it does not by itself prove that each referenced employee, contractor and wallet is in the caller's scope or mutually consistent. The bulk route's reference validation is stronger, though tenant/project relationship validation and atomicity of employee-wallet reconciliation still need tests.

## 4. Fuel usage and timesheets

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/fuel-usage/route.ts` | `395de3a3b1b39f5953393d6ba02dc7060ad135d9` | GET applies fuel-usage list scope. POST checks create permission and validates input, then checks container fuel type and stock in a transaction. It does not visibly resolve contractorId, machineryId, linkedExpenseId or containerId under caller company/project scope or prove all references belong to the same company/project before creating fuel transaction, settlement and usage rows. |
| `src/app/api/timesheets/route.ts` | `74aa16ad34ad2896ef292e2ed0c3718bc110f85c` | GET applies timesheet list scope. POST validates fields, discovers contractor active contract or loads machinery by ID, resolves rate and creates timesheet; no visible caller-scoped parent resolution for contractor, machinery, contract or machineryRate before the write. |

The fuel-usage transaction is a positive atomicity control for stock issue, optional billable settlement and usage row creation. Preserve it while adding relationship validation inside the same transaction. Timesheet rate snapshotting and contract selection are important business controls; they must be combined with scoped contractor/machinery/contract validation, not bypassed.

## 5. Contractor claims create path

`src/app/api/contractor-claims/route.ts`, blob `ac5645ecb04639c9c3530c8b080256bfcdebb249`:
- GET scopes claims through contractor scope, a positive list control.
- POST validates contract/timesheet/manual-line inputs and delegates to `createManualClaim` or `createClaimFromTimesheets`.
- The route does not itself resolve the supplied contract/timesheet/schedule IDs under caller scope. The dedicated service is expected to validate relationships; the exact service predicates and adversarial tests must be inspected before concluding that the create path is safe or unsafe.

## 6. Required acceptance tests

1. Project-cost summary excludes out-of-scope employees from employee rows, salary subtotals and grand totals.
2. Every operational report's row set and aggregate totals derive from identical machinery/contractor scope.
3. Single expense create rejects out-of-scope or cross-company paidBy/paidTo employee, contractor and wallet references.
4. Single and bulk expense create have equivalent reference authorization and same-company relationship rules.
5. Bulk expense delete rejects inaccessible IDs and preserves the payroll-generated expense guard and wallet reversal behavior.
6. Fuel usage rejects out-of-scope contractor, machine, container and linked expense IDs; all relationships are same-company/project as required; stock and settlement rows roll back on failure.
7. Timesheet create rejects out-of-scope contractor, machine, contract and rate IDs; contract must belong to contractor and be active for the work date.
8. Claim creation rejects contract, timesheet and schedule IDs that do not belong to the same authorized contractor/company/project.
9. Read-only report permissions do not expose hidden records through totals, trend buckets, drill-downs or exports.

## 7. Disposition

Positive controls to preserve: scoped project-cost route components, scoped contractor operations reports and their service predicates, scoped expense dashboard aggregates, scoped expense listing, bulk expense reference checks, scoped bulk delete and its payroll-generated salary guard, atomic fuel stock/settlement/usage creation, and dedicated claim service boundaries.

Confirmed gaps: project-cost summary employee query is unscoped; single expense create lacks visible related-entity scope checks; fuel usage create and timesheet create lack visible caller-scoped parent/reference validation in the route. Claim creation requires exact service-level verification.

This is source evidence, not runtime exploit verification or passing test evidence. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.** No Phase B implementation, migration, test/workflow change, deployment, production import, merge or frontend cutover is authorized.
