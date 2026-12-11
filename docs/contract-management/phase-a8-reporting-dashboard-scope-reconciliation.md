# Phase A8 — reporting, dashboard and export scope reconciliation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Source files and blob SHAs

| Path | Blob SHA |
|---|---|
| `src/app/api/contractors/reports/advance-recovery/route.ts` | `e0d716e77bc12703eef33b72e9604e0c580ce680` |
| `src/app/api/contractors/reports/claims-payments/route.ts` | `96ea3128622d7c23a9d1d4430f040ab073b86074` |
| `src/app/api/contractors/reports/contract-summary/route.ts` | `64311effcad07b251b71c807c1653079410b1ba2` |
| `src/app/api/contractors/reports/deductions/route.ts` | `ccb6df85db714a2888731db96fdf5df7d7ff688b` |
| `src/app/api/contractors/reports/payable-aging/route.ts` | `e061e39ed8e0748cdd2724248ce60e70e533188c` |
| `src/app/api/contractors/reports/retention/route.ts` | `858672b1cfc059493260dc3fb5262ec11156a1f1` |
| `src/app/api/contractors/reports/statement/route.ts` | `b5c6fb85c41f6f81d42b85aa8a7677a8d2605fd1` |
| `src/services/contractor-reports.service.ts` | `e41e4f9ca1de406b8203808b08d7471d72bb2848` |
| `src/app/api/contractors/financial-report/route.ts` | `2ac3614f2f329e91acf9827165b8934ddc00b2db` |
| `src/app/api/contractors/dashboard/route.ts` | `20cb5de93a1ed8521431094a698cc2c20c2bfb88` |
| `src/app/api/machinery/summary/route.ts` | `c3237e21f323985967d0a4f0f931cb7cb56f0c9f` |
| `src/app/api/machinery/contractor-summary/route.ts` | `3776b44ce2471d49674ea85e5b1a2ac6ca54097e` |
| `src/app/api/expenses/dashboard/route.ts` | `3f596f40bfb666c3301b3e7615f40ca99a4e6cfe` |
| `src/app/api/project-cost/summary/route.ts` | `a021a9f596d4016d96f4759b86a71204a74ce20a` |

## 2. Positive scope controls

- The seven contractor portfolio report routes require `reports:view` and build contractor scope. The shared `contractor-reports.service.ts` receives this filter and applies it through contractor relations to claims, payments, advances, deductions, retention releases, contracts, variations and schedule items.
- The contractor statement route additionally resolves the requested contractor through caller scope before producing the report.
- Contractor financial report scopes machinery, timesheets, expenses and machinery rates; the report is assembled only from the scoped machinery set.
- Contractor dashboard applies contractor scope and aggregate scopes for expenses, timesheets and fuel usage.
- Machinery summary scopes machinery rows and separately scopes timesheet/fuel aggregates.
- Expenses dashboard uses aggregate scope for totals/trends and list scope for recent rows.
- Fuel financial summary and average-unit-price scope were separately confirmed in the preceding artifact.
- Existing contractor report tests include a restricted WATCHER scope-negative case and a reports:view scoped portfolio case. Contractor operations tests include restricted WATCHER scoping for machinery and contracts.

## 3. Residual findings

### Project-cost summary — employee salary section

`src/app/api/project-cost/summary/route.ts` scopes fuel, machinery, rates, timesheets and expenses, but its employee salary section calls `db.employee.findMany` without a visible employee scope. It then calculates active salary accrual for every returned employee and joins paid salary expense totals. This repeats the earlier A8 finding and remains a high-priority report data-isolation issue.

### Contractor dashboard — enrichment lookup

The top-contractor IDs are derived from scoped expense aggregation, but the subsequent contractor detail lookup uses `where: { id: { in: topContractorIds } }` without contractor scope. The IDs are constrained by the scoped expense rows, which reduces direct exposure, but the enrichment should still apply contractor scope or rely on a verified same-tenant FK invariant.

### Machinery contractor summary — contractor lookups

The search pre-query for matching contractor names is unscoped. The grouped machinery query itself is correctly constrained by machinery scope, and timesheet/fuel aggregates use aggregate scopes. The later contractor-name enrichment query for IDs obtained from scoped machinery groups is also unscoped. Apply contractor scope to both enrichment queries and test foreign-company contractor-name resolution.

### Machinery-supply consumption report

Previously recorded: the consumption report delegates to an aggregate service without caller scope. It remains a report-level gap and is not repaired by machinery dashboard controls.

## 4. Test inventory inspected (not executed)

| Test path | Blob SHA | Relevant observed coverage |
|---|---|---|
| `tests/api/contractor-reports.test.ts` | `b40eb6f6ebee1350914c79ed76f0432e25f35f15` | Statement, payable aging, retention, advances, deductions, claims/payments, contract summary, restricted watcher scoping, reports:view scoped portfolio and financial reconciliation. |
| `tests/api/contractor-ops-reports.test.ts` | `c016bb6cf71589046b3a01f1f6332e14b9eb7df4` | Downtime, utilization, fuel variance, project cost, date windows, restricted watcher scoping. |
| `tests/api/contractors-financial-report.test.ts` | `817fea3be3139c58bc1e23a73026d0359e25a2f9` | Rate derivation, default tier, contractor receivable threshold. |
| `tests/api/machinery-financial-report.test.ts` | `b59f3d9c964351ab6014263f17e495a3ccf2804b` | Authentication, unknown machine, monthly revenue, fuel cost, date filters and machine scope. |
| `tests/api/project-cost.test.ts` | `fcb562ab2a705950e10dea82d5cc32c0b423b4d2` | Project-cost arithmetic, approved timesheet rules and cross-report reconciliation; no explicit salary cross-tenant test is visible in the inspected test names. |

## 5. Required Phase B remediation and verification (not authorized)

1. Add employee scope to project-cost summary salary query and test salary totals/details with a foreign-company employee.
2. Scope contractor dashboard and machinery contractor-summary enrichment lookups.
3. Scope machinery-supply consumption report service.
4. Preserve contractor report relational scopes and the restricted WATCHER tests.
5. Add adversarial report tests for cross-company/project data, including zero-row/404 behavior as appropriate, and verify that aggregate totals cannot reveal foreign records.
6. Reconcile dashboard/summary report access permissions separately from row scope; a broad report permission must not silently become global data access.

## 6. Evidence boundary

- The source and test files listed were fetched and inspected; no tests were executed.
- This is targeted reporting coverage, not an exhaustive export/CSV/PDF route inventory.
- No runtime code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 8. Contractor operations report source revalidation

Additional source evidence:

| Path | Blob SHA |
|---|---|
| `src/app/api/contractor-ops-reports/downtime/route.ts` | `d6776db7ec2de26995c0c3281cfb4669c525f19b` |
| `src/app/api/contractor-ops-reports/project-cost/route.ts` | `b346fc86c83f50b8779d6b8ce4023ec6848e8eaf` |
| `src/app/api/contractor-ops-reports/utilization/route.ts` | `81546d1386e815c5798b0dda78b6aad3c276cab5` |
| `src/services/contractor-ops-report.service.ts` | `e6446be28962bc2236b1585650969d10087183bb` |

All three routes require reports:view and pass a typed machinery scope to downtime/utilization services or contractor scope to project-cost service. The service applies the supplied scope to the machinery parent query and through the machinery relation on daily logs/downtime; contractor project-cost queries constrain contracts by contractor scope. This is positive source evidence and resolves the route/service scope question for these three reports. Existing contractor-ops report tests cover restricted watcher scope. Tests were not executed.


## 9. Project-cost summary current-source revalidation

Current files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/project-cost/summary/route.ts` | `a021a9f596d4016d96f4759b86a71204a74ce20a` |
| `tests/api/project-cost.test.ts` | `fcb562ab2a705950e10dea82d5cc32c0b423b4d2` |

The summary route applies scopes to expenses, fuel transactions, machinery, machinery rates and timesheets in several sections. Two specific residuals are confirmed:

1. Employee salary section loads `db.employee.findMany()` with no employee scope, selecting IDs, names, salary, status and hire date for every employee. It then derives active accrued salary and inactive paid salary details. This is a direct cross-company/project employee salary disclosure/aggregation risk even though the expense side of paid salary uses expense scope.
2. Machinery cost section builds a scoped machinery list and rate map, but queries approved timesheets with only timesheet scope and `machineryId: { not: null }`; it does not restrict machineryId to the scoped machinery IDs. Timesheets visible under a broader timesheet scope but whose machinery is outside the caller's machinery scope can still contribute contractor-level cost totals and names. Filter the timesheet query by scoped machinery IDs as well as timesheet scope.

Positive controls: expense aggregates and breakdowns use expense scope; fuel purchase/type aggregates use fuel transaction scope; machinery list and rate queries are scoped; paid salary expense groupBy uses expense scope. Existing tests cover arithmetic/rate reconciliation and authentication but no cross-company/project employee salary or machinery/timesheet mismatch. Tests were inspected, not executed.
