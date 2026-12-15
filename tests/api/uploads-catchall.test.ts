import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, writeFile, rm } from "fs/promises";
import path from "path";
import type { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { seedUsers } from "../helpers";

import { GET } from "@/app/uploads/[...path]/route";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let employeeId = "";
const uploadsRoot = () => path.join(process.cwd(), "var", "uploads", "employees", employeeId);

beforeAll(async () => {
  tokens = await seedUsers();
  const employee = await db.employee.create({
    data: { fullName: "Catchall Upload Employee", fatherName: "Test", phoneNumber: "0700000001", jobTitle: "Operator", department: "OPERATIONS", hireDate: new Date(), createdBy: tokens.admin.id },
  });
  employeeId = employee.id;
});

afterAll(async () => {
  await rm(uploadsRoot(), { recursive: true, force: true }).catch(() => {});
});

function getRequest(pathname: string, token?: string): NextRequest {
  return new Request(`http://localhost:3000${pathname}`, {
    method: "GET",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  }) as unknown as NextRequest;
}

async function callGet(pathname: string, token?: string) {
  const segments = pathname.replace(/^\/uploads\/?/, "").split("/").filter(Boolean);
  return GET(getRequest(pathname, token), { params: Promise.resolve({ path: segments }) });
}

describe("GET /uploads/[...path] catch-all serving", () => {
  it("serves an existing uploaded file with the right content type", async () => {
    const dir = path.join(uploadsRoot(), "id", "front");
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "id-front-123.jpg");
    const buf = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    await writeFile(file, buf);

    const res = await callGet("/uploads/employees/" + employeeId + "/id/front/id-front-123.jpg", tokens.adminToken);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(buf);
  });

  it("never falls back to a matching file under public/uploads", async () => {
    const relative = ["employees", employeeId, "id", "front", "legacy-public-only.jpg"];
    const publicFile = path.join(process.cwd(), "public", "uploads", ...relative);
    await mkdir(path.dirname(publicFile), { recursive: true });
    await writeFile(publicFile, Buffer.from("must-not-be-served"));
    try {
      const res = await callGet("/uploads/" + relative.join("/"), tokens.adminToken);
      expect(res.status).toBe(404);
    } finally {
      await rm(publicFile, { force: true });
    }
  });

  it("requires authentication before serving uploaded documents", async () => {
    const res = await callGet("/uploads/employees/" + employeeId + "/id/front/id-front-123.jpg");
    expect(res.status).toBe(401);
  });
  it("does not serve another user employee documents", async () => {
    const res = await callGet("/uploads/employees/" + employeeId + "/id/front/id-front-123.jpg", tokens.userToken);
    expect(res.status).toBe(404);
  });
  it("returns 404 for a missing file", async () => {
    const res = await callGet("/uploads/employees/" + employeeId + "/id/front/does-not-exist.jpg", tokens.adminToken);
    expect(res.status).toBe(404);
  });

  it("returns 404 for path traversal attempts", async () => {
    const res = await callGet("/uploads/../../package.json", tokens.adminToken);
    expect(res.status).toBe(404);
  });

  it("returns 404 for an empty path", async () => {
    // Authenticated so the request reaches the empty-path branch; an
    // unauthenticated request is rejected with 401 first (by design).
    const res = await callGet(`/uploads`, tokens.adminToken);
    expect(res.status).toBe(404);
  });
});