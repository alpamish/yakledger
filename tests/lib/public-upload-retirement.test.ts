import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { retireLegacyPublicUploads } from "@/lib/public-upload-retirement";

describe("retireLegacyPublicUploads", () => {
  let root: string;
  let publicRoot: string;
  let sourceRoot: string;
  let destinationRoot: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "yakledger-upload-retirement-"));
    publicRoot = path.join(root, "public");
    sourceRoot = path.join(publicRoot, "uploads");
    destinationRoot = path.join(root, "private-uploads");
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(destinationRoot, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("dry-runs only after verifying identical private copies", async () => {
    const relative = path.join("employees", "employee-1", "document.pdf");
    const source = path.join(sourceRoot, relative);
    const destination = path.join(destinationRoot, relative);
    await mkdir(path.dirname(source), { recursive: true });
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(source, "private employee document");
    await writeFile(destination, "private employee document");

    const result = await retireLegacyPublicUploads({
      sourceRoot,
      destinationRoot,
      publicRoot,
      apply: false,
    });

    expect(result).toEqual({ fileCount: 1, deletedCount: 0 });
    await expect(readFile(source, "utf8")).resolves.toBe("private employee document");
  });

  it("deletes sources only after every private copy has been verified", async () => {
    const relative = path.join("machinery", "record-1", "identity-front.jpg");
    const source = path.join(sourceRoot, relative);
    const destination = path.join(destinationRoot, relative);
    await mkdir(path.dirname(source), { recursive: true });
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(source, "private machinery identity image");
    await writeFile(destination, "private machinery identity image");

    const result = await retireLegacyPublicUploads({
      sourceRoot,
      destinationRoot,
      publicRoot,
      apply: true,
    });

    expect(result).toEqual({ fileCount: 1, deletedCount: 1 });
    await expect(readFile(source)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(destination, "utf8")).resolves.toBe("private machinery identity image");
  });

  it("leaves all source files untouched when a private copy differs", async () => {
    const source = path.join(sourceRoot, "attachment.pdf");
    const destination = path.join(destinationRoot, "attachment.pdf");
    await writeFile(source, "original");
    await writeFile(destination, "different");

    await expect(retireLegacyPublicUploads({
      sourceRoot,
      destinationRoot,
      publicRoot,
      apply: true,
    })).rejects.toThrow("does not match its legacy source");

    await expect(readFile(source, "utf8")).resolves.toBe("original");
  });

  it("leaves sources untouched when a private copy is missing", async () => {
    const source = path.join(sourceRoot, "attachment.pdf");
    await writeFile(source, "original");

    await expect(retireLegacyPublicUploads({
      sourceRoot,
      destinationRoot,
      publicRoot,
      apply: true,
    })).rejects.toThrow("no verified private copy");

    await expect(readFile(source, "utf8")).resolves.toBe("original");
  });

  it("requires a sanitized public PNG before retiring a legacy logo", async () => {
    const source = path.join(sourceRoot, "logo-legacy.jpg");
    const destination = path.join(destinationRoot, "logo-legacy.jpg");
    await writeFile(source, "original legacy logo bytes");
    await writeFile(destination, "original legacy logo bytes");

    await expect(retireLegacyPublicUploads({
      sourceRoot,
      destinationRoot,
      publicRoot,
      apply: true,
    })).rejects.toThrow("no verified sanitized public PNG");
    await expect(readFile(source, "utf8")).resolves.toBe("original legacy logo bytes");

    const safeLogo = path.join(publicRoot, "company-logos", "logo-legacy.png");
    await mkdir(path.dirname(safeLogo), { recursive: true });
    await sharp({
      create: {
        width: 1,
        height: 1,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 1 },
      },
    }).png().toFile(safeLogo);

    const result = await retireLegacyPublicUploads({
      sourceRoot,
      destinationRoot,
      publicRoot,
      apply: true,
    });
    expect(result).toEqual({ fileCount: 1, deletedCount: 1 });
    await expect(readFile(source)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects symlinks without deleting source data", async () => {
    const target = path.join(root, "outside.txt");
    await writeFile(target, "outside");
    await symlink(target, path.join(sourceRoot, "linked-file"));

    await expect(retireLegacyPublicUploads({
      sourceRoot,
      destinationRoot,
      publicRoot,
      apply: true,
    })).rejects.toThrow("contains a symlink");

    await expect(readFile(target, "utf8")).resolves.toBe("outside");
  });
});
