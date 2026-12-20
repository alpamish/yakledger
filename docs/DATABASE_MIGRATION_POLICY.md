# Database Migration Policy

## Current state

The repository contains separate Prisma schemas for SQLite and PostgreSQL:

- `prisma/schema.prisma` — SQLite application schema.
- `prisma/schema.pg.prisma` — PostgreSQL schema used by the Rust/API deployment path.

There is currently no checked-in `prisma/migrations/` history. PostgreSQL schema changes have been applied with `prisma db push`. This document records a safe transition policy; it does **not** claim that a production migration baseline has been created or applied.

## Non-negotiable safety rules

1. Never run `prisma migrate reset` against a shared, staging, or production database.
2. Do not run `prisma migrate deploy` until the migration directory, schema target, and baseline procedure have been reviewed and approved.
3. Do not treat `custom.db` or another legacy SQLite file as the PostgreSQL schema baseline.
4. Keep SQLite and PostgreSQL schema histories and verification evidence distinct. Do not assume that a migration generated for one provider is valid for the other.
5. Back up the target database and verify that the backup can be restored to a disposable database before any production schema transition.
6. Never use `db push --accept-data-loss` as a routine deployment mechanism.

## Baseline procedure — planning only

Before creating a baseline for an existing PostgreSQL deployment:

1. Identify the exact target database and record its PostgreSQL version, current schema revision, and deployment owner. Do not use a development or legacy database as a proxy.
2. Create a verified PostgreSQL custom-format backup using `backend/scripts/db-backup.sh`; complete the disposable restore drill using `backend/scripts/db-restore-drill.sh`.
3. Capture the live schema and compare it with `prisma/schema.pg.prisma`. Review every difference, including indexes, constraints, enums, triggers, extensions, and database objects Prisma does not model.
4. Generate a candidate initial migration from the reviewed schema, then inspect the SQL manually. Do not apply it to the existing database.
5. Validate the candidate against a newly created disposable PostgreSQL database using the exact supported Prisma CLI version. Run schema parity checks and the full PostgreSQL test suite.
6. Agree on the baseline directory/layout for each provider, and verify that the Prisma CLI resolves the intended schema and migration history without ambiguity.
7. Only after an owner-approved review, mark the baseline as already applied to the existing database using the Prisma migration-resolution workflow. Do not execute baseline DDL against the existing database.
8. Verify the migration history table, live schema diff, backup, restore path, and application tests. Record the database identity and evidence in the release record.

## Future schema-change workflow

For every subsequent change:

1. Update the appropriate Prisma schema and the provider-specific migration SQL together.
2. Review generated SQL for destructive operations, lock duration, backfills, nullability, defaults, foreign keys, indexes, and rollback implications.
3. Test both a fresh database migration and an upgrade from a copy of the previous supported schema.
4. Run the applicable SQLite and/or PostgreSQL integration suite; do not substitute SQLite tests for PostgreSQL behavior.
5. Deploy migrations as a separate, observable release step before deploying code that depends on them.
6. Prefer forward corrective migrations over destructive rollback. A rollback plan must explain data preservation and compatibility with the prior application version.
7. Record migration identifiers and verification evidence in release notes.

## Release gate

Until the baseline has been reviewed and established, PostgreSQL schema deployment remains a controlled manual operation. The existence of this policy is not evidence that migration history is ready, and the application must not silently switch from `db push` to `migrate deploy`.
