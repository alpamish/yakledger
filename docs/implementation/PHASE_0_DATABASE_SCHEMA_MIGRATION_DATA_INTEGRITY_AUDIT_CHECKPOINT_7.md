# Phase 0 — Database Schema, Migrations, and Data Integrity Audit (Checkpoint 7)

**Repository:** `alpamish/yakledger`  
**Audited application branch:** `main-branch`  
**Report branch:** `planning/master-development-plan`  
**Audit type:** Static source review of committed schemas, SQL migrations, and selected Rust workspace/bootstrap files  
**Execution:** No database connection, migration execution, application build, or test suite was run.

## 1. Executive summary

The repository has substantial database foundations: a PostgreSQL schema split into business schemas, 16 ordered Rust SQL migrations, explicit foreign keys and checks, integer-minor-unit accounting amounts, version columns, idempotency keys on several posting tables, and supporting indexes. The Prisma schema also contains a broad legacy application model and a PostgreSQL-targeted variant.

However, the database layer is not yet a single, consistently enforced source of truth. The most important risks are:

1. **P0 candidate — Rust database crate/workspace inconsistency:** `backend/Cargo.toml` declares `crates/db` as a workspace member, and `backend/crates/api/src/main.rs` imports `yl_db` for connection and migration execution. The inspected `backend/crates` directory listing contains `accounting`, `api`, `core`, `domain`, and `worker`, but no `db` directory. This is a likely workspace/build blocker if the listing is complete. It was not build-tested.
2. **P1 — Tenant integrity is not fully enforced by relational constraints:** many business tables store `company_id`, but foreign keys to project, user, contractor, wallet, item, warehouse, cost center, and related records generally reference only the target row's single-column `id`. The database therefore does not itself prove that both sides belong to the same company.
3. **P1 — Parallel persistence models have incompatible money representations:** legacy Prisma models retain monetary `Float` fields alongside `*Minor Int` fields; the Rust PostgreSQL schema generally uses `BIGINT` minor units. This creates rounding, range, and synchronization risks at the hybrid boundary.
4. **P1 — Payroll schema cannot express the required 31-day base:** migration `0016_payroll_common_fields.sql` restricts `days_per_month` to `(28, 30)`. It also adds summary fields but no daily attendance table in the Rust payroll migration chain.
5. **P1 — Contractor retention release integrity is incomplete at the database layer:** release rows are recorded individually, but there is no database uniqueness/idempotency key for a release event and no constraint that atomically reconciles the sum of release rows to the claim's aggregate released amount. The claim-level check only bounds the aggregate column by the held amount.
6. **P1 — Polymorphic references bypass foreign-key validation:** payment allocations use `target_type/target_id` and stock movements use `source_type/source_id`; the target/source IDs cannot be protected by ordinary foreign keys in their current form.
7. **P2 — Prisma migration history is not visible in the inspected `prisma/` directory:** the directory contains two schema files and seed/helper scripts, but no `prisma/migrations` directory was found. The Rust migration chain is versioned separately. The actual deployment workflow for Prisma schema changes needs explicit confirmation.

These findings do not mean every corresponding exploit or corruption event has occurred. They identify gaps in database-enforced guarantees or repository consistency that need targeted verification and remediation.

## 2. Scope and evidence reviewed

### Prisma / legacy persistence
- `prisma/schema.prisma` — SQLite datasource, legacy application schema.
- `prisma/schema.pg.prisma` — PostgreSQL datasource and PostgreSQL-specific generated client.
- Inspected representative models: `User`, `Employee`, `Attendance`, `Payroll`, `PayrollLine`, `Contractor`, `ContractorClaim`, `ContractorAdvance`, `InventoryItem`, `Warehouse`, `Asset`, and `Machinery`.

### Rust / PostgreSQL persistence
- `backend/Cargo.toml`.
- `backend/migrations/0001_core.sql` through `0016_payroll_common_fields.sql`.
- `backend/crates/api/src/main.rs`.
- `backend/crates/api/src/bootstrap.rs`.
- `backend/crates/core/src/money.rs` was identified in the repository tree; its complete implementation was not exhaustively audited in this checkpoint.

The Rust migrations inspected cover core identity and tenancy, projects/cost centers, accounting, payments, expenses, wallets, contractors/claims/advances/retention, payroll, inventory, procurement, fixed assets, performance indexes, journal reversal balances, wallet transfers, and payroll common fields.

## 3. Findings

### DB-01 — Workspace references a database crate that was not present in the inspected crate directory

**Severity:** P0 candidate — verify immediately  
**Evidence:**
- `backend/Cargo.toml` lists `"crates/db"` as a workspace member.
- `backend/crates/api/src/main.rs` calls `yl_db::connect(...)` and `yl_db::run_migrations(...)`.
- The GitHub contents listing for `backend/crates` returned `accounting`, `api`, `core`, `domain`, and `worker`; no `db` directory was listed.

**Impact:** If the listing accurately reflects the branch, Cargo cannot resolve the declared workspace member and the API's `yl_db` dependency. That would block a clean workspace build and leave the migration execution implementation unavailable in the checked-in source.

**Required action:**
1. Verify the full Git tree for `main-branch` and confirm whether `backend/crates/db` is genuinely absent, renamed, or stored elsewhere.
2. If absent, restore the intended crate (connection pool, SQLx migration runner, health checks) or correct workspace paths and imports.
3. Add a clean-checkout CI job that runs `cargo metadata --workspace --locked` and `cargo check --workspace --locked`.

**Audit limitation:** This is a source-tree inconsistency, not a confirmed failed build; no build was run.

### DB-02 — Company/tenant ownership is not consistently enforced across foreign-key relationships

**Severity:** P1 — data isolation and accounting integrity  
**Evidence examples:**
- `core.app_user` has `company_id`, but `core.user_role` relates user and role by their IDs only.
- `projects.project_member` relates `project_id` and `user_id` without a database-level same-company constraint.
- `projects.project` has `company_id`; its default cost center is a single-column FK to `projects.cost_center(id)`.
- `expenses.expense`, `inventory.stock_move`, `procurement.purchase_order`, `contractors.claim`, `payroll.payroll_run`, and `assets.fixed_asset` carry `company_id`, while their project, cost-center, wallet, item, warehouse, supplier, contractor, account, and other references commonly point to a single ID.
- For example, `inventory.stock_move.item_id` and `warehouse_id` reference item and warehouse IDs independently; no composite FK ensures the item and warehouse have the same company as the movement.

**Impact:** A service bug, incorrect ID binding, or future endpoint can create a record for company A that references a project, user, wallet, item, or other record owned by company B. Query-level company filters do not repair inconsistent stored relationships and can produce cross-company reporting or accounting contamination.

**Required action:**
1. Add unique keys such as `UNIQUE(company_id, id)` on tenant-owned parent tables where needed.
2. Replace critical single-column references with composite foreign keys that include `company_id`, where PostgreSQL permits the intended relationship.
3. Enforce same-company membership in `user_role`, `project_member`, project/cost-center links, stock move item/warehouse links, contractor/contract/claim links, payroll employee/run links, and wallet/payment/account links.
4. Where a composite FK is impractical, use a database trigger or a transactionally enforced service invariant with explicit adversarial tests.
5. Build a two-company test fixture and attempt cross-company inserts for every tenant-owned relationship.

### DB-03 — Monetary types differ between legacy Prisma and Rust PostgreSQL models

**Severity:** P1 — financial precision and migration safety  
**Evidence:**
- `prisma/schema.prisma` and `prisma/schema.pg.prisma` retain legacy `Float` money fields, including `Employee.salary`, `ContractorClaim.grossAmount`, `retentionAmount`, `deductionsTotal`, `advanceRecoveryTotal`, `netAmount`, `paidAmount`, and `ContractorAdvance.amount/recoveredAmount`.
- The Prisma models also contain canonical minor-unit fields such as `baseSalaryMinor`, `amountMinor`, and `purchasePriceMinor`, but several use Prisma `Int`.
- Rust migrations use `BIGINT` for money in minor units, for example contractor claims, payroll, expenses, payments, stock valuation, procurement, and fixed assets.

**Impact:**
- Floating-point values can introduce representation/rounding errors in financial calculations.
- Prisma `Int` has a narrower integer range than PostgreSQL `BIGINT`; large accumulated AFN amounts may exceed the Prisma field's supported range even when the Rust database column can store them.
- Two representations of the same financial fact can drift if one path updates the legacy decimal/float field and another updates the minor-unit field.
- The conversion contract (AFN major units to minor units) is not made uniform by merely having both fields.

**Required action:**
1. Define one canonical money contract: integer minor units plus ISO currency code; document the scale and rounding rules per currency.
2. Use a Prisma type capable of representing the Rust `BIGINT` range (and verify generated client behavior) for all canonical minor-unit columns.
3. Deprecate and eventually remove mutable floating-point money fields after a controlled backfill and compatibility period.
4. Audit every read/write adapter for conversion, rounding, overflow, and dual-write behavior.
5. Add boundary tests for large values, zero, negative adjustments where permitted, and fractional unit prices.

**Note:** The Rust migration design is stronger for money than the legacy Prisma schema, but the hybrid application must enforce one conversion boundary.

### DB-04 — Payroll database constraints contradict the required 31-day payroll rule

**Severity:** P1 — business rule cannot be represented  
**Evidence:**
- `backend/migrations/0016_payroll_common_fields.sql` adds `payroll.payroll_run.days_per_month` with `CHECK (days_per_month IN (28, 30))`.
- `backend/migrations/0008_payroll.sql` has payroll run/line totals and project/cost-center fields, but no daily attendance table in the Rust migration chain.
- The legacy Prisma schema has `Attendance` with a unique `(employeeId, date)` record and approval fields, but `Attendance.status` is a free-form `String`.

**Impact:** A 31-day payroll run cannot satisfy the Rust database check. The Rust payroll schema also lacks a normalized daily attendance source to substantiate attendance weighting. The legacy attendance model can store statuses but does not constrain the status vocabulary or encode the required weighting rules.

**Required action:**
1. Replace the hard-coded 28/30 constraint with a policy that supports 31 days (or a validated payroll-period day count).
2. Add or explicitly integrate an attendance ledger in the Rust model, including employee, date, status, approval state, project/cost center where relevant, and unique employee/date semantics.
3. Make status values constrained and versioned; map required attendance weights explicitly: sick/half-day = 0.5, holiday/off = 1.0, and define present/absence/leave behavior.
4. Snapshot the approved attendance inputs and salary basis into each payroll run so later edits do not silently rewrite historical payroll.
5. Add tests for 28-, 30-, and 31-day periods, approved versus unapproved attendance, and partial-day calculations.

### DB-05 — Contractor retention releases lack a complete database-level release invariant

**Severity:** P1 — contractor balance and journal reconciliation  
**Evidence:**
- `contractors.claim` stores `retention_minor` and `retention_released_minor`, with `CHECK (retention_released_minor <= retention_minor)`.
- `contractors.retention_release` stores individual release rows with an amount and optional `journal_id`; it has no unique idempotency key in migration `0007_contractors.sql`.
- The migration does not add a database constraint or trigger requiring the aggregate of release rows to equal `claim.retention_released_minor`, or preventing concurrent releases from exceeding the remaining balance.

**Impact:** Application-level checks alone are vulnerable to races. Two concurrent release requests may each read the same remaining balance. Release rows and the claim aggregate can diverge if one write succeeds and another fails. Duplicate retries may create multiple release events unless the service supplies a durable idempotency guarantee.

**Required action:**
1. Treat release as one transaction: lock the claim row, validate remaining retention, insert an immutable release event with unique idempotency key, post the journal, and update the aggregate.
2. Enforce unique `(company_id, idempotency_key)` for release commands.
3. Make the release ledger the source of truth or add a deferred/transactional reconciliation invariant between release rows and aggregate columns.
4. Test duplicate requests, concurrent releases, partial releases, reversal, and exact full release.

### DB-06 — Polymorphic references are not protected by foreign keys

**Severity:** P1/P2 — orphaned financial and stock references  
**Evidence:**
- `payments.payment_allocation` uses `target_type` and `target_id`; the target type is constrained to a list, but the target ID cannot reference multiple possible tables through a normal FK.
- `inventory.stock_move` stores `source_type` and `source_id` without a concrete source FK.

**Impact:** Allocations or stock moves can refer to deleted, missing, or wrong-type source records. Reconciliation and reversal logic must then depend entirely on application code and audit queries.

**Required action:**
1. Prefer explicit nullable FKs for supported target types, or introduce a common source/document table with a real FK.
2. If retaining polymorphic IDs, use validated domain services plus database triggers where practical.
3. Prevent deletion of posted source documents and require reversal/void workflows.
4. Add orphan-detection queries to reconciliation and CI database-integrity checks.

### DB-07 — Prisma and Rust migration histories are separate and the Prisma migration directory was not found

**Severity:** P1/P2 — deployment and schema drift risk  
**Evidence:**
- `prisma/` contains `schema.prisma`, `schema.pg.prisma`, and seed/helper scripts.
- A lookup of `prisma/migrations` returned 404 (directory not found).
- Rust has a separate ordered SQL migration chain `backend/migrations/0001_core.sql` through `0016_payroll_common_fields.sql`.
- `backend/crates/api/src/main.rs` delegates migration execution to `yl_db::run_migrations`, whose implementation could not be inspected because the referenced `crates/db` directory was absent from the directory listing.

**Impact:** A deployment may update the Rust PostgreSQL schema while the Prisma schema/client and legacy database remain at a different shape. Without a documented ownership and migration policy, developers can unknowingly make incompatible changes or use `db push`/manual changes that are not reproducible from a clean environment.

**Required action:**
1. Declare the production persistence authority and ownership of each table/domain during the hybrid period.
2. Establish versioned migration history for every actively deployed database target.
3. Document exact generation and deployment order for SQLite Prisma, PostgreSQL Prisma, and Rust SQLx.
4. Add schema drift checks in CI and a clean-database migration test for each supported deployment profile.
5. Do not use destructive schema push against production data.

### DB-08 — Inventory schema is not yet a complete machinery-consumables settlement ledger

**Severity:** P1/P2 — required business workflow gap  
**Evidence:**
- Rust `inventory.item` classifies a small set of categories (`MATERIAL`, `FUEL`, `SPARE_PART`, `CONSUMABLE`) and has quantity, unit, reorder level, and active state.
- Rust `inventory.stock_move` records item, warehouse, signed quantity/value, project/cost center, journal, and generic source reference.
- The legacy Prisma inventory model has richer classifications (`nature`, `trackingMethod`, `accountingTreatment`, `useArea`) and machinery compatibility metadata.
- The legacy schema contains machinery supply and settlement-related models, but the Rust inventory migration does not define a first-class issue-to-machinery usage record containing machinery, meter/odometer reading, usage date, contractor liability/settlement choice, and settlement status.

**Impact:** A stock issue can be represented in the Rust ledger, but the required operational meaning—e.g. oil/filter issued to a particular machine and either deducted from contractor payable or provided free—cannot be fully enforced or reconciled from the stock movement row alone.

**Required action:**
1. Add a typed inventory issue/consumption document linked to stock move(s), warehouse, item, machinery/asset, project, contractor/contract where relevant, issue date, quantity, unit cost, and meter reading.
2. Store an explicit settlement policy: free company supply, contractor payable deduction, or another approved method.
3. Link any contractor deduction to a claim/ledger entry and journal with an immutable source identity.
4. Preserve consumable versus durable asset accounting treatment; do not create a fixed asset for consumables.
5. Test partial issues, returns, machine reassignment, free issue, contractor deduction, and reversal.

### DB-09 — Cost-center/project dimensional rules are inconsistent and not always constrained as a pair

**Severity:** P2 — reporting and allocation integrity  
**Evidence:**
- Several Rust financial tables require at least one of `project_id` or `cost_center_id`, such as expenses and payroll lines.
- Other tables allow both to be null or store the dimensions without a constraint that the cost center belongs to the selected project/company.
- `projects.cost_center.parent_id` is a self-reference without a same-company constraint.
- The company-wide cost-center seed demonstrates that some operations intentionally use a cost center without a project.

**Impact:** Reports may group costs under inconsistent dimensions, and a cost center from one project/company may be paired with an unrelated project unless service validation is complete.

**Required action:**
1. Define allowed dimensional combinations per transaction type: project only, cost center only, both, or neither.
2. Enforce same-company relationships and, where applicable, project-to-cost-center membership.
3. Distinguish company-wide cost centers from project cost centers in schema and validation.
4. Add reconciliation tests that compare source-document dimensions to journal-line dimensions.

### DB-10 — Some business invariants are stored only as duplicated aggregate fields

**Severity:** P2 — reconciliation and concurrency risk  
**Evidence examples:**
- Payroll runs store gross, offsets, net, and paid totals while payroll lines/payments also store amounts.
- Contractor claims store aggregate gross, retention, deductions, advance recovery, net, paid, and retention released while also having claim lines, deductions, recoveries, payments, and release events.
- Procurement invoices store totals and paid amounts alongside invoice lines and payment records.
- Fixed assets store accumulated depreciation alongside depreciation-run/line history.

**Impact:** Duplicated totals improve read performance but can drift if updates are not transactionally coupled. The schema has useful row-level checks, but not every aggregate is constrained against its detail rows.

**Required action:**
1. Identify the authoritative ledger/detail table for each aggregate.
2. Update details and aggregates in the same database transaction, using row locks or optimistic version checks.
3. Provide periodic reconciliation queries and repair workflows with audit events.
4. Avoid silently recalculating posted historical documents; use reversals and correction entries.

## 4. Positive database foundations

The following are sound foundations worth preserving:

- PostgreSQL is organized into clear schemas: `core`, `projects`, `accounting`, `payments`, `expenses`, `wallets`, `contractors`, `payroll`, `inventory`, `procurement`, and `assets`.
- Rust financial tables predominantly use integer minor units (`BIGINT`) and explicit currency columns.
- Many document numbers are unique within a company, e.g. `UNIQUE(company_id, claim_no)`, `UNIQUE(company_id, run_no)`, and `UNIQUE(company_id, move_no)`.
- Several posting commands include company-scoped idempotency keys.
- Inventory stock moves use signed quantity/value checks to keep receipt/increase and issue/decrease directions consistent.
- Procurement has explicit PO, goods receipt, and supplier invoice records, including three-way-match-oriented structure.
- Fixed assets have separate acquisition, depreciation-run, depreciation-line, and disposal fields.
- Migration `0012` correctly changes the depreciation period uniqueness rule to allow a replacement run after reversal.
- Migration `0014` documents and corrects the general-ledger treatment of reversed journal pairs.
- Migration `0013` adds indexes for common reporting and pending outbox/session lookups.

These are useful foundations; the recommended work is to close integrity gaps rather than replace the schema wholesale.

## 5. Prioritized remediation order

| Priority | Work item | Reason |
|---|---|---|
| P0 candidate | Reconcile missing `crates/db` workspace member | Possible clean-build and migration-runner blocker |
| P1 | Enforce same-company foreign-key relationships | Tenant isolation and financial integrity |
| P1 | Standardize money types and conversion boundaries | Prevent rounding, overflow, and dual-write drift |
| P1 | Fix payroll period-day constraint and attendance persistence | Required payroll behavior is not representable |
| P1 | Make retention release atomic and idempotent | Prevent over-release and ledger mismatch |
| P1 | Define Prisma/Rust migration ownership and deployment order | Avoid schema drift across persistence layers |
| P1/P2 | Complete machinery-consumable issue/settlement document | Required contractor/machinery workflow |
| P2 | Strengthen polymorphic references and dimension constraints | Prevent orphan records and inconsistent reporting |
| P2 | Add aggregate reconciliation and concurrency controls | Keep summaries consistent with ledger details |

## 6. Recommended verification checkpoint before implementation

Run these checks in a dedicated, disposable PostgreSQL database and clean checkout; do not use production data:

1. **Workspace integrity:** `cargo metadata --workspace --locked`, then `cargo check --workspace --locked`.
2. **Migration reproducibility:** apply all migrations `0001`–`0016` to an empty PostgreSQL database and verify migration history.
3. **Tenant integrity:** attempt cross-company links for user-role, project membership, expense/project, claim/contractor/project, payroll employee/run, inventory item/warehouse/stock move, and wallet/payment relationships; each must fail.
4. **Money parity:** round-trip large AFN values through Prisma and Rust and compare exact minor units.
5. **Payroll:** test 28-, 30-, and 31-day periods and approved attendance weighting.
6. **Retention:** test duplicate idempotency keys, simultaneous partial releases, full release, reversal, and sum-of-release reconciliation.
7. **Inventory:** test machine-specific oil/filter issue, stock return, free issue, contractor deduction, and reversal.
8. **Schema drift:** compare deployed PostgreSQL schema, generated Prisma PostgreSQL client, SQLite schema, and migration history.

No such commands were run during this checkpoint.

## 7. Audit limitations

- This is a static review of files available on GitHub, not a live database integrity scan.
- No migrations, SQL statements, application builds, or tests were executed.
- The audit did not inspect every field of every Prisma model or every SQL statement in all 16 migrations line by line.
- The absence of `prisma/migrations` and `backend/crates/db` is based on the GitHub directory listings inspected; confirm with the complete Git tree before making a destructive or structural change.
- Findings about cross-company relationships identify missing database-level guarantees; whether all current API paths validate those relationships must be checked separately.
- No application source files or production data were modified.

## 8. Checkpoint conclusion

**Database foundations: substantial, but not yet safe to treat as a unified, production-ready data-integrity layer.**

The next step should not be a broad schema rewrite. First resolve the Rust workspace/database crate inconsistency, establish a clear persistence and migration ownership map, and close the highest-risk tenant and money-integrity gaps. Then implement payroll attendance and machinery-consumables settlement as explicit, testable domain records.
