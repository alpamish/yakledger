#!/usr/bin/env bun
/**
 * YakhshiLedger backup CLI.
 *
 *   bun scripts/backup.ts                # create + rotate
 *   bun scripts/backup.ts --list         # list existing backups
 *   bun scripts/backup.ts --restore <file>
 *   bun scripts/backup.ts --dir <path> --reason "nightly"
 *
 * Uses the online-backup engine in src/lib/backup.ts: consistent, no-data-loss
 * snapshots of the live SQLite database.
 */
import "dotenv/config";
import { createInterface } from "node:readline/promises";
import {
  backupDir,
  createBackup,
  listBackups,
  restoreBackup,
  rotateBackups,
  retention,
} from "../src/lib/backup";
import { db } from "../src/lib/db";
import { verifyPassword } from "../src/lib/auth";

async function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function promptSecret(question: string): Promise<string> {
  const configured = process.env.BACKUP_ADMIN_PASSWORD;
  if (configured) return configured;
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    throw new Error(
      "Restore requires an interactive password prompt or BACKUP_ADMIN_PASSWORD in the protected process environment."
    );
  }

  process.stdout.write(question);
  return new Promise<string>((resolve, reject) => {
    let value = "";
    const wasRaw = stdin.isRaw;
    const finish = (error?: Error) => {
      stdin.off("data", onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003") return finish(new Error("Restore cancelled."));
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else value += char;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function main() {
  const args = process.argv.slice(2);
  const get = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };

  const dir = get("--dir");
  const reason = get("--reason");
  const restoreFile = get("--restore");
  const doList = args.includes("--list");
  const doRotate = args.includes("--rotate");
  const skipConfirm = args.includes("--yes");

  if (restoreFile) {
    // --- Data-loss warning + explicit confirmation ---
    console.warn("\n⚠️  WARNING: Restoring will REPLACE the current database.");
    console.warn(
      "Existing live data will be overwritten. A guard backup is taken\n" +
        "automatically first so this can be undone, but only proceed if you\n" +
        "intend to roll back to the selected backup.\n"
    );
    if (!skipConfirm) {
      const ok = await prompt('Type YES to confirm data loss: ');
      if (ok.toUpperCase() !== "YES") {
        console.log("Aborted. No changes made.");
        return;
      }
    }

    // Destructive restore always requires fresh administrator re-authentication.
    if (args.includes("--password")) {
      throw new Error("Do not pass passwords as command-line arguments; use the hidden prompt or BACKUP_ADMIN_PASSWORD.");
    }
    const password = await promptSecret("Admin password: ");
    const email = get("--email") ?? process.env.BACKUP_ADMIN_EMAIL ?? await prompt("Admin email: ");
    const u = await db.user.findUnique({
      where: { email },
      select: { role: true, password: true },
    });
    if (!u || u.role !== "ADMIN" || !(await verifyPassword(password, u.password))) {
      throw new Error("Administrator password verification failed. Restore aborted.");
    }
    console.log("Administrator password verified.");

    console.log(`Restoring from ${restoreFile} ...`);
    const res = await restoreBackup(restoreFile, {
      ...(dir ? { dir } : {}),
      beforeSwap: async () => {
        await db.$disconnect();
      },
      afterSwap: async () => {
        await db.$connect();
      },
    });
    console.log("Restore complete.");
    console.log(`  restored from : ${res.restoredFrom}`);
    console.log(`  guard backup : ${res.guardBackup}`);
    console.log(
      `  verified      : integrity=${res.verified.integrityCheck}, fk=${res.verified.foreignKeyCheck}`
    );
    if (res.liveVerified) {
      console.log(
        `  live db       : integrity=${res.liveVerified.integrityCheck}, fk=${res.liveVerified.foreignKeyCheck}`
      );
    }
    return;
  }

  if (doList) {
    const backups = await listBackups(dir ?? backupDir());
    console.log(`Backups in ${dir ?? backupDir()} (${backups.length}):`);
    for (const b of backups) {
      console.log(
        `  ${b.name}  ${b.integrity}  orig=${b.originalSize}B comp=${b.compressedSize}B  rows=${Object.values(b.rowCounts).reduce((a, c) => a + c, 0)}`
      );
    }
    return;
  }

  console.log("Creating backup ...");
  const res = await createBackup({ reason, dir });
  console.log("Backup created:");
  console.log(`  file    : ${res.file}`);
  console.log(`  size    : ${res.manifest.originalSize}B -> ${res.manifest.compressedSize}B (gzip)`);
  console.log(`  sha256  : ${res.manifest.sha256}`);
  console.log(`  version : SQLite ${res.manifest.sqliteVersion}`);
  console.log(
    `  integrity: ${res.verification.integrityCheck} / fk=${res.verification.foreignKeyCheck}`
  );
  console.log(`  rotated : ${res.rotated.length} old backup(s) removed`);

  if (doRotate) {
    const r = await rotateBackups({ dir });
    console.log(`  keep=${r.kept.length} removed=${r.removed.length}`);
  }

  const cfg = retention();
  console.log(
    `Retention: daily=${cfg.daily} weekly=${cfg.weekly} monthly=${cfg.monthly}`
  );
}

main()
  .catch((e) => {
    console.error("Backup failed:", e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(async () => {
    try {
      await db.$disconnect();
    } catch {
      /* noop */
    }
  });
