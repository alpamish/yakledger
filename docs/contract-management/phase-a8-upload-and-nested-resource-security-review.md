# A8 — Upload and Nested-Resource Security Review

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Review type:** Phase A source-evidence reconciliation  
**Status:** Documentation prepared; runtime verification and remediation remain open  
**Authorization:** A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.

## 1. Purpose and evidence boundary

This review consolidates the upload and parent/child authorization findings already recorded in the Phase A implementation audit and A3 frontend/legacy reconciliation. It turns them into explicit invariants, review targets and acceptance tests.

This is not a fresh exhaustive line-by-line audit of every handler or helper. It does not establish exploitability in a deployed environment, prove that every route remains unchanged at the current head, or claim that any remediation/test has passed. The source findings below must be revalidated against the exact current route, service and storage helper before implementation.

No runtime code, migration, test, workflow, database or uploaded file was changed or executed for this document.

## 2. Upload route findings to revalidate

The Phase A source audit recorded these patterns:

| Upload surface | Recorded concern | Required evidence before remediation is considered complete |
|---|---|---|
| Contractor image upload | Multipart `contractorId` influences permission selection and storage path; route did not visibly resolve the contractor under caller company/project scope. | Fetch parent through a company- and scope-qualified query; distinguish create from update/upload permission; bind upload to the authorized contractor. |
| Machinery upload | Route reportedly uses `machinery:create` even when `machineryId` is supplied; no visible scoped parent resolution before storage. | Resolve machine and its company/project/contractor relationships; require create permission only for creation and the appropriate update/manage permission for an existing machine. |
| Employee upload | Route reportedly uses `employees:create` even when `employeeId` is supplied; no visible scoped employee resolution. | Resolve employee in the caller's authorized company/project context and enforce action-specific permission. |
| Employee document upload | Nested route reportedly accepts employee ID without a scoped employee lookup; helper uses the ID in the storage path. | Prove parent employee authorization, document-type policy, private storage, and authorized retrieval. |
| Employee contract upload | Same parent-resolution and storage-path concerns were recorded. | Verify employee-to-contract relationship and parent scope before accepting or exposing the file. |
| Expense upload | Recorded validation relied on declared MIME type and stored original bytes. | Validate actual content and permitted formats; link to an authorized expense or draft workflow with controlled lifecycle. |
| Generic employee/asset uploads | Declared MIME and size checks were recorded, without demonstrated PDF signature/content validation. | Inspect bytes, decode safely, enforce format-specific constraints and test malformed/polyglot content. |

The above are audit findings to revalidate, not assertions that all routes currently have identical code.

## 3. Storage and content-validation threat model

Before any upload endpoint is accepted as secure, its complete path must demonstrate all of the following:

1. **Authenticate and authorize first.** Resolve the target parent record using caller company membership and applicable project/record scope before accepting the file or creating persistent storage state.
2. **Separate create from attach/update.** A supplied parent ID must never cause a create permission to stand in for permission to modify an existing record.
3. **Treat identifiers as opaque.** Do not concatenate request-supplied IDs into filesystem paths. Generate server-side opaque storage keys; reject malformed identifiers at the API boundary.
4. **Contain the storage path.** Resolve the canonical destination and prove it remains beneath the configured private storage root. Reject traversal, separators, symlinks and unexpected existing targets.
5. **Validate actual bytes.** Do not trust filename extensions or client-provided Content-Type. Enforce an explicit format allowlist, signature/parser validation and MIME/signature agreement.
6. **Bound resource consumption.** Enforce request and decoded-file size limits, image dimensions/pixel count, decompression limits and processing time; reject malformed or oversized inputs before expensive transforms.
7. **Handle image processing safely.** Decode and re-encode only supported image formats, strip unsafe metadata where appropriate, and ensure the output format matches its stored extension and response headers.
8. **Keep sensitive files private.** Store outside the public web root or behind private object storage. Downloads must reauthorize the parent and document relationship; an unguessable URL alone is not authorization.
9. **Make persistence atomic.** A failed database association must not leave an orphaned accessible file. A failed file write must not leave a database row claiming a usable attachment. Define cleanup and retry behavior.
10. **Audit lifecycle events.** Record uploader, timestamp, parent, document type, storage key and lifecycle state. Replacement/deletion should preserve required evidence history and use controlled operations.

PDF validation must use a real parser or equivalent content validation; a header-only fake PDF fixture is not sufficient proof of valid PDF handling. Image validation must test decoded dimensions and decompression limits, not only compressed byte length.

## 4. Nested-resource authorization invariants

Every child-resource operation must prove the full relationship chain in the same company and, where applicable, the same authorized project. A valid child ID is not proof that it belongs to the parent ID in the URL.

Required invariants:

- **Parent binding:** query the child by both its identifier and the route parent identifier, or load it through the authorized parent's relationship. Never update/delete by child ID alone when the URL asserts a parent.
- **Tenant binding:** child, parent and every referenced related record must belong to the caller's company. Independent single-column foreign keys do not establish same-company ownership.
- **Project inheritance:** where the parent is project-scoped, the child inherits that scope unless a documented company-wide policy explicitly says otherwise.
- **Reference binding:** contractor, contract, machinery, employee, asset, wallet and project references must be mutually consistent—not merely individually valid IDs.
- **Action separation:** view, create, edit, approve, post, reverse, delete and export are distinct actions. A read grant or create permission must not implicitly authorize a different action.
- **Workflow authority:** draft editing, approval and posting must enforce state transitions and separation-of-duties rules independently of basic record access.
- **Atomicity:** validate relationships and perform the mutation within one transaction where concurrent reassignment or deletion could invalidate the check (TOCTOU).
- **Bulk parity:** bulk operations must apply the same per-record tenant, project, relationship and action checks as single-record operations.
- **Fail closed:** missing project context, ambiguous ownership, stale relationships or incomplete authorization must deny the operation rather than broaden scope.

## 5. Specific nested-resource areas from the Phase A register

| Area | Recorded source pattern / risk | Required parent-child proof |
|---|---|---|
| Employee leave | Create reportedly accepts employee parent ID without scoped parent lookup; update reportedly targets leave ID alone. | Leave belongs to URL employee; employee belongs to caller's company and authorized project; update query binds both IDs. |
| Employee assignments, contracts and documents | Create paths reportedly accept parent IDs without scoped parent resolution. | Parent employee is authorized; referenced project/contract is same-company and relationship-valid; child cannot be attached across employees. |
| Attendance and payroll | Single/bulk attendance paths reportedly accept employee IDs without resolving employees under caller scope; payroll actions include ID-based operations. | Every employee and payroll record is in scope; bulk requests cannot mix authorized and unauthorized IDs; recalculation is transactionally constrained. |
| Employee loans and repayments | Service paths reportedly use employee/loan IDs without complete actor scope checks. | Loan belongs to employee; employee belongs to caller's permitted company/project; repayment is linked to that loan and is idempotent. |
| Cash advances and wallets | Transaction/transfer paths reportedly accept employee and wallet identifiers without consistently scoping both sides. | Both transfer parties and both wallets are independently authorized and company-consistent; both legs commit or roll back together. |
| Machinery assignments, daily logs and downtime | Child records reportedly looked up by child ID after checking machine scope, without binding child to URL machine. | Child query includes machine ID; referenced contractor/contract/operator is consistent with machine, company and project. |
| Machinery supplies and settlements | Source audit records relationship and scope gaps in recipient, machine, contractor, contract, stock and settlement references. | Supply issue, stock move, recipient, optional machine, contract, project and settlement are mutually consistent; claim application is exactly once. |
| Asset assignment | Asset update reportedly accepts `assignedToId` without proving employee relationship. | Employee and asset share company and allowed project/custody scope; assignment lifecycle is auditable. |
| Reports and aggregate reads | Some aggregate/record paths were identified for further scope proof. | Every underlying row and relationship is filtered before aggregation/export; no cross-project leakage through totals or child joins. |

These rows summarize previously recorded source-audit observations. They are not a substitute for fetching and reviewing the current handler and service implementation before a code change.

## 6. Required adversarial acceptance matrix

The future authorized implementation phase must add isolated PostgreSQL/API tests and browser tests for at least:

| Test ID | Scenario | Expected result |
|---|---|---|
| UP-01 | User with create permission supplies another company's contractor/employee/machinery ID. | Denied; no file or database attachment created. |
| UP-02 | User has create but not edit permission and uploads against an existing record. | Denied. |
| UP-03 | Project-scoped user attaches a file to a record in another project. | Denied; no orphaned file. |
| UP-04 | Client supplies traversal strings, separators, encoded traversal or symlink-targeting identifiers. | Rejected; canonical path remains within private root. |
| UP-05 | Spoofed MIME, mismatched extension/signature, malformed image/PDF and polyglot payload. | Rejected or safely normalized under documented policy. |
| UP-06 | Oversized compressed image or extreme decoded dimensions. | Rejected within bounded CPU/memory/time. |
| UP-07 | Unauthenticated or unauthorized user requests a known attachment key. | Denied; no public bypass. |
| REL-01 | Child ID belongs to employee A but URL names employee B. | Read/update/delete denied; no mutation. |
| REL-02 | Child ID belongs to machine A but URL names machine B. | Denied; no mutation. |
| REL-03 | Same-company parent and child reference a different project's contract/employee/machine. | Denied unless an explicit approved company-wide relation permits it. |
| REL-04 | Child references a parent in another company despite individually valid IDs. | Denied by service validation and tenant-safe database constraints. |
| REL-05 | Parent relationship changes concurrently between authorization and write. | Transaction/locking or constraint prevents stale-scope mutation. |
| REL-06 | Bulk request contains a mix of authorized and unauthorized records. | Entire request follows documented all-or-nothing policy; no partial unauthorized mutation. |
| REL-07 | Read-only grant attempts edit, approve, post, reverse or delete. | Denied for each action. |
| REL-08 | User can edit but lacks approval/post authority. | Workflow transition denied. |
| REL-09 | Retry of upload association or settlement application occurs. | No duplicate attachment association, stock issue or financial posting. |
| REL-10 | Cross-project child is included in report/export aggregation. | Excluded or request denied; totals do not leak out-of-scope data. |

Tests must assert both the response and absence of side effects (file, row, journal, stock movement, audit event or partial transfer as applicable).

## 7. Remediation order when explicitly authorized

1. Re-fetch current route/service/helper sources and produce an endpoint-by-endpoint evidence table with exact permission and query predicates.
2. Define shared authorization helpers for parent-scoped child access without weakening existing fail-closed policies.
3. Fix entity-bound upload authorization and create-versus-update permission selection.
4. Replace request-derived storage paths with opaque private storage keys and canonical containment checks.
5. Add actual content validation, resource limits, private download authorization and orphan cleanup.
6. Bind nested child reads/writes to both child and parent identifiers and validate every referenced relationship.
7. Add company/project composite constraints only after schema-accurate profiling and compatibility review; do not assume a constraint is safe merely because source handlers currently validate it.
8. Add adversarial integration tests, then BFF contract and browser tests for actual consumers.
9. Run required isolated database, workspace, frontend and browser checks on the same intended code head; record exact run IDs and commit SHA.

This order is a future remediation plan, not permission to execute it under the current freeze.

## 8. Current disposition

- Upload source findings: documented; current-head handler/helper revalidation, runtime reproduction and fixes remain open.
- Nested-resource authorization: documented; exhaustive endpoint matrix and adversarial tests remain open.
- Private storage and download authorization: not proven complete by this review.
- Tenant-aware database constraints: design work exists in the separate tenant-safe relationship plan; schema implementation and validation remain open.
- Same-head CI/security verification: not established by this documentation artifact.
- A8: **HOLD / NOT APPROVED**.
- Phase B: **FROZEN**.

No migration 0038 or later migration was applied. No Phase B code, test, workflow or UI was changed. No production/legacy data was read or modified for this review.


## 9. Current-branch source revalidation — 2026-12-11

The following source files were fetched from the branch at documentation commit `d87c878b76a3c9cd19f80aae3cae5ac449c095b8`. This is a targeted source revalidation, not an exhaustive audit of every route in the repository. Blob SHAs are recorded so the evidence can be fetched again.

### 9.1 Confirmed route/helper observations

| Surface | Source evidence | Current finding |
|---|---|---|
| Employee leave create | `src/app/api/employees/[id]/leave/route.ts` (blob `909321a0db9a1e217cfdac24ba9504bb47e40758`) | GET resolves the employee with `buildAccessScope/withScope`; POST does not. POST creates `employeeLeave` directly using the URL `id`. |
| Employee leave approval | `src/app/api/employees/[id]/leave/[leaveId]/route.ts` (blob `e13ff884e628fc9fe863e5b2a64090c421311a3f`) | PATCH updates by `leaveId` alone, then writes an audit event against the URL employee `id`. It does not prove that the leave belongs to that employee or that the employee is in caller scope. |
| Employee contract create | `src/app/api/employees/[id]/contracts/route.ts` (blob `15fa3cf8886d4244572dcfbc61f437ba2c378fc6`) | GET scopes the employee before listing contracts; POST creates the child using URL employee ID without a scoped parent lookup. |
| Employee document metadata create | `src/app/api/employees/[id]/documents/route.ts` (blob `05d6916f027f528419acfd5401e424232729bfa6`) | GET scopes the employee; POST creates document metadata and audit event against URL employee ID without a scoped parent lookup. |
| Employee document binary upload | `src/app/api/employees/[id]/documents/upload/route.ts` (blob `f48b19803a608ac0a42c961958f2ae0690413c63`) and `src/lib/uploads.ts` (blob `4dc6e9bb53887f54bfe47e2f021504672e8ad5cd`) | Route checks `employees:documents:manage` but does not resolve the employee. Helper writes under `public/uploads/employees/{employeeId}` and returns a public URL. |
| Contractor ID image upload | `src/app/api/contractors/upload/route.ts` (blob `c4f5f68ad4c09c65004b7a7fe742a892d47a7d2c`) | Correctly chooses create vs edit permission based on whether contractorId is supplied, but does not visibly resolve that contractor under caller scope. The ID is used in a public filesystem path. |
| Machinery ID image upload | `src/app/api/machinery/upload/route.ts` (blob `deaafab70cbb48fd2e0514e550853b2062b02f65`) | Always requires `machinery:create`, including when machineryId is supplied. No scoped machinery lookup is visible. The supplied ID is used in a public filesystem path. |
| Employee ID image upload | `src/app/api/employees/upload/route.ts` (blob `ebd49e638bcd25f6ecf75bb4fae4a18743d3acb5`) | Always requires `employees:create`, including when employeeId is supplied. No scoped employee lookup is visible. The supplied ID is used in a public filesystem path. |
| Expense attachment upload | `src/app/api/expenses/upload/route.ts` (blob `25c1277395b9c93494c3496e5b4a43c8fcd2c5cd`) | Requires `expenses:create`, but accepts no expense ID and does not bind the uploaded file to a specific expense/draft. It trusts declared MIME, derives extension from client filename, writes original bytes to public uploads and returns a public URL. |
| Shared employee/asset upload helper | `src/lib/uploads.ts` (blob `4dc6e9bb53887f54bfe47e2f021504672e8ad5cd`) | Enforces byte-size and declared-MIME allowlists; does not visibly inspect PDF signature or verify MIME against decoded content. Employee IDs are path segments. Files are public. |
| Upload-serving catch-all | `src/app/uploads/[...path]/route.ts` (blob `3dec8a4f2468b1133cbaca8519a6d431dcd1ec0c`) | Has a lexical resolved-path containment check and blocks the tested traversal pattern, but serves files without authentication/parent authorization and sets public immutable caching. This is a public-file serving route, not private attachment authorization. |

### 9.2 Confirmed nested machinery-child controls and residual TOCTOU

Two previously broad audit statements need precision:

- `src/app/api/machinery/[id]/assignments/[assignmentId]/route.ts` (blob `7451b8536fe2c551357e37b3e36dc748b8c85033`) first scopes the machine and checks that the assignment's `machineryId` equals the URL machine ID.
- `src/app/api/machinery/[id]/daily-logs/[logId]/route.ts` (blob `3676c2393000fefcc1cd150eb9c830effdbe11a0`) uses a helper that scopes the machine and checks the daily log's `machineryId` against the URL ID.

These are positive parent-binding controls at the route pre-check. However, the subsequent service calls are made using only the child ID:
- `machinery-assignment.service.ts` (blob `28c74fde498b4c7fd835f118513ea8208fa62a78`) re-reads and updates assignment by assignment ID, with no parent ID or actor scope in the service signature.
- `machinery-log.service.ts` (blob `88de872db340c06f1b9c84906f30a2b0a0bb4649`) re-reads/updates/deletes the log by log ID; the service methods do not receive the scoped machine ID or actor scope.

The route pre-check makes simple child-ID substitution less likely to succeed, but the check and mutation are not one parent-qualified operation. A concurrent relationship change or a future caller that bypasses the route check could invalidate the assumption. The remediation target is to carry the authorized parent identity into the transactional service operation and bind the mutation predicate to both IDs (or lock/validate the parent-child relationship within the same transaction).

### 9.3 Test evidence and gaps

| Test file | What it actually proves | What it does not prove |
|---|---|---|
| `tests/api/assets-upload.test.ts` (blob `3676196f9766e5a0601c99ae6431870353c5d7d1`) | Image resize output, size limit, declared-type rejection, authentication; PDF test only checks that a string beginning with `%PDF` is saved. | It does not prove real PDF parsing/signature validity, spoofed MIME rejection, private storage, scoped parent association or authorized download. |
| `tests/api/employee-uploads.test.ts` (blob `3c722f1ff845b8729ecdbad4aef4e883f9f6c6fc`) | Employee document/contract upload happy paths, image resize, declared-type/size rejection and a role-permission denial. Its PDF fixture is also a fake header string. | It does not test cross-employee/company/project IDs, private downloads, actual PDF validity, MIME/signature mismatch or path traversal. |
| `tests/api/uploads-catchall.test.ts` (blob `6e30853678f33dca00779f570cc3cbd585b6c57d`) | Existing file response, missing file, empty path and one traversal-shaped request returning 404. | It does not test authenticated access, parent authorization, symlink escapes, encoded/double-encoded paths, cache policy or access to another user's file. |

The source and tests were inspected, not executed in this review. Do not describe these test cases as newly passing CI evidence.

### 9.4 Corrected evidence disposition

- The earlier summary that machinery assignment/daily-log routes simply failed to bind child IDs to the URL parent was too broad. The current route handlers perform a scoped parent lookup and child-parent comparison. The remaining concern is service-level revalidation/atomicity after that pre-check.
- The employee leave, employee contract and employee document metadata POST/PATCH paths do contain the parent-scope gaps described above in the fetched source.
- Contractor image upload does distinguish create/edit permissions, but lacks a visible scoped parent lookup.
- Machinery and employee ID image uploads use create permission even when attaching to an existing ID.
- The upload-serving route does block one tested traversal pattern, but it is unauthenticated and publicly cacheable; that does not satisfy private attachment authorization.
- Existing upload tests are useful baseline tests, but their fake PDF fixtures and missing cross-tenant/private-download cases leave significant assurance gaps.

This targeted revalidation does not establish that the entire legacy API surface has been audited. Attendance, payroll, loans, cash/wallet transfers, asset assignment, contractor contacts/bank accounts, machinery downtime, supplies/settlements and aggregate exports still need their own exact-source pass.



## 10. Targeted current-source review — attendance, payroll, loans and wallets (2026-12-11)

A separate evidence artifact now records the exact files, blob SHAs, positive controls and gaps: [A8 attendance, payroll, loans and wallet security review](./phase-a8-attendance-payroll-loans-wallet-security-review.md).

The targeted pass confirmed:
- single and bulk attendance create paths accept employee IDs without first resolving the employee under caller company/project scope; bulk employee loading is unscoped. Existing attendance record edits/deletes have stronger scoped lookups.
- payroll list and adjustment list routes have employee-scope controls, but bulk approval, payment history, payment posting, allocations, audit reads, adjustment deletion, period-expense reads and expense reconciliation do not show consistent per-payroll/per-employee scope at the route/service boundary.
- payroll service methods such as approval, payment, line editing and project allocation load records by IDs without receiving a caller scope object; business-state and financial-integrity checks remain valuable but do not replace authorization.
- loan listing is scoped, while loan creation and ID-based editing do not visibly resolve the employee/loan under caller scope. Cash-transaction listing and ID-based reads/edits/deletes use scope, but create paths pass employee IDs to services without visible parent authorization.
- company-wallet transaction listing and two-sided wallet transfer access checks are positive controls. Employee-filtered wallet listing and wallet employee/user assignment arrays need same-company validation.

The detailed artifact distinguishes route-visible gaps from service-level questions and records the exact source blob SHAs. It is not an exhaustive review of loan repayment/transfer routes, all reports, or every test. Tests were not executed. No code, test, migration, workflow or database was changed.

**Disposition:** selected HR/finance source evidence is advanced; adversarial tests, complete endpoint inventory, remediation and same-head CI remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 11. Targeted current-source review — approvals, transfers and financial reads (2026-12-11)

A separate evidence artifact records the exact current-source files and blob SHAs: [A8 approvals, transfers and financial reads review](./phase-a8-approvals-transfers-and-financial-reads-review.md).

Confirmed observations:
- the generic approval queue queries multiple entity types after a user passes any one permission from the approval permission list; the model queries do not visibly add caller company/project scope;
- single and bulk generic approval actions check entity-specific permission, but load/update records by ID without visible per-record scope;
- employee-wallet reads and ledger reads do resolve employees through caller scope (positive controls). Employee transfer creation and employee-to-company-wallet transfer do not visibly resolve both parties/records through scope before invoking services;
- loan repayment delegates a loan ID to the service without a scoped loan lookup. The service reads loan by ID and its immediate-approval repayment effects are not visibly one atomic transaction;
- bulk employee financial summary, individual financial summary and statement routes have positive employee/aggregate scope controls;
- employee payroll nested route does not visibly scope-check URL employee or bind the body payrollId to that employee; reimbursement creation checks employee existence but not caller scope.

The artifact also records positive transactional company-wallet transfer legs and the required service/database invariants. This is targeted evidence, not an exhaustive approval-entity or report/test audit. Tests were not executed and no runtime files were changed.

**Disposition:** generic approval, employee transfer and selected financial-read evidence is advanced. Adversarial tests, remaining domain coverage, remediation and same-head CI remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 12. Targeted current-source review — reports, expenses, fuel and timesheets (2026-12-11)

A separate evidence artifact records the exact files and blob SHAs: [A8 reports, expenses, fuel and timesheets review](./phase-a8-reports-expenses-fuel-timesheets-review.md).

Confirmed observations:
- project-cost route scopes its component datasets; the project-cost summary has an unscoped employee query in its salary section, affecting employee salary rows/totals;
- contractor downtime, utilization and project-cost report routes pass machinery or contractor scopes into report services, and reviewed service queries apply those scopes;
- expense dashboard aggregates and expense listing use access scopes. Bulk expense create validates referenced employee/contractor/wallet visibility, and bulk delete scopes IDs and protects payroll-generated salary expenses;
- single expense create does not visibly validate all supplied employee/contractor/wallet references under caller scope, unlike bulk create;
- fuel usage GET is scoped; POST atomically checks stock and creates issue/settlement/usage rows but does not visibly validate contractor, machinery, linked expense and container relationships against caller scope;
- timesheet GET is scoped; POST loads contractor/machinery/contract references without visible scoped parent resolution. Claim create delegates to a dedicated service and requires service-level predicate review before disposition.

This is targeted source evidence; tests were not executed and no application code was changed. Positive controls and exact blob SHAs are recorded in the supporting artifact.

**Disposition:** selected operational report and construction operations paths are reviewed. Additional report/export routes and service-level claim predicates remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 14. Targeted current-source review — inventory master data, stock ledger and valuation (2026-12-11)

A separate evidence artifact records exact files and blob SHAs: [A8 inventory master data, stock ledger and valuation review](./phase-a8-inventory-master-stock-ledger-security-review.md).

The reviewed inventory routes/services do not carry visible caller company/project scope across item and warehouse master data, stock balances/cards, stock transaction reads, adjustments, reconciliation or valuation. The stock service contains important positive financial controls—append-only posted ledger, linked reversals, atomic balance/audit updates, negative-stock prevention, moving-average costing, paired transfers and idempotency—but these are not tenant authorization. The valuation service aggregates inventory balances and supply settlement recoverability globally. An explicit policy is needed for which catalog records may be global and which operational records must be company/project scoped.

The exact source and schema SHAs, relationship invariants and required tests are in the supporting artifact. Tests were not executed; no code or database was changed.

**Disposition:** inventory source evidence is documented. Machinery supplies/settlements, fuel transactions/containers and contractor payment paths remain for later passes. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 10. Employee nested-resource write parent-scope revalidation

Additional current-source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/employees/[id]/assignments/route.ts` | `4f8b0da8125f371bc622e3ae4fd05037016c52d2` |
| `src/app/api/employees/[id]/contracts/route.ts` | `15fa3cf8886d4244572dcfbc61f437ba2c378fc6` |
| `src/app/api/employees/[id]/leave/route.ts` | `909321a0db9a1e217cfdac24ba9504bb47e40758` |
| `src/app/api/employees/[id]/leave/[leaveId]/route.ts` | `e13ff884e628fc9fe863e5b2a64090c421311a3f` |
| `src/app/api/employees/[id]/documents/route.ts` | `05d6916f027f528419acfd5401e424232729bfa6` |
| `src/app/api/employees/[id]/contracts/upload/route.ts` | `1d201fdb875a6a3d371dcb2fef04aea25d438f8b` |
| `src/app/api/employees/[id]/documents/upload/route.ts` | `f48b19803a608ac0a42c961958f2ae0690413c63` |
| `src/app/api/employees/[id]/route.ts` | `82f8c64aa5626d6519a3953115251fb29f6c7012` |

### Positive controls

- Employee assignment, contract, leave and document GET routes resolve the parent employee under employee scope before listing child rows.
- Employee main GET/PATCH/DELETE resolve the employee under scope; delete checks linked financial records before mutation.
- Contract and document POST operations wrap child creation and employee audit event in a transaction.
- Leave PATCH wraps status update and audit event in a transaction.
- These GET/parent and transaction controls must be preserved.

### Confirmed gaps

- Assignment POST uses URL employee ID directly to create an employee-project assignment; it does not resolve the employee under caller scope. Project is accepted as free text and is not validated against an authorized project/company.
- Contract POST uses URL employee ID directly; it does not perform the scoped parent lookup used by GET. It records contract plus audit atomically, but parent employee scope and project/company membership must be checked inside the transaction.
- Leave POST uses URL employee ID directly without the scoped parent lookup used by GET. It accepts leaveTypeId without visible same-company validation.
- Leave PATCH updates by leaveId alone and writes audit against URL employee id. It does not prove the leave belongs to that employee or that employee is in caller scope; this is a child-parent mismatch and cross-employee update risk.
- Document metadata POST uses URL employee ID directly without scoped parent resolution. The transaction/audit behavior is positive but the parent authorization is missing.
- Contract and document binary upload routes still have no visible scoped employee resolution; their public-file storage and access controls are covered in Sections 1–9 of this review.

### Tests

The current API tests include employee uploads and general visibility scoping, but the inspected upload tests are happy-path/role/type/size focused. They do not show foreign employee IDs for contract/document metadata creation, assignment/leave creation, or leaveId-to-employee mismatch. No dedicated assignment or leave API test file was identified in the `tests/api` directory listing.

No tests were executed. This is a targeted source revalidation; add foreign employee, foreign project/leaveType, and mismatched leaveId tests before considering these routes tenant-safe.
