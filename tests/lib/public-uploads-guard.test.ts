import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertNoPublicUploads } from "@/lib/public-uploads-guard";

describe("assertNoPublicUploads", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "yakledger-public-uploads-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("allows a missing legacy uploads directory", async () => {
    await expect(assertNoPublicUploads(root)).resolves.toBeUndefined();
  });

  it("allows an empty legacy uploads directory", async () => {
    await mkdir(path.join(root, "uploads"));
    await expect(assertNoPublicUploads(root)).resolves.toBeUndefined();
  });

  it("rejects nested files without disclosing their names", async () => {
    const privateArea = path.join(root, "uploads", "machinery", "record");
    await mkdir(privateArea, { recursive: true });
    await writeFile(path.join(privateArea, "identity-front.jpg"), "private fixture");

    let caught: unknown;
    try {
      await assertNoPublicUploads(root);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("1 legacy file(s) under public/uploads");
    expect((caught as Error).message).not.toContain("identity-front.jpg");
  });

  it("rejects symlinks under the legacy public directory", async () => {
    const uploadsRoot = path.join(root, "uploads");
    await mkdir(uploadsRoot);
    const target = path.join(root, "outside.txt");
    await writeFile(target, "outside");
    await symlink(target, path.join(uploadsRoot, "linked-file"));

    await expect(assertNoPublicUploads(root)).rejects.toThrow(
      "a legacy symlink remains"
    );
  });

  it("rejects a symlink used as the uploads directory itself", async () => {
    const target = path.join(root, "outside-directory");
    await mkdir(target);
    await symlink(target, path.join(root, "uploads"));

    await expect(assertNoPublicUploads(root)).rejects.toThrow(
      "the legacy path must be a real directory"
    );
  });
});
