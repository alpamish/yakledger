import { createGzip, createGunzip } from "node:zlib";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  copyFileSync,
  rmSync,
  chmodSync,
  mkdtempSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pipeline } from "node:stream/promises";
import { createHash, randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import Database from "better-sqlite3";

/**
 * Backup engine for YakhshiLedger.
 *
 * Design goals:
 *  - NO DATA LOSS: we use SQLite's online backup API (`sqlite3_backup_step`,
 *    exposed by better-sqlite3 as `db.backup()`). This streams pages into a
 *    complete, standalone database file as of a consistent point in time and
 *    tolerates concurrent writers. Unlike `cp`, it does NOT depend on the
 *    `-wal`/`-shm` files, so uncheckpointed transactions are never lost.
 *  - OPTIMIZED: each snapshot is gzip-compressed, written atomically (temp ->
 *    rename), and accompanied by a checksum manifest so a restore can be
 *    verified before it is trusted.
 *  - RETENTION: tiered rotation (daily / weekly / monthly) keeps history while
 *    bounding disk usage.
 */

export type BackupKind = "sqlite" | "postgres";

export interface BackupSource {
  readonly kind: BackupKind;
  /** Produce a complete, standalone database file at `destPath`. */
  snapshotTo(destPath: string): Promise<void>;
  close(): void;
}

export interface VerifyReport {
  ok: boolean;
  sqliteVersion: string;
  integrityCheck: "ok" | "fail";
  integrityErrors: string[];
  foreignKeyCheck: "ok" | "fail";
  foreignKeyErrors: unknown[];
  rowCounts: Record<string, number>;
  error?: string;
}

export interface BackupManifest {
  name: string;
  createdAt: string;
  kind: BackupKind;
  originalSize: number;
  compressedSize: number;
  sha256: string;
  sqliteVersion: string;
  rowCounts: Record<string, number>;
  integrity: "verified" | "unverified";
  reason?: string;
}

export interface BackupResult {
  file: string;
  manifest: BackupManifest;
  verification: VerifyReport;
  rotated: string[];
}

export interface RotationResult {
  kept: string[];
  removed: string[];
}

export interface RestoreResult {
  restoredFrom: string;
  guardBackup: string;
  verified: VerifyReport;
  /** Verification of the live database path AFTER the swap. */
  liveVerified?: VerifyReport;
}

// ---------------------------------------------------------------------------
// Configuration (env-driven, with safe defaults)
// ---------------------------------------------------------------------------

export function backupDir(): string {
  return resolve(process.cwd(), process.env.BACKUP_DIR ?? "backups");
}

export function retention(): {
  daily: number;
  weekly: number;
  monthly: number;
} {
  const positiveInteger = (value: string | undefined, fallback: number) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
  };
  const daily = positiveInteger(process.env.BACKUP_RETENTION_DAILY, 7);
  const weekly = positiveInteger(process.env.BACKUP_RETENTION_WEEKLY, 4);
  const monthly = positiveInteger(process.env.BACKUP_RETENTION_MONTHLY, 6);
  // Never allow configuration to rotate away every recoverable snapshot.
  return daily + weekly + monthly === 0
    ? { daily: 1, weekly: 0, monthly: 0 }
    : { daily, weekly, monthly };
}

/**
 * Resolve the live database file path from DATABASE_URL.
 *
 * Prisma resolves `file:` URLs relative to the schema directory (prisma/), so
 * `file:./db/custom.db` actually lives at `prisma/db/custom.db`. We must match
 * that exactly, otherwise backups/restores would target the wrong file.
 */
function findSchemaDir(): string | null {
  for (const p of ["prisma/schema.prisma", "prisma/schema.pg.prisma"]) {
    if (existsSync(resolve(process.cwd(), p))) {
      return resolve(process.cwd(), "prisma");
    }
  }
  return null;
}

export function resolveDbPath(url = process.env.DATABASE_URL ?? ""): string {
  const schemaDir = findSchemaDir();
  if (!url || !url.startsWith("file:")) {
    // Mirror Prisma's default (`file:./db/custom.db` relative to schema dir).
    return schemaDir
      ? join(schemaDir, "db/custom.db")
      : resolve(process.cwd(), "prisma/db/custom.db");
  }
  const rel = url.slice("file:".length);
  if (rel.startsWith("/")) return rel;
  return schemaDir ? resolve(schemaDir, rel) : resolve(process.cwd(), rel);
}

// ---------------------------------------------------------------------------
// Backup sources
// ---------------------------------------------------------------------------

export class SqliteBackupSource implements BackupSource {
  readonly kind = "sqlite" as const;
  private conn: Database.Database;

  constructor(dbPath: string) {
    // Open read-only to avoid disturbing the running app; the online backup
    // API still produces a fully consistent copy.
    this.conn = new Database(dbPath, { readonly: true, fileMustExist: true });
  }

  async snapshotTo(destPath: string): Promise<void> {
    // better-sqlite3 online backup: consistent, concurrent-writer safe, and
    // yields a standalone file (no -wal/-shm dependency).
    await this.conn.backup(destPath);
  }

  close(): void {
    try {
      this.conn.close();
    } catch {
      /* noop */
    }
  }
}

/**
 * Compatibility stub only. The Next.js backup engine is SQLite-only; a
 * PostgreSQL URL must never be routed through SQLite verification or file-swap
 * restore. Supported PostgreSQL paths are:
 *  - Prisma PostgreSQL (`prisma/schema.pg.prisma`): scripts/prisma-pg-backup.sh
 *  - Rust/SQLx PostgreSQL: backend/scripts/db-backup.sh + db-restore-drill.sh
 */
export class PostgresBackupSource implements BackupSource {
  readonly kind = "postgres" as const;
  async snapshotTo(_destPath: string): Promise<void> {
    throw new Error(
      "The Next.js backup engine is SQLite-only and cannot snapshot PostgreSQL. " +
        "Use scripts/prisma-pg-backup.sh for Prisma PostgreSQL or " +
        "backend/scripts/db-backup.sh for the Rust/SQLx PostgreSQL database."
    );
  }
  close(): void {
    /* noop */
  }
}

export function getBackupSource(dbPath = resolveDbPath()): BackupSource {
  const url = process.env.DATABASE_URL ?? "";
  if (url.startsWith("postgres")) {
    throw new Error(
      "The Next.js backup engine supports SQLite only. Use scripts/prisma-pg-backup.sh for Prisma PostgreSQL " +
        "or backend/scripts/db-backup.sh for the Rust/SQLx PostgreSQL database."
    );
  }
  return new SqliteBackupSource(dbPath);
}

// ---------------------------------------------------------------------------
// Verification (reuses the logic from scripts/db-integrity-check.ts)
// ---------------------------------------------------------------------------

export async function verifyDatabase(dbPath: string): Promise<VerifyReport> {
  const report: VerifyReport = {
    ok: false,
    sqliteVersion: "unknown",
    integrityCheck: "fail",
    integrityErrors: [],
    foreignKeyCheck: "fail",
    foreignKeyErrors: [],
    rowCounts: {},
  };
  let conn: Database.Database | null = null;
  try {
    conn = new Database(dbPath, { readonly: true, fileMustExist: true });
    report.sqliteVersion = String(
      (conn.prepare("SELECT sqlite_version() AS v").get() as { v: unknown }).v
    );

    const integrity = conn
      .prepare("PRAGMA integrity_check")
      .all() as { integrity_check: string }[];
    const integrityOk =
      integrity.length === 1 && integrity[0].integrity_check === "ok";
    report.integrityCheck = integrityOk ? "ok" : "fail";
    if (!integrityOk)
      report.integrityErrors = integrity.map((r) => r.integrity_check);

    const fk = conn.prepare("PRAGMA foreign_key_check").all();
    report.foreignKeyCheck = fk.length === 0 ? "ok" : "fail";
    report.foreignKeyErrors = fk;

    // Discover every application table so newer Prisma models are included
    // automatically instead of relying on a stale hardcoded allowlist.
    const tables = conn
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all() as { name: string }[];
    for (const table of tables) {
      const quoted = table.name.replace(/"/g, '""');
      const row = conn.prepare(`SELECT COUNT(*) AS n FROM "${quoted}"`).get() as {
        n: number;
      };
      report.rowCounts[table.name] = row.n;
    }

    report.ok =
      report.integrityCheck === "ok" && report.foreignKeyCheck === "ok";
  } catch (e) {
    report.error = (e as Error).message;
    report.ok = false;
  } finally {
    try {
      conn?.close();
    } catch {
      /* noop */
    }
  }
  return report;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function timestamp(): string {
  // UTC, filesystem-safe timestamp used in filenames.
  return new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .replace("Z", "");
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

function manifestPathFor(gzPath: string): string {
  return gzPath.replace(/\.sqlite\.gz$/, ".manifest.json");
}

// ---------------------------------------------------------------------------
// Uploader (configurable storage; local by default, remote-ready)
// ---------------------------------------------------------------------------

export interface BackupUploader {
  readonly name: string;
  /** Optional: push a finished backup to remote storage. */
  upload?(gzPath: string, manifestPath: string): Promise<void>;
}

/**
 * Local uploader is a no-op because files are already written into BACKUP_DIR.
 * To add offsite copies (S3 / GCS / Azure), implement BackupUploader.upload and
 * select it via BACKUP_REMOTE below — no other engine code needs to change.
 */
class LocalUploader implements BackupUploader {
  readonly name = "local";
}

export function createUploader(): BackupUploader {
  const remote = process.env.BACKUP_REMOTE ?? "local";
  switch (remote) {
    case "local":
    default:
      return new LocalUploader();
  }
}

// ---------------------------------------------------------------------------
// Core: create a backup
// ---------------------------------------------------------------------------

export interface CreateBackupOptions {
  reason?: string;
  dir?: string;
  /** Live database file to snapshot. Defaults to the resolved DATABASE_URL. */
  liveDbPath?: string;
}

export async function createBackup(
  options: CreateBackupOptions = {}
): Promise<BackupResult> {
  const dir = options.dir ?? backupDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);

  // Keep temporary files on the same filesystem as the destination so final
  // renames are atomic, and use a private unique directory for concurrent runs.
  const tmpDir = mkdtempSync(join(dir, ".yakledger-backup-"));
  let source: BackupSource | undefined;
  const ts = `${timestamp()}-${randomBytes(4).toString("hex")}`;
  const baseName = `yakledger-${ts}`;
  const partPath = join(tmpDir, `${baseName}.sqlite.part`);
  const gzTmp = join(tmpDir, `${baseName}.sqlite.gz.part`);
  const gzPath = join(dir, `${baseName}.sqlite.gz`);
  const manifestTmp = join(tmpDir, `${baseName}.manifest.json.part`);
  const latestGz = join(dir, "latest.sqlite.gz");
  const latestManifest = join(dir, "latest.manifest.json");
  const latestGzTmp = join(tmpDir, "latest.sqlite.gz.part");
  const latestManifestTmp = join(tmpDir, "latest.manifest.json.part");

  try {
    source = getBackupSource(options.liveDbPath ?? resolveDbPath());
    // 1. Consistent snapshot via SQLite's online backup API.
    await source.snapshotTo(partPath);

    // 2. Verify BEFORE we trust or publish the file.
    const verification = await verifyDatabase(partPath);
    if (!verification.ok) {
      throw new Error(
        `Backup verification failed: integrity=${verification.integrityCheck}, ` +
          `fk=${verification.foreignKeyCheck}, ${verification.error ?? ""}`
      );
    }

    // 3. Stream compression and hashing so large databases do not need to be
    // materialized in memory.
    await pipeline(
      createReadStream(partPath),
      createGzip({ level: 9 }),
      createWriteStream(gzTmp, { mode: 0o600 })
    );
    const digest = await sha256File(partPath);
    const originalSize = statSync(partPath).size;
    const compressedSize = statSync(gzTmp).size;

    // 4. Publish the archive and manifest atomically.
    renameSync(gzTmp, gzPath);
    const manifest: BackupManifest = {
      name: basename(gzPath),
      createdAt: new Date().toISOString(),
      kind: source.kind,
      originalSize,
      compressedSize,
      sha256: digest,
      sqliteVersion: verification.sqliteVersion,
      rowCounts: verification.rowCounts,
      integrity: "verified",
      reason: options.reason,
    };
    writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    renameSync(manifestTmp, manifestPathFor(gzPath));

    // 5. Refresh the latest pointers atomically.
    copyFileSync(gzPath, latestGzTmp);
    chmodSync(latestGzTmp, 0o600);
    renameSync(latestGzTmp, latestGz);
    copyFileSync(manifestPathFor(gzPath), latestManifestTmp);
    chmodSync(latestManifestTmp, 0o600);
    renameSync(latestManifestTmp, latestManifest);

    // 6. Optional offsite push. Local is the only implemented uploader today.
    const uploader = createUploader();
    if (uploader.upload) {
      await uploader.upload(gzPath, manifestPathFor(gzPath));
    }

    // 7. Rotate old backups only after a verified new backup is published.
    const rotated = await rotateBackups({ dir });
    return { file: gzPath, manifest, verification, rotated: rotated.removed };
  } finally {
    source?.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Retention / rotation
// ---------------------------------------------------------------------------

function tierOf(name: string): "daily" | "weekly" | "monthly" | "other" {
  const m = name.match(/yakledger-(\d{4})-(\d{2})-(\d{2})[_-]/);
  if (!m) return "other";
  const [, y, mo, d] = m;
  if (d === "01") return "monthly";
  const dow = new Date(Number(y), Number(mo) - 1, Number(d)).getDay();
  if (dow === 1) return "weekly";
  return "daily";
}

export async function listBackups(dir = backupDir()): Promise<BackupManifest[]> {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter(
    (f) => f.endsWith(".sqlite.gz") && !f.startsWith("latest")
  );
  const out: BackupManifest[] = [];
  for (const f of files) {
    const mp = manifestPathFor(join(dir, f));
    if (existsSync(mp)) {
      try {
        out.push(JSON.parse(readFileSync(mp, "utf8")) as BackupManifest);
        continue;
      } catch {
        /* fall through */
      }
    }
    out.push({
      name: f,
      createdAt: new Date(statSync(join(dir, f)).mtimeMs).toISOString(),
      kind: "sqlite",
      originalSize: 0,
      compressedSize: statSync(join(dir, f)).size,
      sha256: "",
      sqliteVersion: "",
      rowCounts: {},
      integrity: "unverified",
    });
  }
  out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return out;
}

export async function rotateBackups(options: {
  dir?: string;
} = {}): Promise<RotationResult> {
  const dir = options.dir ?? backupDir();
  const cfg = retention();
  const backups = (await listBackups(dir)).filter(
    (b) => !b.name.startsWith("latest")
  );

  const byTier: Record<string, BackupManifest[]> = {
    daily: [],
    weekly: [],
    monthly: [],
    other: [],
  };
  for (const b of backups) byTier[tierOf(b.name)].push(b);

  const keep = new Set<string>();
  const take = (tier: string, n: number) => {
    byTier[tier]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, n)
      .forEach((b) => keep.add(b.name));
  };
  take("monthly", cfg.monthly);
  take("weekly", cfg.weekly);
  take("daily", cfg.daily);
  take("other", cfg.daily);
  // Always preserve the newest full archive even when its tier is configured
  // to zero; latest.sqlite.gz is only a convenience pointer, not the sole copy.
  if (backups[0]) keep.add(backups[0].name);

  const removed: string[] = [];
  for (const b of backups) {
    if (keep.has(b.name)) continue;
    const gz = join(dir, b.name);
    const mp = manifestPathFor(gz);
    if (existsSync(gz)) {
      unlinkSync(gz);
      removed.push(b.name);
    }
    if (existsSync(mp)) unlinkSync(mp);
  }

  const kept = backups.filter((b) => keep.has(b.name)).map((b) => b.name);
  return { kept, removed };
}

// ---------------------------------------------------------------------------
// Restore (with pre-restore guard snapshot so we never lose data)
// ---------------------------------------------------------------------------

function installDatabaseFile(sourcePath: string, liveDbPath: string): void {
  mkdirSync(dirname(liveDbPath), { recursive: true });
  const targetTmp = `${liveDbPath}.restore-${randomBytes(4).toString("hex")}.part`;
  try {
    copyFileSync(sourcePath, targetTmp);
    chmodSync(targetTmp, 0o600);
    // Callers must release SQLite connections before this operation.
    rmSync(`${liveDbPath}-wal`, { force: true });
    rmSync(`${liveDbPath}-shm`, { force: true });
    renameSync(targetTmp, liveDbPath);
  } finally {
    rmSync(targetTmp, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Restore (with pre-restore guard snapshot so we never lose data)
// ---------------------------------------------------------------------------

export async function restoreBackup(
  backupFile: string,
  options: {
    dir?: string;
    liveDbPath?: string;
    /** Run immediately BEFORE the live file is swapped (e.g. release held connections). */
    beforeSwap?: () => Promise<void>;
    /** Run immediately AFTER the live file is swapped (e.g. reconnect). */
    afterSwap?: () => Promise<void>;
  } = {}
): Promise<RestoreResult> {
  const dir = options.dir ?? backupDir();
  const liveDbPath = options.liveDbPath ?? resolveDbPath();
  if (!existsSync(dir)) throw new Error(`Backup directory not found: ${dir}`);

  // Accept a backup name or an absolute path, but never follow a path outside
  // the configured backup directory (including symlink escapes).
  const backupRoot = realpathSync(dir);
  const candidate = isAbsolute(backupFile)
    ? backupFile
    : join(backupRoot, backupFile);
  if (!existsSync(candidate)) throw new Error(`Backup file not found: ${candidate}`);
  const gzPath = realpathSync(candidate);
  const pathFromRoot = relative(backupRoot, gzPath);
  if (!pathFromRoot || pathFromRoot.startsWith("..") || isAbsolute(pathFromRoot)) {
    throw new Error("Restore input must be inside the configured backup directory.");
  }

  // Verify manifest metadata before creating the guard backup or touching live data.
  const manifestPath = manifestPathFor(gzPath);
  if (!existsSync(manifestPath)) throw new Error("Backup manifest is missing.");
  const manifestRealPath = realpathSync(manifestPath);
  const manifestRelativePath = relative(backupRoot, manifestRealPath);
  if (!manifestRelativePath || manifestRelativePath.startsWith("..") || isAbsolute(manifestRelativePath)) {
    throw new Error("Backup manifest must remain inside the configured backup directory.");
  }
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as BackupManifest;
  } catch {
    throw new Error("Backup manifest is invalid JSON.");
  }
  const isLatestPointer = basename(gzPath) === "latest.sqlite.gz";
  const restoredFrom = isLatestPointer ? manifest.name : gzPath;
  if (
    manifest.kind !== "sqlite" ||
    manifest.integrity !== "verified" ||
    (!isLatestPointer && manifest.name !== basename(gzPath)) ||
    manifest.compressedSize !== statSync(gzPath).size ||
    !/^[a-f0-9]{64}$/i.test(manifest.sha256)
  ) {
    throw new Error("Backup manifest metadata does not match the selected archive.");
  }

  const tmpDir = mkdtempSync(join(tmpdir(), "yakledger-restore-"));
  const restoredPath = join(tmpDir, "restored.sqlite");
  let guard: BackupResult | undefined;
  let swapStarted = false;
  let swapped = false;
  let beforeSwapAttempted = false;

  try {
    // Decompress and verify checksum, size, SQLite integrity, and foreign keys
    // before taking a guard or releasing the live database connection.
    await gunzipFile(gzPath, restoredPath);
    const actualHash = await sha256File(restoredPath);
    const actualSize = statSync(restoredPath).size;
    if (actualHash !== manifest.sha256 || actualSize !== manifest.originalSize) {
      throw new Error("Backup checksum or original size does not match its manifest.");
    }
    const verified = await verifyDatabase(restoredPath);
    if (!verified.ok) {
      throw new Error(
        `Refusing to restore: integrity=${verified.integrityCheck}, fk=${verified.foreignKeyCheck}. ` +
          `${verified.error ?? ""}`
      );
    }

    // Guard snapshot is created only after the selected backup is proven valid.
    guard = await createBackup({
      reason: "pre-restore guard",
      dir,
      liveDbPath,
    });

    beforeSwapAttempted = true;
    await options.beforeSwap?.();
    swapStarted = true;
    installDatabaseFile(restoredPath, liveDbPath);
    swapped = true;

    await options.afterSwap?.();
    const liveVerified = await verifyDatabase(liveDbPath);
    if (!liveVerified.ok) {
      throw new Error(
        `Restored live database failed verification: integrity=${liveVerified.integrityCheck}, ` +
          `fk=${liveVerified.foreignKeyCheck}. ${liveVerified.error ?? ""}`
      );
    }

    return {
      restoredFrom,
      guardBackup: guard.file,
      verified,
      liveVerified,
    };
  } catch (error) {
    const originalMessage = error instanceof Error ? error.message : String(error);
    let rollbackFailure: string | undefined;

    if (swapStarted && guard) {
      try {
        // Re-establish a known disconnected state before restoring the guard.
        await options.beforeSwap?.();
        const guardPath = join(tmpDir, "guard.sqlite");
        await gunzipFile(guard.file, guardPath);
        const guardVerification = await verifyDatabase(guardPath);
        if (!guardVerification.ok) {
          throw new Error("Guard backup failed verification.");
        }
        installDatabaseFile(guardPath, liveDbPath);
        const restoredGuardLive = await verifyDatabase(liveDbPath);
        if (!restoredGuardLive.ok) {
          throw new Error("Live database failed verification after guard rollback.");
        }
        swapped = false;
        await options.afterSwap?.();
      } catch (rollbackError) {
        rollbackFailure =
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
      }
    } else if (beforeSwapAttempted) {
      // A beforeSwap callback may have partially disconnected the app before
      // failing; attempt to reconnect even though no file swap was started.
      try {
        await options.afterSwap?.();
      } catch (reconnectError) {
        rollbackFailure =
          reconnectError instanceof Error ? reconnectError.message : String(reconnectError);
      }
    }

    if (rollbackFailure) {
      throw new Error(
        `Restore failed: ${originalMessage}. Automatic guard rollback/reconnect also failed: ${rollbackFailure}. ` +
          `Preserve and manually inspect guard backup: ${guard?.file ?? "not created"}`
      );
    }
    throw new Error(
      `Restore failed: ${originalMessage}. ${swapped ? "Live database may need manual recovery. " : "Live database was not left on the requested backup. "}` +
        `Guard backup: ${guard?.file ?? "not created"}`
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function gunzipFile(src: string, dest: string): Promise<void> {
  await pipeline(createReadStream(src), createGunzip(), createWriteStream(dest, { mode: 0o600 }));
}
