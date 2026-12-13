# Tests

## Running the suite

Use **`bun run test`** (runs `vitest run`). This is the standard command.

> **Do not use `bun test`.** That is Bun's native test runner, which does **not**
> read `vitest.config.ts`. It ignores the isolated test database configuration
> and can connect Prisma to your development database. Only `bun run test` is
> supported.

Other useful commands:

| Command | Purpose |
|---|---|
| `bun run test` | Run the full vitest suite against the isolated test DB |
| `bun run test:watch` | Vitest in watch mode |
| `bun run test:db:setup` | Create / sync the isolated test database (idempotent) |
| `bun run test:db:check` | Read-only verification of the test DB schema |
| `bun run test:db:reset` | **Destructive:** delete + recreate the test DB (explicit only) |

## Isolated test database

Tests run against a dedicated SQLite file at `var/test/yakledger-test.db`
(git-ignored), **never** the development database (`prisma/db/custom.db`).

- The location comes from `TEST_DATABASE_URL` in `.env.test`
  (`file:./var/test/yakledger-test.db`). Relative paths are resolved to an
  absolute path against the repo root.
- `tests/db-safety.ts` **fails closed**: tests refuse to start if
  `TEST_DATABASE_URL` is missing, is not a `file:` URL, resolves outside
  `var/test/`, or resolves to the development database. There is no fallback to
  `DATABASE_URL`.
- `tests/setup.ts` applies the Prisma schema to the isolated DB (the project
  uses `prisma db push` — there is no migration history) and asserts the schema
  matches before wiping tables for each test file. It does not `db push` the
  development database.

If the database is missing or its schema drifted, run `bun run test:db:setup`.
