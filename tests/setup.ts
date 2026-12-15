import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { resolveTestDatabaseUrl } from "./db-safety";

// Safety gate: this file wipes every table. It must NEVER run against the
// dev/production database (which holds expenses, timesheets, payroll history).
//
// resolveTestDatabaseUrl() fails closed when TEST_DATABASE_URL is unset, is not
// a SQLite file URL, resolves outside var/test/, or resolves to the development
// database. Do not replace it with a fallback to DATABASE_URL.
const { url: TEST_DB_URL, filePath: TEST_DB_FILE } = resolveTestDatabaseUrl();

if (process.env.DATABASE_URL !== TEST_DB_URL) {
  throw new Error(
    `Refusing to run test setup against DATABASE_URL=${process.env.DATABASE_URL ?? "(unset)"}; ` +
      `expected the isolated test database ${TEST_DB_URL}`
  );
}

// The SQLite file's parent directory must exist before Prisma creates it.
mkdirSync(dirname(TEST_DB_FILE), { recursive: true });

// Ensure the test schema is present (idempotent; creates the file on first run).
// The project has no Prisma migration history and applies its schema with
// `db push` (see AGENTS.md). This only ever targets the isolated test DB
// validated above. --accept-data-loss keeps the non-interactive shell from
// blocking on schema changes; it never touches a real database.
execSync(
  "npx prisma db push --schema=prisma/schema.prisma --skip-generate --accept-data-loss",
  {
    stdio: "ignore",
    env: { ...process.env, DATABASE_URL: TEST_DB_URL },
  }
);

// Import the client only AFTER the schema exists and the URL is validated, so
// a misconfigured run cannot connect Prisma to the development database.
const { db } = await import("@/lib/db");

// Schema assertion: fail loudly if db push left the DB behind the models
// (e.g. a stale file). This is the check that would have caught the missing
// `User.status` column.
const userColumns = (await db.$queryRawUnsafe(
  'PRAGMA table_info("User")'
)) as Array<{ name: string }>;
if (!userColumns.some((column) => column.name === "status")) {
  throw new Error(
    "Test database schema mismatch: User.status is missing after prisma db push."
  );
}

// Reset the isolated test database in one SQLite transaction. PRAGMA
// foreign_keys is connection-local and cannot be toggled reliably through
// Prisma's pooled client; defer_foreign_keys is transaction-scoped and keeps
// all deletes on the same connection until the transaction commits.
const tables = await db.$queryRaw<{ name: string }[]>`
  SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_prisma%' AND name NOT LIKE 'sqlite_%';
`;
await db.$transaction(async (tx) => {
  await tx.$executeRawUnsafe("PRAGMA defer_foreign_keys = ON;");
  for (const { name } of tables) {
    await tx.$executeRawUnsafe(`DELETE FROM "${name}";`);
  }
});

// Restore the canonical permission catalogue after the wipe. Dynamic import so
// @/lib/db is only instantiated once the database URL has been validated above.
const { seedPermissions } = await import("./seed-permissions");
await seedPermissions();
