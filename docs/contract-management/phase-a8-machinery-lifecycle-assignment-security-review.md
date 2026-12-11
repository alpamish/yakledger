# Phase A8 — machinery lifecycle, assignment, logs, downtime and rate security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/machinery/route.ts` | `c305c7f690d448361fc3ae069460e71d9bc38b78` |
| `src/app/api/machinery/[id]/route.ts` | `014792736f07e44017c265345c2d81676ebad3fa` |
| `src/app/api/machinery/[id]/assignments/route.ts` | `91d657a5bd4b3fa20f5ae1a7dbb218c22718d26f` |
| `src/app/api/machinery/[id]/assignments/[assignmentId]/route.ts` | `7451b8536fe2c551357e37b3e36dc748b8c85033` |
| `src/app/api/machinery/[id]/daily-logs/route.ts` | `36f713c78b40299dbc93cddb963b32de81b2fcfa` |
| `src/app/api/machinery/[id]/daily-logs/[logId]/route.ts` | `3676c2393000fefcc1cd150eb9c830effdbe11a0` |
| `src/app/api/machinery/[id]/downtime/route.ts` | `3fa6c34a39780b11dd1bcc65aa7319c2b6abc2b7` |
| `src/app/api/machinery/[id]/downtime/[recordId]/route.ts` | `70363e5401c2d36e9d07c2f89b6cc74172f0e9b3` |
| `src/app/api/machinery/[id]/rates/route.ts` | `32972b6e70be000e899a2c1a0cf1ecfb53825f61` |
| `src/app/api/machinery/[id]/rates/[rateId]/route.ts` | `954bd4dd882224be2b7025e4b74e57bd43599e37` |
| `src/app/api/machinery/upload/route.ts` | `deaafab70cbb48fd2e0514e550853b2062b02f65` |
| `src/app/api/machinery/bulk-action/route.ts` | `56b082486668931b1cc0bd6b55d9b0db306c9a21` |
| `src/app/api/machinery/contractor-summary/route.ts` | `3776b44ce2471d49674ea85e5b1a2ac6ca54097e` |
| `src/app/api/machinery/fuel-summary/route.ts` | `a7b69f837d2f50f356a9b53d61eaf0d8edb2b290` |
| `src/app/api/machinery/fuel-variance/route.ts` | `536ae53ebbe35a6f4e9701f9430d4cf95166cafe` |
| `src/app/api/machinery/list/route.ts` | `d96d7693e348bd4a21a89bed22b222586aebf673` |
| `src/app/api/machinery/summary/route.ts` | `c3237e21f323985967d0a4f0f931cb7cb56f0c9f` |
| `src/app/api/machinery/types/route.ts` | `3116261cd8e37c189cc484bdd6adc3f93929b36e` |
| `src/app/api/machinery/work-hours-summary/route.ts` | `01dfc3738f149b12caf084d071a32266492d6566` |
| `src/app/api/machinery/[id]/financial-report/route.ts` | `627dd786ddebe8261e8c1f2969718f61df63c058` |
| `src/services/machinery-assignment.service.ts` | `28c74fde498b4c7fd835f118513ea8208fa62a78` |
| `src/services/machinery-log.service.ts` | `88de872db340c06f1b9c84906f30a2b0a0bb4649` |
| `src/services/machinery-downtime.service.ts` | `3ef7471a23fee9f1bdf3b8e6932cd0dbd4ebc265` |

## 2. Positive controls to preserve

- Machinery list/detail use machinery access scope.
- Assignment and daily-log/downtime routes resolve the parent machinery under machinery scope before child operations.
- Assignment, daily-log and downtime child update/delete handlers verify that the child row belongs to the URL machinery ID before mutation.
- Assignment creation validates contract.contractorId equals requested contractorId; transfer, assignment history and pointer update are grouped in a transaction.
- Machinery rate create/update/delete use scoped machineryRate rows and transactionally maintain default-rate uniqueness/audit.
- Machinery create groups machine, default rate, audit and initial assignment in one transaction.
- Machinery edit groups machine/rate sync/audit/assignment transfer in one transaction.
- Machinery financial/summary endpoints generally use machinery, timesheet, fuel and rate scopes.

## 3. Confirmed residual findings

### P0 — machinery create/edit/transfer do not scope-check contractor references

- Machinery POST accepts assignedContractorId and creates the machinery/initial assignment without resolving the contractor under caller contractor scope.
- Machinery PUT accepts replacement assignedContractorId, scopes the existing machinery only, then calls applyTransfer. It does not resolve the target contractor under contractor scope.
- Assignment POST similarly scopes machinery but loads target contractor with findUnique by ID only. Contract is checked to belong to contractor, but neither contractor nor contract is checked against caller visibility.
- This permits a machinery manager to assign or transfer an in-scope machine to a contractor outside their permitted company/project if IDs are known.

### P0 — assignment contract replacement is not relationship-validated

- Assignment PUT scopes parent machinery and checks assignment.machineryId equals URL ID, but accepts replacement contractId and passes it to updateAssignment without verifying the contract belongs to the assignment contractor or is visible to caller.
- updateAssignment service accepts bare assignmentId and contractId and mutates by ID; it does not validate contract/contractor relationship or actor scope.

### P1 — daily-log contract references are existence-only and update is unvalidated

- Daily-log POST checks optional contractId exists by ID only; it does not prove contract is linked to machinery's assigned contractor/project or visible to caller.
- Daily-log PUT accepts contractId and passes it to updateDailyLog without any contract lookup or relationship validation.
- The service loads machinery by ID and log by ID only; its methods have no actor scope. Route prechecks currently guard parent/child but not contract relationship.

### P1 — assignment, daily-log and downtime service methods trust route prechecks

- update/end assignment reload assignment by ID only; update/delete daily log reload by log ID only; update/delete downtime reload record by record ID only.
- Current routes precheck machinery scope and child-parent relationship, but service methods have no actor/scope argument. Future direct callers or check/use races can bypass the route's authorization boundary.
- listAssignments/listDailyLogs/listDowntime similarly accept bare machineryId/where and are safe only when called from scoped route paths.

### P1 — no visible audit for assignment/log/downtime lifecycle

- applyTransfer, updateAssignment, endAssignment, create/update/delete daily log and create/update/delete downtime do not show audit writes in the inspected services/routes.
- Machinery root create/edit/delete and rate operations do audit transactionally. Extend consistent audit policy to operational history records.

### P0 — machinery driver-ID upload lacks parent scope and uses public path

- Machinery upload requires machinery:create even when machineryId is supplied; it does not resolve that machinery under scope or switch to edit permission.
- Supplied machineryId is used in `public/uploads/machinery/{machineryId}/id/...`; sensitive driver ID images are returned as public URLs.
- This repeats the previously documented upload-parent authorization and public-document exposure issue. Require scoped parent lookup and private authenticated file delivery.

### P1 — bulk machinery status audit is not atomic

- Bulk status update uses a scoped updateMany, then creates audit outside a transaction. Audit failure leaves changed machinery without audit.
- The single-machine edit path is transactional; align bulk action with it.

### P1 — rate read content permission does not resolve parent scope explicitly

- Rate GET allows machinery:view or content:machinery-rates, then scopes rows using machineryRate access scope but does not separately resolve parent machinery. Confirm that content permission's rate scope is constrained to approved public/reference rates and cannot expose rates for arbitrary machinery IDs.

## 4. Existing tests inspected (not run)

- Route/service tests were not opened in this pass.
- Missing explicit evidence: foreign contractor assignment/create/transfer, foreign contract replacement on assignment/log, service-direct-call scope, audit-failure rollback for assignment/log/downtime/bulk status, driver-ID upload scope/privacy and content:machinery-rates boundary.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check assigned contractor and contract references on machinery create/edit/transfer and assignment edits; enforce same-company/project relationship in transaction.
2. Validate daily-log contract against machine assignment/contractor on create and update.
3. Add actor/scope-aware service boundaries or enforce authorization in transactional repository methods.
4. Add transactional audit events for assignment, daily-log and downtime mutations; make bulk status audit atomic.
5. Scope-check machineryId before driver-ID upload and store/retrieve sensitive identity files privately.
6. Define whether content:machinery-rates is a public reference permission or normal scoped access.
7. Add adversarial foreign-ID, TOCTOU, audit-failure and private-upload tests.

## 6. Evidence boundary

- Listed route/service files were fetched and source-inspected. Tests were not executed or opened in this pass.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
