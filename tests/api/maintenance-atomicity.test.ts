import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { DELETE, PUT } from "@/app/api/maintenance/[id]/route";
import { buildRequest, seedUsers, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let assetId = "";
let updateId = "";
let deleteId = "";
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

async function createMaintenance() {
  return db.maintenanceRecord.create({
    data: {
      assetId,
      serviceDate: new Date("2026-12-01T00:00:00.000Z"),
      serviceType: "ROUTINE",
      cost: 100,
      description: "Initial maintenance",
      createdBy: TEST_USER.id,
    },
  });
}

beforeAll(async () => {
  tokens = await seedUsers();
  await grant("assets:view");
  await grant("assets:edit");
  await grant("assets:delete");
  const asset = await db.asset.create({
    data: {
      name: "Maintenance Atomicity Test Asset",
      category: "OTHER",
      purchaseDate: new Date(),
      purchasePrice: 100,
      currentValue: 100,
      createdBy: TEST_USER.id,
    },
  });
  assetId = asset.id;
  updateId = (await createMaintenance()).id;
  deleteId = (await createMaintenance()).id;
});

afterAll(async () => {
  await db.auditLog.deleteMany({
    where: { entity: "MaintenanceRecord", entityId: { in: [updateId, deleteId] } },
  });
  await db.maintenanceRecord.deleteMany({ where: { id: { in: [updateId, deleteId] } } });
  if (assetId) await db.asset.deleteMany({ where: { id: assetId } });
  for (const [permissionId, granted] of previousPermissions) {
    if (granted === null) {
      await db.userPermission.deleteMany({
        where: { userId: TEST_USER.id, permissionId },
      });
    } else {
      await db.userPermission.update({
        where: { userId_permissionId: { userId: TEST_USER.id, permissionId } },
        data: { granted },
      });
    }
  }
});

describe("maintenance mutation scope and audit atomicity", () => {
  it("updates an accessible maintenance record and writes its audit event", async () => {
    const response = await PUT(
      buildRequest(`/api/maintenance/${updateId}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { cost: 125, notes: "Updated in test" },
      }),
      { params: Promise.resolve({ id: updateId }) }
    );
    expect(response.status).toBe(200);
    const updated = await db.maintenanceRecord.findUniqueOrThrow({ where: { id: updateId } });
    expect(updated.cost).toBe(125);
    expect(updated.notes).toBe("Updated in test");
    expect(await db.auditLog.count({
      where: { entity: "MaintenanceRecord", entityId: updateId, action: "UPDATE" },
    })).toBe(1);
  });

  it("deletes an accessible maintenance record and writes its audit event", async () => {
    const response = await DELETE(
      buildRequest(`/api/maintenance/${deleteId}`, {
        token: tokens.userToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: deleteId }) }
    );
    expect(response.status).toBe(200);
    expect(await db.maintenanceRecord.findUnique({ where: { id: deleteId } })).toBeNull();
    expect(await db.auditLog.count({
      where: { entity: "MaintenanceRecord", entityId: deleteId, action: "DELETE" },
    })).toBe(1);
  });
});
