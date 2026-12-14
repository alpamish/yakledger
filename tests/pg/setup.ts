import { execSync } from "node:child_process";
import { resolvePgTestDatabaseUrl } from "./db-safety";

/**
 * PostgreSQL-only test setup.
 *
 * The repository's default `tests/setup.ts` is SQLite-specific (PRAGMA /
 * sqlite_master) and is intentionally left untouched. This setup applies the
 * PostgreSQL schema (`prisma/schema.pg.prisma`) to the disposable database
 * validated by `resolvePgTestDatabaseUrl()`, then wipes it between files.
 */

const TEST_URL = resolvePgTestDatabaseUrl();

// Pin every Prisma entry point at the validated disposable database before the
// client is imported. This is an explicit assignment, never a fallback.
process.env.DATABASE_URL = TEST_URL;
process.env.PG_DATABASE_URL = TEST_URL;
process.env.PG_DIRECT_URL = TEST_URL;

const { db } = await import("@/lib/db");

// Apply the schema once per fresh database. `db push` is idempotent, but it is
// skipped when the User table already exists to keep per-file setup cheap.
const [{ userTable }] = await db.$queryRaw<{ userTable: string | null }[]>`
  SELECT to_regclass('public."User"')::text AS "userTable"
`;
if (!userTable) {
  execSync(
    "npx prisma db push --schema=prisma/schema.pg.prisma --skip-generate --accept-data-loss",
    {
      stdio: "ignore",
      env: {
        ...process.env,
        DATABASE_URL: TEST_URL,
        PG_DATABASE_URL: TEST_URL,
        PG_DIRECT_URL: TEST_URL,
      },
    }
  );
}

// Prove we are connected to the disposable test database, not dev/Neon.
const expected = new URL(TEST_URL);
const expectedDatabase = decodeURIComponent(
  expected.pathname.replace(/^\//, "")
);
const expectedPort = expected.port || "5432";
const [identity] = await db.$queryRaw<
  { database: string; port: string }[]
>`
  SELECT current_database() AS "database", current_setting('port') AS "port"
`;
if (identity.database !== expectedDatabase) {
  throw new Error(
    `Refusing to run: connected to "${identity.database}", expected "${expectedDatabase}".`
  );
}
if (identity.port !== expectedPort) {
  throw new Error(
    `Refusing to run: connected on port "${identity.port}", expected "${expectedPort}".`
  );
}

// Schema assertion (mirrors the SQLite setup's User.status check).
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

// Wipe every public table in one statement. RESTART IDENTITY resets serials;
// CASCADE handles foreign keys without disabling constraints.
const tables = await db.$queryRaw<{ tablename: string }[]>`
  SELECT tablename
  FROM pg_tables
  WHERE schemaname = 'public' AND tablename NOT LIKE '\\_prisma%'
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
