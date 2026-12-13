import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import { resolve, dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { resolveTestDatabaseUrl } from "./tests/db-safety";

export default defineConfig(({ mode }) => {
  // Load test-specific environment (.env.test) before validating the database.
  // process.env wins so an explicit override (e.g. in CI) still applies.
  const fileEnv = loadEnv(mode ?? "test", __dirname, "");
  if (!process.env.TEST_DATABASE_URL && fileEnv.TEST_DATABASE_URL) {
    process.env.TEST_DATABASE_URL = fileEnv.TEST_DATABASE_URL;
  }

  // Fails closed here if TEST_DATABASE_URL is missing or unsafe, before any
  // test module (and therefore Prisma) is imported.
  const { url: testDatabaseUrl, filePath: testDatabaseFile } =
    resolveTestDatabaseUrl();
  mkdirSync(dirname(testDatabaseFile), { recursive: true });

  return {
    test: {
      environment: "node",
      globals: true,
      setupFiles: ["./tests/setup.ts"],
      env: {
        DATABASE_URL: testDatabaseUrl,
        TEST_DATABASE_URL: testDatabaseUrl,
        JWT_SECRET: "vitest-test-secret-with-at-least-32-characters-long",
      },
      include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
      // Isolate each test file so DB state created in one file doesn't bleed
      // into another; setup.ts re-syncs schema per file.
      fileParallelism: false,
      pool: "forks",
      poolOptions: {
        forks: { singleFork: true },
      },
    },
    resolve: {
      alias: { "@": resolve(__dirname, "./src") },
    },
  };
});
