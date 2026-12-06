# YakLedger Master Development Plan

**Repository:** `alpamish/yakledger`  
**Planning baseline:** `main-branch` at `b3bf8a57baa162ffc1fb71cbf2605afae015559a`  
**Plan branch:** `planning/master-development-plan`  
**Status:** Draft execution plan — audit-first; no implementation work authorized by this document alone  
**Product:** YakhshiLedger construction ERP  
**Primary operating context:** Afghanistan, AFN, Dari/Persian reporting, Shamsi dates where required

---

## 1. Purpose and planning rules

This plan turns the existing ERP and Rust migration work into a verifiable execution sequence. It is not a rewrite proposal. Preserve working Next.js functionality, complete the Rust/PostgreSQL transition incrementally, and do not remove legacy functionality until the replacement has passed parity and reconciliation gates.

### Non-negotiable rules

1. **No big-bang rewrite.** Continue the Next.js frontend and use the existing BFF/strangler migration approach.
2. **One owner per business operation.** Every write operation must have one authoritative implementation and one authoritative data source at a time.
3. **No dual posting or uncontrolled dual writes.** A module's legacy write path must be disabled before its Rust replacement becomes authoritative.
4. **Financial history is immutable.** Posted financial events are corrected by reversal/adjustment, not destructive edits or deletes.
5. **AFN money is exact.** No floating-point arithmetic for money; use integer minor units or an explicitly approved decimal representation.
6. **Company and project isolation are mandatory.** Every read, write, report, background job and export must enforce the caller's company/project scope.
7. **No production database in tests.** Integration tests must use an explicitly configured disposable test database; missing configuration must fail or be clearly marked skipped, never silently count as executed.
8. **Evidence before completion.** A route, screen, schema model or passing unit test alone does not make a business workflow complete.
9. **Preserve existing workflows.** Changes to payroll, contractor settlement, machinery and inventory must be checked against real operating rules before implementation.
10. **Small commits and checkpoints.** Each task should have a narrow scope, a test record and a reviewable commit. Do not mix unrelated cleanup with feature work.

## 2. Repository baseline

The plan was prepared against the `main-branch` head shown above. The repository currently contains:

- Next.js 16 App Router, React 19 and TypeScript frontend.
- A legacy Next.js/Prisma application and API surface.
- A Next.js BFF that routes selected requests to the Rust API.
- A Rust workspace using Axum and SQLx with PostgreSQL.
- Separate SQLite and PostgreSQL Prisma schemas.
- Rust modules for accounting, expenses, payments, wallets, contractors, claims, payroll, procurement, inventory, assets, projects and reports.
- Existing migration roadmap, assets implementation plan, testing report and agent instructions.

These are source-structure facts, not proof that every workflow is complete or production-ready. The current status of every module must be established in Phase 0.

### Existing documents to reconcile

- `docs/architecture/12_MIGRATION_ROADMAP.md` — migration strategy and phase outline.
- `Assets_Implementation_Plan.md` — assets, consumables, tools, machinery supplies and maintenance requirements.
- `TESTING_REPORT.md` — historical testing evidence; its dates and counts must not be treated as current.
- `AGENTS.md` — development commands, database/test rules and business invariants.
- `.opencode/plans/Plan.md` — older blueprint; contains historical model/route counts and must not override current source.
- `.omh-plan-todo.md` — planning-stage notes; distinguish locally generated artifacts from committed, reviewable project documents.

The Phase 0 output must identify conflicts and nominate one authoritative current specification. Do not silently overwrite or delete historical plans.

## 3. Target architecture

- **Frontend:** retain Next.js 16 / React 19 and existing screens while improving UX incrementally.
- **BFF:** keep it as the single browser-facing API boundary during migration. Use explicit route matching, not unsafe prefix ambiguity.
- **Backend:** Rust/Axum owns migrated business operations; legacy TypeScript services remain only for modules not yet cut over.
- **Database:** PostgreSQL is the target authoritative database for the migrated ERP. SQLite remains a development/legacy compatibility path only while explicitly supported.
- **Accounting:** Rust accounting engine is the sole general-ledger posting authority after financial-core cutover.
- **Authorization:** server-side permission checks and company/project scoping are enforced at every endpoint and service boundary.
- **Audit:** record actor, company, operation, entity, timestamp, request/correlation ID and relevant before/after or source references for sensitive changes.
- **Migration:** feature flags and route-level cutovers, with reconciliation and a rehearsed rollback for each module.

### Required architecture artifacts

1. Route-to-module and route-to-backend inventory.
2. Data ownership matrix (table/model, read owner, write owner, migration status).
3. Posting authority matrix (business event, current writer, target writer, cutover gate).
4. BFF route mapping and feature-flag register.
5. ADRs for unresolved architectural decisions.
6. Data migration and reconciliation runbooks.

## 4. Delivery phases

## Phase 0 — Current-state audit and safe baseline

**Priority:** P0  
**Production changes:** None  
**Goal:** establish what is actually implemented and safely executable on the current branch.

### Tasks

- [ ] P0.1 Record branch, commit, working assumptions, package/runtime versions and deployment topology.
- [ ] P0.2 Inventory all Next.js API routes, Rust routes, services, background jobs and UI modules.
- [ ] P0.3 Map every route to its frontend consumer, authorization rule, backend owner and database tables.
- [ ] P0.4 Inventory all Prisma models and PostgreSQL migrations; compare schema parity and identify drift.
- [ ] P0.5 Build the module status matrix: designed / schema / service / API / UI / automated test / end-to-end verified / production verified.
- [ ] P0.6 Inspect current GitHub Actions/CI configuration and document which checks actually run. Add no new workflow until current configuration is understood.
- [ ] P0.7 Run safe static checks and tests against isolated local test databases only. Record skipped tests separately.
- [ ] P0.8 Inspect authentication, cookie/CSRF handling, RBAC, company isolation, project scoping, idempotency and audit coverage.
- [ ] P0.9 Build a financial baseline/reconciliation checklist for expenses, payments, wallets, contractor balances, payroll, inventory and assets.
- [ ] P0.10 Reconcile documentation: mark obsolete counts and conflicting specifications; nominate the authoritative plan.
- [ ] P0.11 Produce a prioritized defect/risk register with severity, evidence, affected modules and recommended fix.
- [ ] P0.12 Produce a dependency-ordered implementation backlog with acceptance criteria and estimated complexity.

### Deliverables

- Current-state architecture map.
- Complete module implementation matrix.
- Route and data ownership matrices.
- Test/CI baseline with actual pass/fail/skip counts.
- Security and financial-integrity findings.
- Risk register and dependency-ordered backlog.

### Exit gate

No feature phase starts until the user reviews the audit and agrees on P0 blockers, module order and scope. No production data is modified.

## Phase 1 — Engineering foundations and migration controls

**Priority:** P0  
**Goal:** make changes safe, observable and reversible before broadening the Rust cutover.

### Tasks

- [ ] P1.1 Ensure production build cannot hide TypeScript errors; keep typecheck as a separate mandatory gate.
- [ ] P1.2 Establish a meaningful, incremental lint gate without attempting a repository-wide style rewrite.
- [ ] P1.3 Add/verify CI gates for frontend typecheck, test typecheck, unit tests, Rust formatting, Clippy and Rust tests.
- [ ] P1.4 Make database integration tests require an explicit isolated test database; report skips distinctly and fail CI when required integration tests are skipped.
- [ ] P1.5 Verify test fixtures are isolated, repeatable and safe; prohibit destructive test setup against configured production-like databases.
- [ ] P1.6 Verify BFF routing uses exact path-segment boundaries and has tests for neighboring/prefix-confusion paths.
- [ ] P1.7 Define feature flags, kill switches and per-module cutover/rollback procedures.
- [ ] P1.8 Define request correlation, structured logs, health/readiness checks and actionable error responses.
- [ ] P1.9 Verify backups, restore procedure and a documented recovery drill.
- [ ] P1.10 Add a dependency and secrets scan to CI where practical.

### Exit gate

A clean, reproducible baseline can be run from documented commands; required checks cannot pass by silently skipping; each migrated module has an explicit rollback route.

## Phase 2 — Identity, company/project boundaries and access control

**Priority:** P0  
**Goal:** establish reliable tenant and project boundaries across both backend generations.

### Tasks

- [ ] P2.1 Verify login, logout, session expiry, refresh, rotation, revocation and concurrent-session behavior.
- [ ] P2.2 Verify cookie flags, CSRF protections, origin checks, rate limits and credential handling.
- [ ] P2.3 Audit every Rust and legacy route for permission enforcement at both API and service layers.
- [ ] P2.4 Test horizontal access: user A cannot read, update, reverse, export or infer company B records.
- [ ] P2.5 Test project-level access and bulk-operation scoping, including out-of-scope identifiers.
- [ ] P2.6 Verify background jobs and reports preserve the initiating company/project scope.
- [ ] P2.7 Reconcile role/permission catalogs between legacy and Rust; prevent permission drift.
- [ ] P2.8 Verify audit coverage for user, permission, company, project and financial administration changes.

### Exit gate

A documented authorization matrix passes automated negative tests for every sensitive route family. No cross-company or cross-project access is accepted.

## Phase 3 — Financial core and accounting authority

**Priority:** P0  
**Goal:** make financial records accurate, explainable and reconcilable.

### Tasks

- [ ] P3.1 Verify chart of accounts, account roles, company defaults, fiscal years and accounting periods.
- [ ] P3.2 Verify money representation, rounding, currency handling and AFN minor-unit conversion end-to-end.
- [ ] P3.3 Verify journal validation: balanced debits/credits, valid accounts, company ownership, dates and open periods.
- [ ] P3.4 Verify posting is atomic, idempotent and concurrency-safe.
- [ ] P3.5 Verify reversals create traceable compensating entries and cannot be repeated incorrectly.
- [ ] P3.6 Verify expense lifecycle from document creation through approval/posting/payment/reversal.
- [ ] P3.7 Verify payment allocations, partial payments, overpayments, refunds and account movements.
- [ ] P3.8 Verify wallet funding, spending, transfers, reimbursements and reversals against the ledger.
- [ ] P3.9 Verify opening-balance construction and migration without inventing counter-entries from legacy memo records.
- [ ] P3.10 Reconcile trial balance, general ledger, balance sheet, income statement and project P&L.
- [ ] P3.11 Verify closed periods reject ordinary posting and corrections follow an approved adjustment process.
- [ ] P3.12 Define and enforce the single posting-authority matrix; disable legacy write paths before Rust cutover.
- [ ] P3.13 Produce a signed-off reconciliation pack comparing legacy operational totals with the Rust ledger.

### Exit gate

Every posted journal balances; retries do not duplicate money; reversals are auditable; financial statements tie to the trial balance; opening balances and subledgers reconcile with documented explanations for every variance. Finance approval is required before cutover.

## Phase 4 — Construction operations: contractors, payroll and machinery

**Priority:** P1  
**Goal:** complete the construction-specific workflows and connect them correctly to accounting.

### Contractors

- [ ] P4.1 Verify contractor master data, contract lifecycle, rates and approved variations.
- [ ] P4.2 Verify claims from draft through submission, verification, finance review, approval, posting and reversal.
- [ ] P4.3 Verify retention held/released, caps, tranches and contract snapshots.
- [ ] P4.4 Verify advances, FIFO recovery, deductions, payments and contractor statement.
- [ ] P4.5 Verify compliance documents and payment blocks/warnings.
- [ ] P4.6 Verify contractor subledger equals its GL control account.
- [ ] P4.7 Confirm the business rule for contractor receivables: balances below AFN 1,000, including negative balances, are adjusted to zero; balances of AFN 1,000 or more remain unchanged. Implement only after the exact affected report/settlement context is confirmed and covered by tests.

### Payroll and employees

- [ ] P4.8 Verify employee records, salary history, employment status and effective dates.
- [ ] P4.9 Verify attendance import/entry, duplicate-day protection and approval.
- [ ] P4.10 Verify payroll calculation, adjustments, advances/loans, deductions, final settlement and payment.
- [ ] P4.11 Apply confirmed attendance policy: sick/half-day = 50%; holiday/off-day = 100%; monthly calculation uses a 31-day basis where this is the approved payroll rule.
- [ ] P4.12 Verify payroll reruns, edits before posting, immutable posted runs and reversal.
- [ ] P4.13 Reconcile payroll net payable and employee advances to accounting.

### Machinery and field operations

- [ ] P4.14 Verify machinery register, contractor assignment, contract rates and effective dates.
- [ ] P4.15 Verify timesheets, daily logs, approvals, downtime and overtime.
- [ ] P4.16 Verify machine utilization, project attribution and contractor work valuation.
- [ ] P4.17 Verify fuel issue/usage, meter readings, variance and settlement.
- [ ] P4.18 Reconcile machinery and fuel costs to contractor/project ledgers.

### Exit gate

End-to-end contractor, payroll and machinery workflows pass with realistic fixtures. Subledgers reconcile to GL. Approved financial records cannot be silently edited or deleted.

## Phase 5 — Procurement, inventory, assets and maintenance

**Priority:** P1  
**Goal:** deliver a complete and traceable purchase-to-stock-to-use-to-settlement lifecycle.

### Procurement

- [ ] P5.1 Verify supplier records, purchase orders, approvals and revisions.
- [ ] P5.2 Verify goods receipts, partial receipts, returns and reversals.
- [ ] P5.3 Verify supplier invoices, matching tolerances, posting and payment.
- [ ] P5.4 Verify purchase order commitments against budgets and project dimensions.

### Inventory and consumables

- [ ] P5.5 Define item classification: consumable, stock material, spare part, reusable tool/equipment or fixed asset.
- [ ] P5.6 Verify warehouses, units of measure, item codes, stock movements and on-hand balances.
- [ ] P5.7 Verify receipt, issue, transfer, adjustment, stock count and reversal.
- [ ] P5.8 Verify costing/valuation policy and inventory-to-GL reconciliation.
- [ ] P5.9 Ensure stock balances are derived from movements, not silently edited as ordinary fields.
- [ ] P5.10 Verify negative-stock policy, backdated movements and concurrent issue/receipt behavior.

### Machinery supplies and maintenance

- [ ] P5.11 Support oil, lubricants, filters and spare parts as inventory consumables.
- [ ] P5.12 Record each issue against the specific machine, quantity, unit, issue date, operator/recipient and project.
- [ ] P5.13 Record installation/usage details where relevant (for example oil change, filter replacement and meter/engine-hour reading).
- [ ] P5.14 Support explicit cost treatment: company-funded/free issue versus contractor-deductible supply.
- [ ] P5.15 If deductible, link the issue to the contractor's payable/work settlement exactly once; if free, do not create a contractor deduction.
- [ ] P5.16 Reverse an issue and its stock/accounting/contractor effects together through a traceable correction workflow.
- [ ] P5.17 Preserve machine maintenance history and due-service information.

### Fixed assets and reusable tools

- [ ] P5.18 Verify capitalization policy: purchase does not automatically create a fixed asset.
- [ ] P5.19 Verify asset register, custody/assignment, location, condition and lifecycle.
- [ ] P5.20 Verify depreciation runs, disposal, impairment/adjustments and reversal.
- [ ] P5.21 Distinguish low-value reusable tools from consumed items and capital assets.
- [ ] P5.22 Reconcile asset cost and accumulated depreciation to GL.

### Exit gate

Purchase-to-receipt-to-issue/use-to-accounting is demonstrated end-to-end. Inventory valuation, machinery-supply deductions and fixed-asset balances reconcile. Reversals restore all affected balances without erasing history.

## Phase 6 — Reporting, Dari documents and management controls

**Priority:** P1/P2  
**Goal:** make operational and financial reports reliable for managers and accountants.

### Tasks

- [ ] P6.1 Inventory all existing reports, dashboards, exports and PDFs with their definitions and consumers.
- [ ] P6.2 Identify which reports read legacy data, Rust data or mixed sources.
- [ ] P6.3 Move financial calculations to server-side domain/report services; do not calculate authoritative totals in React components.
- [ ] P6.4 Verify filters, date ranges, Shamsi/Gregorian conversion, project and contractor scoping.
- [ ] P6.5 Verify Dari/Persian RTL output, Vazirmatn font rendering, number formatting and AFN labels.
- [ ] P6.6 Verify payroll, contractor statements, project costs, inventory valuation, asset register and cash/bank reports against source ledgers.
- [ ] P6.7 Add report snapshot/export traceability where reports are used as formal financial evidence.
- [ ] P6.8 Review performance for large datasets and paginate/filter server-side.

### Exit gate

Every critical report has a written definition, an authoritative data source, access-control tests and reconciliation evidence. Dari/Persian documents are reviewed using representative data.

## Phase 7 — Production readiness and legacy decommission

**Priority:** P0 before production cutover; otherwise final phase  
**Goal:** complete controlled operations and retire obsolete paths only when safe.

### Tasks

- [ ] P7.1 Complete security review and remediate all critical/high findings.
- [ ] P7.2 Complete backup and restore drill with measured recovery objectives.
- [ ] P7.3 Verify deployment configuration, secrets, migrations, health checks, logs and alerting.
- [ ] P7.4 Run load/concurrency tests on posting, payroll generation, inventory movements and reports.
- [ ] P7.5 Complete user acceptance testing with site, finance, payroll and management scenarios.
- [ ] P7.6 Cut over one module at a time with reconciliation and rollback rehearsal.
- [ ] P7.7 Disable obsolete legacy writes after each successful cutover.
- [ ] P7.8 Keep legacy data read-only for the approved retention period.
- [ ] P7.9 Remove legacy routes/services/schema only after dependency proof, backup and approval.
- [ ] P7.10 Publish operational runbooks, release notes and final decommission record.

### Exit gate

No unresolved critical/high security issues; tested restore; signed-off financial reconciliation; no duplicate posting authority; no unintended legacy write paths; business users approve the workflows.

---

## 5. Cross-cutting acceptance standards

Every feature/task must meet the relevant standards below before being marked complete.

### Functional

- Happy path and validation/error paths are covered.
- Permission-denied and out-of-scope cases are covered.
- Duplicate submission/retry behavior is defined.
- Edit, cancellation, reversal and history behavior are defined.
- UI, API and database behavior agree.

### Financial

- Amounts use exact arithmetic.
- Source documents link to their postings.
- Posted entries are immutable.
- Reversal is complete and idempotent.
- Subledger and GL reconciliation is tested.
- Project/company dimensions are preserved.

### Data and migration

- Migration is repeatable and resumable.
- Row counts and control totals are captured.
- No silent amount changes.
- Legacy identifiers remain traceable.
- Rollback and post-rollback reconciliation are documented.

### Quality

- Frontend app typecheck.
- Test typecheck.
- Relevant unit and integration tests.
- Rust fmt and Clippy.
- Build.
- Relevant API/end-to-end tests.
- No required integration test is silently skipped.
- Test evidence identifies commit SHA and database target.

### Security

- Authentication and authorization are server-side.
- Company/project scoping is enforced.
- Input validation and safe error handling are present.
- Audit trail exists for sensitive mutations.
- No secrets or production data in fixtures/logs.

## 6. Priority model

- **P0 — Blocker:** financial correctness, data loss, cross-company access, unsafe migrations, unreliable test/backup controls.
- **P1 — Core ERP:** contractor, payroll, machinery, inventory, procurement, assets and their accounting links.
- **P2 — Operational completeness:** reports, PDFs, UX consistency, bulk operations and performance.
- **P3 — Enhancements:** convenience, automation and nonessential dashboard polish.

A task's priority is based on business risk and dependency, not how visible the UI change is.

## 7. Git and agent execution protocol

1. Work from a dedicated task branch created from the agreed baseline.
2. Read relevant source, tests, migrations and current instructions before editing.
3. Write a short task plan listing files likely to change, risks and acceptance tests.
4. Confirm the task does not overlap unrelated working-tree changes.
5. Implement one coherent task; do not combine unrelated refactors.
6. Run focused tests first, then the required broader gates.
7. Inspect the complete diff, including untracked files and generated artifacts.
8. Commit only task-owned files with a descriptive message.
9. Record commit SHA, commands, pass/fail/skip results and known limitations.
10. Stop at the checkpoint and report; do not continue into the next task automatically.

No agent may run destructive migrations, reset a database, seed production, delete records or alter deployment secrets without explicit approval and a verified isolated target.

## 8. Initial execution backlog

The first execution sequence is deliberately audit-first:

| ID | Task | Priority | Dependency | Completion evidence |
|---|---|---:|---|---|
| A-01 | Confirm branch/head and inventory current repository documents | P0 | None | Baseline record |
| A-02 | Map frontend pages, BFF routes, legacy APIs and Rust routes | P0 | A-01 | Route ownership matrix |
| A-03 | Map Prisma models, Rust tables and migrations | P0 | A-01 | Data ownership/schema matrix |
| A-04 | Build module implementation/test status matrix | P0 | A-02, A-03 | Evidence-backed feature matrix |
| A-05 | Run safe quality/test baseline and identify skipped tests | P0 | A-01 | Reproducible test report |
| A-06 | Audit auth, permissions, tenant/project scoping and BFF routing | P0 | A-02 | Security findings |
| A-07 | Audit accounting posting, reversals and reconciliation | P0 | A-03, A-05 | Financial integrity report |
| A-08 | Review payroll, contractor and machinery workflows against business rules | P1 | A-04 | Workflow gap matrix |
| A-09 | Review procurement, inventory, assets and maintenance lifecycle | P1 | A-04 | Workflow gap matrix |
| A-10 | Consolidate findings into the accepted implementation backlog | P0 | A-01–A-09 | Prioritized, dependency-ordered backlog |

**Do not start A-02 through A-09 as broad parallel coding tasks.** They are read-only audit tasks and can be split after the source inventory is established. No implementation task is authorized until the audit results and backlog are reviewed.

## 9. Definition of ERP completion

YakLedger is not considered complete merely because all screens and CRUD endpoints exist.

The ERP is complete when:

- Core construction workflows can be completed from source document through approval, posting, payment/settlement and reporting.
- Payroll and contractor balances reconcile to accounting.
- Inventory quantities and values reconcile to inventory accounting.
- Machinery supplies are traceable to machines and correctly handled as free or deductible.
- Assets have controlled acquisition, assignment, maintenance, depreciation and disposal lifecycles.
- Company/project permissions are proven by negative tests.
- Reports reconcile to authoritative source records and render correctly in Dari/Persian.
- Backups, restore, audit, monitoring and rollback are tested.
- Legacy write paths are retired without losing historical access.
- Finance and operational users approve the actual workflows.

---

**Next checkpoint:** complete Phase 0 and present its evidence-backed findings for review. Do not begin broad feature implementation before that checkpoint is accepted.
