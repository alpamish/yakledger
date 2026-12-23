# PostgreSQL-only schema parity audit — historical record

**Status:** Historical static comparison; the original dual-schema findings below are superseded by the dated migration updates and validation checkpoints later in this document. Do not use the original findings as a description of the current runtime.  
**Original audited branch:** `phase-b/payroll-lock-followups`  
**Current migration branch:** `phase-b/postgresql-only-migration`  
**Original audit scope:** `prisma/schema.prisma` versus the former `prisma/schema.pg.prisma`  
**Database access for the original audit:** None. No live, development, production, or legacy database was queried.

> Historical note: the former SQLite/PostgreSQL dual-client architecture has since been consolidated. The canonical `prisma/schema.prisma` is PostgreSQL-only, `schema.pg.prisma` has been removed, and the default test harness uses disposable PostgreSQL. Retain the earlier sections for migration history and rationale; use the latest dated checkpoints for current status.

## Executive finding

The two Prisma schemas are structurally close in model and field naming, but they are not interchangeable generated-client schemas. A mechanical provider switch or deletion of the SQLite schema is not yet a safe migration.

The static comparison found:

- 75 models in each schema.
- No model missing from either schema.
- No model-field name missing from either schema.
- The PostgreSQL schema defines 44 enums; the SQLite schema represents the corresponding values as strings and does not declare Prisma enums.
- 54 fields have different Prisma scalar/enum types. These are predominantly string-to-enum conversions in PostgreSQL.
- 24 default expressions differ syntactically because PostgreSQL uses enum literals while SQLite uses quoted strings. Their intended values appear aligned, but each should be validated against application writes and fixtures.
- The model-level `@@` constraint/index declarations compared equal in this static pass.
- PostgreSQL explicitly declares `onDelete: SetNull` on 29 optional relations where the SQLite schema leaves the provider default implicit. This is not automatically a behavior difference; the effective referential actions must be verified against generated SQL and PostgreSQL migrations.

## Confirmed runtime split

- `src/lib/db.ts` chooses `@prisma/client` when `DATABASE_URL` starts with `file:`, otherwise it loads `.prisma/pg-client`.
- `src/lib/neon-db.ts` always loads the PostgreSQL generated client and reads `PG_DATABASE_URL`.
- The default `vitest.config.ts` and `tests/setup.ts` remain SQLite-based; they validate a file URL, run `PRAGMA`, inspect `sqlite_master`, and clear tables.
- `vitest.pg.config.ts` and `tests/pg/setup.ts` already provide a separate disposable PostgreSQL test harness.
- `scripts/test-db.ts` is SQLite-specific and imports `better-sqlite3`.
- `scripts/db-integrity-check.ts` opens `prisma/db/custom.db` read-only using `better-sqlite3`; it is a legacy-database inspection utility, not evidence that SQLite should remain an active application database.
- `scripts/debug-db.ts` imports the default `@prisma/client` directly and contains SQLite-flavoured SQL (`CHAR(0)`). Its intended status and replacement need confirmation before removing the default generated client.


## Cross-stack warning: Prisma PostgreSQL is not the Rust SQLx schema

A separate static inventory of the checked-in `backend/migrations` directory found 62 SQLx migration files (numbered 0001–0062). The initial domain migrations create tables under PostgreSQL schemas such as `core`, `projects`, `accounting`, `payments`, `expenses`, `wallets`, `contractors`, `payroll`, `inventory`, `procurement`, and `assets`. Later migrations add business-partner and equipment-issue structures and strengthen tenant/accounting constraints.

The Prisma PostgreSQL schema declares 75 Prisma models. A static inventory of all 62 SQLx migration files found 75 table-creation statements across the Rust migration history. The equal counts are coincidental and do not establish parity: these are different table namespaces and different domain models. Prisma model names include `User`, `Expense`, `Contractor`, `ContractorClaim`, `Payroll`, `Asset`, `Warehouse`, and `StockTransaction`. The Rust SQLx migrations use schema-qualified tables such as `core.app_user`, `expenses.expense`, `contractors.contract`, `contractors.claim`, `payroll.payroll_run`, `assets.fixed_asset`, `inventory.warehouse`, and `inventory.stock_move`.

Illustrative name-level overlaps that need semantic mapping (not assumed equivalence) include Prisma `User` versus SQLx `core.app_user`, Prisma `ContractorContract` versus SQLx `contractors.contract`, Prisma `Payroll` versus SQLx `payroll.payroll_run`, Prisma `InventoryItem` versus SQLx `inventory.item`, and Prisma `StockTransaction` versus SQLx `inventory.stock_move`.

This confirms that “PostgreSQL Prisma schema” and “PostgreSQL database” are not a single unified schema today. The two PostgreSQL persistence tracks must not be conflated. The migration plan must decide which runtime owns each business domain and explicitly map or retire duplicated/overlapping Prisma models. Do not point the Prisma client at the Rust SQLx database and assume table/model compatibility; do not copy the Prisma schema over the SQLx schemas or replace SQLx migrations with Prisma migrations.

### Required cross-stack deliverable

Create a domain-by-domain ownership matrix with, at minimum:
- Prisma model and table name;
- SQLx schema-qualified table(s);
- active API/service and write path;
- tenant/company and project dimension;
- source-of-truth and accounting/subledger ownership;
- migration/import mapping, or explicit retirement decision;
- tests proving the selected write path and cross-domain invariants.

Until that matrix is reviewed, schema consolidation must remain blocked. The SQLx migration set is the authoritative Rust backend migration history for its owned schemas; it is not automatically the migration history for the separate Prisma public-schema models.


## Additional type-safety finding: the PostgreSQL client is not the source of Prisma compile-time types

`src/lib/db.ts` loads the generated client through dynamic CommonJS `require()` based on the runtime URL scheme and declares its instance type as `InstanceType<typeof PrismaClient>`. Because `require()` is untyped here, this does not provide meaningful compile-time validation against the PostgreSQL generated client's model and enum contract.

Meanwhile, legacy route handlers import `Prisma` types directly from `@prisma/client`, which is generated from the default SQLite `prisma/schema.prisma` by the existing `db:generate` script. The PostgreSQL client is generated separately to `.prisma/pg-client`.

Consequences:
- A successful TypeScript check does not prove that a query or enum value is valid for the PostgreSQL generated client.
- `Prisma.*WhereInput`, enum types and other compile-time helpers can describe the SQLite schema while runtime calls use the PostgreSQL client.
- The 54 scalar/enum type differences identified above are not necessarily caught by the current TypeScript build.

Required fix before client consolidation:
1. Establish the PostgreSQL schema as the single generated Prisma schema for the remaining Prisma-backed runtime.
2. Generate the standard `@prisma/client` from that schema (or explicitly import generated PostgreSQL types consistently).
3. Remove dynamic untyped provider selection.
4. Run full app and test typechecks, then the entire test suite against PostgreSQL.
5. Add a build-time assertion or generated-client check that prevents the default client from silently reverting to a SQLite schema.

## What this comparison does not prove

Equal model and field names do not establish operational parity. This pass does not prove:

1. Every value written by application code is valid for the PostgreSQL enums.
2. PostgreSQL defaults, nullability, uniqueness, indexes, collations, and foreign-key actions preserve the intended business behavior.
3. All Prisma queries and raw SQL work against PostgreSQL.
4. Prisma model tables and the Rust SQLx schema represent the same domain entities or have matching tenant/accounting constraints.
5. The PostgreSQL client is used by every production runtime path.
6. Existing production data can be upgraded safely. No live database was accessed and no migration baseline was created.

## Migration blockers and required checks

### 1. Enum compatibility

Inventory all writes, seed data, fixtures, imports, and raw SQL touching the 54 enum-typed fields. Compare actual values with each PostgreSQL enum definition. Reject unknown values explicitly and provide a reviewed mapping for any legacy values that do not fit. Do not silently coerce, drop, or rename values.

### 2. Client and environment consolidation

Replace provider selection in `src/lib/db.ts` with a single PostgreSQL client only after all active application paths are verified against PostgreSQL. Standardize the runtime URL contract and ensure the test URL is independently validated before importing the client. Review `neon-db.ts` for duplication and keep pooling configuration consistent.

### 3. Test conversion

Convert the default Vitest setup and all remaining SQLite-only tests to disposable PostgreSQL. The existing PG config currently includes ordinary `*.test.ts` tests as well as `tests/pg/**/*.pg.ts`; use that as a migration aid, but identify tests that rely on SQLite behavior and adapt their setup/assertions to PostgreSQL semantics. Preserve concurrency, transaction, accounting, and tenant-isolation assertions.

### 4. Legacy scripts and dependency removal

Classify each SQLite utility as:
- replace with PostgreSQL tooling;
- retain temporarily as a read-only legacy import/inspection tool with an explicit retirement owner; or
- remove after confirming it has no operational consumer.

Do not remove `better-sqlite3` until all remaining imports are migrated or deliberately retired. Do not use `custom.db` as the target schema baseline.

### 5. Schema deployment history

There is no checked-in Prisma migration history, and the repository's policy documents PostgreSQL schema application via `db push`. A reviewed PostgreSQL baseline and forward migration workflow are required before production migration automation changes. Do not switch to `prisma migrate deploy` by assumption.

## Recommended next work sequence

1. Audit all runtime imports and query paths to determine which modules still require SQLite-generated types or SQLite-only raw SQL.
2. Produce a field-by-field enum compatibility report for all 54 changed fields, including all application write sources.
3. Compare PostgreSQL Prisma models with the Rust SQLx migration tables, routes, and accounting/tenant constraints. Treat this as a separate cross-stack parity matrix; do not assume Prisma and SQLx are the same schema.
4. Convert a representative test group to PostgreSQL and run it through the existing PG harness, then progressively migrate the remaining suite.
5. Consolidate the client and environment contract after the test suite and runtime consumers are ready.
6. Retire SQLite schema, setup, dependencies, and CI paths only when repository-wide checks show no remaining active consumer.

## Safety

This audit is documentation only. It does not authorize production data migration, schema mutation, deployment, merge, or deletion of the legacy database. All migration rehearsals must use isolated disposable PostgreSQL databases.


## Full-suite PostgreSQL CI experiment (2026-12-22)

The migration branch added a full-suite audit step to the existing PostgreSQL 16 job. Workflow run [51168184353](https://github.com/alpamish/yakledger/actions/runs/51168184353) completed with these results:

- PostgreSQL schema push: passed.
- Dedicated PostgreSQL regression suites: passed.
- Full application suite: 127 of 139 test files passed; 18 of 1,162 tests failed; 41 were skipped.
- The independent Bun/TypeScript/native Vitest job passed, including application and test typechecks and the existing native test suite.

The first full-suite result identifies concrete conversion blockers; it does not establish a PostgreSQL concurrency defect.

### Confirmed enum incompatibilities

The PostgreSQL generated client rejects several string values that the ordinary test fixtures currently write. Examples observed in CI:

- `Category`: fixtures use `OTHER`, `GENERAL`, and `LABOR`, but the PostgreSQL enum currently contains `FUEL`, `SALARY`, `MAINTENANCE`, `REPAIR`, `TRANSPORTATION`, `MACHINERY`, `MACHINERY_TRANSPORTATION`, `FOOD`, `MATERIALS`, `EQUIPMENT_RENTAL`, `OFFICE_EXPENSE`, `REWARD`, `BONUS`, `MEDICATION`, `LOG`, `RENT`, `UTILITIES`, `TRAVEL`, and `MISCELLANEOUS`.
- `ContractorType`: fixtures use `FIXED` and `INDIVIDUAL`, neither of which is in the current PostgreSQL enum. The enum instead contains explicit contractor/supplier categories such as `MACHINERY_CONTRACTOR`, `LABOR_CONTRACTOR`, `MATERIAL_SUPPLIER`, `SUBCONTRACTOR`, and `OTHER`.
- `AssetCategory`: a fixture uses `EQUIPMENT`, which is not in the current PostgreSQL enum; the enum contains `OFFICE_EQUIPMENT`, `MACHINERY`, `VEHICLE`, `FURNITURE`, `LAPTOP`, `ELECTRONICS`, `FUEL`, and `OTHER`.

These are not merely test isolation or concurrency failures. The SQLite schema's string columns accepted legacy values that the PostgreSQL enum contract rejects. Before changing fixtures or expanding enums, the domain meaning and production write paths must be audited. Add an explicit, reviewed compatibility mapping (or revise the enum model) and regression tests; do not blindly translate values based on similar names.

The affected setup failures include `tests/api/access.test.ts`, `tests/api/approvals-bulk.test.ts`, `tests/api/approvals-list.test.ts`, `tests/api/asset-logs-scope.test.ts`, `tests/api/expenses-create-scope.test.ts`, `tests/api/expenses-related-person-scope.test.ts`, `tests/api/project-cost.test.ts`, and `tests/api/visibility-scoping.test.ts`. Additional enum validation failures occur in `tests/api/contractors-financial-report.test.ts` and `tests/hr/payroll-figures.test.ts`.

### Backup tests are intentionally SQLite-specific

- `tests/lib/backup.test.ts` directly imports `better-sqlite3`, creates SQLite files, and tests SQLite online backup/restore semantics. Its current six failures are expected under the PostgreSQL test harness because `src/lib/backup.ts` deliberately rejects PostgreSQL URLs.
- `tests/api/backup.test.ts` includes a PostgreSQL-rejection test, but four subsequent tests still expect the old SQLite backup/create/restore behavior. Those assertions are incompatible with the PostgreSQL-only target and need replacement with PostgreSQL backup API contract tests and isolated `pg_dump`/restore-drill coverage. Do not make the SQLite backup engine pass by routing PostgreSQL through SQLite code.

### Correction to initial interpretation

The CI log contains duplicate-key and foreign-key errors emitted by tests that intentionally exercise constraint failures. These log entries alone do not demonstrate cross-test concurrency collisions. The confirmed failed assertions above are explained by PostgreSQL enum validation and SQLite-only backup expectations. Do not change Vitest parallelism or weaken uniqueness constraints based on those log messages without a separate reproducible failing test.

### Next migration tasks

1. Produce a field-by-field compatibility map for PostgreSQL enums, beginning with `Category`, `ContractorType`, and `AssetCategory`; include production code, API DTOs, import/export paths, and test fixtures.
2. Update the domain enum definitions or map legacy values only after the business meaning is confirmed. Then migrate fixtures and add tests that prove accepted/rejected values.
3. Replace SQLite backup unit tests with PostgreSQL-native backup/restore verification using a disposable database only. Keep the existing Rust backup/restore drill as a reference, but verify whether the Next.js API is expected to own PostgreSQL backups or delegate to the Rust backend.
4. Re-run the full suite on PostgreSQL and classify any remaining failures from actual assertion output, not incidental database log entries.


## Canonical enum fixture cleanup (2026-12-23)

The first migration response is to correct invalid test fixtures, not to widen PostgreSQL enums to accommodate stale values. The following test fixtures were changed to values already declared by the PostgreSQL schema:

| Legacy fixture value | Canonical fixture value | Context |
| --- | --- | --- |
| Expense category `GENERAL` | `MISCELLANEOUS` | Generic record-access and project-cost test expenses; category is not under test. |
| Expense category `LABOR` | `MISCELLANEOUS` | Contractor visibility fixtures; these tests assert visibility and totals, not category semantics. |
| Expense category `OTHER` | `MISCELLANEOUS` | Contractor financial-report and payroll figure fixtures; generic expense category. |
| Contractor type `FIXED` / `INDIVIDUAL` | `OTHER` | Generic contractor fixtures in approval and expense-scope tests; contractor subtype is not under test. |
| Asset category `EQUIPMENT` | `OTHER` | Generic asset fixture in asset-log visibility test; no equipment subtype behavior is under test. |

Updated test files:
- `tests/api/access.test.ts`
- `tests/api/approvals-bulk.test.ts`
- `tests/api/approvals-list.test.ts`
- `tests/api/asset-logs-scope.test.ts`
- `tests/api/expenses-create-scope.test.ts`
- `tests/api/expenses-related-person-scope.test.ts`
- `tests/api/project-cost.test.ts`
- `tests/api/visibility-scoping.test.ts`
- `tests/api/contractors-financial-report.test.ts`
- `tests/hr/payroll-figures.test.ts`

No production enum was widened and no production business logic was changed. This fixture cleanup preserves the intent of those tests, but is not considered validated until the PostgreSQL CI run for the latest branch head completes. Other legitimate legacy data values, if any exist in deployed databases, still require a separate data inventory and reviewed migration mapping; test fixtures are not evidence that such production rows exist.


## PostgreSQL-only backup ownership cleanup

The application-level SQLite backup path has been retired from the settings UI and API. The settings page no longer offers SQLite-to-Neon sync or in-app backup/restore controls. The legacy `/api/backup` route remains temporarily as an authenticated compatibility response (HTTP 410 for admins; 403 for non-admins), and does not access the database or filesystem.

Removed from the application:
- `src/lib/backup.ts` and `src/services/backup.ts`
- `scripts/backup.ts` and the SQLite backup test suite
- SQLite backup systemd service and timer
- package scripts for SQLite backup/list/restore

The supported operational path remains:
- `backend/scripts/db-backup.sh` for verified PostgreSQL custom-format backups and SHA-256 manifests
- `backend/scripts/db-restore.sh` for checksum-validated restore into a new scratch database only
- `backend/scripts/db-restore-drill.sh` for scratch restore, schema/constraint/index/row-count/migration-history comparisons, and financial invariant checks
- `backend/deploy/systemd/yakledger-postgres-backup.service` and `yakledger-postgres-backup.timer` for scheduled backups

No live-database restore endpoint is exposed by the application. Operational restore drills intentionally do not overwrite the source database. The PostgreSQL backup/restore scripts still require dedicated integration execution against an isolated disposable PostgreSQL database before this migration can be considered validated. The general Vitest suite is also not yet fully PostgreSQL-native; the remaining SQLite test harness and Prisma schema/provider cleanup are separate outstanding migration work.


## Migration update — 2026-12-23

The repository migration branch has since moved beyond the original dual-schema state described above. The original audit remains historical evidence; the following changes supersede its runtime/schema observations:

- `prisma/schema.prisma` is now the canonical PostgreSQL schema and generates the standard `@prisma/client`.
- `src/lib/db.ts` no longer selects a client by URL scheme.
- `vitest.config.ts` delegates to the disposable PostgreSQL harness in `vitest.pg.config.ts`.
- The duplicate `prisma/schema.pg.prisma` and SQLite-only `tests/setup.ts` / `tests/db-safety.ts` have been removed.
- The legacy SQLite-to-Neon row-copy endpoint is retired with HTTP 410; its cross-database sync implementation has been removed.
- The PostgreSQL test database safety gate requires an explicit loopback `TEST_PG_DATABASE_URL` and rejects protected/shared targets.
- The RBAC backfill now uses Prisma `createMany({ skipDuplicates: true })` rather than SQLite-only `randomblob` and `INSERT OR IGNORE`.

The canonical-schema TypeScript check exposed incompatibilities previously hidden because compile-time types came from the SQLite-generated client while runtime tests used the separate PostgreSQL client. The first PostgreSQL-client application typecheck reported 117 errors across legacy API routes, services, and seed scripts. These include enum validation, relation selection, aggregate nullability, stale field assumptions, and SQLite-specific SQL. They are being corrected by domain, not bypassed with `any`, blanket casts, or disabled checks.

**Still blocked:** full application typecheck, complete PostgreSQL test suite after consolidation, remaining SQLite-only utility audit, dependency/lockfile cleanup, Prisma schema deployment baseline, and Prisma/Rust SQLx domain ownership mapping. No production database has been accessed or changed. No merge or deployment is authorized by this work.


## Migration update — test harness and enum alignment

The canonical PostgreSQL client exposed type mismatches that were previously hidden by the SQLite-generated compile-time client. The migration work now also:

- Makes inventory, stock movement, contractor, employee, asset, fuel, machinery, maintenance, payroll, and payment validation use generated PostgreSQL enum types at their API/service boundaries.
- Fixes affected nullable aggregate handling, machinery/rate collection typing, contractor document expiry narrowing, optional timesheet machinery links, and nullable machinery-supply settlement references.
- Uses one Vitest PostgreSQL configuration for default, watch, and coverage commands.
- Adds a suite-level global setup that applies the canonical schema once to the fail-closed disposable PostgreSQL test target; per-file setup verifies the actual connected database and resets public application tables without truncating `_prisma_migrations`.
- Removes the obsolete SQLite safety/setup harness and SQLite package dependency from the manifest and Bun lockfile.
- Updates CI to use `bun run db:push` against the canonical schema.
- Replaces the SQLite-backed Python test fixture for the legacy project-string import helper with pure CSV/normalization tests. The helper itself remains a read-only, one-time legacy-source reader; it is not used as an application, development, or test database.

The remaining validation gate is the first complete CI run on the consolidated schema/client and the latest enum/service changes. The original full PostgreSQL regression suite passed before consolidation, but this newer branch state has not yet earned a green full validation run. The Prisma migration-history baseline and Prisma/Rust SQLx domain ownership plan remain separate release blockers.


## PostgreSQL-only validation checkpoint — 2026-12-23

The first complete frontend validation on the canonical PostgreSQL schema/client is now green.

- Workflow run: [51366047535](https://github.com/alpamish/yakledger/actions/runs/51366047535)
- Tested commit: `59a671a8bcc905167f72df4b503b8fb56273eead`
- Prisma client generation: passed.
- Disposable PostgreSQL 16 schema push: passed.
- Dedicated PostgreSQL regression suites: passed.
- Application TypeScript check: passed.
- Test TypeScript check: passed.
- Full PostgreSQL Vitest suite: **138 test files passed; 1,146 tests passed; 0 failures**.

The previous 18 full-suite failures were addressed without broadening production enums: stale generic fixtures were changed to canonical enum values, SQLite-only backup tests were retired and replaced with the authenticated HTTP 410 contract test, and the remaining test/client type mismatches were corrected.

### Additional CI workflow repairs and remaining gates

- The browser acceptance workflow was updated to generate and apply `prisma/schema.prisma`, rather than the deleted `prisma/schema.pg.prisma`. The first attempt on the old workflow failed at that stale path; the corrected browser acceptance run is in progress.
- The Rust validation workflow now uses Bun 1.5.0 to match the committed Bun lockfile. Its prior attempt stopped because Bun 1.3.3 rejected the lockfile under `--frozen-lockfile`; a rerun is queued.
- The Rust validation workflow must still complete its SQLx migration, Prisma public-schema push, Rust test, and combined PostgreSQL backup/restore drill steps.
- No Prisma migration history or production baseline has been created. This remains a release blocker, independent of the green test suite.
- No production database has been accessed, modified, backed up, or restored. No merge or deployment is authorized.


## Combined Prisma / SQLx migration rehearsal — 2026-12-23

- Workflow run: [51371442295](https://github.com/alpamish/yakledger/actions/runs/51371442295)
- Tested commit: `cec9446a60066f8ba7000892baa9987ef9feea26`
- Rust SQLx migrations applied to a disposable PostgreSQL 16 database: passed; 62 migration-history rows recorded.
- Candidate Prisma baseline generated from a temporary copy of the canonical schema with the marked SQLx metadata mirror removed: passed; generated SQL contains no `_sqlx_migrations` table.
- Canonical Prisma schema generation and `prisma db push` against the SQLx-migrated database: passed.
- SQLx migration-history count before and after Prisma schema push: remained **62**.
- Existing Business Partner profiles/backfill rehearsal: passed.
- Rust workspace tests and the expanded PostgreSQL backup/restore drill were still running at this checkpoint.

The ignored `SqlxMigration` mirror remains in the canonical runtime schema because Prisma `db push` otherwise proposes dropping the populated SQLx history table. It is not part of the Prisma initial baseline candidate; the baseline workflow strips the marked mirror block only in a temporary schema copy.


## Expanded PostgreSQL test validation — 2026-12-23

- Workflow run: [51371390085](https://github.com/alpamish/yakledger/actions/runs/51371390085)
- Tested commit: `2f336798506680c2666e8f08af099e222471b28c`
- Both frontend validation jobs passed.
- Application and test TypeScript checks: passed.
- Focused PostgreSQL regression suites: passed.
- Full Vitest suite: **139 test files and 1,191 tests passed**.
- The enum parity suite compares all Prisma enum names and values with PostgreSQL's `public` enum catalog.
- The test database safety suite verifies explicit URL requirements, rejects protected/non-loopback targets, and covers IPv4 and IPv6 loopback.

This run includes the SQLx metadata mirror in the canonical Prisma schema. The Rust validation workflow separately verifies the mirror is excluded from the initial Prisma baseline candidate and that `db push` preserves the existing SQLx migration-history row count.
