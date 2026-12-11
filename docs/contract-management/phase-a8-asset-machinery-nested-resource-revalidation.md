# Phase A8 — asset, machinery nested-resource and maintenance revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/machinery/[id]/route.ts` | `014792736f07e44017c265345c2d81676ebad3fa` |
| `src/app/api/machinery/[id]/assignments/route.ts` | `91d657a5bd4b3fa20f5ae1a7dbb218c22718d26f` |
| `src/app/api/machinery/[id]/assignments/[assignmentId]/route.ts` | `7451b8536fe2c551357e37b3e36dc748b8c85033` |
| `src/app/api/machinery/[id]/daily-logs/route.ts` | `36f713c78b40299dbc93cddb963b32de81b2fcfa` |
| `src/app/api/machinery/[id]/daily-logs/[logId]/route.ts` | `3676c2393000fefcc1cd150eb9c830effdbe11a0` |
| `src/app/api/machinery/[id]/downtime/route.ts` | `3fa6c34a39780b11dd1bcc65aa7319c2b6abc2b7` |
| `src/app/api/machinery/[id]/downtime/[recordId]/route.ts` | `70363e5401c2d36e9d07c2f89b6cc74172f0e9b3` |
| `src/app/api/machinery/[id]/rates/route.ts` | `32972b6e70be000e899a2c1a0cf1ecfb53825f61` |
| `src/app/api/machinery/[id]/rates/[rateId]/route.ts` | `954bd4dd882224be2b7025e4b74e57bd43599e37` |
| `src/app/api/machinery/[id]/financial-report/route.ts` | `627dd786ddebe8261e8c1f2969718f61df63c058` |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` |
| `src/app/api/asset-logs/[id]/route.ts` | `31e301eae5b9ac2c818b7f40e30941f6ddc609ef` |
| `src/app/api/asset-logs/stats/route.ts` | `c385075a9535efff4de112403eb06825fc6d8ecb` |
| `src/app/api/maintenance/route.ts` | `d57c038fd90eb084fbc4f1e04d0cc1f78f82f85e` |
| `src/app/api/maintenance/[id]/route.ts` | `4bd4a6b8449e8490297f9912acb355e03a4c9a3c` |
| `src/app/api/assets/dashboard/route.ts` | `f329d1bc16e504f050ebd2fcf877e2c0c8ae588c` |
| `src/app/api/machinery/bulk-action/route.ts` | `56b082486668931b1cc0bd6b55d9b0db306c9a21` |
| `src/app/api/machinery/work-hours-summary/route.ts` | `01dfc3738f149b12caf084d071a32266492d6566` |

## 2. Positive controls to preserve

- Machinery detail GET/PUT/DELETE resolve the machinery row under caller machinery scope.
- Assignment list/create and daily-log/downtime list/create resolve the URL machinery under caller scope. Assignment edit and daily-log/downtime child routes compare the child row's machinery ID to the URL parent before mutation.
- Machinery rate list/create/update/delete use machinery scope and rate scope, and constrain rate IDs by the URL machinery ID.
- Machinery financial report resolves the machinery under scope and uses scoped timesheet/fuel/rate queries.
- Asset-log GET/list/detail/edit/delete use asset-log list/access scope. Asset-log stats use aggregate scope.
- Maintenance list/detail/edit/delete use maintenance scope; maintenance create first resolves the asset under asset scope.
- Asset dashboard applies asset, maintenance and fuel-transaction scopes. Machinery bulk action constrains the ID set with machinery scope.
- Machinery work-hours summary scopes the machinery set and timesheet aggregate. Existing machinery-ops tests include scoped watcher behavior and extensive assignment/log/downtime lifecycle coverage.

## 3. Residual findings

### Assignment target relationships

Assignment POST scopes the target machinery, but resolves the target contractor and optional contract by unscoped `findUnique`. It verifies that the contract belongs to the selected contractor, but does not visibly prove that the contractor/contract is within the caller's company/project scope. The assignment edit route validates child-to-parent machinery binding but an updated contract ID is delegated to the service without visible scoped contract resolution.

### Daily-log contract relationship

Daily-log POST scopes the machinery parent, then loads an optional contract by ID only. It does not visibly prove the contract belongs to the machine's assigned contractor or same project/company. Daily-log update validates the log belongs to the URL machinery before service invocation, but an updated contract ID is not visibly scoped. Preserve the positive child-parent checks; add relationship validation and service-level atomicity.

### Child-service TOCTOU

Assignment, daily-log and downtime routes perform a scoped parent/child pre-check, then call services that re-read or mutate the child by ID. This is a service-boundary/TOCTOU hardening issue, not absence of route-level parent binding. Service methods should receive the parent ID and scope and perform the child check inside the transaction.

### Asset-log creation

Asset-log GET/list and edit/delete are scoped. POST creates an asset log directly from request-supplied `assetId` and optional `operatorId`, without visible scoped asset/operator resolution. This is consistent with the earlier A8 source finding; it remains open until the create path validates both referenced entities.

### Maintenance transaction boundary

Maintenance create scopes the asset parent, then creates the maintenance record, updates asset status for REPAIR and writes the audit event as separate operations rather than one transaction. A failure after record creation can leave status/audit incomplete. Preserve asset scope and make record/status/audit atomic with appropriate concurrency handling.

### Report enrichment queries

Machinery work-hours summary scopes machinery and timesheet rows, but its contractor-name search query and subsequent machinery-rate lookup use IDs without a visible contractor/rate scope. The machinery IDs come from the scoped machinery set, which limits the exposure, but same-tenant relationship constraints and scoped enrichment should be explicit. Earlier machinery contractor-summary review records the same unscoped contractor enrichment pattern.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/machinery-ops.test.ts` | `68fafd0aa7b9dc695e9328275b65e6224f951874` | Assignment history/transfers, contract-to-contractor mismatch, daily-log validation/duplicates/flags, downtime lifecycle, fuel variance, permissions and scoped watcher behavior. |
| `tests/api/machinery.test.ts` | `678c6ab35ac733eb0d2eb21751548e693f6d7ddc` | Machinery list/detail/create/update/rate defaults and permission basics. |
| `tests/api/assets-upload.test.ts` | `3676196f9766e5a0601c99ae6431870353c5d7d1` | Asset upload basic image/PDF, type/size and authentication checks (already covered in upload review). |

The inspected machinery tests do not establish cross-company/project target-contractor or target-contract ID rejection for assignment create/edit, nor cross-company contract IDs on daily-log create/edit. No asset-log-specific or maintenance-specific test file was found at the inspected `tests/api` path under the guessed names; the complete test inventory remains to be located. Tests were not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check assignment contractor/contract IDs and ensure contract belongs to the same contractor and company/project as the machinery assignment.
2. Scope-check daily-log contract IDs and enforce same project/company/contractor relationships.
3. Pass parent IDs and caller scope into assignment/log/downtime service methods and revalidate within the transaction.
4. Scope-check asset and operator references before asset-log creation.
5. Make maintenance record, asset status transition and audit event one transaction.
6. Scope contractor/rate enrichment queries in work-hours and machinery summaries.
7. Add adversarial tests for cross-company/project references, child-parent mismatch, service TOCTOU, partial maintenance failure, and unauthorized aggregate reads while retaining existing watcher and lifecycle tests.

## 6. Evidence boundary

- The listed source and test files were fetched and inspected; tests were not executed.
- This is a targeted nested-resource review, not a complete audit of every asset/machinery endpoint or associated service/test.
- No application code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Test inventory reconciliation follow-up

The complete current `tests/api` directory listing was inspected. There is no dedicated `asset-logs.test.ts` or `maintenance.test.ts` file under that directory. `tests/api/visibility-scoping.test.ts` (blob `348779093bfbbf4bc040a265ecf8f6d9a5512a51`) covers timesheet, fuel-usage and employee financial visibility, but its inspected test names do not include asset logs or maintenance. `tests/api/machinery-ops.test.ts` is the principal nested machinery test file and does include a restricted watcher case; `tests/api/machinery-work-hours-summary.test.ts` (blob `550d2a53af96d006a21e5afb8bd288e577fea6d4`) covers report cost arithmetic, not explicit foreign contractor/rate scope.

This narrows the earlier uncertainty: no dedicated asset-log/maintenance API test files are present in the listed `tests/api` directory. It does not prove no tests exist elsewhere in the repository; repository-wide test inventory remains required. Tests were not run.
