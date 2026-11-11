import { execSync } from "node:child_process";
import { db } from "@/lib/db";

// Safety gate: this file wipes every table. It must NEVER run against the
// dev/production database (which holds expenses, timesheets, payroll history).
if (!process.env.DATABASE_URL?.includes("test-vitest.db")) {
  throw new Error(
    `Refusing to reset a non-test database: ${process.env.DATABASE_URL ?? "(unset)"} — ` +
      `vitest must set DATABASE_URL to prisma/db/test-vitest.db`
  );
}

const TEST_DB_URL = process.env.DATABASE_URL;

// Ensure the test schema is present (idempotent; creates the file on first run).
// --accept-data-loss: schema changes (e.g. new unique constraints) that would
// otherwise prompt for confirmation in a non-interactive shell must be allowed.
// (Only ever applied to the throwaway test DB, guarded above.)
execSync("npx prisma db push --schema=prisma/schema.prisma --skip-generate --accept-data-loss", {
  stdio: "ignore",
  env: { ...process.env, DATABASE_URL: TEST_DB_URL },
});

// Reset *data* (not the file) so every test file starts from an empty DB.
// Rows are cleared regardless of FK order by temporarily suspending FK checks.
await db.$executeRawUnsafe(`PRAGMA foreign_keys = OFF;`);
const tables = await db.$queryRaw<{ name: string }[]>`
  SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_prisma%' AND name NOT LIKE 'sqlite_%';
`;
for (const { name } of tables) {
  await db.$executeRawUnsafe(`DELETE FROM "${name}";`);
}
await db.$executeRawUnsafe(`PRAGMA foreign_keys = ON;`);
