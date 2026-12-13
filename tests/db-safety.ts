import fs from "node:fs";
import path from "node:path";

/**
 * Fail-closed safety helpers for the isolated test database.
 *
 * Rules enforced here:
 *  - `TEST_DATABASE_URL` is REQUIRED. We never fall back to `DATABASE_URL`,
 *    so tests can never silently hit the development database.
 *  - The URL must be a SQLite `file:` URL.
 *  - The resolved file must live under `<repo>/var/test/`.
 *  - The resolved file must not be the development database.
 *
 * Relative URLs are resolved against the repository root (the process cwd used
 * by vitest / tsx), NOT against the Prisma schema directory, so the resulting
 * absolute path is unambiguous.
 */

// Scripts and vitest are expected to run from the repository root.
export const REPO_ROOT = process.cwd();

const TEST_DB_DIR = path.join(REPO_ROOT, "var", "test");

/** Minimal .env parser (no dependency on dotenv). */
function parseEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load `.env.test` into process.env for plain scripts (tsx/vitest config load it
 * separately). Existing env vars win, so a CI override is never clobbered.
 */
export function loadTestEnvFile(): void {
  const parsed = parseEnvFile(path.join(REPO_ROOT, ".env.test"));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/** The development database Prisma opens from the repo's `.env` (schema-relative). */
function resolveDevelopmentDatabasePath(): string | null {
  const devUrl = parseEnvFile(path.join(REPO_ROOT, ".env")).DATABASE_URL;
  if (!devUrl || !devUrl.startsWith("file:")) return null;
  const raw = devUrl.slice("file:".length);
  // Prisma resolves a relative SQLite path relative to the schema directory.
  return path.normalize(path.resolve(path.join(REPO_ROOT, "prisma"), raw));
}

/** Resolve and validate the absolute test database file path. */
export function resolveTestDatabaseFile(): string {
  const raw = process.env.TEST_DATABASE_URL?.trim();
  if (!raw) {
    throw new Error(
      "TEST_DATABASE_URL is required for tests; refusing to fall back to DATABASE_URL."
    );
  }
  if (!raw.startsWith("file:")) {
    throw new Error(
      `TEST_DATABASE_URL must be a SQLite "file:" URL, got: ${raw}`
    );
  }
  const rawPath = raw.slice("file:".length);
  if (!rawPath) {
    throw new Error("TEST_DATABASE_URL has an empty database path.");
  }

  const absolute = path.normalize(
    path.isAbsolute(rawPath) ? rawPath : path.resolve(REPO_ROOT, rawPath)
  );

  const withinTestDir =
    absolute === TEST_DB_DIR || absolute.startsWith(TEST_DB_DIR + path.sep);
  if (!withinTestDir) {
    throw new Error(
      `Refusing to run tests against "${absolute}": the test database must live under "${TEST_DB_DIR}".`
    );
  }

  const devPath = resolveDevelopmentDatabasePath();
  if (devPath && absolute === devPath) {
    throw new Error(
      `Refusing to run tests against the development database "${absolute}".`
    );
  }

  return absolute;
}

/** Resolve and validate the absolute `file:` URL for Prisma / tests. */
export function resolveTestDatabaseUrl(): { url: string; filePath: string } {
  const filePath = resolveTestDatabaseFile();
  return { url: `file:${filePath}`, filePath };
}

export const TEST_DATABASE_DIR = TEST_DB_DIR;
