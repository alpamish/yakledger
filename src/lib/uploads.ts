import { writeFile, mkdir, realpath, lstat, readFile } from "fs/promises";
import path from "path";
import sharp from "sharp";


/**
 * Runtime uploads must never live under Next.js public/. Files are served only
 * through the authenticated /uploads/[...path] route.
 */
export function getPrivateUploadsRoot(): string {
  const configured = process.env.YAKLEDGER_UPLOAD_DIR?.trim();
  const root = configured ? path.resolve(configured) : path.join(process.cwd(), "var", "uploads");
  const publicRoot = path.resolve(process.cwd(), "public");
  if (
    root === publicRoot ||
    root.startsWith(publicRoot + path.sep) ||
    publicRoot.startsWith(root + path.sep)
  ) {
    throw new Error("YAKLEDGER_UPLOAD_DIR must be separate from the public directory");
  }
  return root;
}

export function resolvePrivateUploadPath(segments: string[]): string {
  if (segments.length === 0 || segments.some((segment) =>
    !segment || segment === "." || segment === ".." || !/^[A-Za-z0-9._-]{1,255}$/.test(segment)
  )) throw new Error("Invalid upload path");
  const root = getPrivateUploadsRoot();
  const resolved = path.resolve(root, ...segments);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Invalid upload path");
  return resolved;
}

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(".." + path.sep) &&
    !path.isAbsolute(relative)
  );
}

async function ensurePrivateRoot(create: boolean): Promise<string> {
  const configuredRoot = getPrivateUploadsRoot();
  if (create) await mkdir(configuredRoot, { recursive: true });
  const [root, publicRoot] = await Promise.all([
    realpath(configuredRoot),
    realpath(path.join(process.cwd(), "public")),
  ]);
  if (isWithinRoot(publicRoot, root) || isWithinRoot(root, publicRoot)) {
    throw new Error("Private upload storage must not overlap public assets");
  }
  return root;
}

export async function writePrivateUpload(segments: string[], buffer: Buffer | Uint8Array): Promise<void> {
  const filePath = resolvePrivateUploadPath(segments);
  await mkdir(path.dirname(filePath), { recursive: true });
  const root = await ensurePrivateRoot(true);
  const parent = await realpath(path.dirname(filePath));
  if (!isWithinRoot(root, parent)) throw new Error("Invalid upload path");
  await writeFile(filePath, buffer, { flag: "wx" });
}

export async function readPrivateUpload(segments: string[]): Promise<Buffer> {
  const filePath = resolvePrivateUploadPath(segments);
  const root = await ensurePrivateRoot(false);
  const [actualPath, fileInfo] = await Promise.all([realpath(filePath), lstat(filePath)]);
  if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || !isWithinRoot(root, actualPath)) {
    throw new Error("Invalid upload file");
  }
  return readFile(actualPath);
}

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const ALLOWED_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
];

function isImage(type: string) {
  return type.startsWith("image/");
}

function isCompressibleImage(type: string) {
  return type === "image/jpeg" || type === "image/png" || type === "image/webp";
}

async function processUpload(
  file: File
): Promise<{ buffer: Buffer | Uint8Array; ext: string }> {
  if (!file.size) {
    throw new Error("No file provided");
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new Error("File size must be less than 10 MB");
  }
  if (!ALLOWED_TYPES.includes(file.type)) {
    throw new Error("File type not allowed. Accepted: JPEG, PNG, WebP, GIF, PDF");
  }

  const bytes = await file.arrayBuffer();
  const buffer = Buffer.from(bytes);

  let outputBuffer: Buffer | Uint8Array = buffer;
  let ext = path.extname(file.name) || ".bin";

  if (isCompressibleImage(file.type)) {
    const resized = sharp(buffer).resize({
      width: 1920,
      height: 1920,
      fit: "inside",
      withoutEnlargement: true,
    });

    if (file.type === "image/png") {
      outputBuffer = await resized.png({ compressionLevel: 9 }).toBuffer();
      ext = ".png";
    } else {
      outputBuffer = await resized
        .jpeg({ quality: 80, mozjpeg: true })
        .toBuffer();
      ext = ".jpg";
    }
  } else if (file.type === "application/pdf") {
    ext = ".pdf";
  } else {
    // GIF or other allowed non-compressible image: keep original.
    ext = path.extname(file.name) || ".bin";
  }

  return { buffer: outputBuffer, ext };
}

/**
 * Save an employee-related file upload to disk, compressing images where
 * possible. Returns the public URL path.
 */
export async function saveEmployeeUpload(
  employeeId: string,
  file: File,
  prefix: string
): Promise<string> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(employeeId)) {
    throw new Error("Invalid employee ID");
  }
  const { buffer, ext } = await processUpload(file);

  const safePrefix = prefix.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
  const uniqueName = `${safePrefix}-${Date.now()}${ext}`;
  await writePrivateUpload(["employees", employeeId, uniqueName], buffer);
  return `/uploads/employees/${employeeId}/${uniqueName}`;
}

/**
 * Save an asset document upload (image or PDF) to disk, compressing images
 * where possible. Returns the public URL path.
 */
export async function saveAssetUpload(
  userId: string,
  file: File,
  prefix = "asset"
): Promise<string> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) {
    throw new Error("Invalid uploader ID");
  }
  const { buffer, ext } = await processUpload(file);

  const safePrefix = prefix.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
  const uniqueName = `${safePrefix}-${Date.now()}${ext}`;
  await writePrivateUpload(["assets", userId, uniqueName], buffer);
  return `/uploads/assets/${userId}/${uniqueName}`;
}
