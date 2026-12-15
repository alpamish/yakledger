import fs from "node:fs";
import path from "node:path";

/**
 * Fail-closed safety gate for the disposable PostgreSQL test database.
 *
 * This is deliberately separate from tests/db-safety.ts (which is SQLite-only)
 * so the existing SQLite suite is never converted. Rules:
 *
 *  - `TEST_PG_DATABASE_URL` is REQUIRED. We never fall back to DATABASE_URL,
 *    PG_DATABASE_URL or any other ambient variable.
 *  - The URL must be a `postgres://` / `postgresql://` URL.
 *  - The host must be loopback (127.0.0.1 / localhost / ::1).
 *  - The database name must look like a dedicated test database.
 *  - The database must not be the development database, a legacy database, or
 *    the shared Neon/Postgres database configured in `.env` / `backend/.env`.
 *
 * Scripts and vitest are expected to run from the repository root.
 */

export const REPO_ROOT = process.cwd();

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const PROTECTED_DB_NAMES = new Set([
  "postgres",
  "template0",
  "template1",
  "yl",
  "ya",
  "neondb",
  "yakledger",
  "yakledger_e2e",
]);

/** Minimal .env parser (same shape as tests/db-safety.ts). */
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

type ParsedUrl = { host: string; port: string; database: string };

function parsePostgresUrl(value: string): ParsedUrl {
  const url = new URL(value);
  return {
    host: url.hostname,
    port: url.port || "5432",
    database: decodeURIComponent(url.pathname.replace(/^\//, "")),
  };
}

function isPostgresUrl(value: string | undefined): value is string {
  return !!value && /^postgres(ql)?:\/\//.test(value);
}

/** Every non-test database this process could accidentally target. */
function protectedTargets(): ParsedUrl[] {
  const targets: ParsedUrl[] = [];
  const files = [
    path.join(REPO_ROOT, ".env"),
    path.join(REPO_ROOT, ".env.test"),
    path.join(REPO_ROOT, "backend", ".env"),
  ];
  for (const file of files) {
    const env = parseEnvFile(file);
    for (const key of ["DATABASE_URL", "PG_DATABASE_URL", "PG_DIRECT_URL"]) {
      const value = env[key];
      if (!isPostgresUrl(value)) continue;
      try {
        targets.push(parsePostgresUrl(value));
      } catch {
        // Ignore malformed entries; the safety checks below still apply.
      }
    }
  }
  return targets;
}

/** Resolve and validate the disposable PostgreSQL test URL. */
export function resolvePgTestDatabaseUrl(): string {
  const raw = process.env.TEST_PG_DATABASE_URL?.trim();
  if (!raw) {
    throw new Error(
      "TEST_PG_DATABASE_URL is required for PostgreSQL tests; refusing to fall back to DATABASE_URL."
    );
  }
  if (!isPostgresUrl(raw)) {
    throw new Error(
      `TEST_PG_DATABASE_URL must be a postgres:// or postgresql:// URL, got: ${raw}`
    );
  }

  let target: ParsedUrl;
  try {
    target = parsePostgresUrl(raw);
  } catch {
    throw new Error(`TEST_PG_DATABASE_URL is not a valid URL: ${raw}`);
  }

  if (!target.database) {
    throw new Error("TEST_PG_DATABASE_URL has an empty database name.");
  }
  if (!LOOPBACK_HOSTS.has(target.host)) {
    throw new Error(
      `Refusing to run PostgreSQL tests against non-loopback host "${target.host}".`
    );
  }
  if (target.host.endsWith(".neon.tech")) {
    throw new Error("Refusing to run PostgreSQL tests against Neon.");
  }
  if (PROTECTED_DB_NAMES.has(target.database)) {
    throw new Error(
      `Refusing to run PostgreSQL tests against protected database "${target.database}".`
    );
  }
  if (!/(^|_)(pg)?test($|_)/i.test(target.database)) {
    throw new Error(
      `Refusing to run PostgreSQL tests against "${target.database}": the database name must contain "test".`
    );
  }

  for (const protectedTarget of protectedTargets()) {
    if (
      protectedTarget.host === target.host &&
      protectedTarget.port === target.port &&
      protectedTarget.database === target.database
    ) {
      throw new Error(
        `Refusing to run PostgreSQL tests against "${target.database}": it matches a development or shared database.`
      );
    }
  }

  return raw;
}
