import { afterAll, describe, expect, it } from "vitest";
import { readFile, rm } from "fs/promises";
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
});
