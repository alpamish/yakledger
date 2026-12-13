/**
 * Isolated test database management.
 *
 *   tsx scripts/test-db.ts setup   # create/migrate the test DB (idempotent)
 *   tsx scripts/test-db.ts check   # verify the test DB schema (read-only)
 *   tsx scripts/test-db.ts reset   # DESTRUCTIVE: delete + recreate the test DB
 *
 * Every path is validated by tests/db-safety.ts: the target must be
 * TEST_DATABASE_URL, a SQLite file URL, under <repo>/var/test/, and must not be
 * the development database. Nothing here ever touches the dev database.
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { loadTestEnvFile, resolveTestDatabaseUrl } from "../tests/db-safety";

loadTestEnvFile();
const { url, filePath } = resolveTestDatabaseUrl();

function pushSchema(): void {
  mkdirSync(dirname(filePath), { recursive: true });
  execSync(
    "npx prisma db push --schema=prisma/schema.prisma --skip-generate --accept-data-loss",
    { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } }
  );
}

function check(): boolean {
  if (!existsSync(filePath)) {
    console.log(`✗ Test database not found: ${filePath}`);
    console.log("  Run: bun run test:db:setup");
    return false;
  }
  const client = new Database(filePath, { readonly: true });
  try {
    const tables = (
      client
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    const userColumns = (
      client.prepare('PRAGMA table_info("User")').all() as Array<{ name: string }>
    ).map((column) => column.name);

    const hasStatus = userColumns.includes("status");
    console.log(`Test database: ${filePath}`);
    console.log(`Tables:        ${tables.length}`);
    console.log(`User columns:  ${userColumns.join(", ")}`);
    console.log(`User.status:   ${hasStatus ? "present" : "MISSING"}`);

    if (!hasStatus) {
      console.log("✗ Schema mismatch — run: bun run test:db:setup");
      return false;
    }
    return true;
  } finally {
    client.close();
  }
}

const command = process.argv[2];

switch (command) {
  case "setup": {
    pushSchema();
    if (!check()) process.exit(1);
    console.log("✓ Isolated test database ready.");
    break;
  }
  case "check": {
    if (!check()) process.exit(1);
    break;
  }
  case "reset": {
    // Path already validated by resolveTestDatabaseUrl() above.
    console.warn(
      `WARNING: deleting and recreating the test database at:\n  ${filePath}`
    );
    if (existsSync(filePath)) rmSync(filePath);
    pushSchema();
    if (!check()) process.exit(1);
    console.log("✓ Isolated test database reset.");
    break;
  }
  default: {
    console.error("Usage: tsx scripts/test-db.ts <setup|check|reset>");
    process.exit(2);
  }
}
