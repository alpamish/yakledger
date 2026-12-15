import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rm } from "fs/promises";
import path from "path";
import sharp from "sharp";
import type { NextRequest } from "next/server";
import { seedUsers } from "../helpers";
import { POST } from "@/app/api/settings/upload-logo/route";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
const createdPaths: string[] = [];

beforeAll(async () => {
  tokens = await seedUsers();
});

afterAll(async () => {
  await Promise.all(createdPaths.map((filePath) => rm(filePath, { force: true })));
});

function requestWithLogo(file: File, token: string): NextRequest {
  const form = new FormData();
  form.append("logo", file);
  return new Request("http://localhost:3000/api/settings/upload-logo", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  }) as unknown as NextRequest;
}

describe("POST /api/settings/upload-logo", () => {
  it("rejects SVG uploads to prevent same-origin active content", async () => {
    const file = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
      "logo.svg",
      { type: "image/svg+xml" }
    );
    const response = await POST(requestWithLogo(file, tokens.adminToken));
    expect(response.status).toBe(400);
  });

  it("re-encodes raster uploads as PNG regardless of the supplied filename extension", async () => {
    const source = await sharp({
      create: { width: 40, height: 30, channels: 3, background: "navy" },
    }).jpeg().toBuffer();
    const file = new File([new Uint8Array(source)], "logo.svg", { type: "image/jpeg" });
    const response = await POST(requestWithLogo(file, tokens.adminToken));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.path).toMatch(/^\/company-logos\/logo-[a-f0-9-]+\.png$/i);
    const savedPath = path.join(process.cwd(), "public", body.data.path.slice(1));
    createdPaths.push(savedPath);
    const metadata = await sharp(savedPath).metadata();
    expect(metadata.format).toBe("png");
    expect(metadata.width).toBe(40);
    expect(metadata.height).toBe(30);
  });
});
