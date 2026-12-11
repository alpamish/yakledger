# Phase A8 — contractor reports and dashboard scope review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/contractors/reports/advance-recovery/route.ts` | `e0d716e77bc12703eef33b72e9604e0c580ce680` |
| `src/app/api/contractors/reports/claims-payments/route.ts` | `96ea3128622d7c23a9d1d4430f040ab073b86074` |
| `src/app/api/contractors/reports/contract-summary/route.ts` | `64311effcad07b251b71c807c1653079410b1ba2` |
| `src/app/api/contractors/reports/deductions/route.ts` | `ccb6df85db714a2888731db96fdf5df7d7ff688b` |
| `src/app/api/contractors/reports/payable-aging/route.ts` | `e061e39ed8e0748cdd2724248ce60e70e533188c` |
| `src/app/api/contractors/reports/retention/route.ts` | `858672b1cfc059493260dc3fb5262ec11156a1f1` |
| `src/app/api/contractors/reports/statement/route.ts` | `b5c6fb85c41f6f81d42b85aa8a7677a8d2605fd1` |
| `src/app/api/contractors/financial-report/route.ts` | `2ac3614f2f329e91acf9827165b8934ddc00b2db` |
| `src/app/api/contractors/dashboard/route.ts` | `20cb5de93a1ed8521431094a698cc2c20c2bfb88` |
| `src/app/api/contractors/list/route.ts` | `cabc62f804b67656efd7321aa7cdd1957692cc3d` |
| `src/services/contractor-reports.service.ts` | `e41e4f9ca1de406b8203808b08d7471d72bb2848` |

## 2. Positive controls to preserve

- All six portfolio reports require reports:view and pass contractor access scope into report service functions.
- Report service queries filter claims, payments, advances, deductions, retention releases, contracts, variations and schedule items through contractor relationship scope.
- Contractor statement route requires contractorId and resolves it under contractor scope before requesting statement.
- Contractor financial report scopes machinery, timesheets, expenses and machinery rates separately; machinery IDs constrain related timesheet/rate queries.
- Contractor dashboard scopes contractor counts/recent contractors by contractor scope and applies expense/timesheet/fuel aggregate scopes to operational aggregates.
- Contractor list route scopes contractor rows.

## 3. Confirmed residual findings

### P0 — contractor dashboard top-contractor detail lookup is unscoped

- Dashboard derives topContractorIds from expense.groupBy under expense aggregate scope.
- It then calls contractor.findMany with only `id IN topContractorIds`, without contractor scope.
- It returns contractorName for those IDs in topContractorsByExpense.
- Where expense aggregate visibility is broader than contractor visibility, this reveals names of contractors outside the caller's contractor scope. Intersect topContractorIds with contractorScope or derive the report from scoped contractor IDs.

### P1 — dashboard financial totals may not match contractor visibility

- total contractor expenses, monthly payments and top contractors are based on expenseScope plus paidToContractorId != null, not an intersection with contractorScope.
- Timesheet hours and fuel cost are aggregate-scope totals, not explicitly limited to machinery/contractors visible in the contractor domain.
- This may be intentional for a global operations dashboard, but the endpoint is named contractor dashboard and returns contractor portfolio metrics. Document the intended scope; if it is contractor-portfolio data, intersect all measures with the visible contractor/machinery set.

### P1 — financial report joins machinery scope to contractor names without contractor scope

- Financial report fetches machinery under machineryScope and includes assignedContractor name; it does not independently scope the assigned contractor relation.
- Expenses are filtered by the assigned contractor IDs and expense list scope; the contractor IDs themselves are not intersected with contractorScope.
- If machinery and contractor scopes are not guaranteed to be identical, the report can include contractor names/payment data for a contractor outside the caller's contractor visibility. Explicitly intersect assigned contractor IDs with contractorScope or prove the policy invariant in tests.

### P1 — statement and contractor ledger service boundary

- Statement route resolves contractor under scope before calling report service by ID; contractor ledger route similarly resolves parent before calling ledger service. The service methods themselves accept bare contractorId and query by ID.
- Preserve route protection, but ensure these service methods remain internal or accept scope/authorized context to prevent future direct-call bypass.

### P2 — report filter validation

- Report date filters are accepted as raw strings and parsed by service helpers; invalid dates and reversed windows should be rejected consistently. The statement, aging and financial report endpoints should share a validated date-window contract.

## 4. Existing tests inspected (not run)

- The API test tree includes `contractors-financial-report.test.ts`, `contractor-reports.test.ts`, `contractor-ops-reports.test.ts` and `contractor-financials.test.ts`.
- Their test bodies were not opened in this pass; no test execution occurred.
- Missing explicit evidence: dashboard top-contractor scope intersection, dashboard totals across narrower contractor scope, machinery-to-contractor visibility mismatch, direct report-service scope and invalid/reversed date filters.

## 5. Required Phase B remediation and verification (not authorized)

1. Intersect dashboard top contractor IDs and financial aggregates with contractor visibility where the dashboard is intended to be contractor-scoped.
2. Establish a documented invariant or enforce explicit contractor scope in the machinery financial report's assigned-contractors and expenses.
3. Keep report/ledger service functions internal or pass authorized contractor scope.
4. Add cross-scope dashboard/report tests and date-window validation tests.

## 6. Evidence boundary

- Listed report route/service files were fetched and inspected. Test filenames were inventoried; test bodies were not inspected and tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
