import { execSync } from "node:child_process";
import { resolvePgTestDatabaseUrl } from "./db-safety";

/**
 * Apply the canonical schema once before the PostgreSQL test suite starts.
 * The URL is fail-closed validated and must target a dedicated loopback test DB.
 */
export default async function globalSetup() {
  const url = resolvePgTestDatabaseUrl();
  process.env.DATABASE_URL = url;
  process.env.PG_DATABASE_URL = url;
  process.env.PG_DIRECT_URL = url;

  execSync(
    "npx prisma db push --schema=prisma/schema.prisma --skip-generate --accept-data-loss",
    {
      stdio: "inherit",
      env: {
        ...process.env,
        DATABASE_URL: url,
        PG_DATABASE_URL: url,
        PG_DIRECT_URL: url,
      },
    }
  );
}
