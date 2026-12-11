# Phase A8 — machinery nested routes and service-boundary revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/machinery/[id]/route.ts` | `014792736f07e44017c265345c2d81676ebad3fa` |
| `src/app/api/machinery/bulk-action/route.ts` | `56b082486668931b1cc0bd6b55d9b0db306c9a21` |
| `src/app/api/machinery/contractor-summary/route.ts` | `3776b44ce2471d49674ea85e5b1a2ac6ca54097e` |
| `src/app/api/machinery/fuel-summary/route.ts` | `a7b69f837d2f50f356a9b53d61eaf0d8edb2b290` |
| `src/app/api/machinery/fuel-variance/route.ts` | `536ae53ebbe35a6f4e9701f9430d4cf95166cafe` |
| `src/app/api/machinery/summary/route.ts` | `c3237e21f323985967d0a4f0f931cb7cb56f0c9f` |
| `src/app/api/machinery/work-hours-summary/route.ts` | `01dfc3738f149b12caf084d071a32266492d6566` |
| `src/app/api/machinery/[id]/financial-report/route.ts` | `627dd786ddebe8261e8c1f2969718f61df63c058` |
| `src/app/api/machinery/[id]/assignments/route.ts` | `91d657a5bd4b3fa20f5ae1a7dbb218c22718d26f` |
| `src/app/api/machinery/[id]/assignments/[assignmentId]/route.ts` | `7451b8536fe2c551357e37b3e36dc748b8c85033` |
| `src/app/api/machinery/[id]/daily-logs/route.ts` | `36f713c78b40299dbc93cddb963b32de81b2fcfa` |
| `src/app/api/machinery/[id]/daily-logs/[logId]/route.ts` | `3676c2393000fefcc1cd150eb9c830effdbe11a0` |
| `src/app/api/machinery/[id]/downtime/route.ts` | `3fa6c34a39780b11dd1bcc65aa7319c2b6abc2b7` |
| `src/app/api/machinery/[id]/downtime/[recordId]/route.ts` | `70363e5401c2d36e9d07c2f89b6cc74172f0e9b3` |
| `src/app/api/machinery/[id]/rates/route.ts` | `32972b6e70be000e899a2c1a0cf1ecfb53825f61` |
| `src/app/api/machinery/[id]/rates/[rateId]/route.ts` | `954bd4dd882224be2b7025e4b74e57bd43599e37` |
| `src/services/machinery-assignment.service.ts` | `28c74fde498b4c7fd835f118513ea8208fa62a78` |
| `src/services/machinery-log.service.ts` | `88de872db340c06f1b9c84906f30a2b0a0bb4649` |
| `src/services/machinery-downtime.service.ts` | `3ef7471a23fee9f1bdf3b8e6932cd0dbd4ebc265` |
| `tests/api/machinery-ops.test.ts` | `68fafd0aa7b9dc695e9328275b65e6224f951874` |

## 2. Positive controls to preserve

- Machinery detail GET/PATCH/DELETE and bulk actions use machinery scope; bulk updates apply scope to selected IDs.
- Machinery summaries generally scope the machinery set and related timesheet/fuel datasets; financial report resolves a scoped machine and scopes timesheet/fuel rows.
- Assignment and daily-log/downtime nested routes verify the URL machine under machinery scope and verify child IDs belong to that machine before mutation.
- Machinery rate list/update/delete use machineryRate scope; rate mutation and audit are transaction-wrapped.
- Existing machinery operations tests cover assignment/log/downtime lifecycle and restricted watcher behavior.

## 3. Residual findings

### Assignment target references are not fully scoped

- Assignment POST verifies the URL machine under machinery scope, but contractor lookup uses findUnique by ID only. Contract lookup checks only that contract.contractorId equals the submitted contractorId; it does not verify caller contract/contractor scope or same company/project as the machine.
- Assignment PUT verifies machine and child assignment parent match, but accepts contractId without validating that it belongs to the assignment contractor/project. The service update method receives assignmentId and raw contractId without actor/scope context.
- Assignment list/service methods query by machineryId only. The route's scoped parent precheck is a positive control, but the service boundary cannot independently enforce caller scope if called elsewhere or after a TOCTOU change.

### Daily-log contract relationship is weak

- Daily-log POST verifies the machine under scope but validates contractId only by existence. It does not establish that the contract belongs to the machine's current/active assigned contractor or same company/project.
- Daily-log PUT accepts replacement contractId and the service writes it without even an existence/relationship check.
- Daily-log service loads machine/log by ID only and accepts no actor scope; update/delete service methods mutate by logId after route-level parent checks. Preserve route parent/child binding but add service-level scope/relationship revalidation.

### Downtime service methods are ID-only

- Nested downtime routes correctly verify scoped parent machinery and child record.machineId equals URL machine ID.
- `createDowntime`, `updateDowntime` and `deleteDowntime` service methods load/mutate by machineryId or recordId only and accept no actor scope. This is a service-boundary/TOCTOU concern, not an observed route-level parent substitution.
- Downtime create/update/delete service writes do not visibly create audit records. Confirm audit policy and add atomic audit where required.

### Summary/report enrichment policy

- Contractor-summary and work-hours-summary use a scoped machinery set and scoped timesheet/fuel aggregate queries. Their contractor search prequeries and some name/rate enrichment are ID-only; the IDs are subsequently constrained to the already scoped machinery set. Keep the current output bounded by scoped machine IDs and enforce same-company relation integrity.
- Financial-report rate query is keyed to the already scoped machine ID; preserve it. Fuel-summary and fuel-variance have separate scoped machinery/fuel inputs.
- Do not label all machinery summaries unscoped: positive controls exist and are enumerated above.

## 4. Existing tests inspected (not run)

`tests/api/machinery-ops.test.ts` covers assignment, daily-log and downtime lifecycle and restricted watcher behavior. The inspected test inventory does not establish foreign contractor/contract IDs on assignment, cross-project contract binding on daily logs, direct service-call scope enforcement, or audit rollback for downtime. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check contractorId and contractId for assignment create/update; ensure same company/project as machine and assignment.
2. Validate daily-log contractId belongs to the machine's authorized contractor/project on create and update.
3. Pass actor scope into assignment/log/downtime services or revalidate parent/child/relationship predicates inside each mutation transaction.
4. Add audit policy and atomic audit events for downtime create/update/delete.
5. Add direct service-call, foreign contract, parent-child mismatch, cross-company/project and failure-injection tests; preserve restricted-watcher and lifecycle tests.

## 6. Evidence boundary

- Listed route, service and test files were fetched and inspected; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
