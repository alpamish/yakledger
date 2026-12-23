/**
 * Isolated PostgreSQL test database management.
 * setup applies schema; check verifies identity/schema; reset truncates test tables.
 * Requires TEST_PG_DATABASE_URL and the fail-closed loopback safety gate.
 */
import { execSync } from "node:child_process";
import { config } from "dotenv";

config({ path: ".env.test" });
import { resolvePgTestDatabaseUrl } from "../tests/pg/db-safety";

const url = resolvePgTestDatabaseUrl();
process.env.DATABASE_URL = url;
process.env.PG_DATABASE_URL = url;
process.env.PG_DIRECT_URL = url;

function pushSchema(): void {
  execSync("npx prisma db push --schema=prisma/schema.prisma --skip-generate", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url, PG_DATABASE_URL: url, PG_DIRECT_URL: url },
  });
}

async function inspect() {
  const { db } = await import("../src/lib/db");
  const expected = new URL(url);
  const expectedDatabase = decodeURIComponent(expected.pathname.replace(/^\//, ""));
  const expectedPort = expected.port || "5432";
  const identity = await db.$queryRawUnsafe<Array<{database:string;port:string}>>(
    "SELECT current_database() AS \"database\", current_setting('port') AS \"port\""
  );
  const connected = identity[0];
  if (!connected || connected.database !== expectedDatabase || connected.port !== expectedPort) {
    throw new Error("Refusing operation: connected to an unexpected PostgreSQL database.");
  }
  const tables = await db.$queryRawUnsafe<Array<{tablename:string}>>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', '_sqlx_migrations') ORDER BY tablename"
  );
  const columns = await db.$queryRawUnsafe<Array<{column_name:string}>>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'User'"
  );
  if (!columns.some((column) => column.column_name === "status")) {
    throw new Error("PostgreSQL test schema mismatch: User.status is missing.");
  }
  console.log("PostgreSQL test database:", connected.database, "port:", connected.port);
  console.log("Tables:", tables.length, "| User.status: present");
  return { db, tables };
}

async function main() {
  const command = process.argv[2];
  if (command === "setup") {
    pushSchema();
    await inspect();
    console.log("PostgreSQL test database ready.");
    return;
  }
  if (command === "check") {
    await inspect();
    return;
  }
  if (command === "reset") {
    const { db, tables } = await inspect();
    if (tables.length) {
      const quoted = tables.map(({ tablename }) => '"' + tablename.replaceAll('"', '""') + '"').join(", ");
      await db.$executeRawUnsafe("TRUNCATE TABLE " + quoted + " RESTART IDENTITY CASCADE");
    }
    pushSchema();
    await inspect();
    console.log("PostgreSQL test database reset.");
    return;
  }
  throw new Error("Usage: bun run test:db:setup|check|reset");
}

await main().finally(async () => {
  const { db } = await import("../src/lib/db");
  await db.$disconnect();
});
