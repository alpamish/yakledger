import { afterAll } from "vitest";
import { resolvePgTestDatabaseUrl } from "./db-safety";
import { acquireTestDatabaseLock } from "./harness-lock";

/**
 * PostgreSQL-only test setup.
 *
 * The suite-level global setup applies the canonical Prisma schema. This
 * per-file setup validates the disposable target and wipes it between files.
 * A PostgreSQL advisory lock is held from before the wipe until after the
 * file's own afterAll teardown, so destructive setup/teardown can never
 * overlap another test process using the same database.
 */

const TEST_URL = resolvePgTestDatabaseUrl();

// Pin every Prisma entry point at the validated disposable database before the
// client is imported. This is an explicit assignment, never a fallback.
process.env.DATABASE_URL = TEST_URL;
process.env.PG_DATABASE_URL = TEST_URL;
process.env.PG_DIRECT_URL = TEST_URL;

const { db } = await import("@/lib/db");

// Prove we are connected to the disposable test database, not dev/Neon.
const expected = new URL(TEST_URL);
const expectedDatabase = decodeURIComponent(
  expected.pathname.replace(/^\//, "")
);
const expectedPort = expected.port || "5432";
const identityRows = await db.$queryRaw<
  { database: string; port: string }[]
>`
  SELECT current_database() AS "database", current_setting('port') AS "port"
`;
const identity = identityRows[0];
if (!identity || identity.database !== expectedDatabase) {
  throw new Error(
    `Refusing to run: connected to "${identity?.database ?? "unknown"}", expected "${expectedDatabase}".`
  );
}
if (identity.port !== expectedPort) {
  throw new Error(
    `Refusing to run: connected on port "${identity.port}", expected "${expectedPort}".`
  );
}

// Assert the canonical PostgreSQL User schema.
const statusColumns = await db.$queryRaw<{ column_name: string }[]>`
  SELECT column_name
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'User'
`;
if (!statusColumns.some((column) => column.column_name === "status")) {
  throw new Error(
    "PostgreSQL test schema mismatch: User.status is missing after prisma db push."
  );
}

// Hold the harness lock until the file's afterAll hooks (including the test
// file's own cleanup) finish. Hook sequence "stack" runs this after the test
// file's teardown, so no other process can truncate mid-cleanup.
const lock = await acquireTestDatabaseLock();
afterAll(async () => {
  await lock.release();
});

try {
  // Wipe every public table in one statement. RESTART IDENTITY resets serials;
  // CASCADE handles foreign keys without disabling constraints.
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', '_sqlx_migrations')
  `;
  if (tables.length > 0) {
    const list = tables.map((t) => `"${t.tablename}"`).join(", ");
    await db.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE;`);
  }

  // Optional: pre-seed the shared Sequence rows so the known first-use
  // `generateBusinessNumber` race (findUnique -> create) does not mask the
  // row-lock guarantees under test. Enable with PG_PRESEED_SEQUENCES=1.
  if (process.env.PG_PRESEED_SEQUENCES === "1") {
    for (const name of [
      "claimNumber",
      "paymentNumber",
      "advanceNumber",
      "authorizationNumber",
    ]) {
      await db.sequence.upsert({
        where: { name },
        create: { name, value: 0 },
        update: {},
      });
    }
  }

  const { seedPermissions } = await import("../seed-permissions");
  await seedPermissions();
} catch (error) {
  await lock.release();
  throw error;
}
