import { copyFile, mkdir, readdir, readFile, stat, lstat, writeFile } from "fs/promises";
import path from "path";
import { createHash } from "crypto";
import sharp from "sharp";

const sourceRoot = path.join(process.cwd(), "public", "uploads");
const destinationRoot = process.env.YAKLEDGER_UPLOAD_DIR?.trim()
  ? path.resolve(process.env.YAKLEDGER_UPLOAD_DIR)
  : path.join(process.cwd(), "var", "uploads");
const publicRoot = path.resolve(process.cwd(), "public");
if (
  destinationRoot === publicRoot ||
  destinationRoot.startsWith(publicRoot + path.sep) ||
  publicRoot.startsWith(destinationRoot + path.sep)
) {
  throw new Error("YAKLEDGER_UPLOAD_DIR must be separate from the public directory");
}
const apply = process.argv.includes("--apply");

async function digest(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex");
}

async function walk(source: string, relative = ""): Promise<{ copied: number; identical: number; conflicts: string[]; skippedSymlinks: string[] }> {
  const result = { copied: 0, identical: 0, conflicts: [] as string[], skippedSymlinks: [] as string[] };
  let entries;
  try {
    entries = await readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return result;
    throw error;
  }

  for (const entry of entries) {
    const rel = path.join(relative, entry.name);
    const from = path.join(source, entry.name);
    const to = path.join(destinationRoot, rel);
    if (entry.isSymbolicLink()) {
      result.skippedSymlinks.push(rel);
      continue;
    }
    if (entry.isDirectory()) {
      const child = await walk(from, rel);
      result.copied += child.copied;
      result.identical += child.identical;
      result.conflicts.push(...child.conflicts);
      result.skippedSymlinks.push(...child.skippedSymlinks);
      continue;
    }
    if (!entry.isFile()) continue;

    try {
      const existing = await stat(to);
      if (existing.isFile() && existing.size === (await stat(from)).size && await digest(from) === await digest(to)) {
        result.identical++;
      } else {
        result.conflicts.push(rel);
      }
      continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    if (apply) {
      await mkdir(path.dirname(to), { recursive: true });
      await copyFile(from, to);
    }
    result.copied++;
  }
  return result;
}

async function migrateLegacyLogos(): Promise<{ copied: number; identical: number; conflicts: string[] }> {
  const result = { copied: 0, identical: 0, conflicts: [] as string[] };
  let entries;
  try {
    entries = await readdir(sourceRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return result;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/^logo-[A-Za-z0-9._-]+\.(?:png|jpe?g|gif|webp|svg)$/i.test(entry.name)) continue;
    const from = path.join(sourceRoot, entry.name);
    const safeName = entry.name.replace(/\.(?:png|jpe?g|gif|webp|svg)$/i, ".png");
    const to = path.join(process.cwd(), "public", "company-logos", safeName);
    // Re-encode every legacy logo as PNG. Never publish original SVG/XML bytes.
    const safeBytes = await sharp(await readFile(from), { limitInputPixels: 40_000_000 })
      .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
    try {
      const existing = await stat(to);
      const existingBytes = await readFile(to);
      if (existing.isFile() && existingBytes.length === safeBytes.length &&
          createHash("sha256").update(existingBytes).digest("hex") ===
          createHash("sha256").update(safeBytes).digest("hex")) {
        result.identical++;
      } else {
        result.conflicts.push(safeName);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (apply) {
        await mkdir(path.dirname(to), { recursive: true });
        await writeFile(to, safeBytes, { flag: "wx" });
      }
      result.copied++;
    }
  }
  return result;
}

async function main(): Promise<void> {
  try {
    const sourceInfo = await lstat(sourceRoot);
    if (sourceInfo.isSymbolicLink() || !sourceInfo.isDirectory()) {
      throw new Error("Legacy public/uploads source must be a real directory, not a symlink");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const result = await walk(sourceRoot);
  const logoResult = await migrateLegacyLogos();
  console.log(JSON.stringify({
    mode: apply ? "apply-copy-only" : "dry-run",
    source: sourceRoot,
    destination: destinationRoot,
    filesToCopyOrCopied: result.copied,
    alreadyIdentical: result.identical,
    conflicts: result.conflicts,
    skippedSymlinks: result.skippedSymlinks,
    legacyPublicLogosToCopyOrCopied: logoResult.copied,
    legacyPublicLogosAlreadyIdentical: logoResult.identical,
    legacyPublicLogoConflicts: logoResult.conflicts,
    sourceFilesDeleted: 0,
  }, null, 2));

  if (result.conflicts.length || logoResult.conflicts.length) {
    process.exitCode = 2;
  }
}

main().catch((error: unknown) => {
  console.error("Upload migration failed:", error);
  process.exitCode = 1;
});
