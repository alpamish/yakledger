import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { GET as GET_ASSET } from "@/app/api/assets/[id]/route";
import { DELETE as DELETE_ASSET_LOG, GET as GET_ASSET_LOG, PUT as UPDATE_ASSET_LOG } from "@/app/api/asset-logs/[id]/route";
import { buildRequest, seedUsers, TEST_ADMIN, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let foreignEmployeeId = "";
let assetId = "";
let assetLogId = "";
let foreignAssetId = "";
let logWithForeignAssetId = "";
let foreignCreatedLogId = "";
const previousPermissions = new Map<string, boolean | null>();

async function grant(name: string) {
  const permission = await db.permission.findUnique({ where: { name } });
  expect(permission).toBeTruthy();
  const previous = await db.userPermission.findUnique({
    where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission!.id } },
  });
  previousPermissions.set(permission!.id, previous ? previous.granted : null);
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
  await grant("assets:delete");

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

  const foreignAsset = await db.asset.create({
    data: {
      name: "Inaccessible Linked Asset",
      category: "OTHER",
      purchaseDate: new Date(),
      purchasePrice: 100,
      currentValue: 100,
      createdBy: TEST_ADMIN.id,
    },
  });
  foreignAssetId = foreignAsset.id;

  const linkedLog = await db.assetLog.create({
    data: {
      assetId: foreignAssetId,
      date: new Date(),
      createdBy: TEST_USER.id,
    },
  });
  logWithForeignAssetId = linkedLog.id;

  const hiddenLog = await db.assetLog.create({
    data: {
      assetId,
      date: new Date(Date.now() + 1000),
      createdBy: TEST_ADMIN.id,
    },
  });
  foreignCreatedLogId = hiddenLog.id;
});

afterAll(async () => {
  await db.auditLog.deleteMany({ where: { entity: "AssetLog", entityId: assetLogId } });
  await db.assetLog.deleteMany({ where: { id: { in: [assetLogId, logWithForeignAssetId, foreignCreatedLogId] } } });
  await db.asset.deleteMany({ where: { id: { in: [assetId, foreignAssetId] } } });
  await db.employee.deleteMany({ where: { id: foreignEmployeeId } });
  for (const [permissionId, granted] of previousPermissions) {
    if (granted === null) {
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId } });
    } else {
      await db.userPermission.update({
        where: { userId_permissionId: { userId: TEST_USER.id, permissionId } },
        data: { granted },
      });
    }
  }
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
    expect(payload.data.assetLogs).toHaveLength(1);
    expect(payload.data.assetLogs[0].operator).toBeNull();
  });

  it("redacts an inaccessible linked asset from asset-log detail", async () => {
    const response = await GET_ASSET_LOG(
      buildRequest(`/api/asset-logs/${logWithForeignAssetId}`, { token: tokens.userToken }),
      { params: Promise.resolve({ id: logWithForeignAssetId }) }
    );
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.data.asset).toBeNull();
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


describe("asset-log deletion audit", () => {
  it("deletes an accessible asset log and records its audit event", async () => {
    const response = await DELETE_ASSET_LOG(
      buildRequest(`/api/asset-logs/${assetLogId}`, {
        token: tokens.userToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: assetLogId }) }
    );
    expect(response.status).toBe(200);
    expect(await db.assetLog.findUnique({ where: { id: assetLogId } })).toBeNull();
    expect(await db.auditLog.count({
      where: { entity: "AssetLog", entityId: assetLogId, action: "DELETE" },
    })).toBe(1);
  });
});
