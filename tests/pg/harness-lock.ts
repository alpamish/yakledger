import { PrismaClient } from "@prisma/client";
import { resolvePgTestDatabaseUrl } from "./db-safety";

/**
 * Cross-process PostgreSQL test-harness lock.
 *
 * All destructive harness operations (schema push, per-file TRUNCATE and
 * seeding) run against one shared disposable database. Vitest already runs
 * files sequentially, but a second test process or a manual setup/reset command
 * must not overlap test setup or teardown either. A session advisory lock held
 * on a dedicated single-connection client serializes those processes; if the
 * process dies PostgreSQL releases the lock when the connection closes.
 */
const HARNESS_LOCK_KEY = "yakledger:postgres-test-harness";

function singleConnectionUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  if (!url.searchParams.has("connection_limit")) {
    url.searchParams.set("connection_limit", "1");
  }
  return url.toString();
}

export type TestDatabaseLock = {
  release: () => Promise<void>;
};

export async function acquireTestDatabaseLock(): Promise<TestDatabaseLock> {
  const url = resolvePgTestDatabaseUrl();
  const client = new PrismaClient({
    datasourceUrl: singleConnectionUrl(url),
  });

  try {
    await client.$queryRaw`
      SELECT 1 AS locked
      FROM (SELECT pg_advisory_lock(hashtextextended(${HARNESS_LOCK_KEY}, 0))) AS lock_result
    `;
  } catch (error) {
    await client.$disconnect();
    throw error;
  }

  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      try {
        await client.$queryRaw`
          SELECT 1 AS unlocked
          FROM (SELECT pg_advisory_unlock(hashtextextended(${HARNESS_LOCK_KEY}, 0))) AS unlock_result
        `;
      } finally {
        await client.$disconnect();
      }
    },
  };
}
