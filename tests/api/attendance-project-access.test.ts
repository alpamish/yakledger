import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { GET as listProjectAccess, POST as grantProjectAccess } from "@/app/api/attendance/project-access/route";
import { DELETE as revokeProjectAccess } from "@/app/api/attendance/project-access/[id]/route";
import { buildRequest, seedUsers, type SeedResult } from "../helpers";

let s: SeedResult;

describe("Attendance project access administration", () => {
  beforeEach(async () => {
    s = await seedUsers();
  });

  afterEach(async () => {
    await db.userProjectAccess.deleteMany({
      where: { OR: [{ userId: s.user.id }, { grantedById: s.admin.id }] },
    });
    await db.auditLog.deleteMany({
      where: { entity: "USER_PROJECT_ACCESS", userId: s.admin.id },
    });
  });

  it("creates, lists, and revokes project READ/MANAGE access grants", async () => {
    const project = "Attendance Project Access API";
    const created = await grantProjectAccess(
      buildRequest("/api/attendance/project-access", {
        token: s.adminToken,
        method: "POST",
        body: { userId: s.user.id, project, accessLevel: "READ" },
      })
    );
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.data.accessLevel).toBe("READ");
    const grantId = createdBody.data.id as string;

    const listed = await listProjectAccess(
      buildRequest("/api/attendance/project-access", { token: s.adminToken })
    );
    expect(listed.status).toBe(200);
    expect((await listed.json()).data.some((grant: { id: string }) => grant.id === grantId)).toBe(true);

    const upgraded = await grantProjectAccess(
      buildRequest("/api/attendance/project-access", {
        token: s.adminToken,
        method: "POST",
        body: { userId: s.user.id, project, accessLevel: "MANAGE" },
      })
    );
    expect(upgraded.status).toBe(201);
    expect((await upgraded.json()).data.accessLevel).toBe("MANAGE");

    const revoked = await revokeProjectAccess(
      buildRequest(`/api/attendance/project-access/${grantId}`, {
        token: s.adminToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: grantId }) }
    );
    expect(revoked.status).toBe(200);
    expect(await db.userProjectAccess.findUnique({
      where: { userId_project: { userId: s.user.id, project } },
    })).toBeNull();
  });

  it("rejects inactive users as attendance project-access recipients", async () => {
    await db.user.update({
      where: { id: s.user.id },
      data: { status: "DISABLED" },
    });
    try {
      const response = await grantProjectAccess(
        buildRequest("/api/attendance/project-access", {
          token: s.adminToken,
          method: "POST",
          body: {
            userId: s.user.id,
            project: "Inactive Attendance Project Recipient",
            accessLevel: "READ",
          },
        })
      );
      expect(response.status).toBe(404);
      expect(await db.userProjectAccess.findUnique({
        where: {
          userId_project: {
            userId: s.user.id,
            project: "Inactive Attendance Project Recipient",
          },
        },
      })).toBeNull();
    } finally {
      await db.user.update({
        where: { id: s.user.id },
        data: { status: "ACTIVE" },
      });
    }
  });

  it("rejects invalid access levels and cross-user lookups", async () => {
    const invalid = await grantProjectAccess(
      buildRequest("/api/attendance/project-access", {
        token: s.adminToken,
        method: "POST",
        body: { userId: s.user.id, project: "Invalid Level Project", accessLevel: "OWNER" },
      })
    );
    expect(invalid.status).toBe(400);

    const missing = await grantProjectAccess(
      buildRequest("/api/attendance/project-access", {
        token: s.adminToken,
        method: "POST",
        body: { userId: "missing-user-id", project: "Missing User Project", accessLevel: "READ" },
      })
    );
    expect(missing.status).toBe(404);
  });
});
