# Prisma Schema and Migration Strategy

| Field | Value |
|---|---|
| Scope | `prisma/schema.prisma` (SQLite) and `prisma/schema.pg.prisma` (PostgreSQL) |
| Current state | Dual schemas kept in lockstep; no migration history; schema applied with `db push` |
| Decision | Keep SQLite on `db push`; adopt Prisma Migrate for PostgreSQL only, in staged, reviewed steps |

## 1. Current state

- `prisma/schema.prisma` — SQLite development/test schema (`DATABASE_URL=file:...`).
- `prisma/schema.pg.prisma` — PostgreSQL/Neon schema (`PG_DATABASE_URL` / `PG_DIRECT_URL`).
- Both files must be edited together. `tests/lib/schema-parity.test.ts` enforces
  model/field/enum lockstep between them.
- There is **no `prisma/migrations` directory**. The repository applies schemas
  with:
  - `bun run db:push` (SQLite),
  - `bun run db:push:pg` (PostgreSQL),
  - `prisma db push` from the isolated test setup.
- The SQLite test database is disposable and is recreated/wiped by
  `tests/setup.ts`; the PostgreSQL test database is disposable and recreated by
  `tests/pg/setup.ts`.

`db push` is appropriate for disposable SQLite dev/test databases. It is not a
production migration history: it can drop columns/tables, does not record
applied versions, and cannot prove which schema a deployed database is on.

## 2. Why a blind baseline is unsafe

Do **not** run any of the following against a real database without a reviewed
plan and a verified backup:

- `prisma migrate reset`
- `prisma migrate dev` on a non-disposable database
- `prisma db push --accept-data-loss`
- `prisma migrate resolve` against a database whose actual schema has not been
  inspected

A baseline generated from the schema file describes the *desired* schema, not
necessarily the *deployed* schema. If production has drift, marking a baseline
as applied can hide destructive differences.

## 3. Staged adoption plan (PostgreSQL)

1. **Freeze schema edits** for the adoption window and confirm the target
   PostgreSQL database and direct (non-pooled) connection.
2. **Take a verified backup** with
   `scripts/prisma-pg-backup.sh` and complete a scratch restore verification
   (see `docs/implementation/POSTGRES_BACKUP_RESTORE_HARDENING.md`).
3. **Generate a baseline SQL script without executing it**:

   ```bash
   npx prisma migrate diff \
     --from-empty \
     --to-schema-datamodel prisma/schema.pg.prisma \
     --script > /tmp/prisma-pg-baseline.sql
   ```

4. **Review the generated SQL** against the live schema (tables, enums,
   indexes, constraints, defaults). Confirm it is additive/equivalent and does
   not encode drift.
5. Create `prisma/migrations/0_init/migration.sql` from the reviewed script and
   add `prisma/migrations/migration_lock.toml` with
   `provider = "postgresql"`.
6. **Baseline the existing database without re-running DDL**:

   ```bash
   npx prisma migrate resolve --schema=prisma/schema.pg.prisma --applied 0_init
   ```

   Only do this after step 4 confirms the live schema already matches the
   baseline.
7. Apply future changes with reviewed migrations:

   ```bash
   npx prisma migrate dev --schema=prisma/schema.pg.prisma --name <change>
   npx prisma migrate deploy --schema=prisma/schema.pg.prisma   # deployment
   ```

8. Add `prisma migrate status --schema=prisma/schema.pg.prisma` to the
   deployment preflight and fail the release on pending/failed migrations.

SQLite remains on `db push` for local development and the disposable test
suite. Do not add a second migration history for SQLite unless the local
workflow is redesigned around a separate schema directory; Prisma stores
migrations next to the schema file, so two schemas sharing `prisma/` would
collide in one `prisma/migrations` directory.

## 4. Guardrails

- Edit both schemas together; run `bun run db:generate` and
  `tests/lib/schema-parity.test.ts` after every change.
- Never run destructive migration commands against dev/Neon/production without
  a verified backup, a reviewed SQL diff, and an approved maintenance window.
- Prefer additive migrations; use expand/contract for column removals.
- Record the exact schema version and backup artifact with every release.
- Treat `db push` success as development convenience only, never as production
  migration evidence.

## 5. Current blockers

- No migration baseline exists yet; generating and reviewing it is a separate,
  approved change.
- The live PostgreSQL schema must be inspected for drift before `0_init` is
  marked applied.
- Production RPO/RTO and backup retention decisions remain open (see the
  PostgreSQL backup/restore hardening document).
