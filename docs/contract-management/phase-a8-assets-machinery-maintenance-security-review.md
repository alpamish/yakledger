# A8 — Asset, Machinery and Maintenance Security Review

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Review type:** Phase A targeted current-source evidence  
**Review date:** 2026-12-11  
**Status:** Source review only; remediation and runtime verification remain open  
**Authorization:** A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.

## 1. Evidence boundary

Selected asset, machinery, maintenance and report handlers were fetched and inspected. This is a targeted source pass; nested assignment/rate/downtime update paths and every service/test are not yet exhaustively covered. Tests were not executed. No application code, tests, migrations, workflows or databases were changed.

## 2. Assets and asset logs

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/assets/route.ts` | `01d738bb21b1e23b936ed29f3b9aff5911bd6acb` | GET scopes asset rows. POST creates asset in a transaction and audits it; however, supplied `assignedToId` is persisted without a visible scoped employee lookup. Optional purchase expense is created in the same transaction. |
| `src/app/api/assets/[id]/route.ts` | `b60fe560223dcccfc216e822e3602989ce0ae9d1` | GET/PUT/DELETE resolve asset under asset scope before access. PUT accepts and persists `assignedToId` without visibly verifying employee scope or company/project consistency. Audit is written after the asset update rather than in the same transaction. |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` | GET uses asset-log list scope. POST accepts assetId and operatorId and creates a log directly; no scoped asset or operator lookup is visible before the write. Audit creation is a separate operation after the log insert. |
| `src/app/api/assets/[id]/route.ts` | same as above | Detail GET includes maintenance, logs and fuel transactions through the scoped asset relation, a positive parent-scoped read pattern. |

Required relationship invariants: an assigned employee must belong to the same company and permitted project/custody scope as the asset; asset-log parent and operator must be authorized and relationship-consistent. Audit and state changes should commit atomically.

## 3. Machinery create, read and child routes

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/machinery/route.ts` | `c305c7f690d448361fc3ae069460e71d9bc38b78` | GET applies machinery access scope. POST creates machinery and default rate/initial assignment in a transaction, but does not visibly resolve `assignedContractorId` under caller contractor scope or prove company/project consistency before creating the machine. |
| `src/app/api/machinery/[id]/route.ts` | `014792736f07e44017c265345c2d81676ebad3fa` | GET resolves machine through machinery scope. PUT is present in the fetched source; the route's complete mutation and contractor reassignment predicates require a separate exact review before claiming full coverage. |
| `src/app/api/machinery/[id]/daily-logs/route.ts` | `36f713c78b40299dbc93cddb963b32de81b2fcfa` | GET/POST are nested under a machine ID. POST checks optional contract existence by ID alone, not visibly that the contract belongs to the machine's assigned contractor or same company/project. The create service receives machine ID and contract ID; inspect service predicates and transaction boundary before remediation. |
| `src/app/api/machinery/[id]/downtime/route.ts` | `3fa6c34a39780b11dd1bcc65aa7319c2b6abc2b7` | GET and POST resolve the machinery under caller machinery scope before listing/creating downtime. POST uses `machinery:create` for a child downtime record; verify whether this is the intended action permission or should be a distinct downtime/manage permission. |
| `src/app/api/machinery/[id]/financial-report/route.ts` | `627dd786ddebe8261e8c1f2969718f61df63c058` | Resolves machine under scope, scopes timesheet rows and fuel usage aggregates, then derives financial totals. Rate rows are fetched by the already-scoped machine ID. Positive parent and aggregate scope pattern. |

Previously reviewed assignment and daily-log detail routes had route-level machine lookup and child-parent ID comparison; service methods then re-read/mutate by child ID alone. That service-boundary/TOCTOU issue remains. Do not revert the positive route-level parent checks.

## 4. Machinery summaries and reports

| File | Blob SHA | Source observation |
|---|---|---|
| `src/app/api/machinery/contractor-summary/route.ts` | `3776b44ce2471d49674ea85e5b1a2ac6ca54097e` | Machinery groups and IDs are scoped. Timesheet and fuel aggregates are separately aggregate-scoped. Contractor name lookup is by IDs derived from scoped machinery; verify same-company contractor relationship integrity in schema/service. |
| `src/app/api/machinery/fuel-summary/route.ts` | `a7b69f837d2f50f356a9b53d61eaf0d8edb2b290` | Machinery list is scoped and fuel/timesheet aggregates are aggregate-scoped. Search contractor lookup is unscoped but only contributes candidate IDs to the final machinery query, which remains scoped. |
| `src/app/api/machinery/fuel-variance/route.ts` | `536ae53ebbe35a6f4e9701f9430d4cf95166cafe` | Passes machinery access scope and optional machine ID to the fuel variance service; verify the service always intersects the optional ID with scope. |
| `src/app/api/machinery/work-hours-summary/route.ts` | `01dfc3738f149b12caf084d071a32266492d6566` | Machinery and timesheet rows are scoped. Rate tiers are loaded for the scoped machinery IDs. Search contractor lookup is unscoped but only influences the candidate filter before scoped machinery query. |
| `src/app/api/maintenance/route.ts` | `d57c038fd90eb084fbc4f1e04d0cc1f78f82f85e` | GET applies maintenance scope. POST resolves asset through asset scope before creating maintenance. Repair status update is a separate write after record creation and should be atomic with the maintenance row/audit. |

## 5. Required acceptance tests

1. Asset create/update rejects assignedToId for an employee outside caller company/project scope.
2. Asset-log create rejects assetId and operatorId outside scope or from inconsistent company/project.
3. Machinery create/reassignment rejects contractor outside caller scope and cross-company/project relationships.
4. Daily-log create rejects a contract belonging to a different contractor/company/project than the scoped machine.
5. Downtime child create/update/delete requires the intended action-specific permission and scoped machine parent.
6. Service methods revalidate parent-child IDs within the mutation transaction; concurrent reassignment cannot bypass route pre-check.
7. Machinery financial report, contractor summary, fuel summary, fuel variance and work-hours summary exclude out-of-scope rows from detail and totals.
8. Maintenance create/update and asset status/audit effects commit or roll back atomically.
9. Read-only asset/machinery grants cannot create, reassign, approve or delete.

## 6. Disposition

Positive controls to preserve: scoped asset and machinery listing/detail, scoped maintenance listing and parent resolution on create, nested downtime parent checks, scoped machinery financial report, scoped report aggregates, and transaction-wrapped machinery creation with initial assignment.

Confirmed or unresolved concerns: unvalidated employee assignment references on asset create/update; unvalidated asset/operator references on asset-log create; unscoped contractor reference on machinery create; contract relationship validation on daily-log create; service-level parent revalidation for nested machinery children; and maintenance/asset-log audit/state atomicity.

This is source evidence, not runtime exploit verification or passing test evidence. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.** No Phase B implementation, migration, test/workflow change, deployment, production import, merge or frontend cutover is authorized.
