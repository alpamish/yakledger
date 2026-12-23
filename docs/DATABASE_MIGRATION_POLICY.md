# Database Migration Policy

## Architecture decision

**PostgreSQL is the sole supported database engine for YakLedger** across development, testing, CI, staging, and production. SQLite is not a supported runtime or test database.

The repository may retain narrowly scoped historical SQLite references or read-only legacy-export reconciliation tooling. These are migration-history artifacts only; they do not authorize a SQLite Prisma schema, application client, runtime, development database, test database, CI service, or deployment. The only supported schema and database target is PostgreSQL.

## Current implementation state (migration branch checkpoint)

- `prisma/schema.prisma` is the single canonical PostgreSQL Prisma schema and generates the standard `@prisma/client`. The duplicate `schema.pg.prisma` has been removed.
- `src/lib/db.ts` creates one PostgreSQL Prisma client; it no longer selects a generated client based on a SQLite/PostgreSQL URL scheme.
- The default, watch, and coverage Vitest commands use `vitest.pg.config.ts` and the fail-closed `tests/pg/db-safety.ts` guard. Tests require an explicit loopback `TEST_PG_DATABASE_URL` for a disposable database.
- `scripts/test-db.ts` manages only the disposable PostgreSQL test database. The SQLite-specific test setup and `better-sqlite3` dependency have been removed.
- `bun run db:push` is guarded by `scripts/prisma-db-push.ts` and accepts only loopback PostgreSQL test databases (`yakledger_pgtest`, `yakledger_test`, or `yakledger_e2e`). `bun run db:reset` delegates to the fail-closed test database reset; it no longer invokes `prisma migrate reset` against an arbitrary `DATABASE_URL`.
- The canonical Prisma schema contains an ignored mirror for SQLx's `_sqlx_migrations` table so `prisma db push` preserves the populated SQLx migration history. The baseline rehearsal strips that mirror before generating candidate Prisma SQL, so the initial Prisma baseline excludes SQLx-owned metadata. PostgreSQL test resets preserve both `_sqlx_migrations` and `_prisma_migrations` rather than truncating migration history.
- The SQLite backup engine, SQLite backup systemd units, and cross-database SQLite-to-Neon sync implementation have been retired. PostgreSQL backup/restore is handled by `backend/scripts/db-backup.sh`, `db-restore.sh`, and `db-restore-drill.sh`; restore is scratch-database-only.
- One read-only Python helper remains able to inspect a legacy SQLite export for a one-time project-reference reconciliation. It is not an application or supported database path; its CI checks exercise CSV normalization and parsing only and do not create or connect to a SQLite database.
- The Next.js Prisma models in PostgreSQL's `public` schema and the Rust/SQLx domain schemas remain distinct persistence models. Sharing PostgreSQL does not make their tables or write paths interchangeable; see `docs/architecture/postgresql-domain-ownership-map.md`.
- Application and test TypeScript checks, the full Bun/Vitest suite, Rust workspace tests, PostgreSQL 16 integration audit, browser acceptance, and PostgreSQL backup/restore drill have passed on the current migration checkpoint.
- `prisma/migrations/00000000000000_init/migration.sql` is a generated PostgreSQL initial-migration candidate. CI applied it to a genuinely empty disposable PostgreSQL database, checked schema drift, and rehearsed `migrate resolve --applied` on a separate SQLx-populated disposable database after guarded `db push`. The `_sqlx_migrations` history remained unchanged. Candidate commit: `e128499159382d7c03fb1db664b82b421883f22e`.
- The candidate is not a production baseline. No production database was inspected, restored, or changed, and no production migration was marked applied. The real-target backup/restore and schema-equivalence rehearsal plus explicit approval remain release gates.

## Non-negotiable safety rules

1. PostgreSQL is the only database engine for all new development and tests. Do not add SQLite compatibility paths.
2. All tests must use an isolated, disposable, loopback PostgreSQL database and fail closed if its explicit test URL is missing or unsafe.
3. Never run destructive test setup, `prisma migrate reset`, or `db push --accept-data-loss` against a shared, staging, production, development, or legacy database.
4. `prisma migrate deploy` is allowed only on fresh disposable PostgreSQL databases in CI/development. Do not run it against an existing shared, staging, or production database until the real-target schema equivalence and baseline procedure have been reviewed, rehearsed on a restored scratch copy, and explicitly approved.
5. Do not treat `custom.db` or another legacy SQLite file as the PostgreSQL schema baseline. Any required legacy data conversion must be an explicit, separately verified import.
6. Back up the target PostgreSQL database and verify that the backup can be restored to a disposable database before any production schema transition.
7. Never use `db push --accept-data-loss` as a routine deployment mechanism.

## PostgreSQL-only migration sequence

1. **Inventory:** identify all SQLite-specific runtime code, tests, fixtures, scripts, package dependencies, environment variables, documentation, and CI jobs. Record each consumer and its PostgreSQL replacement or retirement.
2. **Schema authority:** compare the PostgreSQL Prisma schema with the active application models, Rust SQLx migrations, and API contracts. Resolve field, enum, default, constraint, index, and relation differences before changing the default client.
3. **Client consolidation:** make the PostgreSQL Prisma schema the sole generated client and remove URL-scheme-based provider selection. Update application configuration to use one explicitly validated PostgreSQL URL.
4. **Test conversion:** move remaining SQLite-only tests to PostgreSQL, preserving assertions and concurrency semantics. Consolidate test setup and database safety around the isolated PostgreSQL guard. Do not weaken tests, serialize concurrency scenarios merely to make them pass, or silently skip unsupported coverage.
5. **CI conversion:** make PostgreSQL the only database service in CI. Run the full application suite, PostgreSQL integration tests, TypeScript checks, Rust tests, browser acceptance, and accounting/concurrency regressions against disposable PostgreSQL databases.
6. **Dependency retirement:** after confirming no remaining imports or scripts, remove SQLite packages, schema/configuration, setup scripts, and obsolete CI workflows. Keep legacy data import tooling only if explicitly required and separately guarded.
7. **Release verification:** verify a clean install, client generation, fresh database setup, upgrade path, backup/restore, tenant isolation, accounting integrity, concurrency, and browser workflows. Record the exact commit and CI evidence.

Do not combine this multi-stage conversion with unrelated feature work. Each stage must be reviewable and independently testable. No production data migration or deployment is authorized by this policy.

## PostgreSQL baseline procedure — planning only

Before creating a baseline for an existing PostgreSQL deployment:

1. Identify the exact target database and record its PostgreSQL version, current schema revision, and deployment owner. Do not use a development or legacy database as a proxy.
2. Create a verified PostgreSQL custom-format backup using `backend/scripts/db-backup.sh`; complete the disposable restore drill using `backend/scripts/db-restore-drill.sh`.
3. Capture the live schema and compare it with the reviewed PostgreSQL schema and Rust SQLx migrations. Review indexes, constraints, enums, triggers, extensions, and database objects Prisma does not model.
4. Generate a candidate initial PostgreSQL migration from the reviewed schema, then inspect the SQL manually. Do not apply it to the existing database.
5. Validate the candidate against a newly created disposable PostgreSQL database using the exact supported Prisma CLI version. Run schema parity checks and the full PostgreSQL test suite.
6. Only after an owner-approved review, mark the baseline as already applied to the existing database using the Prisma migration-resolution workflow. Do not execute baseline DDL against the existing database.
7. Verify the migration history table, live schema diff, backup, restore path, and application tests. Record the database identity and evidence in the release record.

## Future schema-change workflow

For every subsequent change:

1. Update the authoritative PostgreSQL schema and its reviewed migration SQL together.
2. Review generated SQL for destructive operations, lock duration, backfills, nullability, defaults, foreign keys, indexes, and rollback implications.
3. Test both a fresh database migration and an upgrade from a copy of the previous supported PostgreSQL schema.
4. Run the complete PostgreSQL test suite; SQLite tests are not an acceptable substitute or parallel compatibility target.
5. Deploy migrations as a separate, observable release step before deploying code that depends on them.
6. Prefer forward corrective migrations over destructive rollback. A rollback plan must explain data preservation and compatibility with the prior application version.
7. Record migration identifiers and verification evidence in release notes.

## Release gate

YakLedger is not considered PostgreSQL-only complete until the application, Prisma client generation, test setup, all test suites, active runtime/deployment scripts, dependencies, and CI run without SQLite. The one-time read-only legacy SQLite export reader is an explicitly bounded migration-input exception, not a supported database path. Until the Prisma PostgreSQL baseline has been reviewed and established, PostgreSQL schema deployment remains a controlled manual operation. The existence of this policy is not evidence that migration history is ready, and the application must not silently switch from `db push` to `migrate deploy`.
