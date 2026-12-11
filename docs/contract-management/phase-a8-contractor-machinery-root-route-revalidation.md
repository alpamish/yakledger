# Phase A8 — contractor/machinery root routes and project-cost report revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/machinery/route.ts` | `c305c7f690d448361fc3ae069460e71d9bc38b78` |
| `src/app/api/machinery/list/route.ts` | `d96d7693e348bd4a21a89bed22b222586aebf673` |
| `src/app/api/machinery/types/route.ts` | `3116261cd8e37c189cc484bdd6adc3f93929b36e` |
| `src/app/api/machinery/upload/route.ts` | `deaafab70cbb48fd2e0514e550853b2062b02f65` |
| `src/app/api/contractors/route.ts` | `44f10136995397b6809670cd1076f5987b948724` |
| `src/app/api/contractors/list/route.ts` | `cabc62f804b67656efd7321aa7cdd1957692cc3d` |
| `src/app/api/contractors/bulk-action/route.ts` | `56c8b98e4c8cbe6165c9e461709e73190b5795a3` |
| `src/app/api/project-cost/route.ts` | `a04bf9f0a65439173145c05c4133356e7e273105` |

## 2. Positive controls to preserve

- Machinery list/detail/list-helper/type routes apply machinery scope.
- Machinery bulk actions apply machinery scope to selected IDs and update only in-scope targets.
- Contractor list and root dashboard use contractor scope plus aggregate scopes for expenses, timesheets, fuel and machinery; contractor bulk action scopes target IDs inside the transaction.
- Contractor create generates sequential numbers and creates inline machinery linked only to the newly created contractor within one transaction; audit is in the same transaction.
- Project-cost root report applies separate scopes for expenses, fuel transactions, timesheets, cash transactions, assets, employees, attendance, machinery, machinery rates and transfers. The advance detail query uses the scoped cash transaction filter. This is a positive scope control; the employee-salary summary issue is separately recorded for `project-cost/summary`.
- Machinery upload resizes/re-encodes images through Sharp and enforces size plus declared JPEG/PNG MIME allowlist. Preserve server-side re-encoding.

## 3. Residual findings

### Machinery creation contractor reference

- Machinery POST requires machinery:create and creates machinery/default rate/initial assignment/audit transactionally, but accepts `assignedContractorId` without resolving that contractor under caller contractor scope.
- A caller with machinery:create may assign a new machine to a contractor outside their permitted company/project. Resolve contractor under scope and revalidate relationship in the transaction.
- Machinery upload accepts optional machineryId and writes driver-ID images under a public path containing that ID without resolving the machinery under caller scope. It always requires machinery:create even when an existing machineryId is supplied; use the appropriate create/edit permission and scoped machine lookup. The upload review previously covered the general machinery image upload path; this driver-ID route is an additional nested path.
- Upload path includes caller-supplied machineryId as a directory component. Validate it as a scoped existing machine ID before filesystem use and keep storage private where identity documents are concerned.

### Contractor root and bulk behavior

- Contractor root list/create and bulk action scope controls are positive. Bulk action uses an explicit in-scope target set, including admin unrestricted behavior. Preserve tests for restricted watcher and out-of-scope IDs.
- Contractor root dashboard includes related aggregates; the separate reporting review records unscoped enrichment queries in contractor dashboard and machinery contractor-summary. This root endpoint's contractor scope is positive and should not be conflated with those enrichment gaps.

### Project-cost root vs summary

- The root `/api/project-cost` route scopes its major financial datasets, including cash advances/returns and employee attendance. This is distinct from `/api/project-cost/summary`, whose employee salary query was previously found unscoped.
- Do not mark all Project Cost endpoints as unscoped; retain the positive root-route evidence and fix the summary-specific employee query.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/machinery.test.ts` | `678c6ab35ac733eb0d2eb21751548e693f6d7ddc` | Machinery CRUD/rate defaults and permission basics. |
| `tests/api/machinery-ops.test.ts` | `68fafd0aa7b9dc695e9328275b65e6224f951874` | Assignment/log/downtime lifecycle and restricted watcher behavior. |
| `tests/api/contractors-scoping.test.ts` | `46f60e15d4bff2119299806fbc9933333ed3cdf3` | Contractor list and bulk-action scope-negative cases. |
| `tests/api/contractor-ops-reports.test.ts` | `c016bb6cf71589046b3a01f1f6332e14b9eb7df4` | Project-cost and contractor/machinery operational reports. |

The inspected tests do not show machinery creation with a foreign assignedContractorId or driver-ID upload with a foreign machineryId. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check assignedContractorId on machinery create/update and verify same company/project.
2. Scope-check machineryId for driver-ID upload and require edit permission for existing machinery; store ID documents privately.
3. Preserve contractor list/bulk scope and transactionality.
4. Keep project-cost root scope tests and add a separate regression for the unscoped employee salary query in project-cost summary.
5. Add adversarial tests for foreign contractor assignment and foreign machinery upload ID.

## 6. Evidence boundary

- Listed source/test files were fetched and inspected; tests were not executed.
- This supplements prior machinery upload, contractor scope and project-cost summary reviews. No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
