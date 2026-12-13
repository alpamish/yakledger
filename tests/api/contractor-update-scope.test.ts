import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { PUT as UPDATE_CONTRACTOR } from "@/app/api/contractors/[id]/route";
import { buildRequest, seedUsers, TEST_ADMIN, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let contractorId = "";
let permissionId = "";
let previousGrant: boolean | null = null;

beforeAll(async () => {
  tokens = await seedUsers();
  const permission = await db.permission.findUnique({ where: { name: "contractors:edit" } });
  expect(permission).toBeTruthy();
  permissionId = permission!.id;
  const existingGrant = await db.userPermission.findUnique({
    where: { userId_permissionId: { userId: TEST_USER.id, permissionId } },
  });
  previousGrant = existingGrant ? existingGrant.granted : null;
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: TEST_USER.id, permissionId } },
    create: { userId: TEST_USER.id, permissionId, granted: true },
    update: { granted: true },
  });
  const contractor = await db.contractor.create({
    data: {
      contractorName: "Foreign Contractor Profile",
      fatherName: "Test",
      phoneNumber: "0705555000",
      contractorType: "OTHER",
      status: "ACTIVE",
      createdBy: TEST_ADMIN.id,
    },
  });
  contractorId = contractor.id;
});

afterAll(async () => {
  await db.auditLog.deleteMany({ where: { entity: "Contractor", entityId: contractorId } });
  await db.contractor.deleteMany({ where: { id: contractorId } });
  if (permissionId && previousGrant === null) {
    await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId } });
  } else if (permissionId && previousGrant !== null) {
    await db.userPermission.update({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId } },
      data: { granted: previousGrant },
    });
  }
});

describe("PUT /api/contractors/[id] access scope", () => {
  it("does not update a contractor outside the caller's scope", async () => {
    const response = await UPDATE_CONTRACTOR(
      buildRequest(`/api/contractors/${contractorId}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { contractorName: "Unauthorized Change" },
      }),
      { params: Promise.resolve({ id: contractorId }) }
    );
    expect(response.status).toBe(404);
    const unchanged = await db.contractor.findUniqueOrThrow({ where: { id: contractorId } });
    expect(unchanged.contractorName).toBe("Foreign Contractor Profile");
    expect(await db.auditLog.count({ where: { entity: "Contractor", entityId: contractorId, action: "UPDATE" } })).toBe(0);
  });
});
