# YakLedger — Phase 0 Audit Closure and Phase 1 Readiness

**Repository:** `alpamish/yakledger`  
**Application branch audited:** `main-branch`  
**Report branch:** `planning/master-development-plan`  
**Closure scope:** Phase 0 static audit checkpoints 1–8  
**Status:** Audit documentation closed; implementation readiness is conditional  
**Execution boundary:** No application source, production database, migration, deployment, or test execution was performed for this closure.

---

## 1. Closure decision

Phase 0's planned source-inspection work is consolidated into the eight audit reports listed below. The audit has established a sufficiently broad map of the hybrid Next.js/Prisma and Rust/Axum/PostgreSQL system to move from discovery into controlled engineering remediation.

**Phase 0 is closed as a static audit and planning phase. It is not a declaration that YakLedger is production-ready, that the runtime baseline is green, or that the identified risks have been fixed.**

The master plan's review gate remains important: this closure presents the evidence and recommended order. Phase 1 implementation should begin only against an explicitly accepted backlog and task scope.

### What closure means

- The repository's architecture, feature coverage, API ownership, security, business workflows, database design, and operational recovery have been reviewed at source level.
- The findings are consolidated into one risk register and dependency-ordered remediation sequence.
- Phase 1 can start with bounded engineering-foundation tasks.
- No feature module should be declared migrated or complete based only on the presence of models, routes, or screens.

### What closure does not mean

- No complete runtime verification or live exploit reproduction has been performed.
- No test suite, build, migration replay, backup, restore, deployment, or recovery drill has been executed in this audit.
- No critical/high issue has been remediated by the audit reports themselves.
- The current application branch has not been changed.

---

## 2. Audit deliverables

All eight reports are on `planning/master-development-plan`:

1. [Current-state audit](PHASE_0_CURRENT_STATE_AUDIT.md) — architecture, repository inventory, feature matrix and baseline risks.
2. [Deep audit checkpoint 2](PHASE_0_DEEP_AUDIT_CHECKPOINT_2.md) — Rust business routes, authentication/session lifecycle, accounting posting, claims and retention.
3. [Business workflow audit checkpoint 3](PHASE_0_BUSINESS_WORKFLOW_AUDIT_CHECKPOINT_3.md) — payroll, attendance, contractors, advances, machinery, inventory, assets and procurement.
4. [Frontend/API integration audit checkpoint 4](PHASE_0_FRONTEND_API_INTEGRATION_AUDIT_CHECKPOINT_4.md) — frontend service calls, BFF routing, Rust route registry and migration boundaries.
5. [API ownership and contract matrix checkpoint 5](PHASE_0_API_ENDPOINT_OWNERSHIP_CONTRACT_MATRIX_CHECKPOINT_5.md) — concrete endpoint path and DTO mismatches and missing Rust parity.
6. [Authentication, permissions and project access checkpoint 6](PHASE_0_AUTH_PERMISSIONS_PROJECT_ACCESS_AUDIT_CHECKPOINT_6.md) — cross-stack identity, role vocabulary, company/project authorization.
7. [Database schema, migrations and integrity checkpoint 7](PHASE_0_DATABASE_SCHEMA_MIGRATION_DATA_INTEGRITY_AUDIT_CHECKPOINT_7.md) — schema ownership, tenant constraints, money representation, payroll and machinery data.
8. [Backup, recovery, deployment and reliability checkpoint 8](PHASE_0_BACKUP_RECOVERY_DEPLOYMENT_RELIABILITY_AUDIT_CHECKPOINT_8.md) — Docker packaging, PostgreSQL backups, restore drills, off-site copies and service operations.

These are complementary source reviews, not eight independent runtime certifications.

---

## 3. Consolidated current-state assessment

| Area | Static audit conclusion | Readiness |
|---|---|---|
| Frontend and legacy APIs | Broad and substantial feature coverage; many consumers still call legacy APIs directly | Partial / migration |
| Rust API and domain services | Substantial accounting and operational foundation; route coverage and parity are incomplete | Partial |
| API ownership | BFF, legacy routes and Rust routes do not yet have one complete, enforced ownership map | Not ready for broad cutover |
| Authentication and authorization | Two authorization authorities and permission vocabularies; project scope is not consistently enforced in reviewed Rust routes | Security remediation required |
| Accounting | Good posting/reversal foundations; idempotency, concurrency, dimensions and reconciliation need proof | Runtime verification required |
| Contractor workflows | Claims, advances and retention exist; concurrency and partial-release integrity require remediation/proof | Partial |
| Payroll | Payroll generation exists, but required attendance weighting and 31-day behavior are not fully represented | Business-rule gap |
| Machinery and fuel | Legacy coverage exists; Rust machinery and field-operation parity is incomplete | Migration gap |
| Inventory and assets | Rust inventory valuation and fixed-asset foundations exist; machinery-consumable lifecycle is incomplete | Partial |
| Database and migrations | Separate Prisma and Rust migration tracks; ownership, parity and tenant integrity need explicit controls | Not ready for uncontrolled deployment |
| Reports and Dari documents | Broad report foundation; project scoping and report-by-report reconciliation/visual acceptance remain | Unverified |
| Build and CI | TypeScript build errors may be ignored; no checked-in GitHub Actions workflow was found in inspected paths | Not ready |
| Backup and recovery | SQLite safeguards exist; PostgreSQL backup path, off-site copies and reliable restore verification are incomplete | Not ready for production |
| Deployment | Hybrid Next.js/Rust topology is not fully packaged/documented in repository deployment assets | Not ready |

No percentage-complete estimate is assigned. The codebase is substantial, but code volume is not a reliable measure of working ERP workflows.

---

## 4. Unified risk register

Priority definitions:
- **P0:** must be resolved before production access, financial cutover, or risky data operations.
- **P1:** core ERP correctness or migration blocker; resolve before the affected module is cut over.
- **P2:** important operational, maintainability, reporting or reliability gap.
- **P3:** enhancement after core correctness and controls.

| ID | Priority | Consolidated risk | Required outcome |
|---|---:|---|---|
| R-01 | P0 | Project/company access boundaries are not consistently enforced across backend routes | Central policy and negative tests for list, detail, mutation, reversal, export and reports |
| R-02 | P0 | Legacy and Rust authentication/permission systems have divergent authorities and semantics | One documented identity and authorization contract, secure session lifecycle and route-level enforcement |
| R-03 | P0 | PostgreSQL backup/recovery is not a complete, verified service; off-site protection is absent/incomplete | Automated encrypted off-site backups, checksum validation, alerting and successful isolated restore drill |
| R-04 | P0 candidate | Docker build context excludes a lockfile required by the Dockerfile | Reproducible clean image build with pinned runtime and lockfile |
| R-05 | P0 candidate | Rust workspace references a database crate that was not present in the inspected tree | Reconcile workspace manifest, crate path and migration runner; prove clean workspace build |
| R-06 | P1 | BFF prefix routing and API ownership are ambiguous; legacy and Rust contracts differ | Endpoint-level registry, exact segment-aware routing, one owner per endpoint and contract tests |
| R-07 | P1 | Financial amount representation differs between legacy and Rust models | Money data dictionary, exact conversion rules and round-trip/reconciliation tests |
| R-08 | P1 | Cross-company foreign-key integrity is not consistently guaranteed by database constraints | Composite tenant-aware relationships or equivalent enforced service constraints and adversarial tests |
| R-09 | P1 | Contractor retention release and advance recovery have concurrency/idempotency risks | Atomic, uniquely identified release events; locked/serialized FIFO recovery; subledger-to-GL tests |
| R-10 | P1 | Required payroll attendance weighting and 31-day calculation are not fully represented | Approved attendance model and tested 28/30/31-day payroll policy |
| R-11 | P1 | Machinery consumables lack a complete Rust issue-to-machine-to-contractor-settlement lifecycle | Typed usage/installation record, free vs deductible policy, idempotent settlement and reversal |
| R-12 | P1 | CI and test configuration can hide missing verification or skipped database tests | Required CI gates, explicit isolated test DB, no silent mandatory-test skips |
| R-13 | P1 | PostgreSQL/Prisma migration ownership and deployment order are not explicit | Persistence ownership matrix, reproducible migrations and schema drift checks |
| R-14 | P1 | Restore scripts and restore validation can produce false confidence | Fail-fast restore, complete object validation, checksums and application-level reconciliation |
| R-15 | P2 | Duplicate aggregate fields may drift from detail ledgers under concurrency | Transactional aggregate updates, locking/versioning and scheduled reconciliation |
| R-16 | P2 | Project/cost-center dimensional relationships are inconsistently constrained | Approved dimensional policy and company/project integrity checks |
| R-17 | P2 | Health/readiness, worker shutdown, production defaults and observability need hardening | Production-safe configuration, accurate readiness status, graceful shutdown and alerting |
| R-18 | P2 | Reports and Dari/Persian documents lack complete acceptance/reconciliation evidence | Report ownership, access tests, financial tie-outs and RTL/Vazirmatn review |

**Severity qualification:** “P0 candidate” means a static source finding strongly suggests a blocker, but a clean build or reproduction is still required before describing it as a confirmed runtime failure.

---

## 5. Required business rules to preserve

These are product requirements, not optional implementation details:

1. **Payroll:** sick/half-day attendance is weighted at 50%; holiday/off-day attendance is weighted at 100%; the approved monthly calculation must support a 31-day basis.
2. **Consumables vs durable assets:** oil, filters, fuel and similar consumed items remain consumables; durable equipment and capital assets follow a separate asset lifecycle.
3. **Machinery supplies:** every relevant issue must be traceable to the machine, date, quantity, usage/meter reading and project. It must explicitly be either company-funded/free or deductible from contractor payable/work settlement.
4. **Contractor advances:** FIFO recovery must be deterministic and concurrency-safe.
5. **Retention:** partial releases must be separately identified, capped, atomic and reconcilable to the contractor subledger and GL.
6. **Contractor receivable adjustment:** balances below AFN 1,000, including negative balances, are adjusted to zero; balances of AFN 1,000 or more remain unchanged. Confirm the precise report/settlement context before implementation.
7. **Financial history:** posted financial records are corrected through traceable reversal/adjustment workflows, not silent edits or deletion.
8. **Dari/Persian:** formal RTL output and Vazirmatn rendering are acceptance requirements for applicable screens, reports and documents.

---

## 6. Recommended Phase 1 execution sequence

Phase 1 should be an engineering-foundation phase, not a broad feature-building phase. Execute one task at a time on a dedicated branch, with a plan, focused tests, diff review and a commit at each checkpoint.

### Phase 1A — Establish a trustworthy build and test baseline

1. Reconcile the Rust workspace/database crate inconsistency.
2. Fix Docker context/lockfile mismatch and pin runtime versions.
3. Add a dedicated application typecheck gate; stop allowing production builds to ignore TypeScript errors once the baseline is remediated.
4. Establish CI for frontend typecheck, tests, build, Rust fmt, Clippy and Rust tests.
5. Require explicit isolated PostgreSQL integration-test configuration; make required tests fail rather than silently skip.
6. Record exact commit, commands, environment, database target, pass/fail/skip counts.

**Exit gate:** clean checkout can build reproducibly; required tests cannot silently skip; all verification is tied to a commit and isolated test database.

### Phase 1B — Security and access boundaries

1. Define one cross-stack identity, session and permission contract.
2. Separate or equivalently harden access and refresh credential lifetimes and rotation.
3. Centralize company and project-scope enforcement.
4. Audit every sensitive route and background job.
5. Add two-company/two-project adversarial tests.
6. Reconcile permission names and role semantics between legacy and Rust.

**Exit gate:** unauthorized cross-company and out-of-scope project access is denied by automated tests across all sensitive route families.

### Phase 1C — Data and financial integrity

1. Publish the authoritative table/domain ownership and migration matrix.
2. Define exact AFN money units and conversion boundaries.
3. Enforce tenant-aware relationships and project/cost-center dimensional rules.
4. Make retention releases and advance recovery atomic and concurrency-safe.
5. Reconcile journal, subledger and aggregate totals.
6. Prove clean database migration replay and schema drift checks.

**Exit gate:** financial postings, reversals, balances and migrations are repeatable, idempotent and reconcilable.

### Phase 1D — Operational safety

1. Implement PostgreSQL backup and restore using a production-appropriate method.
2. Add encrypted off-site copies, retention, checksum verification and alerting.
3. Fix restore fail-fast behavior and path/manifest validation.
4. Build and document the full Next.js + Rust API + worker deployment topology.
5. Add production-safe configuration validation, readiness semantics and graceful worker shutdown.
6. Perform a restore drill in an isolated environment and record measured recovery results.

**Exit gate:** a documented, repeatable restore succeeds and financial control totals reconcile after recovery.

### Phase 1 completion gate

Do not start broad module cutovers until Phase 1A–1D exit evidence is reviewed. A task may proceed independently only where its dependencies are satisfied and its risk is bounded.

---

## 7. Later implementation order

After engineering foundations, use this dependency order:

1. **Identity and project access** — required by every module.
2. **Accounting authority and reconciliation** — establish the financial source of truth.
3. **Expenses, payments and wallets** — core cash and ledger flows.
4. **Contractors, claims, advances and retention** — construction settlement.
5. **Employees, attendance and payroll** — implement approved attendance and 31-day rules.
6. **Machinery, fuel and timesheets** — field usage and contractor valuation.
7. **Procurement and inventory** — purchase, receipt, issue, return and valuation.
8. **Machinery consumables and contractor deductions** — connect inventory to machine history and contractor settlement.
9. **Fixed assets and maintenance** — separate durable asset lifecycle.
10. **Reports, Dari documents and management controls** — only after authoritative source data is stable.
11. **Controlled module-by-module cutover and legacy retirement** — only after reconciliation and rollback rehearsals.

---

## 8. Audit limitations and open verification

This closure is based on GitHub source and repository configuration inspection. It does not establish live runtime behavior.

The following evidence is still required during Phase 1:
- Clean checkout dependency installation, workspace metadata, build and typecheck.
- Frontend and Rust test execution with explicit pass/fail/skip counts.
- PostgreSQL migration replay against an empty disposable database.
- Cross-company and cross-project authorization attempts.
- Concurrent posting, retention release and FIFO recovery tests.
- Exact money conversion and financial reconciliation.
- Payroll tests covering attendance states and 28/30/31-day periods.
- Machinery consumables issue, free/deductible settlement and reversal tests.
- PostgreSQL backup, restore and application-level recovery drill.
- Production-like deployment and health-check verification.

No local environment, private deployment, production database or uncommitted working tree was inspected. Any static finding should be revalidated against the exact commit selected for implementation.

---

## 9. Branch and change boundary

- Audit reports belong on `planning/master-development-plan`.
- The audited application branch `main-branch` remains unchanged by this closure.
- This closure adds documentation only.
- No code, schema, migrations, secrets, production data or deployment settings are changed.
- Future implementation tasks must use dedicated task branches and follow the repository's commit/checkpoint protocol.

---

## 10. Final Phase 0 status

**Phase 0: CLOSED — static audit and planning deliverables consolidated.**

**Production readiness: NOT ESTABLISHED.**

**Next authorized planning step:** review and accept the Phase 1A–1D backlog, then execute Phase 1A as the first bounded engineering checkpoint. Do not interpret Phase 0 closure as permission for broad feature implementation or production cutover.

---

**Closure document:** `PHASE_0_CLOSURE_AND_PHASE_1_READINESS.md`  
**Prepared:** 2026-12-06
