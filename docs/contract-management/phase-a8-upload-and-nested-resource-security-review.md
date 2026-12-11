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
