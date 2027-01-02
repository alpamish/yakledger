import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import { resolve } from "node:path";
import { resolvePgTestDatabaseUrl } from "./tests/pg/db-safety";

/**
 * PostgreSQL-only regression harness.
 *
 * The default `vitest.config.ts` re-exports this PostgreSQL-only
 * configuration. All tests run against a disposable PostgreSQL database supplied through
 * `TEST_PG_DATABASE_URL`. It never reads DATABASE_URL/PG_DATABASE_URL from the
 * environment as a source; those are assigned explicitly from the validated
 * test URL below.
 */
export default defineConfig(({ mode }) => {
  const fileEnv = loadEnv(mode ?? "test", __dirname, "");
  if (!process.env.TEST_PG_DATABASE_URL && fileEnv.TEST_PG_DATABASE_URL) {
    process.env.TEST_PG_DATABASE_URL = fileEnv.TEST_PG_DATABASE_URL;
  }

  // Fails closed before any test module (and therefore Prisma) is imported.
  const url = resolvePgTestDatabaseUrl();

  return {
    test: {
      environment: "node",
      globals: true,
      globalSetup: ["./tests/pg/global-setup.ts"],
      setupFiles: ["./tests/pg/setup.ts"],
      env: {
        DATABASE_URL: url,
        PG_DATABASE_URL: url,
        PG_DIRECT_URL: url,
        JWT_SECRET: "vitest-test-secret-with-at-least-32-characters-long",
      },
      include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "tests/pg/**/*.pg.ts"],
      // Shared disposable database: run files sequentially and keep afterAll
      // hooks stacked so per-file teardown finishes before the harness lock
      // is released for the next file/process.
      fileParallelism: false,
      sequence: { hooks: "stack" },
      pool: "forks",
      poolOptions: {
        forks: { singleFork: true },
      },
      // Row-lock contention and a schema push can take longer than the default.
      testTimeout: 30_000,
      hookTimeout: 120_000,
    },
    resolve: {
      alias: { "@": resolve(__dirname, "./src") },
    },
  };
});
