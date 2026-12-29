import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

export interface RetireLegacyPublicUploadsOptions {
  sourceRoot: string;
  destinationRoot: string;
  publicRoot: string;
  apply: boolean;
}

export interface RetireLegacyPublicUploadsResult {
  fileCount: number;
  deletedCount: number;
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(".." + path.sep) &&
    !path.isAbsolute(relative)
  );
}

async function sha256(filePath: string): Promise<string> {
  return createHash("sha256").update(await readFile(filePath)).digest("hex");
}

async function isSanitizedPng(filePath: string, publicRoot: string): Promise<boolean> {
  try {
    const info = await lstat(filePath);
    if (!info.isFile() || info.isSymbolicLink()) return false;
    const actual = await realpath(filePath);
    if (!isWithin(publicRoot, actual)) return false;
    const metadata = await sharp(actual).metadata();
    return metadata.format === "png" &&
      typeof metadata.width === "number" && metadata.width > 0 &&
      typeof metadata.height === "number" && metadata.height > 0;
  } catch {
    return false;
  }
}

/**
 * Retire public/uploads only after every legacy file has an identical private
 * copy. Legacy logos additionally require their sanitized public PNG.
 * Dry-run is the default; deletion requires apply=true.
 */
export async function retireLegacyPublicUploads(
  options: RetireLegacyPublicUploadsOptions
): Promise<RetireLegacyPublicUploadsResult> {
  const sourceRoot = path.resolve(options.sourceRoot);
  const destinationRoot = path.resolve(options.destinationRoot);
  const publicRoot = path.resolve(options.publicRoot);

  if (
    destinationRoot === publicRoot ||
    destinationRoot.startsWith(publicRoot + path.sep) ||
    publicRoot.startsWith(destinationRoot + path.sep)
  ) {
    throw new Error("Private upload destination must not overlap public assets");
  }

  let sourceInfo;
  try {
    sourceInfo = await lstat(sourceRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { fileCount: 0, deletedCount: 0 };
    }
    throw error;
  }
  if (sourceInfo.isSymbolicLink() || !sourceInfo.isDirectory()) {
    throw new Error("Legacy public/uploads source must be a real directory");
  }

  const [sourceRealRoot, destinationRealRoot, publicRealRoot] = await Promise.all([
    realpath(sourceRoot),
    realpath(destinationRoot),
    realpath(publicRoot),
  ]);
  if (!isWithin(publicRealRoot, sourceRealRoot)) {
    throw new Error("Legacy upload source resolves outside the public directory");
  }
  if (isWithin(publicRealRoot, destinationRealRoot) || isWithin(destinationRealRoot, publicRealRoot)) {
    throw new Error("Private upload destination must remain outside public assets");
  }

  const files: Array<{ sourcePath: string; relativePath: string }> = [];
  const directories: string[] = [sourceRoot];
  const pendingDirectories = [sourceRoot];
  while (pendingDirectories.length > 0) {
    const current = pendingDirectories.pop()!;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error("Legacy public/uploads contains a symlink; no files were removed");
      }
      const sourcePath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        directories.push(sourcePath);
        pendingDirectories.push(sourcePath);
      } else if (entry.isFile()) {
        const relativePath = path.relative(sourceRoot, sourcePath);
        files.push({ sourcePath, relativePath });
      } else {
        throw new Error("Legacy public/uploads contains an unsupported entry; no files were removed");
      }
    }
  }

  for (const file of files) {
    const sourceInfo = await lstat(file.sourcePath);
    if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink()) {
      throw new Error("Legacy upload changed during verification; no files were removed");
    }
    const destinationPath = path.join(destinationRoot, file.relativePath);
    const destinationInfo = await lstat(destinationPath).catch(() => null);
    if (!destinationInfo?.isFile() || destinationInfo.isSymbolicLink()) {
      throw new Error("A legacy upload has no verified private copy; no files were removed");
    }
    const destinationRealPath = await realpath(destinationPath);
    if (!isWithin(destinationRealRoot, destinationRealPath)) {
      throw new Error("A private upload copy resolves outside the private storage root; no files were removed");
    }
    if (
      sourceInfo.size !== destinationInfo.size ||
      await sha256(file.sourcePath) !== await sha256(destinationRealPath)
    ) {
      throw new Error("A private upload copy does not match its legacy source; no files were removed");
    }

    if (
      path.dirname(file.relativePath) === "." &&
      /^logo-[A-Za-z0-9._-]+\.(?:png|jpe?g|gif|webp|svg)$/i.test(path.basename(file.relativePath))
    ) {
      const safeName = path.basename(file.relativePath).replace(/\.(?:png|jpe?g|gif|webp|svg)$/i, ".png");
      const safeLogoPath = path.join(publicRoot, "company-logos", safeName);
      if (!(await isSanitizedPng(safeLogoPath, publicRealRoot))) {
        throw new Error("A legacy company logo has no verified sanitized public PNG; no files were removed");
      }
    }
  }

  if (!options.apply) {
    return { fileCount: files.length, deletedCount: 0 };
  }

  for (const file of files) {
    await unlink(file.sourcePath);
  }
  directories.sort((left, right) => right.length - left.length);
  for (const directory of directories) {
    await rmdir(directory);
  }

  return { fileCount: files.length, deletedCount: files.length };
}
