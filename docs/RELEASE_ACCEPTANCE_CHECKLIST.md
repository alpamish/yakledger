# YakLedger + NextErp — Release Acceptance Checklist

**Working branch:** `phase-b/payroll-lock-followups`  
**Release state:** Not release-ready; this document is a gate checklist, not a release approval.  
**Database/runtime constraint:** Native services; no Docker dependency.  
**Project boundary:** This document covers YakLedger only. YakAssist remains a separate project.

## 1. Completed foundations

The following work has implementation and prior CI evidence:

- Equipment issue lifecycle: asset-linked stock consumption, usage readings, contractor-deduction settlement, claim reversal, issue release and preserved settlement history.
- Journal integrity: equipment-linked stock movements cannot be detached from their posted journal, and the linked posted journal cannot be reversed while an active equipment issue depends on it.
- Cost-center hierarchy and lifecycle validation.
- Budget enforcement at accounting posting: overlapping approved budgets, STOP/WARN/IGNORE, reversed-journal exclusion and exact nullable cost-center matching.
- Equipment issue API client, screen, validated selector controls and date/asset filtering.
- Equipment issue CSV export with UTF-8 BOM, safe cell quoting and spreadsheet-formula injection mitigation.
- Equipment issue XLSX export with numeric AFN minor-unit values and formula-injection protection; print-to-PDF export uses browser-native print rendering for script shaping and RTL support.
- Existing project, finance, payroll, inventory, contractor, permissions and concurrency test suites remain in the repository.

Relevant previously green evidence:
- Equipment lifecycle and reversal: workflow run #50122882674.
- Cost-center lifecycle: workflow run #50134634974.
- Budget controls: workflow run #50240851356.
- Overlapping approved budget controls: workflow run #50242403705.
- Equipment API adapter and client tests: workflow run #50251507039.
- Equipment selector screen baseline: workflow run #50272031620.
- Equipment CSV feature browser acceptance: workflow run #50359260369 on feature commit `05db7a015e80db32dd372fda3760754b231763b8`.
- Full frontend validation, application/test TypeScript checks, native Bun/Vitest suite and PostgreSQL 16/Vitest suite: workflow run #50360330024 on candidate `8bef56430635ec2ab1b725d4c62bfd32adc3c9d4`.
- CSV/XLSX/print-to-PDF export tests, application/test TypeScript checks, full Bun/Vitest suite and PostgreSQL 16 suite: workflow run #50466799667 on commit `7d8bdf0845f8bad6e3b6b5a126de2f4d04e2b8f9`.

The browser acceptance run exercised the same browser-facing feature commit; the subsequent current-candidate commit only corrected a CSV test expectation. A fresh browser run on the exact current candidate is still desirable before release.

## 2. Equipment issue and reporting acceptance

- [x] Asset and stock-movement selector controls use the canonical Rust APIs.
- [x] Client restricts stock movement choices to negative ISSUE movements with a journal reference.
- [x] Backend remains authoritative for posted-journal, asset, contractor, company and project validation.
- [x] Equipment history includes usage readings, settlement mode, recoverable amount and claim status.
- [x] Report summaries include issued stock value, project-linked stock value, contractor recoverable amount, settled recovery and per-asset usage/cost.
- [x] Report costs normalize the negative inventory-ledger value into a positive expense display.
- [x] Report movement lookups respect the selected date range.
- [x] Equipment report recovery totals include only active deductions on POSTED claims; draft and reversed claim deductions are excluded. A PostgreSQL regression fixture verifies this boundary.
- [x] Verify equipment report totals against the signed stock movement, posted journal debit/credit, expense account, project/cost-center dimensions and contractor claim deductions on a PostgreSQL route-level fixture. The fixture checks recovery while the claim is POSTED, then confirms reversed history and a replacement DRAFT claim are excluded.
- [x] CSV, XLSX and print-to-PDF exports are implemented and covered by unit tests. XLSX monetary values remain numeric AFN minor units; text fields are protected against spreadsheet formula injection. PDF output is produced through the browser print dialog, not a server-generated PDF file.
- [x] Equipment history uses 200-record pages with a Load more action; pagination failure preserves already-loaded rows and supports retry. Filter controls are locked while a page is loading to prevent stale results from being appended after a filter change.
- [x] Report pagination decision: retain the 500-row maximum page size and whole-filter aggregation totals; do not add an aggregate row cap that could silently truncate reports or exports. The API returns deterministic grouped ordering and total_count, while the client fetches pages sequentially and fails if a page disappears or the returned row count changes. Monitor query duration and dataset size during UAT; consider keyset pagination only if measured scale requires it.

The equipment report is a summary over the linked stock movement and equipment issue records. It is not a replacement accounting ledger. The posted journal remains the accounting source of truth; contractor claims remain the recovery source of truth.

## 3. Cross-module integration and financial acceptance

Existing test areas include:
- Accounting posting, reversal, budget controls and journal invariants.
- Inventory stock-balance concurrency and inventory billing.
- Fuel usage, purchase expense, billing and replay/idempotency.
- Payroll recalculation, concurrency, adjustments, approvals, payments, wallet scope and reconciliation.
- Contractor concurrency, financials, claims/payments, compliance and reporting.

Remaining acceptance gates:
- [x] Reconcile equipment stock-issue movement values to their linked posted stock journals. The PostgreSQL regression selects two stock movements, verifies signed inventory movement value of -2,400 minor units, and independently verifies matching journal debit and credit totals of 2,400 minor units; Rust validation workflow #50751364070 passed on exact candidate `41477f7c90b7c96390e0fb488ddf12033912a557`.
- [x] Verify the focused goods-receipt reversal valuation path against the inventory control account. The PostgreSQL regression checks the signed stock-movement value against the net posted/reversed inventory-account journal balance before and after receipt reversal (500 minor units before; zero after); Rust validation workflow #50755807977 passed on test commit `6c74e91d61f0ccfddccb8b5532f13cc8575693c1` (workspace checks, SQLx migrations, backfill rehearsal, full workspace tests and PostgreSQL backup/restore drill all succeeded). This is focused receipt/reversal evidence only, not full inventory valuation reconciliation.
- [ ] Complete inventory valuation subledger-to-GL reconciliation across **all** movement classes and reversal paths.
- [x] Make canonical inventory ledger, opening-stock and reversal UI visibility reflect the authenticated user's `projects_all` scope. The frontend `/api/auth/me` mapping and permission store now retain refreshed `projectsAll`/`projectIds`; opening-stock, canonical-ledger and reversal controls are gated by company-wide scope while backend authorization remains unchanged. Browser regression verifies a project-scoped user receives `projectsAll: false`, has no opening-balance/canonical-ledger controls, and receives HTTP 403 from canonical movement and reversal endpoints; a company-wide admin receives `projectsAll: true` and sees the controls. Frontend validation workflow #1083 and Browser acceptance environment workflow #477 both passed on exact test commit `78cbcb2178ea074310e26929c89dfde724ad749b` (native Bun/TypeScript/Vitest, PostgreSQL 16/Vitest, isolated native PostgreSQL/migrations/Argon2 fixtures).
- [x] Verify inventory valuation reconciliation detects persisted subledger drift. The full-reconciliation integration fixture deliberately increases the journal-backed opening stock movement value by one minor unit inside a savepoint, then asserts the materials subledger reports 4,001 versus the GL control balance of 4,000, a difference of 1, and that the overall report is unreconciled; the savepoint is rolled back afterward. Rust validation workflow #1168 and Browser acceptance environment workflow #473 both passed on exact commit `9bb980335cef3e1f056f0f30c84ace1e47845c46` (workspace checks/tests, SQLx migrations, PostgreSQL backup/restore drill, isolated PostgreSQL browser environment and real browser acceptance). This is a negative-path drift-detection regression; comprehensive cross-class reconciliation and reversal coverage remains open. Focused coverage now includes adjustment gain/loss, fuel issue, goods-receipt reversal and opening stock; comprehensive cross-class reconciliation and reversal coverage remains open.
- [x] Verify opening-stock valuation against the inventory control account in full reconciliation. The accounting integration fixture posts a journal-backed `OPENING` movement (debit Inventory Materials / credit Opening Balance Equity) and asserts the materials stock subledger and GL control account both equal 4,000 minor units after the opening entry. Rust validation workflow #1167 and Browser acceptance environment workflow #472 both passed on exact commit `2b2ca3a9dcec7de5c9b2cf73e0e336cf69ea07b7` (workspace check/tests, SQLx migrations, PostgreSQL backup/restore drill, isolated PostgreSQL browser environment and browser acceptance). This is focused opening-stock evidence; all-movement-class reconciliation remains open.
- [ ] Reconcile equipment contractor deductions to claims, contractor balances and claim reversals.
- [x] Verify the focused project-budget/cost-center path across an approved budget, posted expense, both balanced journal lines and project budget variance. PostgreSQL integration test `project_budget_cost_center_reconciliation.rs` verifies explicit non-null cost-center retention, AFN 125,000 actual against AFN 100,000 budget, and AFN 25,000 variance; passed in Rust validation workflow #50752877091 on exact candidate `4ede3919b629027006154b327f22081d4c0cc198` (1 test passed). Browser acceptance environment workflow #50752876973 also passed on the same candidate. Broader reconciliation across inventory, payroll, contractor and all project reports remains open.
- [x] Verify revised project-budget version behavior: approving a new budget for the same project and exact period supersedes the prior approved version, while the variance report shows only the revised budget and preserves posted actuals and cost-center dimensions. Regression added to `project_budget_cost_center_reconciliation.rs`; Rust validation workflow #50769994306 and Browser acceptance environment workflow #50769994466 both passed on exact candidate `90ae740b2832b39cc3397e55d22b320d557d26b4`. This remains focused project-budget evidence; broader reconciliation across inventory, payroll, contractor and all project reports remains open.
- [x] Verify project-budget variance excludes a reversed expense while retaining the approved revised budget and cost-center dimension. PostgreSQL regression reverses the posted expense, confirms the expense and original journal are `REVERSED`, then verifies actual=0, remaining=150,000 and variance=-150,000 minor units. Rust validation workflow #50785938989 and Browser acceptance environment workflow #50785939051 both passed on exact candidate `b13487fd4d25bb7614688e94bc6118b2c44ee2b4`; the test request type was corrected to the public `journals::ReverseJournal` path in that commit. This is focused project-budget evidence only; broader reconciliation across inventory, payroll, contractor and all project reports remains open.
- [ ] Verify payroll attendance, repricing, wallet settlement and no-double-deduction across a full representative payroll cycle.
- [ ] Verify contractor advances, claims, deductions, payments, reversals and outstanding balances end-to-end.
- [ ] Verify fuel replay protection, stock availability and fuel expense accounting end-to-end.
- [ ] Confirm no negative stock or duplicate posting under concurrent retries.

The complete native Bun/Vitest suite and PostgreSQL test suite passed on candidate commit `8bef56430635ec2ab1b725d4c62bfd32adc3c9d4` (workflow #50360330024). This is test-suite evidence, not a substitute for the cross-module business reconciliation gates above.

## 4. Permissions, tenant isolation and browser acceptance

- [x] Browser acceptance workflow now includes `phase-b/**` pushes.
- [x] Added browser coverage for inventory permission denial and authorized equipment issue history access.
- [x] Added the required inventory-view permission to isolated browser administrator fixtures.
- [x] Browser acceptance passed on equipment export candidate `7d8bdf0845f8bad6e3b6b5a126de2f4d04e2b8f9` (workflow #50466799666). Re-run after subsequent pagination-lock UI refinement before release.
- [x] Verify equipment creation controls are hidden when either inventory-issue or asset-view permission is missing. Browser acceptance uses separate isolated users missing each permission; both cases passed in workflow #50752876973 on candidate `4ede3919b629027006154b327f22081d4c0cc198`.
- [x] Verify users cannot list equipment issue history or report totals across company boundaries when supplying a known foreign asset UUID. Creation remains protected by company-scoped asset and stock-movement lookups in the handler; browser coverage for cross-company selector behavior remains pending.
- [x] Verify asset, stock movement and contractor selectors are company-scoped. A PostgreSQL regression calls all three selector handlers as a foreign-company user with the relevant view permissions and asserts no known foreign identifiers leak; Rust validation run #50632480307 passed.
- [x] Verify project-scoped users cannot access company-wide equipment operations without the required scope. The PostgreSQL regression asserts history listing, report totals and issue creation are denied without company-wide project scope, and that denied creation has no side effects; Rust validation run #50632480307 passed.
- [ ] Complete browser checks for login, HttpOnly cookies, refresh, logout, role permissions and tenant isolation.

The browser workflow uses a disposable `yakledger_e2e` PostgreSQL database and seeded test-only identities. It must not be pointed at a live database.

## 5. Reports, exports and localization

- [ ] Validate finance, inventory, payroll, contractor and project reports against canonical posted data.
- [x] XLSX and browser print-to-PDF export actions implemented and unit-tested; verify real-world page breaks, date/currency formatting and print behavior during final browser/UAT review.
- [x] Verify equipment report pagination returns stable grouped rows and whole-filter totals across page boundaries, including an empty page beyond the final row. PostgreSQL route-level regression checks both pages and whole-filter totals, then checks the empty page; Rust validation workflow #50629654997 passed. Browser UI loaded a second page and confirmed all 201 rows in workflow #50752876973 on candidate `4ede3919b629027006154b327f22081d4c0cc198`.
- [x] Verify equipment CSV, XLSX and browser print-to-PDF exports fetch every filtered report page and never export only the visible page. Browser acceptance exercised CSV, XLSX and print-to-PDF against a 201-row mocked report and asserted that both offsets 0 and 200 were fetched for every export; workflow #50752876973 passed on candidate `4ede3919b629027006154b327f22081d4c0cc198`.
- [ ] Verify exports respect company, project and permission scopes.
- [ ] Check RTL layout readiness where existing Farsi strings are present.

### Dedicated future Dari localization phase

**Complete Dari support is intentionally deferred to a dedicated later phase.** Existing Farsi strings and partial RTL support are not completion of this requirement.

That phase must cover the entire application, including:
- Navigation, dashboards, all modules, dialogs, tables and settings.
- Consistent Dari terminology, number/date/currency formatting and validation messages.
- Error messages, notifications, empty/loading states and permission-denied states.
- All operational, finance, payroll, contractor, inventory and equipment reports.
- Every PDF/export template and print layout.
- RTL behavior, mixed Latin/Dari identifiers, form controls, charts and responsive layouts.
- Translation completeness checks and native-speaker review of domain terminology.

Do not mark localization complete until the entire supported workflow set has been reviewed.

## 6. Deployment and release operations

Existing operational documentation and tooling:
- `backend/deploy/README.md` — native deployment and recovery runbook.
- `backend/scripts/db-backup.sh`, `db-restore.sh`, `db-restore-drill.sh` — PostgreSQL backup and isolated restore drill.
- `scripts/backup.ts` and SQLite backup/restore services — legacy SQLite path.
- systemd service and backup timer templates under `backend/deploy/systemd/`.

Remaining operational gates:
- [ ] Confirm exact candidate commit and green CI evidence.
- [ ] Review pending SQLx and Prisma migrations and document compatibility/rollback implications.
- [ ] Run PostgreSQL backup and isolated restore drill on the release candidate.
- [ ] Verify SQLite backup/restore if the legacy Prisma path remains in production use.
- [ ] Define business RPO/RTO.
- [ ] Configure encrypted offsite backup replication and retention; current documented backup examples are local-only.
- [ ] Validate production secrets, HTTPS reverse proxy, secure cookies, CORS allowlist, database permissions and service account.
- [ ] Prepare release notes, migration sequence, rollback procedure, smoke tests and operator handover.
- [ ] Obtain explicit deployment approval. No deployment or live restore is implied by this checklist.

## 7. Release decision

A release may be considered only after all mandatory test, reconciliation, security, recovery and deployment gates above are closed and reviewed. The current working branch must remain unmerged until the owner explicitly approves the release/merge process.

No claim of full Dari support, full Rust/Prisma parity, offsite disaster recovery, or production readiness should be made before the corresponding gates are completed.

## 8. Cross-module security and platform audit follow-ups

The independent payroll/contractor/fuel audit reported additional items that are not release-closed by the equipment work:

- [x] Separate module capabilities, reference-list permissions and record access. `content:*` dependencies remain available to populate selectors but never widen record scope. Non-admin users remain limited to owned or explicitly shared records; entity `*:edit` permissions authorize operations but do not grant company-wide record visibility. Administrators retain company-wide scope. Regression tests cover selector dependencies and verify that edit permissions do not widen contractor, machinery or employee visibility. Full frontend validation passed on branch head `47f63e0a650cb7929007c5cffb9fce3b0d93b425` (workflow #50743371083: 134 files / 1,144 tests; PostgreSQL 16 Vitest job also passed). Browser acceptance passed on the same production-code state before subsequent test/documentation-only commits (workflow #50738563439).
- [x] Define the PostgreSQL backup API contract: the admin-only in-app `/api/backup` GET/POST routes now return HTTP 409 with the PostgreSQL operational workflow instead of listing misleading SQLite archives or attempting SQLite backup/restore. Regression coverage exercises both routes with a PostgreSQL `DATABASE_URL`.
- [x] Automated isolated PostgreSQL backup/restore drill passed in Rust validation workflow #50629654997: custom-format archive and manifest created, checksum/path tampering rejected, scratch restore completed, 76 base tables and 59 SQLx migrations compared, and financial invariants were clear. A release-candidate/production-sized drill remains required under Section 6.
- [x] Document the safe Prisma migration-baseline and forward/rollback policy in `docs/DATABASE_MIGRATION_POLICY.md`, including provider separation and the prohibition on resetting or baselining an existing database before schema comparison.
- [ ] Create and validate the actual SQLite/PostgreSQL migration histories and baseline against the intended deployment schemas. This remains blocked on identifying and reviewing the authoritative deployed database schema; no baseline DDL has been applied.
- [ ] Ensure the OpenCode audit branch receives the required CI workflow branch-filter updates independently before relying on its future pushes for validation. Do not merge or rewrite that branch without owner approval.

Latest assistant-branch validation evidence (different commits; not a single exact-candidate green run):
- Frontend validation passed on `5db358d2cbba1efd882664293b39d54796f253d6` (workflow #50621343561).
- Rust validation passed on `23423b38` (workflow #50621224409).
- Browser acceptance environment passed on `bf14292c` (workflow #50621220046).
- Migration tooling validation passed on `847ef1fb` (workflow #50621227679).

The above workflow results are useful component evidence but do not constitute one all-workflows-green result for the exact current branch head. The cancelled frontend runs were superseded by a later push.
