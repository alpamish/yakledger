import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { checkUserPermission } from "@/lib/permissions";
import { seedUsers, buildRequest, TEST_ADMIN, TEST_USER, TEST_MANAGER } from "../helpers";
import {
  GET as GET_CONTRACTOR,
  PUT as UPDATE_CONTRACTOR,
  DELETE as DELETE_CONTRACTOR,
} from "@/app/api/contractors/[id]/route";
import { GET as LIST_CONTRACTORS } from "@/app/api/contractors/route";
import { GET as LIST_CONTRACTORS_REF } from "@/app/api/contractors/list/route";
import { POST as POST_FUEL_USAGE } from "@/app/api/fuel-usage/route";
import { GET as GET_FUEL_USAGE } from "@/app/api/fuel-usage/[id]/route";

let tokens: Awaited<ReturnType<typeof seedUsers>>;

const createdContractorIds: string[] = [];
const createdMachineryIds: string[] = [];
const createdAssetIds: string[] = [];
const createdFuelUsageIds: string[] = [];

async function makeContractor(createdBy: string, name: string) {
  const contractor = await db.contractor.create({
    data: {
      contractorName: name,
      fatherName: "Test",
      phoneNumber: `070${Math.floor(Math.random() * 1e7)}`,
      contractorType: "OTHER",
      status: "ACTIVE",
      createdBy,
    },
  });
  createdContractorIds.push(contractor.id);
  return contractor;
}

async function makeMachinery(contractorId: string, createdBy: string, name: string) {
  const machinery = await db.machinery.create({
    data: {
      machineryName: name,
      machineryType: "DOZER",
      assignedContractorId: contractorId,
      ownershipType: "CONTRACTOR_OWNED",
      fuelType: "DIESEL",
      createdBy,
    },
  });
  createdMachineryIds.push(machinery.id);
  return machinery;
}

async function makeFuelContainer(createdBy: string, name: string) {
  const asset = await db.asset.create({
    data: {
      name,
      category: "FUEL",
      purchaseDate: new Date("2026-01-01"),
      purchasePrice: 6000,
      currentValue: 6000,
      fuelType: "DIESEL",
      fuelCapacity: 200,
      createdBy,
    },
  });
  createdAssetIds.push(asset.id);
  return asset;
}

async function setPermissionOverride(userId: string, permissionName: string, granted: boolean) {
  const permission = await db.permission.findUniqueOrThrow({ where: { name: permissionName } });
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId, permissionId: permission.id } },
    create: { userId, permissionId: permission.id, granted },
    update: { granted },
  });
  return permission.id;
}

async function clearPermissionOverride(userId: string, permissionName: string) {
  const permission = await db.permission.findUnique({ where: { name: permissionName } });
  if (!permission) return;
  await db.userPermission.deleteMany({
    where: { userId, permissionId: permission.id },
  });
}

beforeAll(async () => {
  tokens = await seedUsers();
});

afterAll(async () => {
  await db.auditLog.deleteMany({
    where: {
      OR: [
        { entity: "Contractor", entityId: { in: createdContractorIds } },
        { entity: "FuelUsage", entityId: { in: createdFuelUsageIds } },
      ],
    },
  });
  await db.recordAccess.deleteMany({
    where: { entityId: { in: [...createdContractorIds, ...createdMachineryIds, ...createdAssetIds] } },
  });
  await db.fuelUsage.deleteMany({ where: { id: { in: createdFuelUsageIds } } });
  await db.machinery.deleteMany({ where: { id: { in: createdMachineryIds } } });
  await db.asset.deleteMany({ where: { id: { in: createdAssetIds } } });
  await db.contractor.deleteMany({ where: { id: { in: createdContractorIds } } });
  for (const userId of [TEST_USER.id, TEST_MANAGER.id]) {
    for (const permissionName of ["contractors:archive", "contractors:view"]) {
      await clearPermissionOverride(userId, permissionName);
    }
  }
});

describe("record ownership scope with dependent content permissions", () => {
  it("a dependent permission cannot read another user's unshared record", async () => {
    // USER's expenses:create/edit permissions pull in content:contractors as a
    // reference-list dependency. That dependency must not expose records the
    // user does not own or was not granted.
    expect(await checkUserPermission(TEST_USER.id, "USER", "content:contractors")).toBe(true);

    const foreign = await makeContractor(TEST_ADMIN.id, "Unshared Foreign Contractor");

    const single = await GET_CONTRACTOR(
      buildRequest(`/api/contractors/${foreign.id}`, { token: tokens.userToken }),
      { params: Promise.resolve({ id: foreign.id }) }
    );
    expect(single.status).toBe(404);

    const list = await LIST_CONTRACTORS(
      buildRequest("/api/contractors?pageSize=100", { token: tokens.userToken })
    );
    expect(list.status).toBe(200);
    const listBody = (await list.json()).data;
    expect(listBody.data.map((c: { id: string }) => c.id)).not.toContain(foreign.id);

    // Reference-list endpoint is gated by content:contractors but still scoped.
    const refList = await LIST_CONTRACTORS_REF(
      buildRequest("/api/contractors/list", { token: tokens.userToken })
    );
    expect(refList.status).toBe(200);
    const refBody = (await refList.json()).data;
    expect(refBody.map((c: { id: string }) => c.id)).not.toContain(foreign.id);
  });

  it("a dependent permission cannot update or delete another user's unshared record", async () => {
    const foreign = await makeContractor(TEST_ADMIN.id, "Immutable Foreign Contractor");

    // USER holds contractors:edit (permission check passes) but is out of scope.
    const update = await UPDATE_CONTRACTOR(
      buildRequest(`/api/contractors/${foreign.id}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { contractorName: "Tampered Contractor" },
      }),
      { params: Promise.resolve({ id: foreign.id }) }
    );
    expect(update.status).toBe(404);
    const afterUpdate = await db.contractor.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(afterUpdate.contractorName).toBe("Immutable Foreign Contractor");

    // Grant archive permission so the delete route passes the permission gate
    // and reaches the ownership scope check.
    const archivePermissionId = await setPermissionOverride(
      TEST_USER.id,
      "contractors:archive",
      true
    );
    try {
      const remove = await DELETE_CONTRACTOR(
        buildRequest(`/api/contractors/${foreign.id}`, {
          token: tokens.userToken,
          method: "DELETE",
        }),
        { params: Promise.resolve({ id: foreign.id }) }
      );
      expect(remove.status).toBe(404);
      const stillThere = await db.contractor.findUniqueOrThrow({ where: { id: foreign.id } });
      expect(stillThere.status).toBe("ACTIVE");
    } finally {
      await db.userPermission.deleteMany({
        where: { userId: TEST_USER.id, permissionId: archivePermissionId },
      });
    }
  });

  it("explicitly shared records remain accessible per access type", async () => {
    const shared = await makeContractor(TEST_ADMIN.id, "Explicitly Shared Contractor");

    // View grant: the user can read the shared record.
    await db.recordAccess.create({
      data: {
        entity: "contractor",
        entityId: shared.id,
        userId: TEST_USER.id,
        grantedBy: TEST_ADMIN.id,
        accessType: "view",
      },
    });
    try {
      const read = await GET_CONTRACTOR(
        buildRequest(`/api/contractors/${shared.id}`, { token: tokens.userToken }),
        { params: Promise.resolve({ id: shared.id }) }
      );
      expect(read.status).toBe(200);
      expect((await read.json()).data.id).toBe(shared.id);

      // Edit grant: the user can also update the shared record.
      await db.recordAccess.update({
        where: {
          entity_entityId_userId: {
            entity: "contractor",
            entityId: shared.id,
            userId: TEST_USER.id,
          },
        },
        data: { accessType: "edit" },
      });
      const update = await UPDATE_CONTRACTOR(
        buildRequest(`/api/contractors/${shared.id}`, {
          token: tokens.userToken,
          method: "PUT",
          body: { contractorName: "Shared Contractor Edited" },
        }),
        { params: Promise.resolve({ id: shared.id }) }
      );
      expect(update.status).toBe(200);
      const updated = await db.contractor.findUniqueOrThrow({ where: { id: shared.id } });
      expect(updated.contractorName).toBe("Shared Contractor Edited");
    } finally {
      await db.recordAccess.deleteMany({
        where: { entity: "contractor", entityId: shared.id, userId: TEST_USER.id },
      });
    }
  });

  it("keeps ADMIN unrestricted and MANAGER scoped to owned or shared records", async () => {
    const adminOwned = await makeContractor(TEST_ADMIN.id, "Admin Owned Contractor");
    const managerOwned = await makeContractor(TEST_MANAGER.id, "Manager Owned Contractor");

    // ADMIN sees every record.
    const adminRead = await GET_CONTRACTOR(
      buildRequest(`/api/contractors/${adminOwned.id}`, { token: tokens.adminToken }),
      { params: Promise.resolve({ id: adminOwned.id }) }
    );
    expect(adminRead.status).toBe(200);

    // MANAGER is not an admin: it sees its own record but not the admin's
    // unshared record, even though it holds contractors:edit.
    const managerOwn = await GET_CONTRACTOR(
      buildRequest(`/api/contractors/${managerOwned.id}`, { token: tokens.managerToken }),
      { params: Promise.resolve({ id: managerOwned.id }) }
    );
    expect(managerOwn.status).toBe(200);

    const managerForeign = await GET_CONTRACTOR(
      buildRequest(`/api/contractors/${adminOwned.id}`, { token: tokens.managerToken }),
      { params: Promise.resolve({ id: adminOwned.id }) }
    );
    expect(managerForeign.status).toBe(404);
  });

  it("cannot reach a foreign parent resource through a child record", async () => {
    const parentContractor = await makeContractor(TEST_ADMIN.id, "Foreign Parent Contractor");
    const parentMachinery = await makeMachinery(
      parentContractor.id,
      TEST_ADMIN.id,
      "Foreign Parent Dozer"
    );
    const parentContainer = await makeFuelContainer(TEST_ADMIN.id, "Foreign Parent Tank");

    // Creating a child record that references out-of-scope parents is rejected.
    const create = await POST_FUEL_USAGE(
      buildRequest("/api/fuel-usage", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: parentContractor.id,
          machineryId: parentMachinery.id,
          containerId: parentContainer.id,
          fuelType: "DIESEL",
          quantity: 1,
          unitPrice: 50,
          date: new Date().toISOString(),
        },
      })
    );
    expect(create.status).toBe(404);
    expect(
      await db.fuelUsage.count({ where: { machineryId: parentMachinery.id } })
    ).toBe(0);

    // Even a pre-existing child row owned by the user is hidden when its parent
    // is outside the user's scope.
    const child = await db.fuelUsage.create({
      data: {
        contractorId: parentContractor.id,
        machineryId: parentMachinery.id,
        fuelType: "DIESEL",
        quantity: 1,
        unitPrice: 50,
        totalCost: 50,
        date: new Date("2026-08-02"),
        createdBy: TEST_USER.id,
      },
    });
    createdFuelUsageIds.push(child.id);

    const read = await GET_FUEL_USAGE(
      buildRequest(`/api/fuel-usage/${child.id}`, { token: tokens.userToken }),
      { params: Promise.resolve({ id: child.id }) }
    );
    expect(read.status).toBe(404);
  });

  it("applies permission revocation on the next request without stale grants", async () => {
    const own = await makeContractor(TEST_USER.id, "Revocation Owned Contractor");

    const before = await GET_CONTRACTOR(
      buildRequest(`/api/contractors/${own.id}`, { token: tokens.userToken }),
      { params: Promise.resolve({ id: own.id }) }
    );
    expect(before.status).toBe(200);

    const permissionId = await setPermissionOverride(TEST_USER.id, "contractors:view", false);
    try {
      const revoked = await GET_CONTRACTOR(
        buildRequest(`/api/contractors/${own.id}`, { token: tokens.userToken }),
        { params: Promise.resolve({ id: own.id }) }
      );
      expect(revoked.status).toBe(403);
    } finally {
      await db.userPermission.deleteMany({
        where: { userId: TEST_USER.id, permissionId },
      });
    }

    // Removing the deny override restores access on the following request.
    const restored = await GET_CONTRACTOR(
      buildRequest(`/api/contractors/${own.id}`, { token: tokens.userToken }),
      { params: Promise.resolve({ id: own.id }) }
    );
    expect(restored.status).toBe(200);
  });
});
