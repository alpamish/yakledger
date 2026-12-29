import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

/**
 * Next.js serves files under public/ without passing through route handlers.
 * Fail closed if any legacy private upload remains in public/uploads.
 *
 * This check never copies or deletes files. Run the explicit migration and
 * verify private copies before retiring the legacy source directory.
 */
export async function assertNoPublicUploads(
  publicRoot = path.resolve(process.cwd(), "public")
): Promise<void> {
  const uploadsRoot = path.join(publicRoot, "uploads");
  let rootInfo;
  try {
    rootInfo = await lstat(uploadsRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error("Refusing to serve public/uploads: the legacy path must be a real directory");
  }

  let fileCount = 0;
  const pendingDirectories = [uploadsRoot];
  while (pendingDirectories.length > 0) {
    const current = pendingDirectories.pop()!;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error("Refusing to serve public/uploads: a legacy symlink remains");
      }
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pendingDirectories.push(entryPath);
      } else if (entry.isFile()) {
        fileCount++;
      } else {
        throw new Error("Refusing to serve public/uploads: an unsupported filesystem entry remains");
      }
    }
  }

  if (fileCount > 0) {
    throw new Error(
      `Refusing to start Next.js with ${fileCount} legacy file(s) under public/uploads. ` +
      "Run bun run uploads:migrate --apply, verify private copies and sanitized public logos, " +
      "then run bun run uploads:retire --apply. This guard does not delete or migrate files."
    );
  }
}
