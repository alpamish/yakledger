# Tests

## Running the suite

Use `bun run test` for the full Vitest suite. Do not use `bun test`; Bun's native runner does not load the Vitest configuration or its database safety setup.

| Command | Purpose |
|---|---|
| `bun run test` | Full Vitest suite against disposable PostgreSQL |
| `bun run test:watch` | Vitest watch mode against disposable PostgreSQL |
| `bun run test:coverage` | Coverage run against disposable PostgreSQL |
| `bun run test:types` | Typecheck test sources |
| `bun run test:db:setup` | Apply the canonical Prisma schema to the isolated PostgreSQL test database |
| `bun run test:db:check` | Read-only verification of test database identity and schema |
| `bun run test:db:reset` | **Destructive:** truncate and recreate only the validated disposable PostgreSQL test database |
| `bun run db:push` | Apply Prisma schema only to loopback `yakledger_pgtest`, `yakledger_test`, or `yakledger_e2e` databases |
| `bun run db:reset` | Safe alias for `bun run test:db:reset`; never resets a development or production database |

## Prisma migration baseline

The checked-in candidate at `prisma/migrations/00000000000000_init/migration.sql` is tested in CI with `migrate deploy` on an empty PostgreSQL database and with a separate `migrate resolve --applied` rehearsal on a SQLx-populated disposable database. The regular Prisma test harness continues to use guarded `db:push` only against isolated loopback test databases; this is not the production schema rollout path.

## PostgreSQL test database

The application and integration test harness use PostgreSQL only. SQLite is not a supported runtime, development, or test database.

- Set `TEST_PG_DATABASE_URL` in `.env.test` to a dedicated, disposable PostgreSQL database (the repository default is `127.0.0.1:55433/yakledger_pgtest`).
- `tests/pg/db-safety.ts` fails closed unless the URL is explicit, PostgreSQL, loopback-only, and names a dedicated test database. It also rejects known development, legacy, E2E, and shared database targets.
- The test harness never falls back to `DATABASE_URL`, `PG_DATABASE_URL`, or `PG_DIRECT_URL`; it assigns the validated test URL explicitly before importing Prisma.
- The default `vitest.config.ts`, watch, and coverage commands all use `vitest.pg.config.ts`.
- CI provisions disposable PostgreSQL 16 services for the application and integration suites. Rust SQLx tests use a separate isolated PostgreSQL database.

## Legacy data migration exception

A narrowly scoped, read-only helper under `scripts/migration/` can inspect a sanitized historical SQLite export when a one-time legacy project-reference reconciliation is explicitly required. It does not connect to the application or PostgreSQL target. Its CI tests cover CSV and normalization helpers only and do not create or open a SQLite database.

See `docs/DATABASE_MIGRATION_POLICY.md` for the controlling database policy and production migration gates.
