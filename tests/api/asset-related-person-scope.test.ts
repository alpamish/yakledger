import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { GET as GET_ASSET } from "@/app/api/assets/[id]/route";
import { GET as GET_ASSET_LOG, PUT as UPDATE_ASSET_LOG } from "@/app/api/asset-logs/[id]/route";
import { buildRequest, seedUsers, TEST_ADMIN, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let foreignEmployeeId = "";
let assetId = "";
let assetLogId = "";
const permissionIds: string[] = [];

async function grant(name: string) {
  const permission = await db.permission.findUnique({ where: { name } });
  expect(permission).toBeTruthy();
  permissionIds.push(permission!.id);
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission!.id } },
    create: { userId: TEST_USER.id, permissionId: permission!.id, granted: true },
    update: { granted: true },
  });
}

beforeAll(async () => {
  tokens = await seedUsers();
  await grant("assets:view");
  await grant("assets:edit");

  const employee = await db.employee.create({
    data: {
      fullName: "Private Related Employee",
      fatherName: "Test",
      phoneNumber: "0704444000",
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: TEST_ADMIN.id,
    },
  });
  foreignEmployeeId = employee.id;

  const asset = await db.asset.create({
    data: {
      name: "Related Person Scope Asset",
      category: "OTHER",
      purchaseDate: new Date(),
      purchasePrice: 100,
      currentValue: 100,
      assignedToId: foreignEmployeeId,
      createdBy: TEST_USER.id,
    },
  });
  assetId = asset.id;

  const log = await db.assetLog.create({
    data: {
      assetId,
      date: new Date(),
      operatorId: foreignEmployeeId,
      createdBy: TEST_USER.id,
    },
  });
  assetLogId = log.id;
});

afterAll(async () => {
  await db.assetLog.deleteMany({ where: { id: assetLogId } });
  await db.asset.deleteMany({ where: { id: assetId } });
  await db.employee.deleteMany({ where: { id: foreignEmployeeId } });
  await db.userPermission.deleteMany({
    where: { userId: TEST_USER.id, permissionId: { in: permissionIds } },
  });
});

describe("related employee privacy on asset endpoints", () => {
  it("redacts inaccessible assignees and operators from asset detail", async () => {
    const response = await GET_ASSET(
      buildRequest(`/api/assets/${assetId}`, { token: tokens.userToken }),
      { params: Promise.resolve({ id: assetId }) }
    );
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.data.assignedTo).toBeNull();
    expect(payload.data.assetLogs[0].operator).toBeNull();
  });

  it("redacts inaccessible operators from asset-log detail", async () => {
    const response = await GET_ASSET_LOG(
      buildRequest(`/api/asset-logs/${assetLogId}`, { token: tokens.userToken }),
      { params: Promise.resolve({ id: assetLogId }) }
    );
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.data.operator).toBeNull();
  });

  it("rejects assigning an inaccessible employee while updating an asset log", async () => {
    const response = await UPDATE_ASSET_LOG(
      buildRequest(`/api/asset-logs/${assetLogId}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { operatorId: foreignEmployeeId },
      }),
      { params: Promise.resolve({ id: assetLogId }) }
    );
    expect(response.status).toBe(404);
    const unchanged = await db.assetLog.findUniqueOrThrow({ where: { id: assetLogId } });
    expect(unchanged.operatorId).toBe(foreignEmployeeId);
  });
});
