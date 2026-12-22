# PostgreSQL Backup and Restore Hardening

| Field | Value |
|---|---|
| Scope | Backup/restore boundary for both PostgreSQL tracks plus the SQLite-only Next.js engine |
| Safety | Disposable test databases only; no production backup, restore, or deployment was performed |
| Status | Fail-closed boundaries and Prisma PostgreSQL backup/scratch-verify path implemented and tested |

## 1. Store ownership (do not conflate)

| Runtime | Schema / connection | Backup path |
|---|---|---|
| Next.js legacy SQLite | `prisma/schema.prisma`, `DATABASE_URL=file:...` | `bun scripts/backup.ts` / `/api/backup` (online SQLite backup) |
| Next.js Prisma PostgreSQL | `prisma/schema.pg.prisma`, `PG_DATABASE_URL` / `PG_DIRECT_URL` | `scripts/prisma-pg-backup.sh` (`pg_dump` custom format + manifest; scratch-only `--verify`) |
| Rust / SQLx PostgreSQL | `backend` migrations, backend `DATABASE_URL=postgresql://...` | `backend/scripts/db-backup.sh`, `db-restore.sh`, `db-restore-drill.sh` |

The Next.js backup engine (`src/lib/backup.ts`) is SQLite-only. It deliberately
rejects `postgres://` and `postgresql://` URLs and never routes PostgreSQL
through SQLite verification or file-swap restore. `PostgresBackupSource` is a
fail-closed compatibility stub that points operators to the two supported
PostgreSQL paths above.

## 2. Prisma PostgreSQL backup and restore verification

Use the **direct** (non-pooled) connection URL, because `pg_dump` is a
long-running session:

```bash
PG_DIRECT_URL="postgresql://user:password@host:5432/database" \
BACKUP_DIR=/var/lib/yakledger/backups/prisma-postgres \
  ./scripts/prisma-pg-backup.sh
```

The script:

1. Parses `PG_DIRECT_URL` through `backend/scripts/pg-connection-env.sh`; the
   password goes into a private temporary libpq passfile, never command
   arguments or logs.
2. Creates a mode-0700 backup directory and mode-0600 artifacts using `umask
   077`.
3. Runs `pg_dump --format=custom --compress=9 --no-owner --no-privileges` into
   a temporary `.part` file.
4. Validates the archive with `pg_restore --list`.
5. Writes a JSON manifest (`kind=postgres`, `format=postgresql-custom`,
   `profile=prisma`, filename, database, byte size, SHA-256, server/`pg_dump`
   versions) and publishes archive + manifest atomically.
6. Rotates `yakledger-prisma-pg-*.dump` archives older than
   `BACKUP_RETENTION_DAYS` (default 30, positive integer required).

Verify an archive by restoring it into a unique scratch database:

```bash
PG_DIRECT_URL="postgresql://user:password@host:5432/database" \
BACKUP_DIR=/var/lib/yakledger/backups/prisma-postgres \
  ./scripts/prisma-pg-backup.sh --verify yakledger-prisma-pg-<timestamp>.dump
```

`--verify`:

- accepts only archives and manifests inside `BACKUP_DIR` (realpath-checked);
- verifies manifest type/format/profile, filename, database, byte size, and
  SHA-256 before creating any database;
- rejects an archive with a mismatched checksum or a path outside `BACKUP_DIR`;
- creates a uniquely named scratch database (`yl_prisma_restore_*`) — it never
  restores over the source database;
- restores transactionally into the scratch database via `pg_restore --file=-`
  piped through `psql --single-transaction --set=ON_ERROR_STOP=1`, dropping
  only a newer-client `SET transaction_timeout = 0;` preamble statement that
  PostgreSQL 16 servers reject (cross-version client/server safety);
- checks the restored database contains the Prisma identity tables
  (`public."User"`, `public."Contractor"`);
- compares the full non-system table inventory and every table row count
  between source and scratch;
- drops the scratch database on exit unless `KEEP_SCRATCH=1` (then prints
  `DB:<name>` for operator inspection).

Regression coverage lives in `tests/pg/prisma-pg-backup.pg.ts` and runs in the
`postgres` job of `.github/workflows/frontend-validation.yml`.

## 3. Rust / SQLx PostgreSQL path

The Rust backend has its own verified path (unchanged by this hardening pass):

- `backend/scripts/db-backup.sh` — custom-format `pg_dump`, `pg_restore
  --list` validation, SHA-256/size/version manifest, atomic publication,
  retention.
- `backend/scripts/db-restore.sh` — manifest/path/hash verification, unique
  scratch database only, fail-fast transactional restore, Rust schema identity
  checks.
- `backend/scripts/db-restore-drill.sh` — backup → tamper/path rejection proof
  → scratch restore → schema/constraint/index/row-count/migration/financial
  invariant comparison.

The drill runs in `.github/workflows/rust-validation.yml` against a disposable
PostgreSQL database. Do not point these scripts at the Prisma schema database;
they validate Rust SQLx schemas (`core.company`, `accounting.journal_entry`,
`_sqlx_migrations`).

## 4. Production restore boundary

Neither PostgreSQL script has a live-restore mode. Before any approved
production recovery:

1. Verify the selected archive and manifest, and complete a scratch restore
   comparison.
2. Stop application writers and take a final guard backup.
3. Follow a separately reviewed operator procedure for the production target.
4. Reconcile financial invariants and readiness after recovery.

Remaining operational gates (unchanged): encrypted offsite storage and key
recovery, agreed RPO/RTO targets, representative production-sized restore
drills, and named restore approvers/maintenance window.
