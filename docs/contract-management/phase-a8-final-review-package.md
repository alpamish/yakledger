# A8 — Final Phase A Evidence Reconciliation and Approval Package

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Latest documentation evidence head before this continuation:** `07d92a756f4257eedbae7779cd13a2cf3737ec08`  
**Code baseline used for source audits:** `96bc06b107fb18921c5fef343bb13167606d8e8c`  
**Consolidated blocker matrix commit:** `37610bcda36db44ed43efda152e8e26eb55d6c8a`  
**Package status:** **PREPARED — NOT APPROVED**  
**Execution authority:** Phase B is on hold. No new Phase B work, migration execution, production data operation, PR merge or broad frontend cutover is authorized by this package.

## 1. Executive decision

The Phase A audit register records A1–A7 as closed. The evidence supports closing the *audit and requirements-reconciliation checkpoints*, but it does not establish that all target implementation gaps have been fixed or that the whole ERP is production-ready.

**Recommendation: keep A8 pending and do not authorize Phase B yet.** The package is ready for owner review, but there are material evidence and governance issues to resolve before a defensible approval:

1. The historical Phase A audit contains Section 127, which records A8 as approved. The current owner instruction explicitly requires a fresh approval before Phase B. This package is the controlling execution record for the present review: the old approval statement is historical and must not be treated as current authorization.
2. Phase B B1 artifacts already exist on this branch: migration `0038_business_partner_foundation.sql`, its PostgreSQL integration test, a pre-0038 migration rehearsal in the Rust validation workflow, and a B1 implementation record. The B1 document says verification is pending. These are pre-existing artifacts, not work authorized by this package. Freeze them pending the owner's explicit decision; do not extend, run, merge, deploy or revert them automatically.
3. The current branch head `3df56191` has no GitHub status checks or check runs attached. The parent code baseline `96bc06b1` also has no attached checks in the queried GitHub status/check-run endpoints. Historical successful workflow runs remain useful evidence for their stated commits, but do not prove this branch head is green.
4. Several checkpoints closed at source-audit level while explicitly leaving implementation gates. Those gates must remain visible in the implementation roadmap and must not be represented as completed product capabilities.

## 2. Phase A checkpoint reconciliation

| Checkpoint | Audit disposition | Evidence and scope | Residual limitation |
|---|---|---|---|
| A1 — Engineering foundations | Closed | Phase 1A closure records native PostgreSQL/SQLx migration CI, locked Rust workspace checks/tests, frontend typecheck and Vitest. Historical runs: Rust 47674276296; frontend 47659930440. | Branch-level engineering foundation only; not production readiness. |
| A2 — Test database isolation | Closed | Sections 76–80 of the Phase A register record the unsafe test URL helper scan, required test-DB mode, isolated PostgreSQL CI execution and backup/restore verification. | Must be rechecked on any later code change; current branch head has no attached CI checks. |
| A3 — Legacy/frontend reconciliation | Closed at audit level | The A3 addendum committed as `3df56191` records direct legacy API consumers, BFF routing, legacy test groups and the preserve/replace/defer/unsupported matrix. The original audit sections 81–99 add detailed workflow and call-site crosswalks. | No broad UI/API cutover is approved. Legacy tests are not Rust parity tests. A3 documentation commit was not accompanied by CI, and the legacy Vitest suite was not executed as part of the addendum. |
| A4 — API/BFF/DTO migration audit | Closed at audit level | Original audit sections 100–119 map Rust routes, legacy clients, DTO and response-envelope differences, BFF routing, wallet contract gaps and narrow route fixes. The register cites Rust run 48720552161 and browser run 48720552128 for the wallet path correction. | Wallet is still not migrated end-to-end. Most contractor, contract, machinery, fuel, inventory and operational-asset consumers remain on legacy `/api` routes. Route-prefix presence is not endpoint parity. |
| A5 — Tenant/project/record/action authorization audit | Closed at source-audit level | Original audit section 120 records review of all 17 Rust route modules, permission/scope patterns, SQL predicates and composite tenant-safe FK candidates. | The audit itself says closure does not mean defects are fixed. Composite same-company relationship enforcement and the full adversarial implementation matrix remain release gates. |
| A6 — Posting/accounting/reconciliation audit | Closed at audit level | Original audit sections 121–122 record source-flow review, COA role conflicts, reconciliation gaps and required posting acceptance cases. | Closure is not accounting implementation sign-off. Missing supply accounting roles, COA mapping decisions and cross-domain posting/reversal/replay/concurrency tests remain gates. Historical `as_of` reconciliation is explicitly unsupported; current-state snapshots must not be described as historical reconstruction. |
| A7 — User requirements crosswalk | Closed at crosswalk level | Original audit sections 123–125 record confirmed requirements, cross-cutting rules, the generic main-contractor/subcontractor allocation scenario and acceptance IDs. | A requirement having a target disposition/test ID does not mean the feature or every acceptance test has been implemented and passed. |
| A8 — Final architecture review | **Pending fresh owner approval** | This package consolidates the evidence and unresolved gates. | No Phase B authority until the owner explicitly approves this package after reviewing the discrepancies and holds. |

## 3. Supporting phase evidence and limits

### 3.1 Security and tenancy — Phase 1B

The Phase 1B closure report records successful Rust/PostgreSQL and frontend workflows for JWT hardening, refresh-token rotation/replay, canonical identity, permissions, user lifecycle, BFF token separation and Rust project-scope controls. It also explicitly says full-system company/project isolation is not certified: key legacy Prisma financial models lack company/project dimensions, project-scoped users are deliberately denied from selected company-wide modules, and cross-store writes are compensating rather than distributed-atomic.

**A8 interpretation:** retain the fail-closed restrictions. Do not treat the Phase 1B workflow pass as proof that every legacy route or project-scoped business module is enabled safely.

### 3.2 Financial integrity — Phase 1C

The Phase 1C.1 report records implementation and CI verification for checked claim arithmetic, retention release/reversal integrity, contractor-advance FIFO concurrency, the AFN 1,000 receivable adjustment threshold, attendance policy, employee-advance FIFO/payroll dimensions and money/database bounds. It also explicitly preserves Prisma payroll until Rust salary-history parity is verified.

**A8 interpretation:** the named Rust financial invariants have meaningful test evidence, but payroll UI/data-source cutover and historical reconciliation remain separate gates. The `NOT VALID` amount-bound constraints require historical-row review before validation.

### 3.3 Backup/recovery/deployment — Phase 1D

The Phase 1D report records PostgreSQL backup/restore scripts, scratch-database restore validation, SQLite restore hardening and successful CI drills. It also lists operational gates not completed by CI: encrypted offsite backup storage and key recovery, agreed measurable RPO/RTO, installation of reviewed systemd templates in an approved window, and representative production-sized recovery drills.

**A8 interpretation:** source and CI restore validation is not operational disaster-recovery readiness. No production deployment or restore is authorized.

### 3.4 Company/projects/permissions/budgets — Phase 2

The Phase 2 report records substantial work in company settings import, project/member management, cost centers, budget versioning/approval/immutability, expense STOP/WARN/IGNORE controls, reversal and variance reporting. The Phase 2.5 report records successful integrated browser, Rust and frontend workflows on its cited code head, including 12 Playwright scenarios.

The Phase 2 report still identifies:
- an isolated-copy end-to-end AppSettings importer rehearsal as outstanding;
- the exhaustive permission/project-scope matrix as outstanding;
- protected read-only legacy project-string profiling and finance review as outstanding;
- project-ID backfill/dual-read as blocked until profiling is reviewed;
- budget create/approve UI work as incomplete in the recorded report.

**Evidence freshness limitation:** the Phase 2 reports cite code head `b6186a2d` and workflow runs 48381097808, 48381121917, 48381121782 and 48381121901. This A8 audit branch currently resolves to `3df56191` with parent `96bc06b1`; the cited Phase 2 runs are not checks attached to the current A8 branch head. Reconfirm the intended integration/base branch and current code head before using those runs as current-head acceptance.

## 4. Pre-existing Phase B artifacts — freeze and disposition

The branch tree at `3df56191` contains 38 SQLx migrations, ending with `0038_business_partner_foundation.sql`. It also contains:
- `backend/crates/api/tests/business_partner_foundation.rs`;
- workflow changes that rehearse migrations 0001–0037 on a disposable database, seed contractor/supplier rows, apply 0038 and assert identity/source-link behavior;
- `docs/contract-management/phase-b-business-partner-foundation.md`, which marks B1 as in progress and says CI verification is pending.

The B1 design itself contains important safeguards: no automatic merging by name/tax/phone/address, one unclassified partner per legacy profile, preserved contractor/supplier profile UUIDs and child FKs, role/source links, and same-company composite profile references. However, the migration changes the schema and backfills existing contractor/supplier rows when applied. It must not be treated as harmless documentation.

**Required handling now:**
1. Freeze the migration, test, workflow changes and B1 document exactly as found.
2. Do not run migration 0038 against any database, including a local or shared non-disposable database, as part of A8 review.
3. Do not add B2–B7 work, new APIs, UI, migration changes or B1 fixes.
4. Do not delete or revert the pre-existing artifacts automatically; record their origin and let the owner decide whether to retain, isolate or revert them after review.
5. Before any future B1 execution, require explicit approval, fresh branch-specific CI, a clean pre-0038 disposable PostgreSQL rehearsal, rollback/restore proof, and preservation checks for all profile IDs and child-FK counts.

This package does not retroactively authorize the prior B1 artifacts.

## 5. Consolidated A8 blockers and conditions

| ID | Area | Required evidence/decision before approval or later release | Severity |
|---|---|---|---|
| A8-01 | Approval authority | Owner explicitly resolves the historical Section 127 approval statement and approves or rejects this fresh A8 package. | **Approval blocker** |
| A8-02 | Phase B freeze | Record the disposition of pre-existing B1 migration/test/workflow artifacts; keep all B work frozen until explicit approval. | **Approval blocker** |
| A8-03 | Branch/CI provenance | Establish the authoritative branch and code head. Run required Rust/PostgreSQL, frontend and browser workflows on the same intended head; capture check-run IDs and results. | **Approval blocker** |
| A8-04 | Tenant integrity | Convert A5 composite-FK candidates and parent/child same-company rules into a reviewed implementation/test plan. Keep project-scoped users fail-closed where project filtering is not implemented. | Security/release gate |
| A8-05 | Accounting policy | Resolve account roles for contractor receivables/advances, recoverable supplies, inventory/fuel consumption, accumulated depreciation and shared AP/payable control accounts. Test posting, partial/full settlement, reversal, replay and concurrent duplicates against both subledger and GL. | Financial release gate |
| A8-06 | Historical reconciliation | Keep historical `as_of` unsupported until event history can reconstruct it. Review historical rows under NOT VALID constraints before validating them. | Financial release gate |
| A8-07 | Legacy parity | Preserve legacy Prisma/UI behavior until method-level Rust DTO, permission, scope, idempotency and browser acceptance evidence exists. Wallet, inventory, machinery, fuel, supplies, operational assets and uploads remain blocked for broad cutover. | Migration gate |
| A8-08 | Project/settings migration | Complete isolated-copy AppSettings preview/apply/conflict rehearsal; complete protected read-only project-string profiling and finance review before any project-ID backfill. | Migration gate |
| A8-09 | Permission matrix | Complete the exhaustive company/project/record/action/workflow matrix, including nested child resources and negative cross-tenant/project tests. | Security/release gate |
| A8-10 | Disaster recovery | Approve offsite encryption/key recovery, RPO/RTO, systemd deployment window and production-sized recovery drill before production readiness is claimed. | Operations gate |
| A8-11 | AI assistant | Keep as a separate workstream: bottom-right dialog, read-only permission-gated access, audit, bounded results and injection/tenant-scope tests; no AI writes or approvals. | Separate product/security gate |
| A8-12 | Legacy source data | Treat `custom.db` only as a possible selective legacy source, never as the final schema or runtime database. No source mutation or production importer run without a separate approved rehearsal and migration plan. | Migration gate |

## 6. Architecture baseline proposed for owner confirmation

The Phase A records consistently support the following target boundaries:

1. YakLedger / YakLedger + NextErp remains independent from YakAssist.
2. Next.js remains the frontend; Rust/Axum and PostgreSQL/SQLx are the target backend/data platform; Prisma remains a compatibility path until feature parity and cutover evidence exist.
3. `custom.db` is a legacy source only, not the final ERP database/schema.
4. Company ownership, project scope, record authority, action permission and workflow authority are distinct authorization dimensions.
5. Financial and stock postings are immutable, idempotent and reversible only through linked compensating records.
6. Business Partner identity may support independent contractor and supplier roles; no automatic identity merge is allowed.
7. Contract participation/share, measured work, certification, claim posting, payable and payment are separate concepts with explicit share bases.
8. Consumables, fuel-container stock, durable fixed assets and returnable custody are distinct linked domains.
9. Wallet instrument, custody/ownership, holder, user/employee grants and opening-balance accounting are separate dimensions.
10. Dari/RTL and English/LTR output, including the required formal PDF/report set, remain release acceptance requirements.
11. AI assistance is a permission-gated read-only bottom-right dialog, not a separate unrestricted data path.
12. Native PostgreSQL/isolated tests remain the validation approach; no Docker requirement is introduced.

These are proposed as the architecture baseline for review. They do not authorize implementation.

## 7. A8 approval checklist

A8 should be approved only after the owner has reviewed and explicitly resolved:
- [ ] the historical Section 127 approval versus the current hold instruction;
- [ ] the pre-existing B1 artifacts and their freeze/disposition;
- [ ] the authoritative branch/head and same-head CI evidence;
- [ ] the residual security, accounting, migration and operational gates in Section 5;
- [ ] the architecture baseline in Section 6.

**Current recommendation: HOLD A8 — NOT APPROVED.** This is not a rejection of the architecture. It is a decision not to grant Phase B authority while the historical approval conflict, pre-existing B1 work and current-head verification remain unresolved.

## 8. Explicit authorization boundary

Until the owner sends a new, explicit approval of A8:
- Phase B remains frozen.
- Do not apply migration 0038 or any later migration for this workstream.
- Do not add or modify Phase B schema, API, tests, UI or import logic.
- Do not deploy, import production data, modify `custom.db`, or switch legacy frontend consumers to Rust. PR #1 is a separate Phase 1C pull request and is not part of this A8 approval boundary; see the CI/provenance addendum.
- Continue only with Phase A review corrections and documentation that do not implement Phase B.

**This document is an approval package, not an approval.**


## 9. Phase A evidence reconciliation update

This section supersedes any earlier status in this package that described the following evidence items as wholly pending without distinguishing source documentation from runtime/data-dependent completion.

### 9.1 New Phase A evidence artifacts

| Evidence item | Artifact | Disposition |
|---|---|---|
| Permission/project-scope matrix | [A8 permission and project-scope matrix](./phase-a8-permission-project-scope-matrix.md) | Source policy consolidated; adversarial runtime tests and legacy fixes remain open |
| Accounting/COA reconciliation | [A8 accounting and COA reconciliation](./phase-a8-accounting-coa-reconciliation.md) | Source defects confirmed; finance policy sign-off and implementation tests remain open |
| AppSettings importer rehearsal | [A8 AppSettings rehearsal disposition](./phase-a8-appsettings-import-rehearsal-disposition.md) | Synthetic DB/HTTP tests exist; populated-source rehearsal blocked by empty supplied snapshot |
| Project-string reconciliation | [A8 project-string reconciliation disposition](./phase-a8-project-string-reconciliation-disposition.md) | Read-only tooling and policy recorded; populated-data profile blocked by empty supplied snapshot |
| Disaster recovery | [A8 disaster-recovery readiness assessment](./phase-a8-disaster-recovery-readiness-assessment.md) | Backup/restore implementation and historical CI evidence recorded; operational DR approval remains open |

### 9.2 Updated status of outstanding Phase A work

1. **Permission/project-scope evidence:** documentation matrix is now prepared. It is not runtime-complete; SEC-SCOPE cases, composite-FK coverage and legacy defects require implementation and tests in an authorized phase.
2. **Accounting/COA:** source-level reconciliation is complete. Contractor advance/receivable account alias, ExpensePayable/Supplier AP mapping, accumulated-depreciation normal balance, silent missing-role omission and false historical as-of behavior are confirmed source findings. Finance decisions and code corrections remain open.
3. **AppSettings:** synthetic fixture and PostgreSQL/HTTP tests exist in source. The supplied `custom.db` snapshot has zero AppSettings rows, so a populated source-faithful rehearsal cannot be performed. A populated sanitized export is required.
4. **Project strings:** ten known source fields and read-only matching tooling are documented. The supplied snapshot has zero rows and no legacy Project table; frequency/exposure/candidate mapping and financial review cannot be completed until a populated sanitized export is supplied.
5. **Disaster recovery:** scripts, scratch-only restore path, systemd templates and historical CI drill are recorded. Offsite encryption/key recovery, RPO/RTO, approved systemd installation and production-sized restore evidence remain open.
6. **Same-head CI:** the new commits in this appendix are documentation-only and have no CI runs attached. The latest recorded historical passing backup/restore workflows refer to commit `8346ac5c3408be03fbb0f5e5ff9a9720b14fca86`; they are not current-head checks. The previously recorded Rust failure on `6887aa5582cac6ac5701a0c495bc8efa33dad4a8` remains unresolved as evidence until a same-code-head verification is completed.
7. **A8 approval:** still requires a fresh explicit owner decision. Historical Section 127 approval is not current execution authority under the user's later hold instruction.

### 9.3 Latest documentation evidence head

The Phase A evidence artifacts were committed sequentially on `phase2a/contractor-contract-management`. The latest documentation evidence head before the consolidated blocker matrix was `377c344e01997c8a0ac0ff013a302d9ba1752df4`. Since the earlier A8 package revision, sequential documentation-only source revalidations have covered fuel/supplies, approvals, reports, asset/machinery nested resources, loans/wallets, payroll, employee financials and directory, settings/access/auth/BFF, attendance/timesheets, contracts/claims, inventory, expenses and contractor/machinery root routes. The consolidated blocker matrix is `37610bcda36db44ed43efda152e8e26eb55d6c8a`.

These are documentation-only commits. No source-code implementation, test execution or CI verification is implied. The reviewed source-code baseline remains `96bc06b107fb18921c5fef343bb13167606d8e8c`; no same-head code CI has been established.

### 9.4 Final A8 disposition

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

The source-level evidence reconciliation has advanced, but the remaining items are not all closable by repository documentation:
- finance-owner decisions are required for account policy;
- populated sanitized legacy source data is required for importer and project-string rehearsal;
- operational owner decisions and representative host/data are required for disaster recovery;
- same-code-head CI is required for verification;
- the owner must explicitly approve A8 before Phase B.

No Phase B migration, implementation, production import, deployment, PR merge, or frontend cutover is authorized by this update.


## 10. B1 artifact and CI provenance review

The B1 schema/migration/test/workflow artifacts have now been reviewed without executing migration 0038 or changing any Phase B files.

Detailed evidence: [A8 B1 artifact and CI review](./phase-a8-b1-artifact-ci-review.md).

Findings:
- The pre-0038 Business Partner backfill rehearsal passed on code commit `6887aa5582cac6ac5701a0c495bc8efa33dad4a8` (Rust validation run `48723180779`, step 11).
- Workspace metadata, `cargo check`, native PostgreSQL setup and SQLx migrations passed on that code commit.
- The Rust workspace test step failed: 42 passed, 2 failed. Both failures are claims tests whose contractor fixtures omit the now-required `business_partner_id`, causing PostgreSQL SQLSTATE `23502` before the intended test assertions execute.
- The browser acceptance workflow passed on the same code commit (run `48723180786`).
- The backup/restore drill was skipped because the Rust workspace test step failed.
- The documentation-only B1 review commit `54064b724d9921a7c3c4009124ea818a9c6848ef` has no CI run; it is not a code verification.

**Disposition:** B1 remains open. The narrow proposed remediation is to make the two claims test fixtures create valid same-company Business Partner, CONTRACTOR role and source-link records, then rerun targeted tests and full same-head Rust/browser/backup verification. This remediation has NOT been applied and requires separate authorization because Phase B remains frozen.

Do not weaken migration 0038's NOT NULL or same-company constraints to make incomplete fixtures pass. Do not rerun the B1 migration rehearsal until the freeze is explicitly lifted.


## 11. Tenant-safe relationship integrity plan

A further Phase A design artifact is now recorded: [A8 tenant-safe relationship integrity plan](./phase-a8-tenant-safe-relationship-integrity-plan.md).

It converts the source-level tenant/project findings into:
- relationship-family invariants for company, project, partner, contract, claim, inventory, machinery/assets, procurement, wallets, journals and AI records;
- a schema-accurate implementation sequence that requires inspecting real migrations and write paths before selecting constraints;
- read-only profiling before any constraint validation or data repair;
- guidance for composite tenant-qualified foreign keys, transactional validation and fail-closed authorization;
- adversarial tests for cross-tenant, cross-project, forged-parent, TOCTOU, bulk, export and idempotency cases.

**Evidence boundary:** this is a design/review artifact only. It does not prove that composite foreign keys exist across the schema, that runtime authorization is complete, or that any adversarial test has passed. No migration, application code, test, workflow or database was changed or executed for this artifact.

The new document was committed as `5fc4c42d1356614cc200d1d6ad5be9444d8ad95f`. The branch now points to this documentation commit; the historical code CI results listed above remain tied to their original code commits. There is no claim of same-head code CI verification.

### Updated A8-04 disposition

The tenant-integrity design-plan deliverable is now prepared. A8-04 is **partially satisfied at documentation/design level only**. Schema-accurate relationship mapping, historical-data profiling, implementation, migration rehearsal, and the SEC-SCOPE/REL-TENANT runtime tests remain open and require separately authorized work.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 12. Legacy security findings disposition

A further Phase A evidence artifact is now recorded: [A8 legacy security findings and remediation disposition](./phase-a8-legacy-security-findings-disposition.md).

It consolidates the source-audited legacy security findings into prioritized groups:
- view-only record grants entering mutation scopes;
- generic approval queue/action/bulk operations lacking consistent record/project scope;
- employee, payroll, attendance, loan, cash and wallet operations accepting parent IDs without sufficient caller-scope validation;
- access-grant enumeration/revocation without consistent owner/manage authority;
- child IDs not consistently bound to their nested parent;
- machinery-supply scope and relationship gaps;
- entity-bound upload parent authorization and storage-path/content validation gaps;
- asset and report/aggregate relationship-scope risks.

It also records positive controls to preserve, the direct legacy `/api/*` versus explicit BFF boundary, and the remediation/test order.

**Evidence boundary:** this is a consolidation of existing A5/A3 source-audit findings, not a fresh exhaustive handler re-audit or runtime reproduction. It does not establish that every listed issue is exploitable in every deployment, that fixes have landed, or that security tests have passed. No runtime code, migration, test, workflow or database was changed or executed.

The new document was committed as `ee865d89efe8f2cfbf7173a1cf6d46c5162bc584`. This is a documentation-only commit and does not provide same-head code CI evidence.

### Updated A8-09 / security disposition

The legacy security findings and remediation-priority artifact is prepared. The documentation portion of the security reconciliation is advanced; the underlying legacy defects, adversarial tests, upload verification, and same-head security CI remain open. A8 remains **HOLD / NOT APPROVED** and Phase B remains **FROZEN**.


## 13. Upload and nested-resource security review

A further Phase A evidence artifact is now recorded: [A8 upload and nested-resource security review](./phase-a8-upload-and-nested-resource-security-review.md).

The review consolidates previously recorded source-audit findings into:
- upload endpoint concerns for contractor, machinery, employee, employee-document/contract and expense attachments;
- storage-path containment, opaque identifiers, private storage, actual content validation, decoded-image limits, atomic persistence and authorized download requirements;
- parent-child binding, company/project inheritance, reference consistency, action separation, workflow authority and TOCTOU invariants;
- an adversarial acceptance matrix covering cross-tenant uploads, create-versus-update permissions, path traversal, spoofed files, nested child-ID substitution, bulk operations and report leakage;
- a remediation sequence that is explicitly deferred until authorization is granted.

**Evidence boundary:** this is a consolidation of existing Phase A source findings, not a fresh exhaustive handler/helper re-audit or runtime reproduction. It does not prove that every recorded issue remains present at the current branch head, that every route is exploitable, that private storage/download controls are absent, or that any remediation/test has passed. Each route and helper must be revalidated before implementation. No runtime code, migration, test, workflow or database was changed or executed.

The review document was committed as `1632914f0b55f34f59930f49f254b8d4bfdb2767`. This is a documentation-only commit and provides no same-head code CI evidence.

### Updated security disposition

The upload/nested-resource evidence checklist is prepared. Current-head source revalidation, the exhaustive endpoint matrix, private-storage/download verification, adversarial tests and any legacy security remediation remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

No migration 0038 or later migration, Phase B implementation, production import, deployment, PR merge or frontend cutover is authorized.


## 14. Targeted current-source security revalidation

The upload/nested-resource review has been advanced from a consolidation of earlier audit notes to a targeted fetch of current branch source files and their corresponding tests. The evidence is recorded in [A8 upload and nested-resource security review, Section 9](./phase-a8-upload-and-nested-resource-security-review.md).

Confirmed source observations include:
- employee leave creation and approval, employee contract creation, employee document metadata creation and employee binary upload do not consistently resolve the URL employee through caller scope;
- contractor image upload distinguishes create/edit permission but does not visibly scope-check the contractor ID;
- machinery and employee image upload routes use create permission even when an existing entity ID is supplied;
- expense upload trusts declared MIME/filename extension, writes to public storage and does not bind the upload to a specific expense;
- the upload-serving catch-all has a lexical traversal guard and one traversal test, but serves files without authentication or parent authorization and applies public immutable caching;
- current machinery assignment and daily-log routes do perform scoped machine lookup and compare child-to-parent IDs before calling services. The services then re-read/mutate by child ID alone, leaving a service-boundary/TOCTOU hardening requirement rather than the earlier blanket claim that route-level parent binding was absent;
- existing upload tests cover basic happy paths, size/type checks and a simple traversal case, but use fake PDF header fixtures and do not establish private-download or cross-tenant attachment protection.

**Evidence boundary:** source files and test files were fetched and inspected; none of these tests were executed. This is a targeted route/helper review, not an exhaustive audit of all employee, payroll, wallet, asset, machinery, supply or report endpoints. No application code, migration, test, workflow or database was changed or executed.

The source review update was committed as `de3c5db69a8fad58674ff61e48f59ef6ee0cb185`. It is documentation-only and provides no CI result.

### Updated security evidence status

A8-09 now has targeted current-source evidence for selected employee, machinery and upload paths, including both negative findings and positive parent-binding controls. The exhaustive route matrix, additional domain source passes, adversarial runtime tests, remediation and same-head CI remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 15. Attendance, payroll, loans and wallet source review

A further targeted Phase A artifact is now recorded: [A8 attendance, payroll, loans and wallet security review](./phase-a8-attendance-payroll-loans-wallet-security-review.md).

The current-source pass records both positive controls and residual concerns across attendance creation/bulk writes, payroll list/approval/payment/adjustment/reconciliation, employee loans and cash advances, and company wallets. Notable findings include unscoped employee IDs in attendance and financial create paths; payroll service methods that load records by ID without a caller-scope contract; payment, audit, allocation and reconciliation routes without consistent per-record scope; and wallet assignment arrays requiring same-company validation. Existing scoped list/read/update paths and the two-wallet transfer access check are also recorded for preservation.

**Evidence boundary:** exact handlers and selected service files were fetched and inspected, with blob SHAs in the supporting artifact. This is not an exhaustive loan repayment/transfer, report or test audit. Tests were not executed. No application code, tests, migration, workflow or database was changed. The artifact is documentation-only and provides no CI result.

### Updated security evidence status

The current-source review now covers selected upload/nested-resource, attendance, payroll, loan, cash-advance and wallet paths. Remaining Phase A evidence includes loan repayment/transfer routes, generic approval endpoints, aggregate/report/export reads, other employee financial routes and exact associated test coverage. Runtime adversarial tests, legacy remediation and same-head CI remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 16. Generic approvals, employee transfers and financial reads

A further targeted Phase A artifact is recorded: [A8 approvals, transfers and financial reads review](./phase-a8-approvals-transfers-and-financial-reads-review.md).

This pass found that the generic approval queue queries several entity types after any one approval permission succeeds, without visible per-record scope in those model queries. Single and bulk approval actions do check entity-specific permission but do not visibly scope the target record. Employee-wallet reads/ledger and employee financial summary/statement have positive scope controls; employee transfer creation, employee-to-company-wallet transfer, loan repayment, nested employee payroll actions and reimbursement creation need additional caller-scope and parent-child binding. The supporting artifact also records positive transactionality in company-wallet transfer legs.

**Evidence boundary:** source handlers and selected service files were fetched and inspected with exact blob SHAs. This is not exhaustive approval-entity, report or test coverage. Tests were not executed. No application code, tests, migrations, workflows or databases were changed. Documentation only; no CI result.

### Updated security evidence status

Targeted current-source evidence now covers uploads/nested resources, attendance/payroll/loans/wallets, generic approvals, employee transfers and selected financial summary/statement paths. Remaining Phase A work includes broader approval/entity configuration review, reports/exports and other domains, test inventory/review, and completion of the endpoint-by-endpoint matrix. Runtime adversarial tests, remediation and same-head CI remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 17. Reports, expenses, fuel usage and timesheets

A further targeted Phase A artifact is recorded: [A8 reports, expenses, fuel and timesheets review](./phase-a8-reports-expenses-fuel-timesheets-review.md).

The pass found an unscoped employee query in the project-cost summary salary section. Reviewed contractor operations report routes pass machinery/contractor scope into their services; expense dashboard and list routes use scope; bulk expense create validates referenced entities and bulk delete scopes IDs. Single expense create does not visibly validate its referenced entities, while fuel usage and timesheet creation do not visibly resolve all related parents under caller scope before writing. Fuel stock/settlement/usage creation remains transaction-wrapped. Claim creation delegates to a dedicated service whose full relationship predicates remain to be reviewed.

**Evidence boundary:** source files and selected report service were fetched and inspected with exact blob SHAs in the supporting artifact. Tests were not executed. This is not exhaustive report/export or service coverage. No runtime code, test, migration, workflow or database was changed; documentation only, no CI result.

### Updated security evidence status

Targeted source evidence now includes selected reports, expenses, fuel usage and timesheets in addition to the earlier HR/finance/approval/upload reviews. Remaining Phase A work includes further service-level relationship checks, report/export route inventory, other domains (assets, machinery, inventory, fuel transactions, maintenance and procurement/supplies), exact associated test review and consolidation of the endpoint matrix. Runtime adversarial tests, remediation and same-head CI remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 19. Assets, machinery and maintenance

A further targeted Phase A artifact is recorded: [A8 assets, machinery and maintenance security review](./phase-a8-assets-machinery-maintenance-security-review.md).

The source pass records scoped asset/machinery list and detail controls, but finds unvalidated employee assignment references on asset create/update, unvalidated asset/operator references on asset-log creation, and no visible scoped contractor resolution on machinery creation. Nested daily-log/downtime routes scope-check the parent machine; daily-log contract relationship validation and downtime action permission require further work. Machinery financial and operational summaries use scopes in reviewed queries. Maintenance creation scopes the asset parent, while its maintenance row, asset status update and audit are separate writes.

**Evidence boundary:** targeted handlers were fetched and inspected with exact blob SHAs in the supporting artifact. Tests were not executed. Nested rates/assignments and service internals remain incomplete. No application code, tests, migration, workflow or database was changed; documentation only, no CI result.

### Updated security evidence status

Targeted source evidence now includes selected asset, machinery and maintenance paths. Remaining Phase A domains include inventory items/stock/transactions, fuel transactions/containers, machinery supplies/installations/settlements, contractor payments and the remaining asset/machinery child/service/test inventory. Runtime adversarial tests, remediation and same-head CI remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 20. Inventory master data, stock ledger and valuation

A further targeted Phase A artifact is recorded: [A8 inventory master data, stock ledger and valuation security review](./phase-a8-inventory-master-stock-ledger-security-review.md).

The current inventory routes/services do not carry visible caller company/project scope for item and warehouse master data, stock balances/cards, transaction reads, adjustments, reconciliation or valuation. The stock ledger service has valuable financial controls—append-only postings, linked reversals, atomic balance/audit updates, negative-stock prevention, moving-average cost, paired transfers and idempotency—which must be preserved. The valuation service aggregates inventory and supply settlement recoverability globally. The supporting artifact records the needed distinction between explicitly global catalog data and company/project-owned operational stock.

**Evidence boundary:** selected route, validation and service files were fetched and inspected with exact blob SHAs. Tests were not executed. The nested transaction detail route was not resolved and remains unreviewed. No runtime code, test, migration, workflow or database was changed; documentation only, no CI result.

### Updated security evidence status

Inventory master-data, stock ledger, adjustments and valuation are now included in targeted Phase A source evidence. Remaining domains include fuel transactions/containers, machinery supplies/installations/settlements, contractor payments and the remaining inventory detail/test coverage. Runtime adversarial tests, remediation and same-head CI remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 21. Targeted current-source review — fuel transactions, containers, machinery supplies, installations, settlements and contractor payments (2026-12-11)

A further Phase A artifact is recorded: [A8 fuel, supplies, settlements and contractor payment security review](./phase-a8-fuel-supplies-settlements-security-review.md).

The current-source pass confirmed positive controls to preserve: scoped fuel transaction/container reads for ordinary scoped users; machinery-scoped fuel summaries and variance; non-negative fuel stock checks; transaction-wrapped fuel issue/purchase/settlement creation; stock-ledger idempotency and reversal; billable-supply and company-owned machinery restrictions; draft-claim settlement state checks; and atomic contractor payment, wallet, expense and ledger posting.

Residual findings include fuel transaction create references (asset/container/contractor/machinery/wallet) without visible caller-scope resolution; broad content-reference access that bypasses ordinary asset/fuel-transaction scope and needs strict role-policy confirmation; machinery-supply services and list/detail/installations/settlement queries without caller scope; unscoped service-level supply/settlement/claim relationship loads; and contractor payment service methods that re-read related rows by ID without a scope contract. Contractor payment routes do have positive contractor scope checks, but the service and allocation/reversal paths still need tenant-safe relationship enforcement.

The supporting artifact records exact paths and blob SHAs, distinguishes positive controls from gaps, and lists required cross-tenant, cross-project, idempotency, reversal and settlement tests.

**Evidence boundary:** source files were fetched and inspected; tests were not executed. Nested mutation action routes, fuel/stock helper internals, remaining settlement mutation callers and the full associated test inventory remain open. No runtime code, test, migration, workflow or database was changed. Documentation only; no CI result.

**Disposition:** fuel, machinery supplies, installations, settlements and contractor payment source evidence is advanced but not closed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 22. Fuel/supply nested-action, helper and test reconciliation

The supporting [fuel, supplies, settlements and contractor payment review](./phase-a8-fuel-supplies-settlements-security-review.md) was extended with a follow-up pass over nested supply actions, fuel transaction detail/update/delete, fuel stock/financial-summary endpoints, fuel stock helpers, settlement helpers, contractor payment reverse/allocation routes and four related API test files.

Additional findings: supply reverse/install actions invoke ID-based service methods without visible scoped parent resolution; fuel transaction PUT scopes the existing row but does not visibly validate replacement relationship IDs; the fuel stock helper and container-specific stock metadata lookup do not accept/apply tenant scope; and fuel transaction PUT commits source/usage changes before settlement synchronization, allowing a possible partial state if the later sync rejects. Contractor payment reverse/allocation routes scope the payment, while their service methods still re-read child/payment/claim records by ID without a scope contract.

The inspected tests cover important stock arithmetic, billing/settlement lifecycle, purchase-expense-wallet linkage, supply issue/install/reversal and permission behavior. The reviewed test names/content do not show cross-company/project ID isolation, concurrent settlement/edit/reversal, or unauthorized aggregate-read coverage. Tests were inspected only, not executed.

**Evidence boundary:** exact file blob SHAs and test coverage observations are recorded in the supporting artifact. The fuel financial-summary query audit and some report/action call sites remain open. No code, tests, migrations, workflows or databases were changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 23. Fuel summary and contractor-payment test reconciliation

The follow-up source pass resolved the fuel financial-summary query question: the route scopes its fuel transaction dataset and its machinery enrichment separately; the average-unit-price aggregation is also fuel-transaction scoped. These controls are recorded as positive evidence. The machinery-supply consumption report remains unscoped because its service aggregation has no caller-scope parameter.

The test inventory was expanded to include contractor financials, contractor compliance and payroll payment tests. Contractor financials has a positive watcher out-of-scope test for payment detail (404), in addition to payment idempotency, allocation, reversal, wallet credit-back and insufficient-balance coverage. Preserve this regression test. It does not prove all service-level or child-ID paths safe. Machinery-supplies tests still lack explicit cross-company/project scope cases in the inspected test set. No tests were run.

**Evidence boundary:** source/test files were fetched and inspected; exact blob SHAs and findings are recorded in the supporting review. No runtime code, tests, migration, workflow or database changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 24. Generic approvals queue and mutation revalidation

A separate targeted artifact is recorded: [A8 generic approvals security revalidation](./phase-a8-generic-approvals-security-revalidation.md).

The current approvals queue requires any one configured approval permission, then queries nine entity collections without visibly applying each entity's own permission and company/project row scope. The entity filter narrows query selection but does not add the missing entity policy. Single and bulk mutations do require each entity's configured permission, but load target rows by ID without visible caller-scope resolution. Their transaction-wrapped audit and wallet effects are positive controls to preserve. Contractor claims use their specialized posting service. Bulk approval has a sequential partial-success response contract that needs explicit tests.

**Evidence boundary:** the queue, single/bulk mutation handlers and entity/wallet-effect configuration were fetched and inspected; exact blob SHAs and remediation/test requirements are in the supporting artifact. Tests were not executed. No runtime code, test, migration, workflow or database changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 25. Reporting and dashboard scope reconciliation

A further Phase A artifact is recorded: [A8 reporting and dashboard scope reconciliation](./phase-a8-reporting-dashboard-scope-reconciliation.md).

Positive controls: the seven contractor portfolio reports pass contractor scope into their shared service; contractor financial report, contractor dashboard, machinery summary and expense dashboard apply the appropriate row/aggregate scopes. Their existing restricted-WATCHER and report reconciliation tests are recorded for preservation.

Residual findings: project-cost summary still reads all employees without visible employee scope for salary details/accrual; contractor dashboard and machinery contractor-summary use unscoped contractor enrichment lookups after deriving IDs from scoped datasets; machinery-supply consumption remains unscoped at service level. The supporting artifact includes exact source/test blob SHAs and test coverage. Tests were not executed; export/CSV/PDF routes remain outside this targeted pass. No runtime code, tests, migrations, workflows or databases were changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 26. Asset/machinery nested-resource revalidation

A separate targeted artifact is recorded: [A8 asset and machinery nested-resource revalidation](./phase-a8-asset-machinery-nested-resource-revalidation.md).

Positive controls include scoped machinery parent lookups, child-to-parent binding in assignment/daily-log/downtime routes, scoped machinery rates, scoped asset-log reads/updates/deletes, scoped maintenance reads and asset-parent validation on maintenance create, and scoped asset/machinery dashboards. Existing machinery-ops tests cover assignment/log/downtime lifecycle and a restricted watcher.

Residual gaps: assignment and daily-log create/edit accept contractor/contract references resolved by ID without visible caller scope or complete same-company/project binding; child services re-read by ID after route checks; asset-log create does not visibly scope-check asset/operator references; maintenance record/status/audit writes are separate; work-hours report enrichment has unscoped contractor/rate lookups. The supporting artifact records exact source/test blob SHAs and required tests.

**Evidence boundary:** source/test files were inspected, not executed. The complete asset-log/maintenance test inventory remains open. No runtime code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 27. Generic approvals and asset/machinery test inventory reconciliation

The generic approvals artifact now includes the current approvals test inventory: list tests cover pagination/authentication; bulk tests cover payload, counts, already-approved skips and audit rows; neither inspected file provides entity-permission isolation or cross-company/project scope cases. Contractor financials tests cover specialized claim approval and exactly-once posting but do not close generic approval scope.

The asset/machinery nested-resource artifact now records the complete `tests/api` directory inventory: no dedicated asset-log or maintenance API test file is present in that directory; visibility-scoping tests cover timesheets, fuel usage and employee financial reads, not asset logs/maintenance; machinery-ops is the principal nested machinery suite and includes a restricted watcher case. Repository-wide test inventory remains necessary; these observations do not assert no tests exist outside `tests/api`.

All referenced tests were inspected, not executed. No runtime code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 28. Employee loans, cash transactions and wallet transfer security review

A separate artifact is recorded: [A8 loans, cash transactions and wallet security review](./phase-a8-loans-cash-transactions-wallet-security-review.md).

Positive controls include scoped loan/cash transaction/employee-wallet reads, contractor-scoped advances, transaction-wrapped approved loan disbursement, dual permission checks and atomic employee-to-company-wallet transfer, and paid-advance deletion protection.

Residual findings: loan creation, edit and manual repayment do not visibly resolve employee/loan IDs under caller scope; manual repayment splits cash-row creation, loan balance reduction and wallet recomputation across operations; cash transaction creation accepts employee/wallet IDs without visible scope validation; employee-to-employee transfer does not visibly scope either employee; and employee-to-company-wallet transfer checks permissions but not scoped employee/wallet ownership. Existing loan/cash advance/transfer tests cover core lifecycle behavior but not the cross-company/project ID and repayment fault-atomicity cases. Exact blob SHAs and test references are in the supporting artifact.

**Evidence boundary:** source/test files were inspected, not executed. Contractor advance service call sites and the complete wallet-service public-method caller inventory remain open. No runtime code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 29. Company wallet and contractor advance service reconciliation

The loans/wallet supporting artifact now includes company-wallet routes/services and contractor-advance service paths. Positive controls: wallet detail/fund/adjust/deactivate/transfer check user access; transfer checks both wallets; transaction listing restricts to allowed wallet IDs; ledger deductions validate active wallet and sufficient balance; contractor advance expense, wallet deduction, advance, ledger and audit writes are atomic.

Residual findings: wallet create/update can assign employee/user IDs without visible caller-scope validation; the employee-filtered wallet list does not first scope-check the requested employee and can return globally unassigned wallets; service wallet mutations rely on route access checks rather than carrying caller authorization; contractor advance create does not visibly validate contractId against contractor/project or walletId against wallet authorization; write-off service re-reads advance by ID without a scope contract. The supporting document records exact source SHAs and test limitations. No tests were run.

**Evidence boundary:** source/test files were inspected only. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 30. Payroll lifecycle, export and nested-route scope review

A new Phase A artifact is recorded: [A8 payroll lifecycle and export scope review](./phase-a8-payroll-lifecycle-and-export-scope-review.md).

Positive controls: payroll list/generation/export/summary use employee scope; adjustment list is employee-scoped; bulk approval caps and deduplicates IDs and only selects DRAFT rows; approval/payment separation and partial payment accounting tests are present.

Residual findings: payroll line PATCH ignores URL payroll ID and edits by body lineId without binding it to the scoped payroll; payroll detail delete, employee-nested payroll GET/approve/revert, adjustment delete, bulk approval, reconciliation, period-expenses, allocations, audit and payment-history/payment mutation routes do not visibly apply employee/payroll scope. Payroll service methods need a separate full review and actor-scope contract. Exact route/test blob SHAs and test gaps are in the supporting artifact.

**Evidence boundary:** routes/tests were inspected, not executed; the HR service and reconciliation service inventory remains incomplete. No runtime code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 31. Payroll HR-service and reconciliation service verification

The payroll artifact now includes the full service-level review for `hr.service.ts` and `payroll-reconcile.service.ts`. It confirms that payroll delete, approval, revert and payment services have important financial safeguards and transaction boundaries (including compensating journal reversals, preservation of payment history, chronological partial-payment allocation, wallet deduction and cash/expense/accounting writes). Those must be preserved.

It also confirms that these service methods load payroll, line, adjustment, allocation and employee records by ID without a caller employee-scope contract. Period-expense aggregation and payroll reconciliation likewise accept arbitrary employee/payroll IDs or operate globally. Adjustment deletion has a multi-step delete/audit/recalculation sequence that is not one transaction. Reconciliation is idempotent and dry-run capable, but currently has no actor scope and can run across all candidates.

Exact service blob SHAs and method-by-method evidence are in the supporting artifact. No tests were executed; other HR service functions remain outside the current pass. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 32. Employee financial profile and reimbursement scope review

A new artifact is recorded: [A8 employee financial profile and reimbursement review](./phase-a8-employee-financial-profile-reimbursement-review.md).

Positive controls: financial summary, statement, salary-history GET, employee audit and reimbursement GET resolve employee under scope; expense detail routes scope expense rows; reimbursement service validates expense ownership/approval/unpaid state and writes cash, wallet, reimbursement markers, accounting and audit inside one transaction. The reimbursement GET out-of-scope test is a positive regression case.

Residual findings: salary-history POST does not scope-check employee before service call; reimbursement POST uses unscoped employee lookup and a COMPANY_WALLET wallet ID without visible wallet authorization. Existing tests do not cover these POST foreign employee/wallet cases. Exact source/test SHAs and remediation requirements are in the supporting artifact. Tests were not executed.

**Evidence boundary:** source/test files were inspected only. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 33. Employee nested-resource write parent-scope revalidation

The existing [upload and nested-resource security review](./phase-a8-upload-and-nested-resource-security-review.md) now includes a current-source revalidation of employee assignment, contract, leave and document routes. Their GET routes scope the parent employee; their write routes do not consistently do so. Assignment, contract, leave and document metadata POST handlers use the URL employee ID directly. Leave PATCH updates a leave by leaveId without proving it belongs to the URL employee. Contract/document create and leave update have transaction-wrapped audit behavior worth preserving, but need scoped parent and relationship validation.

The supporting artifact records exact blob SHAs and the absence of foreign employee/child-parent mismatch tests in the inspected API test inventory. Tests were not executed. No runtime code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 34. Payment authorizations and company settings review

A new artifact is recorded: [A8 payment authorizations and company settings security review](./phase-a8-payment-authorizations-and-settings-security-review.md).

Payment authorizations have positive contractor-scoped list/create/update/revoke checks and compliance tests for receiver, amount, snapshots, idempotency, expiry and scoped visibility. Remaining issues are revoke/audit non-atomicity, missing visible audit on update, and mutation-after-precheck TOCTOU.

Company settings PUT and logo upload require settings:edit, but GET returns the full AppSettings row without authentication. Logo upload accepts SVG, trusts declared MIME and client filename extension, writes to public uploads, and does not update AppSettings in this handler. The supporting artifact records exact SHAs, test gaps and required remediation. Tests were not executed. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 35. Record-access grants and user administration review

A new artifact is recorded: [A8 record access and user administration security review](./phase-a8-record-access-and-user-admin-security-review.md).

Positive controls: legacy user create/update/delete routes are disabled; permission overrides require users:managePermissions and synchronize to canonical Rust with compensating rollback intent; grant creation validates supported entity types and calls the access-control helper.

Residual findings: grant GET exposes grant metadata for arbitrary entity IDs with only expenses:view and no record-scope check; grant creation does not validate grantee tenant/project membership and may allow delegated re-sharing through edit grants; grant DELETE can revoke any grant by ID with expenses:edit and no owner check; grant/revoke plus audit are separate writes. User directory GET returns all users and permission overrides under users:view; permission override dual-store compensation lacks durable recovery state and visible audit. Exact source SHAs and remediation/test requirements are in the supporting artifact. Tests were not executed. No runtime code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 36. Sync, authentication and backup endpoint review

A new artifact is recorded: [A8 sync, auth and backup security review](./phase-a8-sync-auth-backup-security-review.md).

Positive controls: legacy sync requires settings:edit and skips when using the direct remote DB; backup endpoint is admin-only with password reauthentication for restore; SQLite backup verifies integrity/checksum and restore validates archive/manifest containment, creates a guard backup and attempts rollback; login/session compatibility requires explicit identity mapping and live Rust session, and legacy middleware fails closed and restricts production legacy routes to the configured company-wide scope.

Residual findings: legacy sync uses process-local locking and whole-table local-to-Neon upserts without tenant mapping/conflict policy; it marks tables done despite row errors and advances lastSyncTimestamp after partial failure. Next backup API is SQLite-only and offsite uploader is local-only, so PostgreSQL relies on separate native scripts. Logout returns success even if Rust session revocation failed. Exact source/test SHAs and test gaps are in the supporting artifact. Tests were not executed. No runtime code, tests, migrations, workflows, databases or backups changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 37. BFF routing and refresh-token response review

The sync/auth/backup artifact now includes the BFF catch-all, route-prefix allowlist, refresh/logout handlers and admin identity/user proxy routes. Positive controls include explicit Rust route allowlisting, forwarding access cookies only to Rust, forwarding refresh cookies only to refresh/logout, separate Set-Cookie forwarding, live Rust super-admin checks for identity linking, same-origin mutation checks and canonical Rust admin forwarding.

**Critical finding:** BFF refresh includes the legacy JWT in the JSON response as `token: legacyToken`, exposing it to browser JavaScript despite the HttpOnly-only session design. Remove it from the response body and retain only the HttpOnly cookie; add a non-disclosure regression test. Additional open items include Origin-absent refresh CSRF policy, trusted proxy-header review and durable legacy/Rust compensation reconciliation.

BFF logout returns upstream failure status/502 while clearing cookies; the legacy auth logout route remains best-effort and reports success even if Rust is unreachable. Prefer BFF semantics. Exact blob SHAs and required tests are in the supporting artifact. No tests were executed; no code, tests, migrations, workflows or databases changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 38. Attendance, timesheets and leave-type revalidation

A new artifact is recorded: [A8 attendance, timesheets and leave-types security review](./phase-a8-attendance-timesheets-leave-types-security-review.md).

Positive controls: timesheet list/monthly summary and attendance list/detail/summary apply their respective scopes; attendance bulk refuses to overwrite an out-of-scope existing row; approved-state and payroll recalculation behavior is documented; hours/rate snapshots and bulk transaction behavior are preserved.

Residual findings: timesheet single/bulk create accept contractor/machinery/contract/rate IDs without visible company/project validation; timesheet approval loads and updates by ID without timesheet scope; timesheet update does not validate replacement relationships; attendance single/bulk create does not employee-scope-check new target employees; attendance day roster returns all active employees without employee scope; attendance summary should validate employee ID; leave-type reference data has no company/project scope and needs explicit global-vs-company policy. Existing attendance tests cover an out-of-scope update, but not foreign employee create or roster privacy; timesheet cross-scope CRUD/approval and leave-type scope tests were not found in the inspected API test inventory.

Exact source/test blob SHAs and remediation are in the supporting artifact. Tests were not executed. No runtime code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 39. Contract, contractor claim and supply-settlement relationship review

A new artifact is recorded: [A8 contracts, claims and supply-settlement scope review](./phase-a8-contracts-claims-supply-settlement-scope-review.md).

Positive controls: contract CRUD and nested rates/variations apply contract/contractor scope; draft/completed/deletion guards, effective-dated rate snapshots, schedule sync and transaction-wrapped audit are preserved. Claim list/detail/workflow routes scope claims; deduction removal binds child to claim; claim posting/reversal/advance recovery/retention use transactions and exactly-once controls with watcher 404 tests.

Residual findings: claim creation accepts contractId and timesheet/schedule IDs without caller contract/contractor scope; claim service methods re-read claims by ID without a scope contract; supply settlement apply validates contractor equality but not same company/project/source scope; supply settlement DELETE does not pass expected URL claim ID to the service, so settlement can be detached from its own claim rather than the claim in the URL. The supporting artifact includes exact source/test SHAs and required adversarial tests. Tests were not executed. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 40. Legacy inventory API and stock-ledger scope revalidation

A new artifact is recorded: [A8 inventory API scope revalidation](./phase-a8-inventory-api-scope-revalidation.md).

Positive controls: typed stock movement permissions, transaction-wrapped posting/reversal/adjustment approval, negative-stock rejection, idempotency, ledger-based balance recomputation, moving-average cost, billable/free issue rules and settlement snapshots.

Residual findings: legacy inventory category/item/UOM/warehouse CRUD, stock transaction/adjustment lists, stock balances/cards, alerts, valuation and transaction actions rely on inventory permissions without visible company/project scope. Stock services load item/warehouse by ID; optional projectId is stored but not visibly validated; transfer endpoints do not establish same-company/project source and destination. InventoryBalance/alerts/valuation currently aggregate by item/warehouse rather than project. The final ERP must explicitly define pooled vs project-owned inventory and enforce the selected model. Existing tests cover core ledger and billing behavior but no cross-company/project inventory isolation.

Exact source/test blob SHAs and remediation are in the supporting artifact. Tests were not executed. No runtime code, tests, migrations, workflows, databases or inventory data changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 41. Expense single/bulk parity and asset reference review

A new artifact is recorded: [A8 expense and asset reference security review](./phase-a8-expense-asset-reference-security-review.md).

Positive controls: expense list/detail/edit/delete are scoped; bulk expense create validates employee/contractor/wallet access and writes expenses, audit and wallet deductions atomically; bulk delete scopes IDs, skips payroll-generated rows and reverses wallet deductions transactionally; asset list/detail/edit/delete are scoped and asset create plus optional purchase expense is transactional; contractor bank-account/contact/document routes scope their parent contractor.

Residual findings: single expense POST lacks the reference-scope checks implemented by bulk create and can attempt a company-wallet deduction without visible wallet access validation; bulk create omits paidByContractorId from contractor scope checks; asset create/update accepts assignedToId without employee scope, and asset purchase wallet access needs validation; asset update/delete and audit are separate writes. Contractor document metadata fileUrl and child-resource audit policy need review. Exact source/test SHAs and test gaps are in the supporting artifact. Tests were not executed. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 42. Contractor/machinery root-route and project-cost revalidation

A new artifact is recorded: [A8 contractor and machinery root-route revalidation](./phase-a8-contractor-machinery-root-route-revalidation.md).

Positive controls: machinery list/detail/types, contractor list/root dashboard and contractor bulk actions apply the relevant scopes; contractor creation with inline machinery is transactional; project-cost root report applies separate employee, expense, fuel, cash, asset, attendance, machinery, rate and transfer scopes. This is distinct from the previously identified unscoped employee salary query in project-cost summary.

Residual findings: machinery POST accepts assignedContractorId without visible contractor scope; machinery driver-ID upload accepts machineryId and writes to a public ID-derived path without scoped machine resolution and always requires machinery:create even for an existing machine. Exact source/test SHAs and required tests are in the supporting artifact. Tests were not executed. No runtime code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 43. Employee directory, bulk action and upload scope revalidation

A new artifact is recorded: [A8 employee directory and bulk scope review](./phase-a8-employee-directory-bulk-scope-review.md).

Positive controls: main employee GET, dashboard, alerts, financial summary and employee detail use employee scope; salary-derived fields are permission-sanitized; employee create plus audit is transactional.

Residual findings: employee picker/list endpoint requires employees:view or content:employees but returns global employee data without employee scope (including PII in full mode); employee bulk action updates/deletes arbitrary IDs without scope and writes one audit after mutation; employee ID upload accepts existing employeeId and writes to a public path without scoped employee lookup, while requiring create permission rather than edit for existing records. The supporting artifact includes exact SHAs, existing tests and missing adversarial cases. Tests were not executed. No runtime code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 44. Contractor operations report scope verification

The reporting artifact now includes the three `contractor-ops-reports` routes and their shared service. All require reports:view and pass typed machinery or contractor scope into the report service; the service applies it to machinery parent and related daily-log/downtime queries, and contractor-scoped contracts for project-cost reporting. This is positive scope evidence, supported by existing restricted-watcher report tests. Tests were not executed. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 45. Consolidated blocker matrix and final current disposition

The current consolidated [A8 blocker matrix](./phase-a8-consolidated-blocker-matrix.md) supersedes earlier partial blocker summaries for the latest evidence pass. It prioritizes the current source findings across BFF token exposure, record-access grants, employee directory/bulk operations, payroll, attendance/timesheets, claims/settlements, inventory, expenses/assets, fuel/supplies, wallets, settings, sync, authentication, reporting, data migration, CI provenance, accounting and disaster recovery.

The matrix separately records positive controls that must be preserved and evidence still required before A8 approval. In particular:
- BFF refresh JSON token exposure and broad record-access grant authorization are P0 security blockers.
- Several legacy endpoints lack employee/company/project scope even where their list or parent routes are scoped.
- Cross-domain financial relationships and settlement lifecycles require service-level scope and transactional checks.
- The empty supplied `custom.db` still blocks populated AppSettings/project-string rehearsal.
- Historical Rust validation on code commit `6887aa5` remains failed for two claim fixture tests; no current code-head CI has been run.
- Offsite backup/key recovery, RPO/RTO and production-sized recovery evidence remain open.

**Final current disposition: A8 HOLD / NOT APPROVED. Phase B FROZEN.** This review has not applied fixes, executed tests/CI, run migration 0038, imported legacy data, deployed, merged or cut over any frontend consumers. Only an explicit fresh owner approval can lift the freeze.


## 46. Generic approvals queue and asset-log lifecycle review

A new artifact is recorded: [A8 approvals and asset-log security review](./phase-a8-approvals-asset-log-security-review.md).

Positive controls: approval entity allowlist and per-entity permissions; dedicated claim posting flow; generic approval status, audit and wallet effects in one transaction; asset-log list/detail/update/delete and stats scopes; post-approval attendance payroll recalculation is best-effort.

Residual findings: the combined approval queue GET queries all nine entity models by status without entity-specific scope; individual and bulk approval actions load/update records by ID only after checking permission, not record scope. Asset-log create accepts assetId/operatorId without visible asset/employee scope; update accepts operatorId without employee scope; create/update audit is separate from mutation. Existing approval tests cover pagination, permission denial and generic bulk approval but no cross-company/project cases. Tests were not executed. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 47. Cash transactions, contractor advances and payments review

A new artifact is recorded: [A8 cash and contractor financial reference review](./phase-a8-cash-contractor-financial-reference-review.md).

Positive controls: cash transaction reads/updates/deletes use cash transaction scope; contractor advances/payments are scoped through contractor on list/detail/mutation routes; advance disbursement and payment posting are transactionally coordinated with expense, wallet, ledger and audit; payment creation supports idempotency; payment allocations bind claims to the payment contractor.

Residual findings: cash transaction create accepts employeeId and walletId without visible employee/company-wallet authorization; wallet service audit is written after the financial transaction. Contractor advance/payment create scopes contractorId but not contractId, walletId or authorizedById relationships; services re-read IDs without caller scope. Idempotency replay should be tenant/contractor-bound. Tests were inspected, not run. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 48. Maintenance lifecycle and asset relationship review

A new artifact is recorded: [A8 maintenance lifecycle review](./phase-a8-maintenance-lifecycle-review.md).

Positive controls: maintenance list/detail and mutation prechecks use maintenance scope; create validates asset under asset scope; service types and nonnegative cost are validated. Residual findings: create, asset status update and audit are separate writes; update/delete and audit are separate writes after a scoped precheck; service-type changes do not visibly synchronize asset status. No dedicated maintenance API test file was found in the inspected API test directory. No tests were executed. No code, tests, migrations, workflows or databases changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 49. Fuel usage, container references and settlement revalidation

A new artifact is recorded: [A8 fuel usage and container scope review](./phase-a8-fuel-usage-container-scope-review.md).

Positive controls: fuel usage read/update/delete and summaries use scopes; stock type/sufficiency checks and issue/usage/settlement creation are transactionally grouped; billing snapshot lifecycle tests cover repricing, voiding and claim locking.

Residual findings: single and bulk fuel usage creation accept contractor, machinery and container IDs without visible caller scope or same-company/project validation; single create also accepts linkedExpenseId without visible expense scope. Audit writes occur after the stock/usage transaction. Bulk route lacks visible billable settlement parity. The content:fuel-containers permission intentionally bypasses asset/fuel transaction scopes and must be explicitly governed as global reference access or scoped. Tests were inspected, not run. No runtime changes or CI occurred. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 50. Legacy user directory and permission override revalidation

A new artifact is recorded: [A8 user directory and permission admin review](./phase-a8-user-directory-permission-admin-review.md).

Positive controls: legacy user create/update/delete are disabled in favor of canonical Rust/PostgreSQL provisioning; permission override routes require users:managePermissions and attempt Rust synchronization with compensation on Prisma failure; leave-type catalog is permission-gated.

Residual findings: users:view returns all legacy users and permission assignments without visible company scope; permission override GET/PUT/DELETE do not visibly scope the target user, have no visible audit record, and rely on best-effort compensation without durable reconciliation. Delegated permission ceilings and self-escalation protections need explicit policy. Global vs company-scoped user and leave-type catalog ownership must be decided. No dedicated user/permission API test file was found in the inspected API directory. No tests were executed. No runtime changes or CI occurred. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 51. Payment-authorization current-source revalidation

The existing [A8 payment-authorizations and settings review](./phase-a8-payment-authorizations-and-settings-security-review.md) now records exact source SHAs for all three payment-authorization routes. Contractor scope is applied on list/create/detail/update/revoke prechecks and revoked authorizations are immutable. Confirmed gaps: create and update have no visible audit event; revoke and audit are separate writes; update/revoke do not revalidate scope inside the mutation transaction. No dedicated payment-authorization API test file was found in the inspected API directory. Tests were not executed. No runtime changes or CI occurred. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 52. Top-level API route-family inventory

A new [A8 top-level API route inventory](./phase-a8-top-level-api-route-inventory.md) maps every current `src/app/api` top-level route family to its Phase A8 evidence artifact and records the public root `GET /api` behavior. This is a route-family index only; nested-route, imported-service and frontend-consumer reconciliation remains open. The existence of an evidence link is not proof of exhaustive inspection or closure. No code/tests/CI were run and no runtime changes occurred. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 53. Adversarial test-gap and acceptance matrix

A new [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) converts the confirmed source findings into P0 cross-company/project access tests, P1 transaction/audit rollback tests, lifecycle and privacy-policy tests, and per-test evidence requirements. It is a test design artifact only: no tests were implemented or run. It preserves the isolated native-PostgreSQL requirement and prohibits runtime/production database use. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 54. Reconciliation of earlier open-work statements with later evidence

This section clarifies the chronology so earlier section snapshots are not mistaken for the latest state:

- Section 17's remaining domain list was subsequently advanced by Sections 38–53 and the route inventory. Employee directory, additional fuel usage/container paths, approval queue, asset logs, contractor payments/advances, maintenance, user administration and payment-authorization routes now have dedicated targeted evidence. This does not close their findings.
- Section 19's nested asset/machinery work was extended by Sections 26, 42, 43, 46 and 48. Some route/service paths are now reviewed; complete service-caller and nested-child coverage remains open.
- Section 20's apparent inventory transaction-detail gap is resolved as a route-inventory fact: the current `inventory/transactions/[id]` directory contains only the `actions/route.ts` handler; no `[id]/route.ts` detail handler exists. The actions handler was fetched and inspected. Its source-level authorization and scope findings are recorded in Section 40's inventory review.
- Sections 21–23 remain relevant for fuel transactions, machinery supplies, installation/settlement helpers and contractor payment invariants. Sections 47 and 49 add separate cash/contractor-payment and fuel-usage/container source evidence; they do not replace the earlier supply/fuel-transaction review.
- Section 23's positive finding about the fuel-transaction financial-summary route is specific to that endpoint. Section 49's ID-only machinery enrichment finding concerns the separate fuel-usage summary route; these are not contradictory.
- The top-level route inventory in Section 52 maps route families only. It does not assert that every nested handler, imported service, test file or frontend consumer has been exhausted.

The package's earlier sections are historical checkpoints; the latest consolidated blocker matrix and linked source artifacts govern the current evidence status. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 55. Machinery-supply route and service full-path revalidation

The [A8 fuel, supplies, settlements and contractor payment review](./phase-a8-fuel-supplies-settlements-security-review.md) now records the full machinery-supplies route family and shared service with exact source/test SHAs. The issue path has positive transactionality, stock idempotency and settlement/audit controls; installation and settlement apply/unapply are transactional. Residuals: every route calls service methods without actor scope; supply list/detail/installations/settlements/consumption report are globally queried; issue accepts item/warehouse/machinery/contractor/project IDs without same-tenant validation; reversal splits stock reversal and finalization into separate transactions; settlement application checks contractor equality but not company/project equality. Existing tests lack cross-tenant/project cases. Tests were inspected, not run. No runtime changes or CI occurred. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 56. Machinery-supply adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes direct service-call authorization, cross-company/project supply list/issue/settlement/report tests, tenant-bound idempotency replay, same-contractor cross-project claim rejection, and reversal failure/concurrency tests for the two-transaction reversal lifecycle. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 57. Machinery nested-route and service-boundary revalidation

A new [A8 machinery nested service-boundary review](./phase-a8-machinery-nested-service-boundary-review.md) records current routes, services and test SHAs. Positive controls include scoped machinery parents, child-to-parent ID checks, scoped rate tiers and scoped summary datasets. Residual findings: assignment create/update do not fully scope contractor/contract references; daily-log contract IDs are existence-only on create and unvalidated on update; assignment/log/downtime services accept IDs without actor scope; downtime lifecycle has no visible audit events. Summary enrichment queries are distinguished from fully unscoped aggregates. Tests were inspected, not run. No runtime changes or CI occurred. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 58. Machinery nested-service adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now adds cross-company/project assignment transfer, invalid contract binding, direct service-call scope, child-parent substitution, downtime audit failure and concurrent assignment/log lifecycle cases. These are test requirements only; no tests were implemented or run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 59. Contractor-claim service and nested-route full-path revalidation

The [A8 contracts, claims and supply-settlement review](./phase-a8-contracts-claims-supply-settlement-scope-review.md) now includes the current claim route/service source SHAs. Positive controls include contractor-scoped claim reads, claim/deduction transactions, timesheet-contract equality, schedule-item contract binding, postedAt exactly-once and FIFO recovery. Residual findings: claim POST does not scope contractId or timesheet IDs; service checks occur before rather than inside claim transaction; lifecycle services accept claim IDs without actor scope; supply-settlement DELETE does not bind settlement to URL claim ID; settlement apply checks contractor equality but not company/project. No dedicated claim service/API test file was found in the inspected test directories. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 60. Contractor-claim adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now adds claim contract/timesheet/schedule foreign-ID tests, direct lifecycle-service authorization, mismatched URL claim/settlement detach, same-contractor cross-project settlement, concurrent duplicate claim creation, and claim post/reverse/advance-recovery races. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 61. Employee payroll, assignment and financial-summary nested-route review

A new [A8 employee payroll and assignment nested-route review](./phase-a8-employee-payroll-assignment-nested-route-review.md) records exact route/service/test SHAs. Positive controls: audit, financial summary and statement parent reads use employee scope; statement tests cover arithmetic and permission gating. Residual findings: employee assignment POST does not scope-check URL employee; employee payroll GET is unscoped; payroll POST accepts body payrollId without binding it to URL employee or caller scope, and HR approve/revert services are ID-only; financial-summary/statement services lack actor scope despite route prechecks. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 62. Employee nested payroll and assignment adversarial tests

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now adds foreign employee payroll reads, URL/body payroll ID mismatch, direct HR approve/revert service calls, foreign employee/project assignment creation, and direct financial-summary/statement service isolation. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 63. Project-cost summary current-source revalidation

The [A8 reporting/dashboard scope reconciliation](./phase-a8-reporting-dashboard-scope-reconciliation.md) now records the current `project-cost/summary` source and test SHAs. In addition to the unscoped global employee salary query, the route scopes machinery and timesheet datasets separately but does not restrict timesheets to the already scoped machinery IDs, allowing unauthorized machinery work to influence contractor-level totals. Positive controls for scoped expenses, fuel, machinery, rates and paid salary expenses are retained. Existing tests cover arithmetic/reconciliation, not cross-company/project isolation. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 64. Project-cost report adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now adds cross-company employee salary isolation, timesheet-visible/machinery-hidden contractor cost isolation, and root-versus-summary report population reconciliation. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 65. Contractor detail, compliance, ledger and lifecycle service-boundary review

A new [A8 contractor detail and ledger service review](./phase-a8-contractor-detail-ledger-service-review.md) records current route/service/test SHAs. Positive controls include scoped contractor detail and related aggregates, transactional archive/lifecycle audit, signed-ledger balance derivation, compliance payment gate and financial lifecycle/concurrency tests. Residuals: contractor PUT and audit are separate writes; compliance/ledger/outstanding services accept contractorId without actor scope; lifecycle service checks prior status before transaction and does not conditionally revalidate it inside the transaction. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 66. Contractor detail and lifecycle adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now adds direct contractor service boundary, contractor profile audit rollback, concurrent suspend/blacklist/reactivate, and lifecycle/payment/archive race tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 67. Contract, rate and variation route-tree revalidation

The [A8 contracts, claims and supply-settlement review](./phase-a8-contracts-claims-supply-settlement-scope-review.md) now records all seven contract root/rate/variation route handlers and the contract API test SHA. Positive controls: scoped contract and contractor resolution; nested child-to-parent binding; transactional audit for rate and variation changes; effective-dated rate snapshots; completed/terminated guards; no deletion after timesheets. No material cross-tenant bypass was found in these fetched handlers. Residual hardening: revalidate scope/status inside mutation transactions to close TOCTOU. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 68. Timesheet route-tree and service-reference revalidation

The [A8 attendance, timesheets and leave-types review](./phase-a8-attendance-timesheets-leave-types-security-review.md) now records all five timesheet route handlers and test SHAs. Positive controls: list/monthly summary scopes, approved-record admin edit/delete guard, transactional row creation, effective-dated rate snapshots. Residuals: single/bulk create accept contractor/machinery/contract IDs without scope; approve handler loads and updates any timesheet by ID without scope; update accepts foreign replacement references; bulk audit is after commit; update/delete audit and mutation are separate writes. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 69. Timesheet adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign timesheet approval, single/bulk create and update with foreign contractor/machinery/contract IDs, audit-failure rollback, and approval/edit/delete/claim concurrency tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 70. Attendance route-tree and employee scope revalidation

The [A8 attendance, timesheets and leave-types review](./phase-a8-attendance-timesheets-leave-types-security-review.md) now records all five attendance route handlers and test SHAs. Positive controls include scoped list and per-ID update/delete, bulk denial for an existing out-of-scope row, pending roster records and payroll recalculation. Residuals: single and bulk create can create attendance for a foreign employee when no existing row exists; day roster returns global employee names/job/department/schedule data and counts foreign employees as unmarked. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 71. Attendance adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign employee single/bulk attendance creation with no pre-existing row, roster isolation across companies/projects, and mixed-scope bulk policy tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 72. Loan route-tree and service-boundary revalidation

The [A8 attendance, payroll, loans and wallet review](./phase-a8-attendance-payroll-loans-wallet-security-review.md) now records all loan route handlers, service and test SHAs. Positive controls: scoped loan list, transactional approved disbursement, pending approval pipeline, repayment cap and payroll allocation restoration. Residuals: loan create accepts employeeId without employee scope; loan PATCH and repayment accept loan ID without loan scope; repayment cash row, loan balance and wallet updates are separate writes with no visible audit; pending loan create has no visible audit; repayment approval does not visibly bind cash transaction employeeId to loan employeeId. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 73. Loan adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign employee loan creation, foreign loan edit/repayment, cash-transaction/loan employee mismatch, repayment failure rollback, approved/pending loan audit failure and concurrent repayment tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 74. Company-wallet route and assignment-scope revalidation

A new [A8 company-wallet assignment scope review](./phase-a8-company-wallet-assignment-scope-review.md) records all six wallet route handlers, service and test SHAs. Positive controls: wallet ID routes check user access; transactions restrict by wallet IDs; transfers check both wallets; financial mutations use ledger transactions. Residuals: employeeId-filtered wallet list has no employee scope; listForUser/hasUserAccess ignore walletEmployee restrictions; create/update accept unscoped employeeIds/userIds; company ownership and cross-company transfer policy are not explicit. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 75. Company-wallet adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign employeeId wallet enumeration, employee-restricted wallet access without user assignments, cross-company employee/user assignment, wallet transaction/transfer access, assignment replacement rollback and cross-company transfer policy tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 76. Employee-wallet transfer and company-wallet bridge review

A new [A8 employee-wallet transfer scope review](./phase-a8-employee-wallet-transfer-scope-review.md) records the four route handlers, shared service and test SHAs. Positive controls: employee wallet reads/ledger are employee-scoped; transfer list is scoped; transfer-to-company-wallet groups cash return, company-wallet credit and balance recompute in one transaction. Residuals: employee-to-employee transfer POST accepts both employee IDs without scope and service writes transfer/account/balance/audit separately; transfer-to-company-wallet does not scope employeeId or check wallet access/active status; force overdraw policy needs explicit authorization; bridge audit is after commit. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 77. Employee-wallet transfer adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now adds cross-scope employee transfers, unauthorized/inactive company-wallet targets, force-transfer permission, audit/credit failure rollback and concurrent balance tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 78. Fuel-transaction route-tree and reference-scope revalidation

The [A8 fuel, supplies, settlements and contractor payment review](./phase-a8-fuel-supplies-settlements-security-review.md) now records all five fuel-transaction handlers. Positive controls: scoped list/detail/update/delete, scoped price/summary/stock overviews, transactional fuel/usage/settlement/purchase creation, stock rejection and transactional delete. Residuals: create/update accept asset/container/contractor/machinery references without full scope; single-container stock lookup is ID-only; update commits source/usage before settlement sync; create audit is after commit; optional purchase wallet requires access validation. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 79. Fuel-transaction adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now adds foreign source/destination containers, assets, contractors and machinery on create/update, foreign container stock lookup, unauthorized/inactive purchase wallet, settlement-sync failure and audit rollback tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 80. Asset dashboard scope confirmation

The [A8 expense and asset reference security review](./phase-a8-expense-asset-reference-security-review.md) now records the asset dashboard route. Positive evidence: asset counts/category/status/value, maintenance aggregates and fuel aggregates each use their relevant scopes; asset detail resolves the parent asset under asset scope. The detail response includes child maintenance/log/fuel rows through the asset relation, so same-company/project child-parent integrity must remain a schema invariant. Existing assignedToId and audit-atomicity findings remain. No tests or CI were run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 81. Employee financial nested writes and contract upload review

A new [A8 employee financial nested-write review](./phase-a8-employee-financial-nested-write-review.md) records reimbursement, salary-history, contract/document upload and leave approval routes plus service/test SHAs. Positive controls: reimbursement GET scope, expense ownership validation and atomic reimbursement/accounting/audit transaction; salary-history GET scope and atomic salary/audit transaction; leave update/audit transaction. Residuals: reimbursement POST and salary-history POST lack employee scope; reimbursement walletId lacks visible access check; contract/document uploads lack scoped employee lookup and remain public; leave PATCH does not bind leaveId to URL employee. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 82. Employee financial nested-write adversarial tests

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign employee reimbursement, unauthorized/inactive reimbursement wallet, foreign salary-history create, contract/document upload with foreign employee ID, and leave URL/child mismatch tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 83. Payroll route-tree and service-boundary revalidation

The [A8 payroll lifecycle and export review](./phase-a8-payroll-lifecycle-and-export-scope-review.md) now records all twelve current payroll route handlers and the test inventory. Positive controls: payroll list/create/export/summary/adjustment list scope employees; payment chronology, partial payments and approval/payment separation are tested. Residuals: nested line edit/delete, allocations, audit, payment history/payment, adjustment create/delete, bulk approval, period-expenses and global reconciliation lack consistent payroll/employee scope; line PATCH ignores URL payroll ID. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 84. Payroll nested-route adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes URL/line mismatch, foreign nested payroll reads/writes, foreign payroll/adjustment deletion, cross-tenant bulk approval, period-expenses employee isolation, scoped global reconciliation and concurrent approval/payment/reconciliation tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 85. Record-access grant route current-source revalidation

The [A8 record-access and user-admin review](./phase-a8-record-access-and-user-admin-security-review.md) now records the exact current route/helper SHAs. Confirmed: GET exposes grants for arbitrary entity IDs with only expenses:view; POST loads record by ID and `canManageRecord` checks admin/creator/edit grant but not company/project scope or recipient membership; DELETE revokes any grant ID with expenses:edit and no owner/admin check; grant mutation and audit are separate writes. No dedicated access-grant API test file was found. This remains a P0 blocker. Tests were not executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 86. Record-access grant adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign grant-list reads, cross-company/project recipient grants, unauthorized grant revocation and grant/audit failure rollback. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 87. Settings and logo-upload current-source revalidation

The [A8 payment-authorizations and settings security review](./phase-a8-payment-authorizations-and-settings-security-review.md) now records exact settings route SHAs. Settings GET is unauthenticated and returns the full AppSettings row; PUT lacks a visible audit event; logo upload accepts SVG and trusts client MIME/extension while writing original bytes to public uploads. Size and declared MIME allowlist controls are positive but insufficient for safe public SVG storage. No dedicated settings API tests were found. Tests were not executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 88. Settings and logo-upload adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes public-safe settings projection, active SVG/MIME spoof rejection, settings audit and rollback, and logo replacement/orphan cleanup tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 89. Legacy sync route and worker current-source revalidation

The [A8 sync, auth and backup security review](./phase-a8-sync-auth-backup-security-review.md) now records the current sync route/worker SHAs. Confirmed: process-local lock only; full-table fallback when updatedAt query fails; row failures still mark table done and overall success true; lastSyncTimestamp advances despite row errors; no tenant mapping/conflict/source-of-truth policy; identity/permission/audit tables are included. No sync was executed and no database was touched. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 90. Legacy sync adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes row failure/watermark behavior, no full-table fallback, multi-instance lock, identity/permission conflict and restart/resume tests. These are planning requirements only; sync and DB tests were not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 91. BFF auth and admin-route current-source revalidation

The [A8 legacy security findings disposition](./phase-a8-legacy-security-findings-disposition.md) now records all seven BFF catch-all/auth/admin route SHAs. Positive controls: Rust/legacy token separation, refresh cookie forwarding only to Rust auth operations, HttpOnly cookie handling, super-admin identity mapping, explicit email matching and canonical Rust user lookup before legacy compatibility update. Residuals: refresh returns legacy JWT in JSON despite HttpOnly cookie model; BFF user PATCH compensation is best-effort without durable reconciliation and no visible audit. BFF logout returns non-success on Rust failure, so it is not the legacy logout success-on-failure issue. No BFF tests were found. Tests were not executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 92. BFF auth/admin adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes refresh-token non-disclosure, refresh-cookie forwarding boundaries, failed Rust/legacy compensation, audit failure and non-super-admin denial tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 93. Legacy auth route current-source revalidation

The [A8 sync, auth and backup security review](./phase-a8-sync-auth-backup-security-review.md) now records all five legacy auth route SHAs. Positive controls: login delegates to Rust and uses explicit mapped compatibility identity; auth/me validates Rust session and clears stale legacy cookie; self-registration is disabled. Residual: legacy logout ignores Rust non-2xx/network failure, clears local cookies and always reports success, potentially leaving a live server session. This differs from the BFF logout behavior. Auth permissions must remain aligned to canonical Rust permissions. No auth tests were found. Tests were not executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 94. Legacy logout adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes Rust logout failure, post-logout session reuse and BFF-vs-legacy logout consistency tests. Planning only; no auth tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 95. Backup route and engine current-source revalidation

The [A8 disaster-recovery readiness assessment](./phase-a8-disaster-recovery-readiness-assessment.md) now records the backup route/engine SHAs. Positive controls: ADMIN-only operations, password re-authentication for restore, SQLite online snapshot, private files, gzip/SHA-256 manifest, integrity/FK verification, atomic publish, symlink-safe restore path, manifest/checksum validation and guard backup. PostgreSQL is explicitly unsupported by the Next engine and uses native Rust scripts. Offsite encryption/key recovery, RPO/RTO and representative production-sized recovery remain open. No backup/restore was executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 96. BFF legacy-fallback authentication contract revalidation

The [A8 legacy security findings disposition](./phase-a8-legacy-security-findings-disposition.md) now records a source-level BFF/middleware mismatch: BFF strips Cookie and forwards the legacy JWT as Authorization Bearer, while production getAuthenticatedUser reads only the legacy cookie (header parsing is test-only). Because real NextRequest has a cookie jar, legacy fallback calls appear unauthenticated. This is a P0 functional migration blocker for legacy routes through BFF. Preserve canonical Rust session, identity, company and project checks; do not weaken authentication to fix it. Not runtime-reproduced; no tests were run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 97. BFF legacy-fallback authentication test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now adds end-to-end legacy fallback auth, bearer-only denial without Rust session, project-limited legacy route denial and explicit cookie/header contract tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 98. Expense dashboard and update-reference revalidation

The [A8 expense and asset reference review](./phase-a8-expense-asset-reference-security-review.md) now records dashboard, upload and expense detail route SHAs. Dashboard aggregates use expense scopes. Expense PUT correctly scopes the existing row and transactionally couples update, audit and wallet ledger changes, but accepts replacement employee/contractor/wallet IDs without scope/access validation. This extends the previously identified single-create gap to update. Tests were inspected, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 99. Expense update adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now adds foreign employee/contractor reference updates, unauthorized/inactive wallet replacement on approved expenses, and wallet reversal/deduction/audit rollback tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 100. Top-level route inventory refreshed

The [A8 top-level API route inventory](./phase-a8-top-level-api-route-inventory.md) now links the latest nested-route and service-boundary reviews for machinery, contractor detail, employee financial writes, payroll, timesheets, company wallets, employee-wallet transfers, fuel transactions, access grants, BFF/auth, expenses and assets. It remains an index, not proof of exhaustive imported-service or frontend-consumer closure. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 101. Current consolidated P0/P1 blocker summary

The [A8 consolidated blocker matrix](./phase-a8-consolidated-blocker-matrix.md), Section 38, now supersedes its initial priority table with the latest P0/P1 summary incorporating all subsequent source revalidations through Section 37. It groups the current security, tenant-scope, financial-integrity, sync, audit and disaster-recovery blockers. All are source-level findings; tests were inspected but not executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 79. Fuel-transaction adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign asset/container/destination/contractor/machinery references, foreign container stock lookup, unauthorized/inactive purchase wallet, settlement-sync failure and audit failure rollback cases. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 80. Contractor advance, claim, payment and authorization revalidation

A new [A8 contractor finance security review](./phase-a8-contractor-advance-claim-payment-security-review.md) records the current route/service source SHAs. Positive controls: scoped contractor/claim/payment reads, transactional advance and payment posting, claim postedAt guard and transactional payment allocation/reversal. Critical residuals: claim creation does not scope-check contract/timesheet/schedule IDs; advances and payments accept contract/wallet references without full relationship/authorization checks; global payment idempotency lookup can return a payment for a different contractor before reauthorizing the existing row; claim service mutations trust route prechecks rather than actor scope. Authorization create/update lack visible audit and revoke audit is non-atomic; deduction removal lacks visible audit. Tests were not executed or fully inspected in this pass. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 81. Contractor finance adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign contract/timesheet/schedule claim creation, cross-contractor contract references, unauthorized wallet use, cross-contractor idempotency replay, service-direct-call scope, cross-contract allocation policy, audit-failure rollback and concurrent exactly-once claim posting. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 82. Contractor profile and nested-resource revalidation

A new [A8 contractor profile and nested-resource review](./phase-a8-contractor-profile-nested-resource-security-review.md) records contractor root, bank-account, contact, document, lifecycle, ledger, compliance, outstanding and upload handlers. Positive controls: scoped parent lookups, nested child-parent ID checks, separately authorized bank verification, scoped related aggregates and transactional archive/bulk lifecycle actions. Residuals: contractor ID upload accepts arbitrary contractorId without scoped parent lookup and writes to a public path; contractor profile update + audit is non-atomic; contact/document/bank CRUD lacks visible audit; bank verification audit is non-atomic; document fileUrl is client-supplied; service methods rely on route prechecks. Tests were not opened or executed in this pass. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 83. Contractor profile adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign contractor ID upload, cross-parent child ID substitution, arbitrary document URL, PII role minimization, audit-failure rollback, nested child TOCTOU and service-direct-call scope tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 84. Fuel usage and container stock revalidation

A new [A8 fuel usage and container scope review](./phase-a8-fuel-usage-container-scope-security-review.md) records six route handlers and the existing fuel test inventory. Positive controls: scoped usage list/detail, transactional stock issue + usage + settlement creation, transactional update/delete and applied-settlement locks. Residuals: single/bulk create accept unscoped contractor/machinery/container/expense IDs; content:fuel-containers bypasses asset and transaction scope and exposes global live stock; update accepts replacement references without scope; summary resolves machinery IDs unscoped; audit is outside create/update/delete/bulk transactions; bulk billable behavior and summary stock filters need explicit policy. Tests were inspected by name, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 85. Fuel usage adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign single/bulk fuel usage references, content-only stock privacy, replacement-reference substitution, summary machinery scope, audit-failure behavior and bulk billable policy. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 86. Contractor reports and dashboard scope revalidation

A new [A8 contractor reports and dashboard scope review](./phase-a8-contractor-reports-dashboard-scope-review.md) records all portfolio report routes, contractor financial report, dashboard and report service. Positive controls: portfolio reports receive contractor scope; statement resolves scoped contractor; financial report scopes machinery/timesheet/expense/rates. Residuals: dashboard top-contractor name lookup is unscoped after deriving IDs from expense scope; dashboard totals may exceed contractor visibility; financial report includes assigned contractor names and expenses without intersecting contractor scope; report/ledger service functions accept bare contractor IDs. Tests were inventoried by filename, not opened or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 87. Contractor reports adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes dashboard top-contractor scope, machinery-to-contractor report visibility, direct service scope, invalid/reversed date windows and dashboard aggregate scope alignment. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 88. Machinery lifecycle and assignment scope revalidation

A new [A8 machinery lifecycle and assignment review](./phase-a8-machinery-lifecycle-assignment-security-review.md) records machinery root, assignment, daily-log, downtime, rate, upload and summary routes plus service SHAs. Positive controls: scoped machinery parent lookups, child-parent checks, transactional assignment transfer and machinery/rate audit. Residuals: machinery create/edit/assignment transfer accept contractor references without contractor scope; assignment contract replacement is not relationship-validated; daily-log contract IDs are existence-only or unvalidated on update; assignment/log/downtime services trust route prechecks and lack actor scope; no visible audit for assignment/log/downtime mutations; driver-ID upload lacks parent scope and stores public files; bulk status audit is outside transaction. Tests were not opened or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 89. Machinery adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign contractor assignment, contract ownership mismatch, daily-log contract mismatch, content-rate permission, driver-ID upload privacy, direct service calls, audit failure and parent-child race tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 90. Assets and asset-log scope revalidation

A new [A8 assets and asset-log security review](./phase-a8-assets-asset-logs-security-review.md) records asset CRUD/dashboard/upload and asset-log CRUD/stats routes. Positive controls: primary asset rows and asset-log reads are scoped; asset creation is transactional with audit and optional purchase expense. Residuals: asset-log create accepts asset/operator IDs without scope; asset create/update accepts unscoped assignee IDs; asset detail nested maintenance/log/fuel rows and asset list expenses lack their own scopes; stats resolves asset names unscoped; asset and asset-log mutation audits are separate writes; asset upload has no existing-parent authorization distinction; stats query failures are silently converted to zero/empty. Tests were not executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 91. Assets adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign asset/operator log creation, unscoped assignee changes, nested relation scope, stats asset-name scope, existing-asset upload authorization, audit-failure rollback and stats error-reporting tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 92. Inventory tenant and stock-ledger revalidation

A new [A8 inventory tenant-scope review](./phase-a8-inventory-tenant-scope-security-review.md) records inventory routes, stock services, valuation/alerts and PostgreSQL schema. Positive controls: transactional movements, conditional no-negative-stock decrement, transfer pair atomicity, adjustment approval, immutable reversal and integer-minor-unit valuation. Critical blocker: inventory master and stock tables have no company/tenant ownership; project references are free-form; routes/services have no company/project access predicates; stock card, alerts, valuation and reconciliation are global; idempotency replay is global and returns existing movements without tenant/request reauthorization. This subsystem is presently global/single-ledger and is not multi-company-ready. Tests were inventoried by name, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 93. Inventory adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes company isolation across inventory queries/valuation/alerts, cross-company item/warehouse movements, intercompany transfer policy, project reference validation, tenant-bounded reconciliation and idempotency replay, and same-company category/UOM relationships. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 94. Expense, wallet-reference and attachment revalidation

A new [A8 expense wallet-reference security review](./phase-a8-expense-wallet-reference-security-review.md) records expense CRUD/bulk/dashboard/upload and purchase-expense helper. Positive controls: scoped expense reads, transactional expense/audit/company-wallet mutations, payroll-generated expense protection, bulk reference checks and dashboard scopes. Residuals: single create and update accept employee/contractor/wallet references without access validation; bulk omits paidByContractorId validation and needs transaction-bound revalidation; shared purchase-expense helper deducts from caller-supplied wallet without user-access authorization; attachments are public, unbound and trust declared MIME/extension; employee wallet projection reconciliation is best-effort; date parsing is permissive. Tests were inspected by name, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 95. Expense adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes single/bulk foreign employee and contractor references, unauthorized/inactive wallet use, purchase-helper wallet access, private attachment/MIME validation, durable employee-wallet projection retry and strict expense-date validation. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 21. Approval, asset-log, cash/contractor finance, fuel-container and maintenance review

A further targeted Phase A source-review artifact is recorded: [A8 financial operations, fuel containers, approvals and maintenance security review](./phase-a8-financial-fuel-approval-maintenance-security-review.md).

The pass records:
- combined approval-queue queries without visible entity-specific record scope, and single/bulk approval actions without visible per-record scope validation at the action boundary;
- asset-log creation requiring same-scope validation of both asset and operator;
- cash-advance creation requiring joint employee/wallet scope validation;
- contractor advance/payment paths requiring stronger contract, contractor, project, wallet and payment-target relationship validation;
- single/bulk fuel-usage creation requiring scoped contractor, machinery and container validation;
- the global fuel-container permission requiring an explicit least-privilege policy;
- maintenance mutation/audit atomicity gaps and missing visible audit events for payment-authorization creation/update;
- user-directory and permission-administration route families included in the review and mapped to the A8 evidence register.

The artifact adds adversarial acceptance cases for cross-tenant/project approval, asset/operator mismatch, employee/wallet mismatch, contractor financial relationship mismatch, fuel reference mismatch, global-container-permission misuse, maintenance/audit transaction failure and unauthorized permission administration.

**Evidence boundary:** this is a record of the completed targeted source review. It does not claim runtime reproduction or test execution, nor does the top-level route-family mapping prove every nested handler/service has been exhaustively reviewed. No runtime code, test, migration, workflow or database was changed or executed.

The review artifact is documentation-only, committed as `c977cd498d1ba62bd259336864d823a7f80dcd6c`. It provides no same-head code CI evidence.

### Updated security evidence status

The source-review documentation now includes approval/asset-log, cash and contractor financial operations, fuel usage/containers, maintenance/payment authorizations, and user-directory/permission-administration route families. Remaining gates include exact handler/service/test crosswalk completion, explicit global fuel-container permission policy, adversarial runtime tests, transactional audit remediation, broader report/export and route-family completeness checks, and same-code-head CI.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.** The pre-existing Phase B B1 artifacts and subsequent Phase B documentation commit remain outside the authority of this Phase A review; do not extend, execute, merge, deploy or revert them automatically.


## 96. Contract lifecycle and approval revalidation

A new [A8 contract lifecycle approval review](./phase-a8-contract-lifecycle-approval-security-review.md) records contract CRUD, rate, variation and validation-schema evidence. Positive controls: scoped parent/child routes, transactional audit/schedule updates, effective-dated rates and historical snapshots. Critical residuals: update schema accepts every contract status while PUT requires only contracts:edit, allowing lifecycle transitions without contracts:approve; variation approval uses a pre-read PENDING check but no conditional state transition, so concurrent decisions can double-apply value/rate effects; pending variations can be approved after contract completion/termination; rate deletion has a timesheet count/delete race; projectName remains free-form. Tests were inspected by name, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 97. Contract lifecycle adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes non-approver status transitions, concurrent variation approve/approve and approve/reject races, variation approval after contract closure, rate-delete/timesheet insertion race and cross-company project reference tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 98. Project-cost report and salary privacy revalidation

A new [A8 project-cost report scope review](./phase-a8-project-cost-report-scope-security-review.md) records both project-cost endpoints and their tests. Positive controls: main endpoint scopes expenses, fuel, timesheets, cash, assets, employees, attendance, machinery and rates; approved financial rows are used. Critical residual: project-cost summary loads every employee with salary/status/hireDate without employee scope, then returns per-employee salary details. It also includes contractor names through timesheet relations without contractor scope. Main route includes employee/contractor names from expense relations and cash/transfer detail scope compatibility needs proof. Tests were inspected by name, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 99. Project-cost adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes project-cost salary employee-scope isolation, contractor-name scope through timesheets, expense/cash related-entity visibility, date-window validation and explicit cumulative salary-accrual semantics. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 100. Approval, asset-log, cash/contractor finance, fuel and maintenance test crosswalk

A new [A8 approval, financial, fuel and maintenance endpoint-to-test crosswalk](./phase-a8-approval-financial-fuel-maintenance-test-crosswalk.md) maps the latest source findings to route families and the adversarial acceptance catalogue.

The crosswalk:
- distinguishes source inspection, scenario cataloguing, test implementation verification and actual test execution;
- maps the generic approval queue, single/bulk approval actions, asset logs, cash advances, contractor advances/payments, fuel usage/containers, maintenance and payment authorizations to existing or newly specified test IDs;
- preserves the observed per-item partial-success behavior of bulk approval as a compatibility decision rather than assuming all-or-nothing semantics;
- adds explicit cases for entity-specific queue visibility, workflow authority, employee/wallet mismatch, payment target mismatch, global fuel-container permission, maintenance audit failure in both write orders, payment-authorization lifecycle audit and permission-administration authority;
- records the remaining need to pin exact route/test paths and map individual test functions.

**Evidence boundary:** this is a planning crosswalk. Existing test IDs are not proof of test implementation. Exact test-file/function coverage and execution have not been verified by this document. No tests or runtime code were changed or run.

The crosswalk was committed as `0fa3745c9836128a18d84b5489013b3c56019c85`. It is documentation-only and does not provide same-head code CI evidence.

### Updated Phase A status

The endpoint-to-test planning map is prepared for the reviewed approval, asset-log, cash/contractor finance, fuel and maintenance areas. The next Phase A task is to inspect exact test files/functions, identify implemented versus missing cases, and record fixture/side-effect assertions. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 101. Exact API test-file inventory and coverage inspection

The [A8 approval/financial/fuel/maintenance test crosswalk](./phase-a8-approval-financial-fuel-maintenance-test-crosswalk.md) now records exact test files, blob SHAs and test-function descriptions for the inspected approval, cash-advance, contractor-financial, fuel and employee-wallet suites.

Positive coverage confirmed by source inspection includes:
- approval pagination/authentication, basic bulk approval, per-record audit creation and loan approval/rejection flow;
- cash-advance payroll integration, edit permission, payment/accounting/wallet behavior, due-date validation and inactive-wallet rollback;
- contractor claim/advance/payment workflows, exactly-once and concurrent claim posting, payment idempotency, allocation/reversal and selected wallet behavior;
- fuel stock arithmetic, fuel-type and stock-bound validation, billable settlement lifecycle and claim-lock behavior.

Important missing coverage in the inspected tests includes cross-company/project queue and approval action isolation, mixed-scope bulk authorization, cash-advance foreign employee/wallet relationships, contractor payment foreign contract/beneficiary/wallet relationships, fuel foreign references and bulk scope, and global fuel-container permission behavior.

The inspected `tests/api` directory contains no dedicated `asset-logs.test.ts`, `maintenance.test.ts` or `payment-authorizations.test.ts`. The existing asset upload test does not cover asset-log parent/operator binding or maintenance/payment-authorization audit atomicity. This is a directory-scoped finding; it is not a claim that no similarly named test exists elsewhere in the repository.

**Evidence boundary:** exact test files were fetched and test descriptions inspected. The tests were not executed. "Existing test" means source code exists, not that it covers the complete adversarial requirement or passes on the current code head.

The crosswalk update was committed as `998741b423a6ba5268d44492c7b37f362f57bb15`. Documentation only; no same-head code CI evidence is implied.

### Updated Phase A disposition

The source-to-test mapping is now more precise for these domains. The next step is to finish any remaining test-file search outside the inspected API directory, then reconcile the full endpoint/test matrix and prioritize missing security tests. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 100. Payroll employee scope, payment and audit revalidation

A new [A8 payroll security review](./phase-a8-payroll-employee-scope-payment-security-review.md) records payroll routes, HR service and reconciliation service. Positive controls: list/summary/export scope employee IDs; payment and approval financial effects are transactionally grouped; payroll-generated expenses are protected. Critical residuals: explicit payroll employeeIds bypass employee scope; payroll line PATCH ignores URL payroll ID and targets body lineId; delete, allocations, audit, payments, adjustments and period-expense routes accept payroll/employee IDs without scope; bulk approval and reconciliation operate on arbitrary/global payroll IDs; wallet references lack caller access checks; approval/payment concurrency needs conditional state/balance claims; adjustment audit is non-atomic; evidenceUrl is arbitrary. Tests were inspected by name, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 102. Exact cash, contractor finance, fuel-container and payment-authorization route mapping

The A8 endpoint-to-test crosswalk now records exact source route paths and blob SHAs for:
- cash advances at `src/app/api/cash-transactions/route.ts`;
- contractor advances at `src/app/api/contractor-advances/route.ts`;
- contractor payments at `src/app/api/contractor-payments/route.ts`;
- payment authorizations at `src/app/api/payment-authorizations/route.ts`;
- bulk fuel usage at `src/app/api/fuel-usage/bulk/route.ts`;
- fuel-container reads at `src/app/api/fuel-containers/route.ts`.

It also maps adjacent positive tests in `tests/api/visibility-scoping.test.ts` and `tests/api/contractors-scoping.test.ts`. Those tests establish selected list/read scope controls, but do not replace tests for foreign employee/wallet/contract/beneficiary references on create or update.

The fuel-container source allows either `assets:view` or `content:fuel-containers`; the latter follows a different asset/fuel-transaction scope path. The policy must explicitly distinguish static reference metadata from live stock/custody balances and project operations.

The crosswalk update is documentation-only, committed as `590101ff1576bc452b29752f1e36c53ec269102f`. No tests were executed and no runtime/test code was changed.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 101. Payroll adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes foreign employee payroll generation, cross-payroll line ID substitution, foreign payroll delete/audit/payment/allocation access, bulk approval and global reconciliation scope, foreign adjustment/period expense, unauthorized wallet/evidence references, concurrent approval/payment and adjustment audit-failure tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 103. User directory, record-grant and payment-authorization route/test revalidation

The A8 endpoint-to-test crosswalk now includes exact current-source evidence for:
- `src/app/api/users/route.ts` and `src/app/api/users/[userId]/route.ts`: legacy user create/update/delete paths are disabled and direct provisioning to canonical Rust/PostgreSQL administration; the users list includes permission assignments and requires tenant-bound visibility review.
- `src/app/api/access/route.ts`: record-grant GET is not visibly bound to caller authority over the exact record; POST does call `canManageRecord`, but grant and audit writes are separate.
- `src/app/api/access/[id]/route.ts`: revoke loads/deletes a grant by ID and writes audit afterward, without a visible exact-record owner/manage check.
- `src/app/api/payment-authorizations/route.ts`: create resolves contractor through caller scope and uses a transaction, a positive control; no audit write was visible.
- `src/app/api/payment-authorizations/[id]/route.ts`: update performs a scoped pre-read but then updates by bare ID; no audit write was visible.

The crosswalk adds acceptance cases for directory tenant boundaries, exact-record grant visibility/revocation, grant audit atomicity, payment-authorization stale-pre-read races and lifecycle audit attribution. The inspected `tests/api` directory contains no dedicated user-directory, record-grant or payment-authorization test files.

The crosswalk update was committed as `975c765952885123991333696911ddcabc5e3abe`. Documentation only; no test execution or runtime remediation.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 104. Positive and missing security-test assertions refined

A further full-body assertion scan refined the test disposition in the [A8 endpoint-to-test crosswalk](./phase-a8-approval-financial-fuel-maintenance-test-crosswalk.md).

Positive controls confirmed in existing test source include:
- contractor watcher cannot read out-of-scope claim/payment/ledger records by direct ID;
- USER-scoped fuel-usage/timesheet reads and employee financial-summary 404 behavior;
- cash-advance edit permission, wallet debit/accounting, missing-wallet rejection and no-double-count behavior;
- loan approval/rejection/repayment and over-repayment checks;
- fuel stock bounds, fuel-type mismatch and usage detail behavior;
- bulk approval happy path and per-record audit creation.

The scan also confirms the remaining negative-test gaps: entity-permission isolation in the approval queue, mixed-scope bulk approval, foreign employee/wallet cash-advance references, foreign contract/beneficiary/wallet contractor-financial references, foreign fuel usage references, asset/operator log scope, maintenance audit rollback, payment-authorization audit lifecycle and record-grant list/revoke authority.

This is a test-source inspection only. No tests were executed. The crosswalk update is documentation-only, committed as `6a9c03bf58f2d39f686f751c390a8f37af253994`.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 102. Employee directory, profile and HR action revalidation

A new [A8 employee directory/profile security review](./phase-a8-employee-directory-profile-security-review.md) records employee root/profile, assignments, payroll, reimbursements, salary history, alerts, dashboard, list and upload routes. Positive controls: main employee list/profile and financial summaries use employee scope; salary history create and reimbursement financial writes have transactionally grouped ledger/audit operations. Critical residuals: /employees/list bypasses employee scope for both lite/full payloads and exposes broad PII via content:employees; bulk actions mutate arbitrary employee IDs; salary create/update bypasses employees:salary:manage; employee payroll subroute is not bound to URL employee ID or scope; reimbursement POST lacks employee scope and wallet access; salary-history/assignment POST lack scoped parent lookup; dashboard returns payroll salary aggregates to employees:view; employee ID upload remains public and unscoped. Tests were inspected by name, not run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 103. Employee HR adversarial test additions

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now includes content-only employee picker isolation, salary-manage permission bypass, bulk employee scope/financial-link guards, payroll URL/body binding, reimbursement employee/wallet access, salary-history/assignment scope, dashboard salary privacy, private ID upload and profile/bulk audit-failure tests. Planning only; no tests were implemented or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 105. Employee directory, profile and HR action evidence reconciled

The dedicated [employee directory/profile security review](./phase-a8-employee-directory-profile-security-review.md) is now connected to the adversarial acceptance matrix. The review covers the employee root/profile, assignments, audit, financial summaries, payroll, reimbursements, salary history, alerts, dashboard, lite/full picker list, bulk actions, uploads, and the HR/reimbursement services.

Positive controls to preserve include scoped main employee/profile and financial-summary reads, salary-field sanitization on covered profile/list responses, scoped employee audit/statement/assignment reads, transactional salary-history creation, and transactional reimbursement accounting/wallet/audit behavior. Existing employee tests cover selected salary visibility, bulk deactivation dates, statement calculations and upload type/size handling; they were inspected but not run.

The review records critical remaining gaps: global lite/full employee picker responses under employees:view or content:employees; bulk mutations by arbitrary employee IDs and bypass of the single-delete financial-link guard; salary create/update without employees:salary:manage; payroll subroute IDs not bound to the URL employee or employee scope; reimbursement POST without scoped parent and wallet authorization; salary-history and assignment POST without scoped parent; salary aggregates exposed under employees:view; profile mutation/audit split across writes; and public, unscoped employee identity uploads.

The adversarial matrix now adds SEC-EMP-03 through SEC-EMP-10 and TX-EMP-01 for salary authority, payroll parent binding, reimbursement/wallet scope, salary-history/assignment scope, salary aggregate privacy, private identity uploads, picker isolation, profile/bulk audit atomicity and mixed-scope bulk IDs. This closes the documentation crosswalk for this reviewed employee route family, not the underlying defects.

No runtime or test code changed. No tests or CI were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 106. Reporting and dashboard aggregate scope reconciled

The reporting review confirms meaningful positive controls: contractor portfolio reports pass contractor scope into shared report services; contractor statements resolve the requested contractor under scope; contractor and machinery dashboards scope their primary records and several related aggregates; the expenses dashboard scopes aggregate totals and recent rows; and existing restricted-WATCHER tests cover selected report paths.

Four residual source gaps remain explicit:
1. Project-cost summary loads employee salary records without visible employee scope, allowing cross-company/project salary accrual and paid-salary detail/aggregate exposure.
2. Its machinery-cost section scopes the machinery list but the approved-timesheet query is not constrained to the scoped machinery IDs, so a broader timesheet scope may contribute costs for out-of-scope machinery.
3. Contractor dashboard and machinery contractor-summary enrichment perform contractor lookups by IDs from scoped aggregates without applying contractor scope to the enrichment lookup itself. The IDs reduce exposure but do not replace a scoped predicate or proven same-tenant invariant.
4. Machinery-supply consumption reporting delegates to an aggregate service without caller scope.

The adversarial matrix now adds SEC-REP-01 through SEC-REP-05 for salary aggregates, machinery/timesheet intersection, report enrichment, machinery-supply consumption scope and aggregate/detail reconciliation. Existing positive report controls are preserved rather than misclassified as wholly untested.

The reporting source review and tests were inspected; no tests were executed. No runtime or test code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 107. Current branch evidence head and CI status after final-reconciliation updates

The current head of `phase2a/contractor-contract-management` is `19a3ceccca0ce20f9a9c85080f49f4b4d238bcb4`, the documentation-only update linking the employee and reporting reviews in the top-level route inventory. The immediately preceding consolidated review-package commit is `535d671140936c7618e1140c23b59469471f38ee`; the employee test-matrix additions are `2722e742ff65d4d6194653011faa06dac32bde16` and the reporting matrix additions are `fa65de38c7899e99096369e0dccdce3ebb872f81`.

GitHub reports no combined status entries and no push workflow runs for the consolidated review-package commit `535d671140936c7618e1140c23b59469471f38ee`. This means no checks/runs were reported for that commit by the queried endpoints; it is not a passing CI result. The route-inventory update is later and has not been treated as tested. No tests were executed locally or remotely during this continuation.

The package's earlier branch-head references are historical snapshots, not the current head. This section is the current evidence-head note. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 108. Active frontend API consumer and transport reconciliation

A targeted source pass inspected current page-level imports and the service-client modules. It confirms a mixed legacy/BFF transport state: wallet screens use the cookie-authenticated `/api/bff` Rust adapter, while the inspected employee, payroll, contract, contractor financial/compliance, machinery operations, asset/fuel, inventory, settings, sync and backup clients still use direct `/api/*` routes. Several page-level consumers were confirmed (approvals, inventory, wallets, reports, settings, employees, payroll, machinery and fuel).

The new [frontend consumer and API transport reconciliation](./phase-a8-frontend-consumer-transport-reconciliation.md) records exact source blob SHAs, page imports, transport base paths, route families, current test directory inventory and the cutover contract. This reinforces a key boundary: BFF catch-all does not transparently intercept direct legacy `/api/*` calls, and Rust endpoint prefix parity does not establish active frontend adoption.

The review is intentionally marked targeted rather than exhaustive. The full nested component/hook/store/PDF/upload import graph and every direct fetch outside service modules remain to be reconciled. Tests and CI were not executed. No runtime or test code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 109. BFF route registry and browser acceptance evidence reconciled

The BFF registry contains Rust prefixes for wallets, auth, AI, accounts, assets, claims, company, contracts, cost centers, contractors, expenses, goods receipts, inventory, journals, payments, payroll, projects, purchase orders, reports, supplier invoices and suppliers. The routing unit test checks segment boundaries and Axum route registration. However, active legacy service clients still call several registered families directly through `/api/*` (including contracts, contractors, assets, inventory and payroll). The registry therefore does not prove frontend cutover. Other direct families including employees, machinery, loans, backup and sync have no Rust BFF prefix and require real domain/adapter parity before migration.

The current Playwright browser suite contains 13 tests covering sign-in/session, tenant/project isolation, refresh rotation, project expense budget controls, cost centers, logout, project membership and AppSettings import. This is substantive coverage for the Rust project/finance/settings slice, but not comprehensive browser acceptance for the remaining legacy employee, payroll, contractor-finance, machinery, fuel, inventory, maintenance, approvals, access-grant, backup, upload or PDF/export workflows.

The frontend transport artifact now records the BFF prefix registry, test evidence and browser-coverage boundary. The known BFF legacy fallback cookie/header mismatch remains a source-level P0 blocker; the current helper tests do not reproduce the complete fallback route at runtime. No tests were executed in this pass. No runtime or test code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 110. Phase A frontend consumer reconciliation checkpoint

The active frontend transport review is recorded in `phase-a8-frontend-consumer-transport-reconciliation.md` (initial artifact `0b959b382bfa473fadd9a8f58f19ec0db96b04e8`, expanded BFF/browser evidence `304a8ba4e6f6ddbe985a49259482742e3ec3cbca`). The A3 preserve/replace/defer/unsupported matrix now includes the current consumer/transport addendum (`4f30f92cfd08c0d165de55bb9b73c53bf99811cd`), and the top-level API inventory links the frontend evidence (`3629196c3fa6ae256e7435e3784a51c278d86440`).

The central finding is mixed adoption: wallets and selected project/finance/settings workflows use explicit Rust BFF routes, but multiple still-active service clients call direct legacy `/api/*` endpoints. Some registered Rust prefixes have not been adopted by those clients; other legacy families have no BFF prefix. The 13-test browser suite covers the Rust project/finance/settings slice and does not certify broad legacy-screen parity. A feature-by-feature switch, not a global API base rewrite, remains mandatory.

The latest source-review checkpoint before this package update was `3629196c3fa6ae256e7435e3784a51c278d86440`. GitHub reported no combined status entries or push workflow runs for preceding frontend review commit `304a8ba4e6f6ddbe985a49259482742e3ec3cbca`; this is not a pass. No tests were executed. The full nested component/hook/store/PDF/upload import graph and method-level direct-fetch inventory remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 111. Nested frontend consumer spot-check and raw API call sites

A further targeted inspection of nested UI consumers confirmed that the direct legacy transport extends beyond top-level pages: attendance tabs use the legacy attendance client; contractor contract tabs use the direct contracts client; machinery-supply tabs combine legacy machinery/contractor/financial clients; asset detail/dashboard components use legacy asset, fuel and maintenance clients; and employee HR/profile components make direct raw fetch calls for contract and identity-document uploads. Expense reimbursement and cash-advance/payroll screens combine legacy finance APIs with the Rust wallet BFF. AI chat and Settings Center domain operations use explicit BFF calls.

The [frontend consumer transport artifact](./phase-a8-frontend-consumer-transport-reconciliation.md) now records these exact component blob SHAs and the mixed-client boundary. The nested scan was bounded to 25 UI files; the complete 172-file component/hook inventory, stores, PDFs, export/download and all raw fetch call sites remain open. This is not a claim of exhaustive frontend reconciliation. No tests were executed and no runtime/test code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 112. Store, reporting and PDF consumer graph evidence

A further source pass traced six core hooks/stores and report/PDF consumers. The asset, contractor, employee, expense and machinery stores all call legacy API clients; the expense query/store also use legacy auth/token and expense APIs. The report tabs use legacy contractor, employee, fuel, machinery, timesheet and cash-advance clients, with one direct raw `/api/project-cost/summary` fetch outside service modules. PDF preview/download components load settings metadata, while feature-specific PDF documents consume report data; authorization and scope must be verified at the originating data request, not inferred from client-side rendering.

The frontend evidence artifact now contains 41 selected UI/hook/report/PDF-adjacent file checks plus service-client/page-level mapping. This remains a targeted scan, not the complete 172-file graph; dynamic fetches, all PDF documents, dialogs, uploads and downloads remain open. No tests were run. No runtime or test code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 113. Frontend transport and cutover adversarial gates added

The A8 adversarial matrix now includes SEC-FE-01 through SEC-FE-08, TX-FE-01 and WF-FE-01. These require proof of the mounted screen's actual request path, method/DTO/response/error compatibility, secure BFF legacy fallback authentication, HttpOnly-only refresh tokens, safe mixed legacy/Rust financial operations, scoped PDF/export/upload/download paths, method-level permissions, no false cutover based on route-prefix existence, and real browser workflow coverage.

These are acceptance gates only; no tests were implemented or executed. The frontend evidence still shows mixed direct-legacy and BFF clients. No runtime or test code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 114. Preserve/replace/defer/unsupported matrix refreshed against current A8 evidence

The A3 disposition document now includes a current A8 status overlay for contractor/business identity, contracts and contractor finance, machinery, fuel, inventory, operational assets/files, wallets/cash, employees/payroll, expenses/reports, settings/sync/backup, permissions/audit, AI and generic main/subcontractor participation. It keeps business behavior preservation separate from legacy implementation preservation, and distinguishes replace (tested Rust/BFF parity), defer (later approved scope) and unsupported (prohibited target behavior).

The overlay makes the current mixed adoption explicit: wallet and selected project/finance/settings slices use Rust BFF, while many employee, contractor, machinery, fuel, asset, inventory, payroll, report, backup and sync consumers remain direct legacy paths. The existence of a Rust prefix or test is not cutover proof. The full nested import graph, method-level DTO/security/side-effect parity, comprehensive adversarial test execution and same-head CI evidence remain open. No tests or runtime code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 115. Continued nested workflow consumer evidence

The frontend transport artifact was extended with a further source pass covering asset list/form/log consumers, nested attendance editor/roster, cash-advance and employee-wallet surfaces, contractor claims/advances/payments/compliance/ID/supplies/profile tabs, and machinery assignments/logs/downtime/fuel-variance/forms/reports. Exact source blob SHAs and observed imports/raw request paths are recorded in section 13 of [the frontend consumer transport reconciliation](./phase-a8-frontend-consumer-transport-reconciliation.md).

This pass confirms three material cross-domain workflow boundaries:
- Cash advance remains a mixed legacy cash-advance/employee API plus Rust wallet BFF workflow.
- Contractor claims combine legacy financials, contracts, timesheets and inventory/supplies clients.
- Contractor and machinery identity-document uploads include raw fetch or service-specific upload paths; client-generated PDF exports depend on data retrieved through other APIs.

The follow-on scan is still targeted, not the exhaustive 172-file component/hook/PDF import-use graph. Dynamic request construction, all PDF document data sources, complete upload/download route inventory, DTO/error-envelope parity, endpoint-to-test coverage and real browser tests for legacy feature screens remain open. No runtime or test code changed; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 116. PDF data-source and export-path reconciliation

The frontend evidence artifact now maps the principal PDF/report workflows to their source APIs or stores and the corresponding client-side PDF/XLSX renderers. The inspected renderers are generally prop-driven and do not fetch records independently; therefore report scoping, tenant/project authorization, field restrictions and freshness must be enforced at the source data request and export caller, not inferred from PDF rendering or client-side download gating.

The map covers contractor operational and financial reports, contractor operations reports, employee reports, fuel reports, machinery reports, project-cost summary, asset log/list exports, contractor profile financial summaries and generic expense preview/download. It identifies the direct raw `/api/project-cost/summary` request, mixed legacy fuel/machinery/employee/contractor clients, and client-generated PDF/XLSX exports. Payroll and specialized PDF callers still need complete caller tracing; all dynamic fetch construction, upload/download route handlers, method-level DTO parity and the endpoint-to-test crosswalk remain open.

No runtime or test code changed; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 117. Upload, file-serving and server-export handler evidence

The frontend transport artifact now inventories eight active upload handlers (contractor ID, employee ID, machinery driver ID, employee contracts/documents, assets, expenses and company logo), shared upload helpers, contractor document metadata handlers, and the inspected machinery financial report, monthly fuel HTML/PDF, payroll CSV and backup endpoints. The source findings distinguish POST authorization from later static-file retrieval: the inspected upload handlers return paths under the public uploads directory, and this review did not identify an authenticated file-download proxy for those paths.

The acceptance matrix must resolve whether supplied record IDs are scoped to the actor's authorized employee/contractor/machinery/project, whether create permissions are correct for uploads to existing records, whether static identity-document paths are intentionally public, and whether file content, cleanup, replacement and record deletion are safe. The source pass also requires server-side export row/column scoping, CSV formula-injection checks, safe HTML output and admin-only backup retrieval.

These are adversarial evidence gaps, not confirmed exploit claims. Dynamic fetch construction across all consumers and method-level DTO/error/side-effect parity remain open. No runtime/test code changed and no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 118. Initial method-level DTO/permission crosswalk

The frontend transport artifact now compares the contractor reporting client, contractor financial client and machinery operations client against their legacy route handlers. It records verbs, paths, query/body shapes, permission gates, nested list envelopes, report response envelopes, and critical financial mutation semantics including claim state actions, payment idempotency, allocations and reversals.

This is an initial slice, not a completed all-domain DTO parity review. Employee, asset/fuel, payroll, inventory, reimbursement, settings, backup, sync, loans and generic API methods remain to be reconciled; the machinery operation rows still need full handler-level DTO validation comparison. Rust DTO compatibility and negative/zero-side-effect execution evidence remain open. No runtime/test code changed; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 119. Employee, payroll, asset/fuel and inventory method-level crosswalk

The frontend evidence artifact now maps the employee, payroll, asset/fuel/maintenance/asset-log and inventory/machinery-supply service clients to their corresponding legacy routes, verbs, request/query shapes, permission gates, response envelopes and principal side effects.

The source pass surfaced high-priority authorization/scope acceptance gaps: employee bulk delete shares the edit permission and its bulk mutations do not visibly apply employee access scope; leave approval updates by leave ID without visibly binding it to the URL employee; payroll bulk approval accepts IDs without a visible employee-scope predicate; payroll line update must prove the supplied line belongs to the path payroll; and payroll reconciliation/period expense preview must scope supplied identifiers. These are source-level findings requiring security tests and service-level inspection, not claims of confirmed exploitation.

The crosswalk also captures stock movement/transfer, adjustment approval/reversal, machinery supply issue/install/reversal, contractor settlement application/removal, payroll payment/approval/reconciliation and asset/fuel linked-expense side effects. Remaining generic API/settings/sync/backup/loans/reimbursements methods, full dynamic request construction, Rust/BFF DTO parity and complete route-to-test evidence are still open. No runtime or test code changed; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 120. Reimbursements, loans, settings, sync, backup and generic API reconciliation

The frontend transport artifact now maps reimbursement and loan service methods to legacy handlers; settings, sync and backup clients to their handlers; and the generic API wrapper's mixed direct-legacy versus explicit Rust-BFF transport paths. It also records the expense, cash-transaction, attendance and approval route families, including their scoped reads, linked financial side effects and transactional approval behavior.

The method-level review adds adversarial requirements for cross-employee reimbursement IDs, duplicate/overpaid loan repayments, sync force authorization, backup export/restore security, write-only settings secrets, expense bulk mutations, attendance upsert and multi-entity approval idempotency. The generic API wrapper still needs complete method extraction and exact route/auth/cache tagging. No runtime or test code changed; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 121. Shared API method inventory, wallet/access and BFF proxy evidence

The shared `src/services/api.ts` wrapper has now been reconciled method-by-method: Rust BFF users/admin, identity mapping, projects, project membership, cost centers and project expenses; conditional legacy/Rust user-permission management; legacy expenses, employee list, cash transactions, wallets/transfers, attendance, approvals and record-access grants; and the auth/session split. The dedicated expense upload path is recorded separately because it bypasses the ordinary JSON request helper and performs its own refresh/retry.

The corresponding route pass records wallet read scopes, transfer permission gates and service-delegated mutations; record-access grant/list/revoke handlers; and the BFF catch-all's distinct Rust-cookie versus legacy-Bearer forwarding behavior.

High-priority source-level concerns added to the acceptance matrix:
- Record-access grant listing is permission-gated but does not visibly verify access to the target record; revocation is by grant ID after expenses:edit without a visible record-owner/admin check.
- Wallet transfer handlers delegate employee/wallet scope checks to the service layer; both transfer endpoints need explicit service inspection and cross-scope tests.
- Cache keys are in-memory endpoint/method keys and do not include user/company/session identity; test user switching and tenant switching to rule out cross-session cache reuse.
- BFF proxy tests must prove Rust opaque cookies never reach legacy services, legacy JWTs never reach Rust, and refresh credentials are forwarded only to auth refresh/logout.

The repository-wide raw fetch/import consumer graph is not yet exhaustive; GitHub code search returned no usable results for broad fetch/URLSearchParams searches, so further targeted tree/path inspection remains. No runtime or test code changed; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 122. Document upload/download consumers and export reconciliation

The frontend consumer evidence now traces the employee and contractor identity-document tabs, employee HR contract/document uploads, payroll CSV/JSON/Excel/PDF export, project-cost summary/PDF, Settings Center direct Rust BFF calls, and the explicit legacy settings import workflow.

**Critical source-confirmed behavior:** `src/app/uploads/[...path]/route.ts` serves files under `public/uploads` without authentication, permission or tenant checks and marks responses public/immutable for one year. The route does include a path-containment check, so this is not a finding of path traversal. The employee and contractor ID tabs explicitly upload identity scans into this public upload tree. This is a data-classification/security blocker until the intended public/private split is documented and confidential documents are moved to private storage with authenticated, record-scoped downloads (or the project explicitly accepts and mitigates the exposure).

Additional evidence:
- Employee and contractor identity uploads are multipart direct fetch calls followed by a separate parent-record update, creating orphan/partial-success risk; they do not use the shared coordinated refresh helper.
- Employee ID upload handler requires employees:create even for a supplied employeeId; verify whether edit permission is intended for existing employee scans.
- Payroll export uses employees:payroll:view and employee scope for JSON and CSV; Excel/PDF are client-generated from JSON. Test format parity and CSV formula injection.
- Project-cost summary uses separate scoped expense/fuel/machinery/rate/timesheet queries; validate cross-domain project isolation and displayed-vs-PDF parity.

No runtime or test code changed; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 121. Shared API client method inventory and transport reconciliation

A method-by-method inventory has been added for every exported group in `src/services/api.ts`: users and permission overrides, identity mappings, cost centers, projects and memberships, project expenses/accounts, auth, expenses and attachment upload, employee list, cash advances/employee wallets, attendance, approvals and record-access grants.

The review confirms that the shared client is a mixed facade: Rust BFF calls use cookie-backed canonical sessions and snake_case/minor-unit DTOs, while many expense, attendance, cash-transaction, employee-wallet, approval and record-access calls remain direct legacy routes with Bearer compatibility and camelCase/major-unit payloads. The BFF catch-all only handles `/api/bff/*`; it does not intercept arbitrary direct `/api/*` legacy endpoints.

New A8 concerns include the retired register endpoint still exposed by the client (410), conditional legacy-versus-canonical permission APIs with different DTO casing, in-memory GET cache not visibly keyed or cleared by session identity, mutation invalidation limited to caller-provided prefixes, inconsistent ID encoding, and the unresolved record-level access-grant model alongside Rust project membership. These require source/service tests and browser acceptance; no exploit or parity claim is made.

No runtime or test code changed; no tests were executed. The shared API method inventory is not yet a full Rust handler schema/DTO parity proof. The remaining work is dynamic fetch/upload/download consumer tracing, component/hook/PDF import-use completion, endpoint-to-test mapping and final evidence reconciliation. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 122. Dynamic upload/download, document privacy and export-path evidence

The frontend evidence artifact now traces dynamic client-side PDF generation, payroll CSV/JSON-to-XLSX/PDF export, employee/contractor ID capture and upload, and the runtime `/uploads/[...path]` file-serving route.

A significant A8 decision is unresolved: the upload catch-all serves files without authentication or record-level authorization and marks them publicly cacheable for one year. This may be intentional for some assets, but identity documents, employee contracts and expense attachments require an explicit privacy decision. If private, the current public URL pattern cannot satisfy record-level access control.

The deeper route review also found that employee/machinery ID upload handlers accept optional record IDs without visible record-scope validation; employee document/contract upload handlers do not visibly check parent employee scope; contractor ID upload chooses create/edit permission based on contractorId but does not visibly resolve that ID under actor scope. The employee ID upload route always requires create permission even when used by an existing-record UI. These are source-level authorization and workflow findings, not confirmed exploitation claims.

Payroll export is scoped to employee access and existing tests cover filter and permission cases, but CSV escaping does not visibly neutralize spreadsheet formula prefixes. Existing upload tests cover MIME/size, basic permission and path traversal, but not cross-tenant upload binding or anonymous private-file access. Tests were inspected only; none were executed.

Additional A8 acceptance requirements now cover private file serving, upload-parent binding, upload/metadata compensation, content-signature validation, SVG/active-content policy, CSV formula injection, export dataset parity and Blob URL cleanup. No runtime or test code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 123. Endpoint-to-test evidence reconciliation

The current tree contains 203 Next.js API route handlers and 61 API integration test files. The frontend evidence artifact now compares selected high-risk employee, payroll, inventory, fuel, machinery supply, reimbursement, loan, wallet, upload, backup, approval and record-access route families with their existing test coverage.

Existing suites provide meaningful baseline coverage for stock receipt/adjustment/reversal, fuel no-negative-stock rules, machinery assignment/log/downtime flows, payroll filters and bulk approval, loan overpayment, reimbursement employee scope, upload MIME/size, and backup password gates. The review also identifies untested or unproven adversarial cases, including employee bulk-delete permission/scope parity, cross-parent leave IDs, out-of-scope payroll IDs for bulk approval/reconciliation, concurrent financial/stock replay, private-file anonymous access, upload-parent binding/compensation, CSV formula injection and record-access grant boundaries.

The 203/61 counts are inventory counts, not a coverage ratio or proof of missing tests for every individual route. The selected endpoint-to-test matrix is not yet exhaustive. All test files were inspected as source only; none were executed in this continuation. No runtime or test code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 124. Nested component consumers and raw-request acceptance evidence

The frontend transport artifact has been extended at §22 with a targeted inspection of nested contractor/employee tabs, record-access UI, payroll exports, PDF downloads, report tabs, the legacy settings-import panel, the contract service and contractor store. This confirms active consumer paths that are not apparent from top-level page imports alone.

Key additions to the A8 evidence:

- Employee contract/document tabs upload files through direct legacy-Bearer multipart requests, then separately create metadata records containing the returned file path. Contractor ID capture similarly uploads first and updates the contractor record in a second request. Both flows can leave orphaned files after metadata failure and need parent-record binding, compensation and retry-safe acceptance.
- The record-access dialog actively lists grants, fetches candidate users, and invokes grant/revoke operations. Filtering ADMIN users in the UI is not an authorization control; server-side grantor authority, target-record access, company/project boundary and revoke authority remain unresolved acceptance gates.
- Payroll CSV is server-generated while XLSX and PDF are generated in the browser from JSON. The source uses immediate Blob URL revocation after anchor click; browser acceptance must verify reliable downloads and cleanup. All formats must represent the same authorized dataset.
- Employee and contractor report tabs compose data from multiple service clients and generate PDFs/Excel locally. Each underlying query and each exported field must enforce the same employee/contractor/project scope.
- The contractor contracts tab is an active consumer of the direct legacy /api/contracts* client. The settings-import panel is an active consumer of the legacy preview/apply workflow; the sanitized importer rehearsal remains outstanding.

This is a targeted source inspection, not a complete import/use graph or a test execution. The frontend artifact records the inspected source blob SHAs and exact acceptance additions. No runtime or test code changed and no tests were executed.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 125. Route/service revalidation: access grants, payroll payment, bulk fuel and supply reversal

The A8 frontend evidence artifact now includes §23, a targeted source revalidation of active routes and service-level mutation boundaries. The consolidated blocker matrix records the findings in §40.

New high-priority blockers:

- Record-access GET does not visibly scope the requested parent record; DELETE does not visibly re-authorize the caller against the grant's parent record. Grant target-user scope and atomic grant/audit behavior also remain unresolved. No dedicated access API test file was found in the inspected test tree.
- Payroll payment computes outstanding amounts and the employee-wide allocation queue before entering its transaction. Exactly-once behavior under concurrent/replayed payment requests is not demonstrated; wallet, payment, cash transaction and expense effects must be asserted together.
- Payroll allocation endpoints pass the URL payroll ID into service methods after permission checks, without visible route-level parent scope. Cross-employee/project ID tests remain required.
- Bulk fuel usage does stock validation and record inserts in a transaction, but contractor/machinery parent scope is not visible in the handler and the bulk audit insert occurs after commit.
- Machinery supply reversal commits stock-ledger reversal before the separate supply/settlement/claim finalization transaction. Failure injection and safe recovery are required to prove the two ledgers cannot remain divergent.

Positive evidence retained: bulk fuel batch inserts themselves are transactional; inventory stock transaction services implement idempotency-key handling and transactional ledger/balance/audit paths; machinery supply issue checks an idempotency key and creates the issue within a transaction. These positive paths still need adversarial tests for their relevant concurrency and failure boundaries.

The source blob SHAs, test files inspected, and acceptance details are recorded in frontend evidence §23. This is source review only. No test was run, no runtime code was changed, and no dynamic defect reproduction is claimed.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 126. Focused test-name reconciliation for newly recorded mutation blockers

Frontend evidence §24 now maps the focused test files to the record-access, payroll payment/allocation, bulk fuel, machinery supply reversal and contract paths. It confirms useful existing coverage—partial payroll payments, insufficient-balance rejection, fuel no-negative-stock checks, machinery supply issue/reversal/settlement workflows and contract lifecycle tests—but also records what those test names do not establish.

Outstanding acceptance remains:

- Concurrent/replayed payroll payments with exact-once payment, wallet, cash and expense effects.
- Payroll allocation cross-employee/project scope and concurrent update behavior.
- Bulk fuel parent-scope, replay, stock contention and audit failure handling.
- Machinery supply reversal failure injection between stock-ledger reversal and finalization, plus safe recovery.
- Dedicated record-access grant/list/revoke tests proving cross-record/project/company denial and zero mutation on denied requests.

This is a test-source inventory only. No tests were executed, and test names do not prove assertions beyond those inspected. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 127. Report/PDF and identity-file consumer continuation

Frontend evidence §25 records a targeted continuation across payroll export, employee/contractor/fuel/machinery/project-cost reports, expense PDF preview/download, ID-document tabs, employee record uploads and the relevant Zustand stores.

The newly recorded acceptance gates are:

- Project-cost summary must enforce session, project and financial-field authorization on the server; an optional Bearer header in the active legacy consumer is not proof of access control.
- Payroll, employee, contractor, fuel and machinery reports must use equivalent authorized datasets across screen, CSV, XLSX and PDF, including salary-sensitive columns and employee/project filters.
- Blob URL revocation must be tested in browsers; several download handlers revoke immediately after clicking the anchor. Employee/contractor ID preview expressions allocate object URLs during render and need stable allocation and cleanup.
- Employee ID and employee contract/document flows issue upload and metadata writes separately. Require parent-bound private references and compensation or recoverable staging for metadata failure.
- Contractor ID upload uses a direct legacy upload path; server-side parent binding and privacy must be independently proven.

The inspection was targeted, not an exhaustive traversal of all PDF renderers or report loaders. It did not execute browser tests, API tests or any runtime checks. No code or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 128. Complete PDF renderer directory source scan

The 44 TypeScript/TSX files under src/components/pdf/ were all fetched and scanned for direct API transport, authentication/session access, browser storage, React state/effects and file URL access. No direct API fetch/Axios calls, authentication/session lookups, localStorage reads or API route calls were found in those PDF files. They are presentation components consuming supplied props; they do not establish authorization or row-level access.

The download and preview components in that directory separately manage browser state and Blob URLs, as recorded in §25. The machinery timesheet form references a supplied company-logo image prop but does not fetch the logo in the inspected source. A comment in the machinery financial renderer describes its expected API response shape; it is not an API call.

This closes the bounded renderer-directory transport scan only. It does not close the active caller/import graph, upstream query scoping, or row/field parity between on-screen reports and exports. No tests, builds or browser checks were run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 129. Report preview loader and settings importer continuation

Frontend evidence §27 adds source review of report preview loaders and the legacy settings import workflow.

- Contractor finance and operations report tabs actively compose multiple report-service datasets; each source endpoint requires independent contractor/project/company scope and consistent filters/permissions.
- Employee PDF preview loads employee wallet data in addition to report data. Permission to view the employee profile must not implicitly grant access to wallet/payroll financial fields.
- Several report preview modals use effect/ref-based Blob URL cleanup, while the shared downloadPdfBlob helper revokes immediately after anchor click. Browser download, print, stale generation and unmount behavior remain unverified.
- The settings importer has a separate read-only preview and explicit apply action. The client re-reads the legacy source and compares it with the preview snapshot before applying, which is positive stale-source protection. It still needs server-enforced actor/company scope, atomic version checks, replay-safe idempotency, concurrent apply handling and durable audit proof.
- Sanitized legacy AppSettings rehearsal remains outstanding.

No tests or browser workflows were executed. No runtime code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 130. Project-cost salary and legacy settings GET route revalidation

The focused route review found two additional P0 security boundaries:

- GET /api/project-cost/summary requires projectCost:view and scopes expense, fuel, machinery, machinery-rate and timesheet queries. Its employee salary query nevertheless enumerates employees without a visible employee scope, then returns names/status and calculated salary totals. Existing project-cost test titles cover financial calculations and approval filtering, not restricted employee salary visibility. Require an explicit employee scope and salary permission policy.
- GET /api/settings returns the entire legacy singleton AppSettings row without a visible auth/permission guard in that route. The returned object includes tax ID and contact details. Define a minimum public projection or gate the full settings read.

The importer assessment is refined: the Rust company settings import handler requires company:edit and settings:edit, locks tenant company/settings rows, checks expected versions and a company-scoped source-hash receipt, and writes company/settings/audit/receipt in one transaction. The HTTP test covers preview, overwrite confirmation, apply, exact replay and single receipt/audit counts. This is positive source/test evidence; tests were not executed. Cross-tenant denial, stale-version, concurrent replay and injected-failure rollback remain acceptance checks.

A8 frontend evidence §28 contains source details and the correction to the earlier preliminary importer gap wording. No runtime code changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 131. Employee and contractor report loader-to-route refinement

The employee wallet subrequest is not unguarded: GET /api/employee-wallet requires cashAdvance:view and scopes the requested employeeId using the employee access scope. This narrows the earlier wallet concern. However, the employee PDF client unconditionally fetches wallet data while its PDF affordance is separately permission-gated; define whether wallet is an optional section or whether both reports:generatePdf and cashAdvance:view are required. No wallet fields may appear without cashAdvance:view.

Employee report tabs load ACTIVE and ALL employee lists and expose salary fields/totals through UI toggles. The server-side employee list/detail endpoints must enforce row scope and salary/payroll field permissions; UI toggles do not authorize those fields.

The selected contractor report tab composes contractor profile, timesheets, fuel usages and machinery from separate service clients; the all-contractor financial report uses a separate broad endpoint. Dedicated contractor finance/operations report routes inspected require reports:view and build contractor access scope, but related service joins and every source endpoint still need independent scope verification.

A8 frontend evidence §29 records the loader, route and acceptance crosswalk. This is source-only review; no tests or runtime checks were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 132. Employee salary and all-contractor financial report refinements

Employee list and detail GET handlers apply employee row scope and employees:salary:view sanitization. The focused test source includes ADMIN, USER and MANAGER salary visibility/omission cases. This narrows the earlier concern: employee list/detail salary projection has positive source and test evidence, though the tests have not been executed.

The separate GET /api/project-cost/summary salary aggregation remains a P0 issue because its employee.findMany query has no visible employee scope or employees:salary:view check. Keep that finding specific to project-cost summary.

POST /api/contractors/financial-report requires contractors:view and derives contractor IDs from scoped machinery, then scopes related timesheets, expenses and machinery rates. This is positive scope evidence, but the intended breadth of contractors:view for financial report data needs policy confirmation; existing focused tests cover rate resolution and receivable threshold, not restricted roles or cross-project denial.

A8 frontend evidence §30 records the exact route and test-source reconciliation. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 133. Employee/fuel export service binding and permission refinement

Frontend evidence §31 confirms employeesApi.getAll maps to GET /api/employees, which applies employee access scope and salary-field sanitization. This is positive source evidence; the employee export's 5,000-row pagination behavior remains untested. Its separate settingsApi.get() dependency is covered by the independent legacy settings privacy blocker.

The FuelPage PDF action uses reports:generatePdf, but its financial-summary endpoint requires fuelUsage:view and applies fuel transaction and machinery scopes. Define and test the intended permission composition; a report-generation permission alone must not expose fuel financial data.

Both employee and fuel direct-download handlers revoke Blob URLs immediately after anchor click. Browser completion remains unverified. No tests, builds or browser workflows were run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 134. Asset, machinery and fuel export caller continuation

Frontend evidence §32 maps the asset list PDF, asset usage-log PDF, four machinery report renderers, the blank machinery timesheet form and the fuel purchase/issue/usage export controls.

New gates include: asset PDF visibility is nested under asset-create permission; asset-log PDF consumes the current store dataset; machinery summary PDFs use fixed pageSize 1000 and one calls the broad contractor financial-report endpoint; FuelReportsTab receives but does not use hasPermission and requests pageSize 100000; the blank timesheet PDF is a template rather than an approved timesheet record. The server APIs remain the authorization boundary, and the export callers must not imply complete results without pagination evidence.

Several direct-download paths revoke Blob URLs immediately after click. No browser acceptance, API tests, builds or runtime checks were run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 135. Payroll, asset, machinery and fuel report loader reconciliation

A8 frontend evidence §33 maps the active payroll, asset, asset-log, machinery and fuel export callers to their legacy API routes, permission policies, pagination limits and existing test files.

The most material new findings are: payroll export is unpaginated and loads all filtered payrolls/lines in one request; payroll CSV escaping does not neutralize spreadsheet formula prefixes; asset and asset-log PDFs render the current store page (default 10 rows); three machinery report endpoints clamp pageSize at 1000; and fuel transaction/usage export endpoints clamp pageSize at 100 even though their callers request 100000 once. Fuel exports therefore truncate any matching set larger than 100 rows unless pagination is added.

The report authorization policies are not interchangeable: payroll routes require employees:payroll:view; asset/log routes require assets:view; machinery summary routes require machinery:view; the machinery summary PDF's contractor financial report requires contractors:view; fuel transaction/usage routes require fuelUsage:view. UI-level reports:view or reports:generatePdf checks do not replace these route policies. Machinery work-hours related-rate enrichment needs explicit scope verification. Existing test files cover selected calculations, filters and watcher behavior, but do not close the new export completeness, formula-injection, cross-scope or browser-download requirements.

No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 136. Employee and report-tab loader scope reconciliation

A8 frontend evidence §34 completes the targeted loader-to-route pass for Employee Reports, Contractor Finance, Contractor Ops and Project Cost Summary. The employee report tab calls GET /api/employees/list for ACTIVE and ALL records; that route requires employees:view or content:employees and sanitizes salary fields, but no employee row-scope predicate is visible. This is a separate row-level disclosure risk not covered by the existing salary-visibility assertions. Contractor finance report routes require reports:view and contractor scope; Contractor Ops combines reports:view routes with a fuel-variance route requiring machinery:view. Project Cost Summary calls /api/project-cost/summary, whose unscoped employee salary query remains a P0 blocker.

The active ReportsPage tab visibility rules are UI composition only; every underlying API permission remains authoritative. New tests are required for employee list scope, project-cost salary permission/scope and Contractor Ops fuel-variance permission combinations. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 138. Asset-store and fuel-page route map closure

A8 frontend evidence §35 traces the remaining asset-store loaders: dashboard, maintenance, nested asset-detail histories, fuel stock and fuel financial summary. The dashboard and maintenance routes show explicit permissions/scopes; however, dedicated asset dashboard, maintenance and asset-log route tests were not found in the inspected tree. Asset detail panels request bounded 50/20/20-row histories and must not be represented as complete exports. FuelPage's summary PDF continues to expose the permission mismatch between its reports:generatePdf UI gate and the route's fuelUsage:view requirement, plus immediate Blob URL revocation.

No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 139. Employee report picker pagination correction

The EmployeeReportsTab's `GET /api/employees/list` dependency is also unpaginated and uncapped: the route performs a full `findMany` for ACTIVE and ALL collections. The final blocker package now records this separately from the missing employee row scope and salary projection policy. Require a scoped minimal picker payload and a bounded/paginated contract. No tests or runtime checks were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 140. Legacy contractor and expense PDF consumer reconciliation

A8 frontend evidence §37 maps the remaining legacy contractor and expense PDF consumers. Contractor profile PDFs use timesheet and fuel-usage data loaded once with pageSize=100; the older ContractorReportsTab requests 500 but both API routes clamp at 100. Neither caller iterates pages. In addition, the store's child fetch actions swallow failures, allowing ensureProfileData to mark the profile loaded when a timesheet or fuel-usage request failed. Expense PDFs use the currently loaded expense-store page (default 50; API cap 100), not a proven all-filtered export. PDF preview components are presentation-only and do not supply authorization; the underlying API routes remain responsible for scope.

The final blocker matrix now records pagination, false-complete profile state, expense current-page semantics and direct-download URL lifecycle separately. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 141. Employee and contractor profile PDF completeness reconciliation

A8 frontend evidence §38 completes the remaining employee and contractor profile PDF paths. Employee register PDF requests 5000 employees once, but GET /api/employees caps each page at 100. Employee profile PDF combines a scoped employee detail response (only 20 paid-by and 20 paid-to expenses) with the wallet route's full, unpaginated ledger. The employee statement dialog is a separate endpoint requiring employees:payroll:view and employee scope; its existing statement test does not establish the profile PDF's completeness. Contractor profile PDFs remain subject to the 100-row timesheet/fuel pagination and loaded-state issues in §37.

No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 142. Bulk employee financial-summary permission blocker

A8 frontend evidence §39 identifies a separate sensitive-data gap in the selected employee financial summary: the frontend calls POST /api/employees/financial-summary; the route correctly scopes selected employees and expense/cash/attendance aggregates but returns employee salary and salary-derived metrics under employees:view alone, with no visible employees:salary:view check. The PDF button's reports:generatePdf gate is UI-only and does not authorize the API data. This remains a P0 blocker until route-level salary policy and direct tests are in place.

No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 143. Per-machinery financial PDF route and acceptance status

A8 frontend evidence §40 maps the machinery financial dialog to GET /api/machinery/:id/financial-report. The endpoint requires machinery:view, scopes the machine, timesheets and fuel usages, applies date filters, and fetches all matching rows for the selected machine without pagination. Its rate-tier query is constrained by machineryId after parent authorization but lacks an explicit machineryRate scope predicate. Existing tests cover calculation and date filters, not large-history behavior or rate-scope substitution. The UI's reports:generatePdf gate remains distinct from the route's machinery:view requirement.

No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 144. Source fingerprint and remaining graph audit

The exact source paths and Git blob SHAs inspected for the targeted payroll, asset, machinery, fuel, employee, contractor and expense report callers are indexed in A8 frontend evidence §41. The index supports reproducibility but does not close the entire frontend consumer graph: all remaining non-PDF data consumers and dynamic import edges still require reconciliation. A8 therefore remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 145. Machinery operational tabs and picker evidence

A8 frontend evidence §42 extends the machinery caller graph beyond reports. The main table uses GET /api/machinery (machinery:view or content:machinery, scoped, paginated, cap 1000; store default 20). The dropdown uses GET /api/machinery/list (same any-permission policy and scope, but unpaginated). Assignments use GET /api/machinery/:id/assignments (machinery:view, scoped parent, unpaginated); daily logs and downtime use their respective scoped routes capped at 200; fuel variance requires machinery:view; timesheets require timesheets:view and cap at 100. Existing machinery-ops tests cover selected operational behavior but not large histories or all picker route policy combinations.

No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 146. Machinery operational source fingerprint note

A8 frontend evidence §43 indexes the machinery operational tab, store and route fingerprints. The service file SHA is now recorded in the §43 index. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.

## 147. Project Cost Summary salary scope blocker

A8 frontend evidence §44 traces the Project Cost Summary caller and route. Although the handler scopes expense, fuel, machinery, machinery-rate and timesheet data, its employee salary query has no visible employee access-scope predicate or employees:salary:view check. Existing tests cover machinery pricing/reconciliation rather than salary authorization. This is a P0 blocker: explicit salary-report policy and employee scope must be verified with cross-project and mixed-scope tests before A8 can be considered. No tests were executed.

## 148. Payroll export volume and CSV safety

A8 frontend evidence §45 traces dashboard payroll summary, paginated payroll table and the all-filtered-set export. The export preserves employee scope and filters but loads the full result in memory and its CSV escaping does not neutralize spreadsheet formula prefixes. Require a bounded/streamed/async export strategy and formula-safe CSV tests. Existing export tests do not close these gaps. No tests were executed.

## 149. Asset dashboard and fuel container scope reconciliation

A8 frontend evidence §46 traces asset dashboard, fuel-stock widget, maintenance, asset-log and statistics routes. The asset and fuel widget calls have independent permission requirements; the container-specific fuel stock branch returns metadata from an unscoped asset lookup; asset-log stats can convert individual query failures into successful zero-valued results. Add scope, independent-permission and fault-injection tests. No tests were executed.

The new source fingerprints are indexed in §44–46. This remains targeted caller evidence, not an exhaustive repository-wide component/import graph. No runtime or test files changed; no tests/builds/browser workflows/migrations executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 150. Fuel report export truncation and payroll download lifecycle

A8 frontend evidence §47 confirms that FuelReportsTab requests 100000 rows for purchase, issue and usage exports, while both source list routes cap each response at 100 and the callers do not traverse pages. Treat these exports as truncated beyond 100 rows until all-page or dedicated export behavior is implemented and tested. The payroll CSV direct download also revokes its Blob URL immediately after the click; browser completion remains unverified. The two dynamic imports recorded in §47 are targeted edges only and do not close the full dynamic import graph. No tests were executed.

Source fingerprints are indexed in §47. No runtime or test files changed; no tests/builds/browser workflows/migrations executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 151. Contractor report caller, scope and capacity reconciliation

A8 frontend evidence §48 traces the contractor finance and operations report tabs through the API client, routes, aggregation services and focused API tests. Finance report routes use reports:view and contractor scope; operations routes use reports:view with machinery or contractor scope. Fuel variance separately requires machinery:view, and the UI gate requires both machinery:view and reports:view, so permission composition is aligned. Existing tests cover report reconciliation, date windows and restricted-Watcher scope, but not large-history capacity. The services load unbounded source rows and aggregate in memory; preserve full-history semantics while adding volume/capacity acceptance. No tests were executed.

Source fingerprints are indexed in §48. The full component/import graph remains targeted rather than exhaustive. No runtime or test files changed; no tests/builds/browser workflows/migrations executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 152. Asset register PDF completeness and dynamic import-use edges

A8 frontend evidence §49 records that the asset register PDF renders only the current store page (default 10; API cap 100) and its button is nested under assets:create despite the explicit reports:generatePdf check. It also adds targeted dynamic PDF import edges for asset list, employee register, employee financial summary and fuel summary. The employee register's 5000-row request remains capped at 100. Fuel financial summary is a separate all-matching server aggregate with unbounded in-memory source-row loading. Blob URL cleanup remains unverified for the direct-download handlers. These findings extend, but do not complete, the dynamic import/lazy-component graph. No tests were executed.

Source fingerprints are indexed in §49. No runtime or test files changed; no tests/builds/browser workflows/migrations executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 153. Contractor profile financial tab pagination

A8 frontend evidence §50 traces the advances, claims and payments profile tabs to their list APIs. Each caller requests only pageSize=100 once; the API routes are paginated and return page metadata, but the tab loaders do not fetch subsequent pages. The routes retain separate permissions and contractor-derived scope. Require all-page loading or explicit first-page/recent labeling, plus 101+ row and cross-contractor tests. No tests were executed.

Source fingerprints are indexed in §50. No runtime or test files changed; no tests/builds/browser workflows/migrations executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 154. Asset usage-log PDF data-population reconciliation

A8 frontend evidence §51 confirms the usage-log PDF combines current-page detail rows (default 10; route cap 100) with separately fetched broader statistics, without an all-page export fetch. The asset filter selector likewise loads only the first 100 assets. Require an explicit current-page/full-report contract and align or label detail and summary populations. Existing asset-log stats failure substitution remains a separate blocker in §46. No tests were executed.

Source fingerprints are indexed in §51. No runtime or test files changed; no tests/builds/browser workflows/migrations executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 155. App-shell lazy module graph checkpoint

A8 frontend evidence §52 records 20 app-shell `next/dynamic` imports using the shared PageSkeleton fallback. This establishes the primary module-level lazy edges only; nested dynamic imports, PDF imports and lazy subcomponents remain a separate targeted graph and are not yet exhaustive. No chunk/build/browser behavior was exercised.

## 156. Employee/contractor report PDF import-use reconciliation

A8 frontend evidence §53 adds the EmployeeReportsTab's selected employee, employee roster and all-employee summary PDF imports, plus the ContractorReportsTab machinery PDF import. The selected/summary employee PDFs inherit the existing wallet/detail and bulk salary-scope blockers; the roster PDF inherits the unbounded employee picker issue; the contractor machinery PDF inherits the 100-row timesheet/fuel caps. These are targeted caller/import edges, not a complete repository-wide graph. No tests or browser workflows were executed.

## 157. Employee report PDF wallet permission composition

A8 frontend evidence §54 confirms the selected-employee PDF action is gated by reports:generatePdf but unconditionally requests the employee wallet endpoint, which requires cashAdvance:view. This can make the PDF action visible but unusable for users without wallet permission. Keep the API permission intact; gate the wallet section/fetch or require the combined permission. No tests were executed.


## 158. Current nested frontend and report-loader evidence continuation (2026-12-12)

The A3 and A8 transport artifacts were continued on the current audit branch:

- A8 transport reconciliation: commit `697ba8d682ab1f6794dbc374aaf240c1670fd31e`, adding §56 report-tab → data-source mapping, machinery summary export endpoint evidence and §57 endpoint-to-test crosswalk.
- A3 disposition reconciliation: commit `a5b566fc347fdc6c359f2761cd63cd6bc1d68ff4`, adding §42 report-export and §43 nested endpoint-to-test preserve/replace/defer decisions.
- Immediately inspected branch HEAD: `a5b566fc347fdc6c359f2761cd63cd6bc1d68ff4`.

### Newly reconciled caller edges

1. Machinery monthly template requests 50 timesheet and 50 fuel-usage rows per selected machine, while both APIs return pagination metadata and permit up to 100; the template does not follow subsequent pages. The printable monthly dataset can therefore be incomplete.
2. Machinery downtime tab requests 100 rows once, without pagination, despite a paginated route allowing up to 200.
3. Payroll nested dialogs and row details call employee list, period-expenses, allocation, wallet and payment-history endpoints. The employee/payroll scope and permission findings remain open at their route/service boundaries; parent page visibility is not sufficient authorization.
4. Asset and maintenance forms load employee/wallet/asset pickers separately. Maintenance asset picker reads one page of 100. Asset document upload is a separate pre-save request with no parent asset ID and an assets:create check even when the form is editing an existing asset.
5. Report-tab graph now explicitly maps employee, contractor, contractor finance, contractor operations, machinery, fuel, project-cost and expense tabs to their data sources. Machinery grouped PDF routes accept at most 1,000 rows per page; callers do not iterate pages. Existing fuel/contractor detail PDF truncation and project-cost salary-scope blockers remain open.

### Evidence boundary and remaining A8 conditions

- These additions are source inspections and documentation updates only.
- No tests, typechecks, builds, Playwright workflows, migrations, runtime endpoints or database operations were executed.
- The nested graph is more complete but is still not an exhaustive AST-derived import/use graph for every source file, every raw request, and every lazy/dynamic edge.
- The endpoint-to-test matrix remains incomplete for several UI consumers and adversarial cases. Existing legacy tests are not Rust parity tests.
- The new P1/P2 completeness and permission-composition findings require explicit acceptance tests before release. The pre-existing P0 salary-scope, employee/payroll child-scope, upload-parent-binding and other consolidated blockers remain release gates.

**Decision unchanged: A8 is PREPARED FOR OWNER REVIEW, NOT APPROVED. Phase B remains FROZEN.** No Phase B implementation, production import, migration execution, broad frontend cutover, PR merge or deployment is authorized.


## 159. Endpoint-to-test crosswalk continuation and current hold (2026-12-12)

A8 frontend evidence §57 now maps the newly traced machinery, payroll, asset, maintenance and report-tab callers to the current test-tree inventory. The crosswalk distinguishes:
- route-level business tests already present;
- missing caller/component/browser assertions for pagination and PDF/CSV/XLSX population;
- missing dedicated asset, asset-log and maintenance route test files in the inspected repository test tree;
- missing adversarial parent-binding and employee/project-scope cases for nested payroll routes.

The latest evidence commits are:
- A8 transport/test crosswalk: `06b782bfdea255a33ced93ebd4883181b2055abb`
- A3 disposition/test crosswalk: `07d92a756f4257eedbae7779cd13a2cf3737ec08`

The audit branch HEAD at the time of this update is `07d92a756f4257eedbae7779cd13a2cf3737ec08`. These are documentation commits only. No tests, CI, builds, browser workflows or runtime checks were run. The nested graph is extended but still not certified exhaustive; method-level DTO/authorization parity and the complete endpoint-to-test matrix remain open.

**A8 remains PREPARED FOR OWNER REVIEW, NOT APPROVED. Phase B remains FROZEN.**


## 160. Asset detail and machinery upload security caller evidence (2026-12-12)

A8 frontend evidence §58 and A3 disposition §44 add the following current-source findings:

- Asset detail loads only the first 50 maintenance, 20 asset-log and 20 fuel-issue rows for an asset; the corresponding APIs are paginated, but the detail component does not traverse pages.
- Asset-log form loads one page of 100 vehicle/machinery options and an unpaginated employee list.
- Machinery driver-ID upload is called from the edit-capable MachineryForm using multipart `machineryId`, but the upload route always requires `machinery:create`, does not visibly resolve the machine under caller scope, and incorporates the supplied ID into a public upload path. Parent binding, path containment, create/edit permission parity and file/DB lifecycle require adversarial verification.

Latest documentation commits:
- A8 transport §58: `06b782bfdea255a33ced93ebd4883181b2055abb`
- A3 disposition §44: `07d92a756f4257eedbae7779cd13a2cf3737ec08`

No runtime/test code or database was changed; no tests, builds, browser workflows or CI were executed. This evidence adds to the blockers; it does not close the nested import-use graph or authorize remediation/cutover.

**A8 remains PREPARED FOR OWNER REVIEW, NOT APPROVED. Phase B remains FROZEN.**


## 161. Machinery supplies, fuel-analysis and payroll-export caller continuation (2026-12-12)

The latest A8 transport artifact now includes §59, linking the machinery-supply security review to the actual mounted UI and checking option/history pagination. A3 disposition now includes §45.

New caller-level evidence:
- Machinery supplies tab requests 500 inventory items, but the inventory items endpoint caps at 100; its issue picker is incomplete beyond the first 100 items.
- The supply ledger uses pageSize=25 and is properly paginated; installation and pending-settlement services return at most 500 rows without pagination metadata.
- The supply consumption report is a full aggregate query, but its service boundary remains unscoped as recorded in the existing P0 fuel/supplies review. UI filtering does not close that authorization gap.
- Fuel usage record and asset-issue tables are server-paginated; monthly analysis and its downloadable report use separate aggregate/report endpoints.
- Payroll export applies employee access scope and requires employees:payroll:view, but fetches the complete matching payroll dataset in one unbounded query. Browser export/content reconciliation and large-volume capacity tests remain missing.

Documentation commits:
- A8 nested caller graph and fingerprints: `a4477dca6872b40c6bdc9bb182885cb816ef6598`
- A3 supply/fuel/export disposition: `7c65226dfeda6356d6f5cd786ad6af726ab304e2`

The audit branch HEAD before this final-package update is `a4477dca6872b40c6bdc9bb182885cb816ef6598`. These are documentation-only updates. No tests, builds, browser workflows, CI, migrations, runtime checks or database operations were executed. The broader frontend import/use graph and method-level endpoint-to-test matrix remain unfinished.

**A8 remains PREPARED FOR OWNER REVIEW, NOT APPROVED. Phase B remains FROZEN.**


## 162. Asset export population and supply-option caller crosswalk (2026-12-12)

A8 transport evidence §§59–60 and A3 dispositions §§45–46 now add these caller-specific details:

- Machinery supplies UI: inventory item picker requests 500 but receives at most 100; installation and pending settlement history each return at most 500 without pagination; supply ledger itself is paginated at 25 rows/page.
- Asset-list PDF receives only the current asset-store page (default 10 rows).
- Asset-log PDF receives only the current asset-log page (default 10 rows), plus aggregate statistics. Both handlers immediately revoke their Blob URLs after initiating the download; browser completion remains unverified.
- Existing security findings remain controlling: machinery supply services lack company/project scope contracts, asset upload requires parent-bound authorization, and employee/payroll report loaders retain the previously documented salary/row-scope blockers.

Latest evidence commits:
- A8 transport continuation through §§59–60: `9d80481e70f0bf90724efd0233643954f6bfa406`
- A3 disposition continuation through §§45–46: `9c5d2d6c5aa78c6b2bceb1cfb3dd24467e244a83`

The audit branch HEAD before this package update is `9c5d2d6c5aa78c6b2bceb1cfb3dd24467e244a83`. No runtime code, tests, migrations, workflows or database were changed; no test/build/browser/CI execution was performed. The frontend graph remains targeted rather than exhaustive, and endpoint-to-test coverage is still open.

**A8 remains PREPARED FOR OWNER REVIEW, NOT APPROVED. Phase B remains FROZEN.**

## 163. Asset-log and payroll child-route scope reconciliation (2026-12-12)

A8 frontend evidence §61 and A3 disposition §47 now link the asset-log create form and payroll adjustment/allocation/payment dialogs to their exact route and service authorization boundaries.

New source-visible release gates:
- Asset-log POST accepts selected assetId/operatorId after DTO validation and does not visibly resolve either parent under caller scope before insert.
- Payroll adjustment POST checks employees:payroll:manage but does not apply the employee scope used by its GET counterpart; the service resolves the supplied employee globally and recalculates that employee's payrolls.
- Payroll allocation GET/POST and payment GET/POST check coarse payroll permissions but resolve payroll IDs globally in their services/routes. No scoped parent binding is visible.
- Existing tests cover arithmetic, lifecycle and coarse permission denial, but not cross-company/project employee or payroll IDs. No dedicated asset-log route test file was found in the inspected tree.

These are source-level findings, not reproduced cross-tenant exploits. The next verification must add adversarial isolated-company/project tests and enforce parent resolution at the service/transaction boundary. Do not treat UI selectors or parent list scope as authorization.

Latest evidence commits:
- A8 §61: `3d1a5fbdc22c7eed1126f6a5566cb7103fe59170`
- A3 §47: `aae6d4b660db70f22fd9b42886d0f5563b6d165b`

No runtime code, tests, migrations, workflows or database were changed; no tests/build/browser/CI execution was performed. **A8 remains PREPARED FOR OWNER REVIEW, NOT APPROVED. Phase B remains FROZEN.**

## 164. Machinery transfer and daily-log reference binding continuation (2026-12-12)

A8 frontend evidence §62 and A3 disposition §48 trace machinery assignment and daily-log forms through their nested contractor/contract references.

New evidence:
- Assignment transfer scopes the machinery parent, but resolves target contractor and optional contract globally; it checks only that the contract belongs to the submitted contractor. Assignment edit verifies assignment-to-machine parent binding, but replacement contractId has no visible relationship validation in the service.
- Daily-log create scopes the machinery parent, but validates optional contractId only by global existence. The service persists that contract reference without checking it against the machine's assignment/project.
- Daily-log UI uses pageSize=50 and consumes pagination metadata. Downtime UI requests only 100 rows from a route allowing 200; assignment history is unpaginated. These history completeness issues were cross-referenced with prior §42 rather than treated as new roots.

Latest documentation commits:
- A8 §62: `2853d038e1caff1bf7c6ee4a47448af20c655f06`
- A3 §48: `cc6db45e166c939099fe9eec97ddcaec8f3dc433`

These are source-level findings; no adversarial requests were executed. No runtime code, tests, migrations, workflows or database were changed; no tests/build/browser/CI execution was performed. **A8 remains PREPARED FOR OWNER REVIEW, NOT APPROVED. Phase B remains FROZEN.**

## 165. Asset, maintenance and document upload reconciliation (2026-12-12)

A8 §63 and A3 §49 record the remaining asset forms and maintenance routes.

New release gates:
- Asset create/edit accepts assignedToId without visible employee-scope resolution.
- Asset-log PUT accepts operatorId without visible employee-scope resolution; POST parent binding remains separately recorded in §61/§47.
- Asset purchase can pass a caller-supplied walletId to expense creation; the wallet deduction helper checks existence, active state and balance but the inspected path does not verify caller wallet access.
- Maintenance create correctly resolves the selected asset under asset access scope and maintenance detail/list routes are scoped. However record creation, asset status transition and audit log are separate writes; no dedicated maintenance API tests were found.
- Asset documents are written to public/uploads/assets after assets:create permission only, without asset parent binding or authenticated retrieval. Form uploads before metadata save, so failed metadata saves may orphan files. Confirm intended public visibility and add signature, privacy and compensation tests.

Latest documentation commits:
- A8 §63: f38e55dca8c3bd9b3c7b08f5d146e024eec6cbb0
- A3 §49: f65e8b519629bdd3e099a27d68cfd780d7265647

No runtime code, tests, migrations, workflows or database were changed; no tests/build/browser/CI execution was performed. A8 remains PREPARED FOR OWNER REVIEW, NOT APPROVED. Phase B remains FROZEN.


## 166. Final named frontend graph reconciliation — machinery, payroll, assets and reports (2026-12-12)

A8 transport evidence §64 and A3 disposition §50 now trace the remaining named UI surfaces, service wrappers, direct fetches, dynamic PDF imports and endpoint paths.

The latest pass covers:
- Machinery page, timesheets, assignments, daily logs, downtime, fuel variance, batch fuel usage, machinery selectors and grouped summary exports.
- Payroll list, generation, adjustments, inline edits, approval/revert, bulk approval, allocations, payments, reconciliation and CSV/XLSX/PDF exports.
- Asset list/detail, asset-log and maintenance callers, including their bounded histories and PDF consumers.
- Fuel, contractor, employee, machinery, contractor finance/operations and project-cost report tabs, including dynamic PDF renderers and direct-fetch paths.

New source-visible release gates:
- Fuel report exports request pageSize=100000, but fuel transaction and fuel usage routes cap results at 100; all six purchase/issue/usage Excel/PDF exports consume only the first page. P1 completeness defect.
- Selected contractor and machinery PDFs request 500 timesheet/fuel rows, but both routes cap at 100. Machinery grouped summaries request 1,000 and do not traverse totalPages. P1/P2 completeness/capacity gates.
- Payroll generation accepts explicit employeeIds without visibly applying employee access scope; period-expense preview accepts an arbitrary employeeId; employee payroll GET/approve/revert lacks visible parent scope; bulk approval globally resolves supplied payroll IDs; PATCH resolves body lineId globally without binding it to the route payroll ID; reconciliation accepts explicit IDs or all payrolls without visible employee scope. These are P0 source-level authorization gates requiring adversarial tests.
- Payroll list pagination is implemented and scoped; payroll export independently applies employee scope but fetches the entire matching dataset in one unbounded request.
- Machinery/employee/contractor lightweight list endpoints return scoped data without page metadata; this is recorded as a scale/capacity concern, not an established authorization bypass.
- Existing asset, asset-log, maintenance, project-cost salary-scope and nested payroll child-route findings remain cross-referenced to §§60–63; no duplicate root causes were created.

Latest evidence commits:
- A8 frontend caller graph §64: 5cbe496.
- A3 disposition §50: 3c8babe.

This is static source inspection. No runtime code, tests, database, migrations or workflows were changed; no tests, builds, browser workflows or CI were executed. The named machinery/payroll/asset/report caller graph is now reconciled at source level, but A8 is not an approval: the P0/P1 findings and required endpoint-to-test/browser verification remain open.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 167. First P0 payroll remediation checkpoint — explicit employee IDs

The first payroll-generation scope gate from §166 has been changed in source and a regression test has been added.

- Runtime route change: `src/app/api/payroll/route.ts` resolves every explicit employee ID under `buildAccessScope(user, "employee")`, de-duplicates IDs and rejects a batch containing any missing/inaccessible employee before starting generation.
- Regression test: `tests/api/hr-endpoints.test.ts` proves a manager can generate payroll for an owned employee and that a mixed owned/foreign employee batch is rejected with no payroll rows for the attempted period.
- Runtime code commit: `e84c4b98b4fb8b9ac86e03883d11df62214a9a06`.
- Test commit: `6441496b9af2a1b691e637c83cef165692651ce7`.
- A8 source/remediation evidence commit: `3b43c840585d7c9965ffd0b35740ede1af7e12c8`.
- A3 disposition evidence commit: `b9dbfe49fbcdaf6dd2cdc1cfc31903489e240015`.

Status: **source remediation committed; test execution and build/CI verification pending**. Do not mark the finding verified or close A8 until the isolated API test is run and passes. The other five payroll P0 gates remain open, followed by the separate P1/P2 export and pagination findings.

No database, migration, production environment, deployment or Phase B work was performed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 168. Second P0 payroll remediation checkpoint — period-expense preview

The period-expense employee-ID disclosure identified in §166 has been addressed in source and a regression test has been added.

- Route change: `src/app/api/payroll/period-expenses/route.ts` resolves the requested employee under the caller's employee access scope before invoking the aggregate service.
- Inaccessible/missing employee IDs return 404 with a common message.
- Test: `tests/api/hr-endpoints.test.ts` asserts a manager can preview an owned employee and receives 404 for an ADMIN-owned employee outside its scope.
- Route commit: `010476aea8aa8df61d181f0ec7d46893bd94011e`.
- Test commit: `bffebd29a3fbbe3fd688222eb9f8557b9206bc0e`.
- A8 evidence commit: `ee088a2be4925e90650c016b9ade24742ef361b9`.
- A3 disposition commit: `f1ff9633ce771efb13e03312f90bb4b0fd2250bf`.

Status: **source remediation committed; test execution/build/CI verification pending**. Neither this finding nor the first generation-ID finding is considered verified until the isolated test suite passes. Remaining payroll P0 gates are still open. No database, migration, deployment or Phase B work was performed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 169. Third payroll P0 remediation — employee payroll child route

The employee payroll child route now scopes GET by the path employee and binds approve/revert payroll IDs to that same employee before invoking the service. Regression coverage was added for foreign history and mismatched payroll IDs. Route commit `c825d12`; test commit `4fa6de2`. Test execution pending.

## 170. Fourth payroll P0 remediation — bulk approval

Bulk approval now validates all existing selected payrolls against the caller's employee scope before processing any draft. A mixed-scope test asserts rejection and no partial approval. Route commit `bc420fa`; test commit `007b9b8`. Test execution pending.

## 171. Fifth payroll P0 remediation — payroll line update

Payroll line PATCH now binds lineId to the route payroll ID and checks the parent employee scope before calling the mutation service. A foreign-line test asserts rejection and unchanged line data. Route commit `df927fe`; test commit `ddeb2ff`. Test execution pending.

## 172. Sixth payroll P0 remediation — payment reconciliation

Reconciliation now validates explicit payroll IDs against employee scope and constrains the omitted-ID path to payrolls of accessible employees. An explicitly empty ID list means no candidates in the service. Regression coverage asserts foreign payrolls remain unchanged. Service commit `05eb9d4`, route commit `c790399`, test commit `c4cec7e`. Test execution pending.

All five new route/service fixes and the first two payroll fixes are source changes with tests added, not verified passes. Run the isolated payroll API suites and build/CI before closing any finding. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 173. P1 fuel-report export pagination remediation

All six FuelReportsTab exports (purchase, issue and usage in Excel/PDF) now fetch every page using a shared fail-closed pagination helper instead of requesting 100,000 rows from APIs capped at 100. The helper rejects missing pagination metadata or a page-count change during traversal. Unit tests cover page ordering, missing metadata, page-count changes and empty results.

Caller commit `49ce4d0`; refactor commit `73b4858`; helper commit `d4eb661`; test commit `6460bc6`. A8 evidence commit `8bc6d07c7ccde507854c5f1572725f0892b1860d`; A3 disposition commit `63656d2afcf6c84076fe749a37ed998df9035c0e`.

Status: source remediation and unit tests committed; execution and browser export verification pending. Contractor selected-report and machinery grouped-summary pagination remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 174. Contractor/machinery report PDF pagination remediation

Contractor report callers now traverse all timesheet and fuel-usage pages (100 rows/page) and all assigned-machinery pages (1,000 rows/page) for both contractor and selected-machinery PDF inputs. The shared helper fails closed if page metadata is absent or changes during traversal. Caller commit `3e22b00`; helper/test evidence is in §173.

Status: source remediation committed; unit execution and browser PDF row-count verification pending. Machinery grouped summary exports remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 175. Machinery grouped summary export pagination remediation

The three MachineryReportsTab PDF exports (contractor summary, fuel per machinery and work hours per machinery) now traverse all summary-route pages at pageSize=1,000 through the shared fail-closed helper. This removes the first-1,000-row truncation path at source level. Caller commit `c9f3a4f`; helper tests are indexed in §173.

Status: source remediation committed; test execution and large-dataset PDF/browser verification pending. Very large export memory/capacity remains a consideration. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 176. Additional machinery pagination remediation

Machinery monthly template data now traverses all machinery (1,000/page), timesheet (100/page) and fuel-usage (100/page) pages. Downtime history now traverses all pages at 200/page using its total/page/pageSize metadata. Batch fuel usage now loads all operational machinery selector pages at 1,000/page.

Commits: template `c874921`, downtime `6cc08aa`, batch selector `fa622aa`. Shared helper/test evidence is in §173.

Status: source remediation committed; test execution/browser acceptance pending. Assignment history remains an unpaginated API contract. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 177. Asset history and PDF export pagination remediation

Asset detail now traverses all maintenance, asset-log and fuel ISSUE pages. Asset-list PDF now exports every page matching current filters/sort. Asset-log PDF exports all filtered pages and computes summary metrics from those same rows; its asset selector also traverses all pages. Commits: detail `3fa90f0`, asset PDF `d652c8c`, asset-log PDF `ad44111`. Shared helper/unit tests are recorded in §173.

Status: source remediation committed; test execution and browser PDF/download verification pending. Very large client-side PDFs remain a capacity concern. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 178. Asset and inventory selector pagination remediation

Machinery-supplies inventory picker, asset-log form asset picker and maintenance form asset picker now traverse all scoped pages at 100/page. Commits: supplies picker `f9e24d0`, asset-log picker `5c4fd53`, maintenance picker `c732901`.

Status: source remediation committed; tests/UI acceptance pending. Machinery-supplies installations and pending-settlement lists remain capped at 500 without pagination metadata. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
