import { afterAll, describe, expect, it } from "vitest";
import { mkdir, readFile, rm, symlink, writeFile } from "fs/promises";
import path from "path";
import {
  getPrivateUploadsRoot,
  resolvePrivateUploadPath,
  writePrivateUpload,
} from "@/lib/uploads";

const relativeTestPath = ["__tests__", "private-upload-storage.test.txt"];
const testFile = resolvePrivateUploadPath(relativeTestPath);

afterAll(async () => {
  await rm(path.dirname(testFile), { recursive: true, force: true }).catch(() => {});
});

describe("private upload storage", () => {
  it("defaults outside the Next.js public directory", () => {
    const root = getPrivateUploadsRoot();
    const relative = path.relative(path.join(process.cwd(), "public"), root);
    expect(relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))).toBe(false);
  });

  it("rejects traversal and invalid path segments", () => {
    expect(() => resolvePrivateUploadPath(["..", "secret.pdf"])).toThrow("Invalid upload path");
    expect(() => resolvePrivateUploadPath(["employee", "../secret.pdf"])).toThrow("Invalid upload path");
    expect(() => resolvePrivateUploadPath(["employee", "bad/name.pdf"])).toThrow("Invalid upload path");
  });

  it("writes and resolves files under the private root", async () => {
    const payload = Buffer.from("private-test");
    await writePrivateUpload(relativeTestPath, payload);
    expect(await readFile(testFile)).toEqual(payload);
    expect(testFile.startsWith(getPrivateUploadsRoot() + path.sep)).toBe(true);
  });

  it("rejects a symlinked parent directory that escapes private storage", async () => {
    const root = getPrivateUploadsRoot();
    const outside = path.join(process.cwd(), "var", "uploads-test-outside");
    const link = path.join(root, "__tests__", "symlink-parent");
    await mkdir(outside, { recursive: true });
    await mkdir(path.dirname(link), { recursive: true });
    await symlink(outside, link);
    try {
      await expect(writePrivateUpload(["__tests__", "symlink-parent", "escape.txt"], Buffer.from("no")))
        .rejects.toThrow("Invalid upload path");
    } finally {
      await rm(link, { force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("rejects a symlinked file when reading private uploads", async () => {
    const root = getPrivateUploadsRoot();
    const outside = path.join(process.cwd(), "var", "uploads-test-outside.txt");
    const link = resolvePrivateUploadPath(["__tests__", "symlink-file.txt"]);
    await mkdir(path.dirname(link), { recursive: true });
    await writeFile(outside, "secret");
    await symlink(outside, link);
    try {
      await expect(import("@/lib/uploads").then(({ readPrivateUpload }) =>
        readPrivateUpload(["__tests__", "symlink-file.txt"])
      )).rejects.toThrow("Invalid upload file");
    } finally {
      await rm(link, { force: true });
      await rm(outside, { force: true });
    }
  });
});
