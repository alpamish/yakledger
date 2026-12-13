import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { POST as CREATE_ASSET } from "@/app/api/assets/route";
import { DELETE as DELETE_ASSET, PUT as UPDATE_ASSET } from "@/app/api/assets/[id]/route";
import { buildRequest, seedUsers, TEST_ADMIN, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let foreignEmployeeId = "";
let ownAssetId = "";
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
  await grant("assets:create");
  await grant("assets:edit");
  await grant("assets:delete");
  const employee = await db.employee.create({
    data: {
      fullName: "Foreign Asset Assignee",
      fatherName: "Test",
      phoneNumber: "0703333000",
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: TEST_ADMIN.id,
    },
  });
  foreignEmployeeId = employee.id;
  const asset = await db.asset.create({
    data: {
      name: "Owned Asset Assignment Test",
      category: "OTHER",
      purchaseDate: new Date(),
      purchasePrice: 100,
      currentValue: 100,
      createdBy: TEST_USER.id,
    },
  });
  ownAssetId = asset.id;
});

afterAll(async () => {
  await db.auditLog.deleteMany({ where: { entity: "Asset", entityId: ownAssetId } });
  await db.asset.deleteMany({ where: { id: ownAssetId } });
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

describe("asset assigned employee access", () => {
  it("rejects asset creation assigned to an employee outside the caller's scope", async () => {
    const response = await CREATE_ASSET(buildRequest("/api/assets", {
      token: tokens.userToken,
      method: "POST",
      body: {
        name: "Must Not Create Foreign Assignment",
        category: "OTHER",
        purchaseDate: new Date().toISOString(),
        purchasePrice: 100,
        currentValue: 100,
        assignedToId: foreignEmployeeId,
      },
    }));
    expect(response.status).toBe(404);
    expect(await db.asset.count({ where: { name: "Must Not Create Foreign Assignment" } })).toBe(0);
  });

  it("rejects changing an owned asset to an employee outside the caller's scope", async () => {
    const response = await UPDATE_ASSET(
      buildRequest(`/api/assets/${ownAssetId}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { assignedToId: foreignEmployeeId },
      }),
      { params: Promise.resolve({ id: ownAssetId }) }
    );
    expect(response.status).toBe(404);
    const unchanged = await db.asset.findUniqueOrThrow({ where: { id: ownAssetId } });
    expect(unchanged.assignedToId).toBeNull();
  });
});


describe("asset deletion authorization and audit", () => {
  it("deletes an accessible asset and records its audit event", async () => {
    const response = await DELETE_ASSET(
      buildRequest(`/api/assets/${ownAssetId}`, { token: tokens.userToken, method: "DELETE" }),
      { params: Promise.resolve({ id: ownAssetId }) }
    );
    expect(response.status).toBe(200);
    expect(await db.asset.findUnique({ where: { id: ownAssetId } })).toBeNull();
    expect(await db.auditLog.count({ where: { entity: "Asset", entityId: ownAssetId, action: "DELETE" } })).toBe(1);
  });
});
