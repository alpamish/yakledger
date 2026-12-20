import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { generateToken } from "@/lib/auth";
import { seedUsers, buildRequest } from "../helpers";
import { POST as POST_BULK_FUEL_USAGE } from "@/app/api/fuel-usage/bulk/route";
import { getContainerBalance } from "@/lib/fuel-stock";

let adminId = "";
let actorId = "";
let actorToken = "";
let foreignContainerId = "";
let foreignContractorId = "";
let foreignMachineryId = "";
let actorContainerId = "";
let actorContractorId = "";
let actorMachineryId = "";
let otherActorContractorId = "";
let otherActorMachineryId = "";

let seq = 0;
const uniq = () => `bulk-scope-${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;

async function makeContainer(createdBy: string) {
  return db.asset.create({
    data: {
      name: `Bulk Scope Tank ${uniq()}`,
      category: "FUEL",
      purchaseDate: new Date("2026-01-01"),
      purchasePrice: 6000,
      currentValue: 6000,
      fuelType: "DIESEL",
      fuelCapacity: 200,
      createdBy,
    },
  });
}

async function stockContainer(containerId: string, createdBy: string, quantity = 100) {
  await db.fuelTransaction.create({
    data: {
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity,
      unitPrice: 60,
      totalCost: quantity * 60,
      containerId,
      date: new Date("2026-08-01"),
      createdBy,
    },
  });
}

async function makeContractor(createdBy: string, name: string) {
  return db.contractor.create({
    data: {
      contractorNumber: `CON-${uniq()}`,
      contractorName: name,
      fatherName: "F",
      phoneNumber: `070${Math.floor(Math.random() * 1e7)}`,
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy,
    },
  });
}

async function makeMachinery(contractorId: string, createdBy: string, name: string) {
  return db.machinery.create({
    data: {
      machineryName: name,
      machineryType: "DOZER",
      assignedContractorId: contractorId,
      ownershipType: "CONTRACTOR_OWNED",
      fuelType: "DIESEL",
      createdBy,
    },
  });
}

function record(contractorId: string, machineryId: string, quantity = 5) {
  return {
    contractorId,
    machineryId,
    fuelType: "DIESEL" as const,
    quantity,
    unitPrice: 60,
    date: "2026-08-02",
  };
}

const postBulk = (body: unknown) =>
  POST_BULK_FUEL_USAGE(
    buildRequest("/api/fuel-usage/bulk", {
      token: actorToken,
      method: "POST",
      body,
    })
  );

beforeAll(async () => {
  const seeded = await seedUsers();
  adminId = seeded.admin.id;

  const actor = await db.user.create({
    data: {
      id: "u_data_entry_bulk",
      email: "data-entry-bulk@test.local",
      name: "Bulk Data Entry",
      password: "x",
      role: "DATA_ENTRY",
    },
  });
  actorId = actor.id;
  actorToken = generateToken({
    userId: actor.id,
    email: actor.email,
    role: actor.role,
  });

  // DATA_ENTRY's reference-view permissions pull in content:contractors and
  // content:machinery through the dependency graph, which would make every
  // contractor visible. Revoke them for this user so the record-ownership
  // scope is actually exercised.
  for (const name of ["content:contractors", "content:machinery"]) {
    const permission = await db.permission.findUniqueOrThrow({ where: { name } });
    await db.userPermission.create({
      data: { userId: actorId, permissionId: permission.id, granted: false },
    });
  }

  const foreignContainer = await makeContainer(adminId);
  foreignContainerId = foreignContainer.id;
  await stockContainer(foreignContainerId, adminId);

  const foreignContractor = await makeContractor(adminId, "Foreign Bulk Contractor");
  foreignContractorId = foreignContractor.id;
  const foreignMachinery = await makeMachinery(
    foreignContractorId,
    adminId,
    "Foreign Bulk Dozer"
  );
  foreignMachineryId = foreignMachinery.id;

  const actorContainer = await makeContainer(actorId);
  actorContainerId = actorContainer.id;
  await stockContainer(actorContainerId, actorId);

  const actorContractor = await makeContractor(actorId, "Actor Bulk Contractor");
  actorContractorId = actorContractor.id;
  const actorMachinery = await makeMachinery(
    actorContractorId,
    actorId,
    "Actor Bulk Dozer"
  );
  actorMachineryId = actorMachinery.id;

  const otherContractor = await makeContractor(actorId, "Other Actor Contractor");
  otherActorContractorId = otherContractor.id;
  const otherMachinery = await makeMachinery(
    otherActorContractorId,
    actorId,
    "Other Actor Dozer"
  );
  otherActorMachineryId = otherMachinery.id;
});

describe("POST /api/fuel-usage/bulk — record scope and ownership", () => {
  it("rejects a container outside the caller's scope", async () => {
    const beforeAudit = await db.auditLog.count({ where: { entity: "FuelUsage" } });

    const res = await postBulk({
      containerId: foreignContainerId,
      records: [record(foreignContractorId, foreignMachineryId)],
    });
    expect(res.status).toBe(404);

    expect(
      await db.fuelUsage.count({ where: { machineryId: foreignMachineryId } })
    ).toBe(0);
    expect(
      await db.fuelTransaction.count({
        where: { containerId: foreignContainerId, type: "ISSUE" },
      })
    ).toBe(0);
    expect(await getContainerBalance(db, foreignContainerId, "DIESEL")).toBe(100);
    expect(await db.auditLog.count({ where: { entity: "FuelUsage" } })).toBe(beforeAudit);
  });

  it("rejects a contractor outside the caller's scope even with an in-scope container", async () => {
    const beforeAudit = await db.auditLog.count({ where: { entity: "FuelUsage" } });

    const res = await postBulk({
      containerId: actorContainerId,
      records: [record(foreignContractorId, foreignMachineryId)],
    });
    expect(res.status).toBe(404);

    expect(
      await db.fuelUsage.count({ where: { machineryId: foreignMachineryId } })
    ).toBe(0);
    expect(await getContainerBalance(db, actorContainerId, "DIESEL")).toBe(100);
    expect(await db.auditLog.count({ where: { entity: "FuelUsage" } })).toBe(beforeAudit);
  });

  it("rejects machinery assigned to a different contractor and rolls back the whole batch", async () => {
    const beforeAudit = await db.auditLog.count({ where: { entity: "FuelUsage" } });

    const res = await postBulk({
      containerId: actorContainerId,
      records: [
        record(actorContractorId, actorMachineryId, 5),
        record(actorContractorId, otherActorMachineryId, 5),
      ],
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/does not belong to the selected contractor/i);

    // The first (otherwise valid) record must roll back with the failed batch.
    expect(
      await db.fuelUsage.count({ where: { machineryId: actorMachineryId } })
    ).toBe(0);
    expect(
      await db.fuelTransaction.count({
        where: { containerId: actorContainerId, type: "ISSUE" },
      })
    ).toBe(0);
    expect(await getContainerBalance(db, actorContainerId, "DIESEL")).toBe(100);
    expect(await db.auditLog.count({ where: { entity: "FuelUsage" } })).toBe(beforeAudit);
  });

  it("creates the batch when every referenced record is in scope", async () => {
    const res = await postBulk({
      containerId: actorContainerId,
      records: [record(actorContractorId, actorMachineryId, 5)],
    });
    expect(res.status).toBe(201);

    const body = await res.json();
    expect(body.data.created).toBe(1);
    const created = body.data.records[0];
    expect(created.contractorId).toBe(actorContractorId);
    expect(created.machineryId).toBe(actorMachineryId);
    expect(created.createdBy).toBe(actorId);
    expect(created.approvalStatus).toBe("PENDING");

    expect(await getContainerBalance(db, actorContainerId, "DIESEL")).toBe(95);
    expect(
      await db.auditLog.count({
        where: {
          entity: "FuelUsage",
          action: "CREATE",
          entityId: `bulk-${created.id}`,
        },
      })
    ).toBe(1);
  });
});
