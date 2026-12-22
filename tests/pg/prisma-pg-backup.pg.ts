import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { db } from "@/lib/db";

const SCRIPT = join(process.cwd(), "scripts/prisma-pg-backup.sh");
const PG_URL = process.env.PG_DIRECT_URL;

function envWith(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runScript(
  args: string[],
  envOverrides: Record<string, string | undefined> = {}
) {
  return spawnSync("bash", [SCRIPT, ...args], {
    cwd: process.cwd(),
    env: envWith({ PG_DIRECT_URL: PG_URL, ...envOverrides }),
    encoding: "utf8",
  });
}

function createBackup(dir: string): string {
  const result = runScript([], { BACKUP_DIR: dir });
  expect(result.status, result.stderr).toBe(0);
  const file = result.stdout.trim().split("\n").pop()!;
  expect(existsSync(file)).toBe(true);
  return file;
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

describe("Prisma PostgreSQL backup/restore verification", () => {
  it("creates a custom-format backup with a verified manifest and restores to scratch", async () => {
    expect(PG_URL).toBeTruthy();
    const dir = mkdtempSync(join(tmpdir(), "yakledger-prisma-pg-bk-"));
    try {
      const file = createBackup(dir);
      expect(file).toMatch(/yakledger-prisma-pg-.*\.dump$/);
      const manifest = JSON.parse(readFileSync(`${file}.manifest.json`, "utf8"));
      expect(manifest.kind).toBe("postgres");
      expect(manifest.format).toBe("postgresql-custom");
      expect(manifest.profile).toBe("prisma");
      expect(manifest.file).toBe(basename(file));
      expect(manifest.database).toBe(
        decodeURIComponent(new URL(PG_URL!).pathname.replace(/^\//, ""))
      );
      expect(manifest.size_bytes).toBe(readFileSync(file).length);
      expect(manifest.sha256).toBe(sha256(file));

      const verify = runScript(["--verify", file], { BACKUP_DIR: dir });
      expect(verify.status, verify.stderr).toBe(0);
      expect(verify.stderr).toContain("RESTORE VERIFY PASS");

      // The scratch database is dropped after verification.
      const scratch = await db.$queryRaw<{ datname: string }[]>`
        SELECT datname FROM pg_database WHERE datname LIKE 'yl_prisma_restore_%'
      `;
      expect(scratch).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects tampered archives, paths outside BACKUP_DIR and missing connection config", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakledger-prisma-pg-safe-"));
    const outsideDir = mkdtempSync(join(tmpdir(), "yakledger-prisma-pg-outside-"));
    try {
      const file = createBackup(dir);
      const manifest = JSON.parse(readFileSync(`${file}.manifest.json`, "utf8"));

      const tampered = join(dir, "tampered.dump");
      copyFileSync(file, tampered);
      writeFileSync(
        `${tampered}.manifest.json`,
        JSON.stringify({
          ...manifest,
          file: basename(tampered),
          sha256: "0".repeat(64),
        })
      );
      const tamperedResult = runScript(["--verify", tampered], { BACKUP_DIR: dir });
      expect(tamperedResult.status).not.toBe(0);
      expect(`${tamperedResult.stdout}${tamperedResult.stderr}`).toMatch(/SHA-256|manifest/);

      const outside = join(outsideDir, basename(file));
      copyFileSync(file, outside);
      copyFileSync(`${file}.manifest.json`, `${outside}.manifest.json`);
      const outsideResult = runScript(["--verify", outside], { BACKUP_DIR: dir });
      expect(outsideResult.status).not.toBe(0);
      expect(`${outsideResult.stdout}${outsideResult.stderr}`).toMatch(/inside BACKUP_DIR/);

      const missingConfig = runScript([], {
        BACKUP_DIR: dir,
        PG_DIRECT_URL: undefined,
      });
      expect(missingConfig.status).not.toBe(0);
      expect(`${missingConfig.stdout}${missingConfig.stderr}`).toMatch(
        /PG_DIRECT_URL is required/
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
