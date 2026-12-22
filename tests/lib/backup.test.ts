import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  createBackup,
  getBackupSource,
  listBackups,
  PostgresBackupSource,
  restoreBackup,
  verifyDatabase,
  resolveDbPath,
  retention,
} from "@/lib/backup";

let workDir: string;
let dbPath: string;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "yakledger-bktest-"));
  dbPath = join(workDir, "test.db");
  const conn = new Database(dbPath);
  conn.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE "User" (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL
    );
    CREATE TABLE "Expense" (
      id TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL REFERENCES "User"(id),
      amount REAL NOT NULL
    );
    INSERT INTO "User" (id, email, name) VALUES ('u1','a@b.c','Alice'),('u2','x@y.z','Bob');
    INSERT INTO "Expense" (id, "userId", amount) VALUES ('e1','u1',100),('e2','u1',250),('e3','u2',75);
    CREATE TABLE "EmployeeLoan" (id TEXT PRIMARY KEY);
    INSERT INTO "EmployeeLoan" (id) VALUES ('loan-1');
  `);
  conn.close();
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("backup engine (no data loss)", () => {
  it("resolves the live db path from DATABASE_URL", () => {
    const p = resolveDbPath("file:./db/custom.db");
    expect(p).toContain("custom.db");
  });

  it("refuses PostgreSQL URLs instead of routing them through SQLite", () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://user:password@localhost:5432/yakledger";
    try {
      expect(() => getBackupSource(dbPath)).toThrow(/SQLite only.*db-backup\.sh/);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  it("refuses postgres:// URLs and the PostgresBackupSource stub fails closed", async () => {
    const previous = process.env.DATABASE_URL;
    const stub = new PostgresBackupSource();
    const target = join(workDir, "should-not-exist.sqlite");
    process.env.DATABASE_URL = "postgres://user:password@localhost:5432/yakledger";
    try {
      expect(() => getBackupSource(dbPath)).toThrow(/SQLite only/);
      await expect(stub.snapshotTo(target)).rejects.toThrow(
        /SQLite-only.*prisma-pg-backup\.sh.*db-backup\.sh/
      );
      expect(existsSync(target)).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  it("createBackup fails closed for PostgreSQL without publishing SQLite artifacts", async () => {
    const previous = process.env.DATABASE_URL;
    const dir = mkdtempSync(join(tmpdir(), "yakledger-pg-failclosed-"));
    process.env.DATABASE_URL = "postgresql://user:password@localhost:5432/yakledger";
    try {
      await expect(createBackup({ dir, reason: "pg-must-fail" })).rejects.toThrow(
        /SQLite only/
      );
      expect(existsSync(join(dir, "latest.sqlite.gz"))).toBe(false);
      expect(existsSync(join(dir, "latest.manifest.json"))).toBe(false);
      expect(
        (await listBackups(dir)).filter((b) => b.name.endsWith(".sqlite.gz"))
      ).toHaveLength(0);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never configures retention to delete every recoverable backup", () => {
    const previous = {
      daily: process.env.BACKUP_RETENTION_DAILY,
      weekly: process.env.BACKUP_RETENTION_WEEKLY,
      monthly: process.env.BACKUP_RETENTION_MONTHLY,
    };
    process.env.BACKUP_RETENTION_DAILY = "0";
    process.env.BACKUP_RETENTION_WEEKLY = "0";
    process.env.BACKUP_RETENTION_MONTHLY = "0";
    expect(retention()).toEqual({ daily: 1, weekly: 0, monthly: 0 });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[`BACKUP_RETENTION_${key.toUpperCase()}`];
      else process.env[`BACKUP_RETENTION_${key.toUpperCase()}`] = value;
    }
  });

  it("creates a verified, compressed, manifest-backed backup", async () => {
    const res = await createBackup({
      dir: workDir,
      liveDbPath: dbPath,
      reason: "test",
    });
    expect(res.verification.ok).toBe(true);
    expect(res.verification.integrityCheck).toBe("ok");
    expect(res.manifest.integrity).toBe("verified");
    expect(res.manifest.rowCounts["User"]).toBe(2);
    expect(res.manifest.rowCounts["Expense"]).toBe(3);
    expect(res.manifest.rowCounts["EmployeeLoan"]).toBe(1);
    expect(res.manifest.compressedSize).toBeGreaterThan(0);
    expect(res.file.endsWith(".sqlite.gz")).toBe(true);
    expect(
      existsSync(join(workDir, "latest.sqlite.gz"))
    ).toBe(true);
  });

  it("lists the backup with its manifest", async () => {
    const backups = await listBackups(workDir);
    expect(backups.length).toBeGreaterThanOrEqual(1);
    expect(backups[0].name).toContain("yakledger-");
  });

  it("rejects tampered archives and paths outside the backup directory", async () => {
    const original = await createBackup({ dir: workDir, liveDbPath: dbPath, reason: "tamper-test" });

    const tampered = join(workDir, "tampered.sqlite.gz");
    copyFileSync(original.file, tampered);
    const manifest = {
      ...original.manifest,
      name: "tampered.sqlite.gz",
      sha256: "0".repeat(64),
    };
    writeFileSync(join(workDir, "tampered.manifest.json"), JSON.stringify(manifest));
    await expect(
      restoreBackup(tampered, { dir: workDir, liveDbPath: dbPath })
    ).rejects.toThrow(/checksum|size/i);

    const outside = join(tmpdir(), `yakledger-outside-${Date.now()}.sqlite.gz`);
    copyFileSync(original.file, outside);
    try {
      await expect(
        restoreBackup(outside, { dir: workDir, liveDbPath: dbPath })
      ).rejects.toThrow(/inside the configured backup directory/i);
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it("rolls back to the guard backup when reconnect fails after the swap", async () => {
    const before = new Database(dbPath);
    before.exec(`INSERT INTO "Expense" (id,"userId",amount) VALUES ('e-rollback','u2',321);`);
    before.close();

    const target = await createBackup({ dir: workDir, liveDbPath: dbPath, reason: "rollback-target" });
    const live = new Database(dbPath);
    live.exec(`INSERT INTO "Expense" (id,"userId",amount) VALUES ('e-after-target','u1',654);`);
    live.close();

    let reconnectCalls = 0;
    await expect(
      restoreBackup(target.file, {
        dir: workDir,
        liveDbPath: dbPath,
        afterSwap: async () => {
          reconnectCalls += 1;
          if (reconnectCalls === 1) throw new Error("simulated reconnect failure");
        },
      })
    ).rejects.toThrow(/Restore failed/);

    expect(reconnectCalls).toBe(2);
    const verified = await verifyDatabase(dbPath);
    expect(verified.ok).toBe(true);
    const restored = new Database(dbPath, { readonly: true });
    const count = restored.prepare(`SELECT COUNT(*) AS n FROM "Expense"`).get() as { n: number };
    restored.close();
    expect(count.n).toBe(5);
    const cleanup = new Database(dbPath);
    cleanup.exec(`DELETE FROM "Expense" WHERE id IN ('e-rollback','e-after-target');`);
    cleanup.close();
  });

  it("round-trips a restore with a guard snapshot and no data loss", async () => {
    // Capture the original (3-expense) backup explicitly.
    const original = await createBackup({ dir: workDir, liveDbPath: dbPath, reason: "baseline" });
    const originalName = original.file.split("/").pop()!;

    // Mutate the source AFTER the backup was taken.
    const live = new Database(dbPath);
    live.exec(`INSERT INTO "Expense" (id,"userId",amount) VALUES ('e4','u2',999);`);
    expect(
      (live.prepare(`SELECT COUNT(*) AS n FROM "Expense"`).get() as { n: number }).n
    ).toBe(4);
    live.close();

    const result = await restoreBackup(originalName, {
      dir: workDir,
      liveDbPath: dbPath,
    });
    expect(result.verified.ok).toBe(true);

    // A guard backup must have been taken before the restore. Rotation may
    // remove older archives, so assert the guard artifact itself, not count.
    const after = await listBackups(workDir);
    const guardName = basename(result.guardBackup);
    expect(existsSync(result.guardBackup)).toBe(true);
    expect(after.some((backup) => backup.name === guardName)).toBe(true);

    // Restored DB matches the backed-up state (3), not the mutated one (4).
    const restored = new Database(dbPath, { readonly: true });
    const expCount = restored
      .prepare(`SELECT COUNT(*) AS n FROM "Expense"`)
      .get() as { n: number };
    const userCount = restored
      .prepare(`SELECT COUNT(*) AS n FROM "User"`)
      .get() as { n: number };
    restored.close();

    expect(expCount.n).toBe(3);
    expect(userCount.n).toBe(2);
    expect(result.guardBackup).toContain("yakledger-");
    expect(result.liveVerified?.ok).toBe(true);
  });

  it("runs beforeSwap before afterSwap, around the atomic swap", async () => {
    const order: string[] = [];
    const result = await restoreBackup("latest.sqlite.gz", {
      dir: workDir,
      liveDbPath: dbPath,
      beforeSwap: async () => {
        order.push("before");
      },
      afterSwap: async () => {
        order.push("after");
      },
    });
    expect(order).toEqual(["before", "after"]);
    expect(result.liveVerified?.ok).toBe(true);
  });

  it("verifyDatabase flags a corrupted file", async () => {
    const bad = join(workDir, "corrupt.sqlite");
    const conn = new Database(bad);
    conn.exec("CREATE TABLE t(x); INSERT INTO t VALUES (1);");
    conn.close();
    // Truncate to simulate corruption.
    const buf = readFileSync(bad);
    writeFileSync(bad, buf.subarray(0, 20));
    const report = await verifyDatabase(bad);
    expect(report.ok).toBe(false);
    rmSync(bad, { force: true });
  });
});
