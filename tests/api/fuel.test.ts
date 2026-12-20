import { GET as GET_STOCK } from "@/app/api/fuel-transactions/stock/route";
import { GET as GET_TRANSACTIONS, POST as POST_TRANSACTION } from "@/app/api/fuel-transactions/route";
import { GET as GET_TRANSACTION, PUT as PUT_TRANSACTION, DELETE as DELETE_TRANSACTION } from "@/app/api/fuel-transactions/[id]/route";
import { POST as POST_USAGE } from "@/app/api/fuel-usage/route";
import { GET as GET_USAGE, PUT as PUT_USAGE, DELETE as DELETE_USAGE } from "@/app/api/fuel-usage/[id]/route";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN, TEST_USER, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;

beforeAll(async () => {
  tokens = await seedUsers();
});

async function createContainer(name: string, fuelType: string, capacity?: number) {
  return db.asset.create({
    data: {
      name,
      category: "FUEL",
      purchaseDate: new Date(),
      purchasePrice: 0,
      currentValue: 0,
      fuelType,
      fuelCapacity: capacity ?? null,
      createdBy: TEST_ADMIN.id,
    },
  });
}

async function createContractor(name: string) {
  return db.contractor.create({
    data: {
      contractorName: name,
      fatherName: "Father",
      phoneNumber: `07${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: TEST_ADMIN.id,
    },
  });
}

async function createMachinery(contractorId: string, name: string) {
  return db.machinery.create({
    data: {
      machineryName: name,
      machineryType: "Excavator",
      assignedContractorId: contractorId,
      fuelType: "DIESEL",
      hourlyRate: 500,
      dailyRate: 4000,
      monthlyRate: 90000,
      createdBy: TEST_ADMIN.id,
    },
  });
}

const txn = (body: Record<string, unknown>) =>
  POST_TRANSACTION(
    buildRequest("/api/fuel-transactions", { token: tokens.adminToken, method: "POST", body })
  );

const txnAs = (token: string, body: Record<string, unknown>) =>
  POST_TRANSACTION(
    buildRequest("/api/fuel-transactions", { token, method: "POST", body })
  );

describe("/api/fuel-transactions — create parent scope and relationship validation", () => {
  it("rejects a container outside the actor's asset scope", async () => {
    const container = await createContainer("Foreign create tank", "DIESEL", 500);
    const permission = await db.permission.findUnique({ where: { name: "fuelUsage:create" } });
    expect(permission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission!.id } },
      create: { userId: TEST_USER.id, permissionId: permission!.id, granted: true },
      update: { granted: true },
    });
    try {
      const res = await txnAs(tokens.userToken, {
        type: "PURCHASE",
        fuelType: "DIESEL",
        quantity: 20,
        unitPrice: 50,
        totalCost: 1000,
        containerId: container.id,
      });
      expect(res.status).toBe(404);
      expect(await db.fuelTransaction.count({ where: { containerId: container.id } })).toBe(0);
    } finally {
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: permission!.id } });
    }
  });

  it("rejects a contractor that does not match the selected machinery", async () => {
    const assigned = await createContractor("Assigned fuel contractor");
    const other = await createContractor("Different fuel contractor");
    const machinery = await createMachinery(assigned.id, "Assigned fuel machine");
    const res = await txn({
      type: "ISSUE",
      fuelType: "DIESEL",
      quantity: 1,
      contractorId: other.id,
      machineryId: machinery.id,
      billable: true,
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/does not belong to the selected contractor/i);
    expect(await db.fuelTransaction.count({ where: { machineryId: machinery.id } })).toBe(0);
  });
});

describe("/api/fuel-transactions/stock — company-level balance ignores transfers", () => {
  it("purchase + internal transfer keeps company stock, splits container balances", async () => {
    const a = await createContainer("Tank A", "DIESEL", 2000);
    const b = await createContainer("Tank B", "DIESEL", 2000);

    const purchase = await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 1000,
      unitPrice: 60,
      totalCost: 60000,
      containerId: a.id,
    });
    expect(purchase.status).toBe(201);

    const transfer = await txn({
      type: "TRANSFER",
      fuelType: "DIESEL",
      quantity: 400,
      containerId: a.id,
      destinationContainerId: b.id,
    });
    expect(transfer.status).toBe(201);

    const stockRes = await GET_STOCK(buildRequest("/api/fuel-transactions/stock", { token: tokens.adminToken }));
    expect(stockRes.status).toBe(200);
    const body = await stockRes.json();

    const diesel = body.data.stock.find((s: { fuelType: string }) => s.fuelType === "DIESEL");
    expect(diesel.totalPurchased).toBe(1000);
    expect(diesel.totalIssued).toBe(0);
    // Transfers are internal — company stock must stay at purchased - issued.
    expect(diesel.balance).toBe(1000);

    const stockA = await GET_STOCK(
      buildRequest(`/api/fuel-transactions/stock?containerId=${a.id}`, { token: tokens.adminToken })
    );
    const bodyA = await stockA.json();
    expect(bodyA.data.balance).toBe(600);
    expect(bodyA.data.totalTransferredOut).toBe(400);

    const stockB = await GET_STOCK(
      buildRequest(`/api/fuel-transactions/stock?containerId=${b.id}`, { token: tokens.adminToken })
    );
    const bodyB = await stockB.json();
    expect(bodyB.data.balance).toBe(400);
    expect(bodyB.data.totalTransferredIn).toBe(400);
  });
});

describe("/api/fuel-transactions — no negative stock", () => {
  it("ISSUE above available balance → 400", async () => {
    const a = await createContainer("Small Tank", "DIESEL", 100);
    const purchase = await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 100,
      unitPrice: 60,
      totalCost: 6000,
      containerId: a.id,
    });
    expect(purchase.status).toBe(201);

    const res = await txn({
      type: "ISSUE",
      fuelType: "DIESEL",
      quantity: 150,
      unitPrice: 60,
      totalCost: 9000,
      containerId: a.id,
      issuedToName: "Driver",
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/Insufficient fuel/i);
  });

  it("TRANSFER above available balance → 400", async () => {
    const a = await createContainer("Source Tank", "DIESEL", 100);
    const b = await createContainer("Dest Tank", "DIESEL", 100);
    await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 50,
      unitPrice: 60,
      totalCost: 3000,
      containerId: a.id,
    });

    const res = await txn({
      type: "TRANSFER",
      fuelType: "DIESEL",
      quantity: 100,
      containerId: a.id,
      destinationContainerId: b.id,
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/Insufficient fuel/i);
  });

  it("TRANSFER to the same container → 400", async () => {
    const a = await createContainer("Self Tank", "DIESEL", 100);
    const res = await txn({
      type: "TRANSFER",
      fuelType: "DIESEL",
      quantity: 10,
      containerId: a.id,
      destinationContainerId: a.id,
    });
    expect(res.status).toBe(400);
  });

  it("valid ISSUE deducts the container balance", async () => {
    const a = await createContainer("Deduct Tank", "DIESEL", 100);
    await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 100,
      unitPrice: 60,
      totalCost: 6000,
      containerId: a.id,
    });
    const issue = await txn({
      type: "ISSUE",
      fuelType: "DIESEL",
      quantity: 40,
      unitPrice: 60,
      totalCost: 2400,
      containerId: a.id,
      issuedToName: "Driver",
    });
    expect(issue.status).toBe(201);

    const stockA = await GET_STOCK(
      buildRequest(`/api/fuel-transactions/stock?containerId=${a.id}`, { token: tokens.adminToken })
    );
    const bodyA = await stockA.json();
    expect(bodyA.data.balance).toBe(60);
    expect(bodyA.data.totalIssued).toBe(40);
  });
});

describe("/api/fuel-transactions/[id] — parent resource scope", () => {
  it("rejects replacing a container with one outside the actor scope", async () => {
    const originalContainer = await createContainer("Scoped Original Tank", "DIESEL", 1000);
    const replacementContainer = await createContainer("Scoped Foreign Tank", "DIESEL", 1000);
    const created = await (await txn({
      type: "PURCHASE", fuelType: "DIESEL", quantity: 100, unitPrice: 50, totalCost: 5000, containerId: originalContainer.id,
    })).json();
    const id = created.data.id as string;
    const [editPermission] = await db.permission.findMany({ where: { name: "fuelUsage:edit" } });
    expect(editPermission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: editPermission.id } },
      create: { userId: TEST_USER.id, permissionId: editPermission.id, granted: true },
      update: { granted: true },
    });
    await db.recordAccess.createMany({
      data: [
        { entity: "fuelTransaction", entityId: id, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
        { entity: "asset", entityId: originalContainer.id, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
      ],
    });
    try {
      const res = await PUT_TRANSACTION(
        buildRequest("/api/fuel-transactions/" + id, { token: tokens.userToken, method: "PUT", body: { containerId: replacementContainer.id } }),
        { params: Promise.resolve({ id }) }
      );
      expect(res.status).toBe(404);
      const unchanged = await db.fuelTransaction.findUniqueOrThrow({ where: { id } });
      expect(unchanged.containerId).toBe(originalContainer.id);
    } finally {
      await db.recordAccess.deleteMany({ where: { userId: TEST_USER.id, entityId: { in: [id, originalContainer.id] } } });
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: editPermission.id } });
    }
  });
});
describe("/api/fuel-transactions — PUT recomputes totalCost", () => {
  it("changing quantity updates totalCost automatically", async () => {
    const a = await createContainer("Edit Tank", "DIESEL", 1000);
    const created = await (await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 100,
      unitPrice: 50,
      totalCost: 5000,
      containerId: a.id,
    })).json();
    const id = created.data.id as string;

    const putRes = await PUT_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${id}`, {
        token: tokens.adminToken,
        method: "PUT",
        body: { quantity: 120 },
      }),
      { params: Promise.resolve({ id }) }
    );
    expect(putRes.status).toBe(200);
    const body = await putRes.json();
    expect(body.data.quantity).toBe(120);
    expect(body.data.totalCost).toBe(6000);
  });
});

describe("/api/fuel-usage/[id] — edit parent resource scope", () => {
  it("rejects changing to a contractor outside the actor's scope", async () => {
    const container = await createContainer("Fuel usage edit scope tank", "DIESEL", 500);
    await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 100,
      unitPrice: 50,
      totalCost: 5000,
      containerId: container.id,
    });
    const originalContractor = await createContractor("Fuel usage edit original contractor");
    const foreignContractor = await createContractor("Fuel usage edit foreign contractor");
    const machinery = await createMachinery(originalContractor.id, "Fuel usage edit machine");
    const created = await POST_USAGE(
      buildRequest("/api/fuel-usage", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: originalContractor.id,
          machineryId: machinery.id,
          fuelType: "DIESEL",
          quantity: 5,
          unitPrice: 50,
          date: new Date().toISOString(),
          containerId: container.id,
        },
      })
    );
    expect(created.status).toBe(201);
    const usage = (await created.json()).data;
    const usageId = usage.id as string;
    const fuelTransactionId = usage.fuelTransactionId as string;
    // Admin-created usage is auto-approved. Reset it to PENDING so this test
    // exercises the contractor-scope guard, not the approved-record 403.
    await db.fuelUsage.update({
      where: { id: usageId },
      data: { approvalStatus: "PENDING" },
    });

    const permission = await db.permission.findUnique({ where: { name: "fuelUsage:edit" } });
    expect(permission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission!.id } },
      create: { userId: TEST_USER.id, permissionId: permission!.id, granted: true },
      update: { granted: true },
    });
    // content:contractors is a reference dependency of fuelUsage:create/edit.
    // Deny it so only the explicitly granted contractor is in scope.
    const contentPermission = await db.permission.findUnique({
      where: { name: "content:contractors" },
    });
    expect(contentPermission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: contentPermission!.id } },
      create: { userId: TEST_USER.id, permissionId: contentPermission!.id, granted: false },
      update: { granted: false },
    });
    await db.recordAccess.createMany({
      data: [
        { entity: "fuelUsage", entityId: usageId, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
        { entity: "fuelTransaction", entityId: fuelTransactionId, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
        { entity: "contractor", entityId: originalContractor.id, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
        { entity: "machinery", entityId: machinery.id, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
        { entity: "asset", entityId: container.id, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
      ],
    });
    try {
      const res = await PUT_USAGE(
        buildRequest(`/api/fuel-usage/${usageId}`, {
          token: tokens.userToken,
          method: "PUT",
          body: { contractorId: foreignContractor.id },
        }),
        { params: Promise.resolve({ id: usageId }) }
      );
      expect(res.status).toBe(404);
      const unchanged = await db.fuelUsage.findUniqueOrThrow({ where: { id: usageId } });
      expect(unchanged.contractorId).toBe(originalContractor.id);
    } finally {
      await db.recordAccess.deleteMany({
        where: { userId: TEST_USER.id, entityId: { in: [usageId, fuelTransactionId, originalContractor.id, machinery.id, container.id] } },
      });
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: permission!.id } });
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: contentPermission!.id } });
    }
  });
});

describe("/api/fuel-usage — create parent scope and assignment validation", () => {
  it("rejects an out-of-scope container even when contractor and machinery are granted", async () => {
    const container = await createContainer("Foreign usage tank", "DIESEL", 500);
    const contractor = await createContractor("Granted usage contractor");
    const machinery = await createMachinery(contractor.id, "Granted usage machine");
    const permission = await db.permission.findUnique({ where: { name: "fuelUsage:create" } });
    expect(permission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission!.id } },
      create: { userId: TEST_USER.id, permissionId: permission!.id, granted: true },
      update: { granted: true },
    });
    await db.recordAccess.createMany({
      data: [
        { entity: "contractor", entityId: contractor.id, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
        { entity: "machinery", entityId: machinery.id, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
      ],
    });
    try {
      const res = await POST_USAGE(
        buildRequest("/api/fuel-usage", {
          token: tokens.userToken,
          method: "POST",
          body: {
            contractorId: contractor.id,
            machineryId: machinery.id,
            fuelType: "DIESEL",
            quantity: 1,
            unitPrice: 50,
            date: new Date().toISOString(),
            containerId: container.id,
          },
        })
      );
      expect(res.status).toBe(404);
      expect(await db.fuelUsage.count({ where: { machineryId: machinery.id } })).toBe(0);
    } finally {
      await db.recordAccess.deleteMany({
        where: { userId: TEST_USER.id, entityId: { in: [contractor.id, machinery.id] } },
      });
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: permission!.id } });
    }
  });

  it("rejects a contractor that does not match the selected machinery", async () => {
    const assigned = await createContractor("Fuel usage assigned contractor");
    const other = await createContractor("Fuel usage other contractor");
    const machinery = await createMachinery(assigned.id, "Fuel usage assigned machine");
    const container = await createContainer("Fuel usage match tank", "DIESEL", 500);
    const res = await POST_USAGE(
      buildRequest("/api/fuel-usage", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: other.id,
          machineryId: machinery.id,
          fuelType: "DIESEL",
          quantity: 1,
          unitPrice: 50,
          date: new Date().toISOString(),
          containerId: container.id,
        },
      })
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/does not belong to the selected contractor/i);
    expect(await db.fuelUsage.count({ where: { machineryId: machinery.id } })).toBe(0);
  });
});

describe("/api/fuel-usage — container integration & getById", () => {
  it("POST usage from a mismatched container fuel type → 400", async () => {
    const a = await createContainer("Gas Tank", "GASOLINE", 500);
    const contractor = await createContractor("Fuel Co");
    const machinery = await createMachinery(contractor.id, "Fuel Dozer");

    const res = await POST_USAGE(
      buildRequest("/api/fuel-usage", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: contractor.id,
          machineryId: machinery.id,
          fuelType: "DIESEL",
          quantity: 10,
          unitPrice: 60,
          date: new Date().toISOString(),
          containerId: a.id,
        },
      })
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/holds GASOLINE/i);
  });

  it("POST usage over-draws the container → 400", async () => {
    const a = await createContainer("Usage Tank", "DIESEL", 100);
    await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 20,
      unitPrice: 60,
      totalCost: 1200,
      containerId: a.id,
    });
    const contractor = await createContractor("Usage Co");
    const machinery = await createMachinery(contractor.id, "Usage Dozer");

    const res = await POST_USAGE(
      buildRequest("/api/fuel-usage", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: contractor.id,
          machineryId: machinery.id,
          fuelType: "DIESEL",
          quantity: 50,
          unitPrice: 60,
          date: new Date().toISOString(),
          containerId: a.id,
        },
      })
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/Insufficient fuel/i);
  });

  it("GET /api/fuel-usage/:id returns the created record", async () => {
    const a = await createContainer("GetById Tank", "DIESEL");
    await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 100,
      unitPrice: 60,
      totalCost: 6000,
      containerId: a.id,
    });
    const contractor = await createContractor("GetById Co");
    const machinery = await createMachinery(contractor.id, "GetById Dozer");

    const created = await (await POST_USAGE(
      buildRequest("/api/fuel-usage", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: contractor.id,
          machineryId: machinery.id,
          fuelType: "DIESEL",
          quantity: 25,
          unitPrice: 60,
          totalCost: 1500,
          date: new Date().toISOString(),
          containerId: a.id,
        },
      })
    )).json();

    const getRes = await GET_USAGE(
      buildRequest(`/api/fuel-usage/${created.data.id}`, { token: tokens.adminToken }),
      { params: Promise.resolve({ id: created.data.id }) }
    );
    expect(getRes.status).toBe(200);
    const body = await getRes.json();
    expect(body.data.quantity).toBe(25);
    expect(body.data.contractor.contractorName).toBe("GetById Co");
  });
});

describe("/api/fuel-usage/[id] — single-record parent scope", () => {
  it("rejects PUT and DELETE when parent resources are outside the actor scope", async () => {
    const container = await createContainer("Parent scope usage tank", "DIESEL", 500);
    await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 100,
      unitPrice: 50,
      totalCost: 5000,
      containerId: container.id,
    });
    const contractor = await createContractor("Parent scope usage contractor");
    const machinery = await createMachinery(contractor.id, "Parent scope usage machine");
    const created = await POST_USAGE(
      buildRequest("/api/fuel-usage", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: contractor.id,
          machineryId: machinery.id,
          fuelType: "DIESEL",
          quantity: 5,
          unitPrice: 50,
          date: new Date().toISOString(),
          containerId: container.id,
        },
      })
    );
    expect(created.status).toBe(201);
    const usage = (await created.json()).data;
    const usageId = usage.id as string;
    const fuelTransactionId = usage.fuelTransactionId as string;
    await db.fuelUsage.update({
      where: { id: usageId },
      data: { approvalStatus: "PENDING" },
    });

    const editPermission = await db.permission.findUnique({ where: { name: "fuelUsage:edit" } });
    const deletePermission = await db.permission.findUnique({ where: { name: "fuelUsage:delete" } });
    expect(editPermission).toBeTruthy();
    expect(deletePermission).toBeTruthy();
    const contentNames = ["content:contractors", "content:machinery", "content:fuel-containers"];
    const contentPermissions = await db.permission.findMany({ where: { name: { in: contentNames } } });
    expect(contentPermissions.length).toBe(contentNames.length);
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: deletePermission!.id } },
      create: { userId: TEST_USER.id, permissionId: deletePermission!.id, granted: true },
      update: { granted: true },
    });
    for (const permission of contentPermissions) {
      await db.userPermission.upsert({
        where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission.id } },
        create: { userId: TEST_USER.id, permissionId: permission.id, granted: false },
        update: { granted: false },
      });
    }
    // The record itself is granted to the user; only its parent resources are foreign.
    await db.recordAccess.createMany({
      data: [
        { entity: "fuelUsage", entityId: usageId, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
        { entity: "fuelTransaction", entityId: fuelTransactionId, userId: TEST_USER.id, grantedBy: TEST_ADMIN.id, accessType: "edit" },
      ],
    });
    try {
      const put = await PUT_USAGE(
        buildRequest(`/api/fuel-usage/${usageId}`, {
          token: tokens.userToken,
          method: "PUT",
          body: { notes: "Should not update" },
        }),
        { params: Promise.resolve({ id: usageId }) }
      );
      expect(put.status).toBe(404);

      const del = await DELETE_USAGE(
        buildRequest(`/api/fuel-usage/${usageId}`, {
          token: tokens.userToken,
          method: "DELETE",
        }),
        { params: Promise.resolve({ id: usageId }) }
      );
      expect(del.status).toBe(404);

      const unchanged = await db.fuelUsage.findUniqueOrThrow({ where: { id: usageId } });
      expect(unchanged.notes).toBeNull();
      expect(await db.fuelTransaction.count({ where: { id: fuelTransactionId } })).toBe(1);
    } finally {
      await db.recordAccess.deleteMany({
        where: { userId: TEST_USER.id, entityId: { in: [usageId, fuelTransactionId] } },
      });
      await db.userPermission.deleteMany({
        where: { userId: TEST_USER.id, permissionId: deletePermission!.id },
      });
      for (const permission of contentPermissions) {
        await db.userPermission.deleteMany({
          where: { userId: TEST_USER.id, permissionId: permission.id },
        });
      }
    }
  });
});

describe("/api/fuel-transactions/[id] — single-record parent scope", () => {
  it("hides and refuses DELETE when parent resources are outside the actor scope", async () => {
    const contractor = await createContractor("Parent scope txn contractor");
    const machinery = await createMachinery(contractor.id, "Parent scope txn machine");
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 10,
        unitPrice: 60,
        totalCost: 600,
        contractorId: contractor.id,
        machineryId: machinery.id,
        createdBy: TEST_ADMIN.id,
      },
    });

    const deletePermission = await db.permission.findUnique({ where: { name: "fuelUsage:delete" } });
    expect(deletePermission).toBeTruthy();
    const contentNames = ["content:contractors", "content:machinery", "content:fuel-containers"];
    const contentPermissions = await db.permission.findMany({ where: { name: { in: contentNames } } });
    expect(contentPermissions.length).toBe(contentNames.length);
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: deletePermission!.id } },
      create: { userId: TEST_USER.id, permissionId: deletePermission!.id, granted: true },
      update: { granted: true },
    });
    for (const permission of contentPermissions) {
      await db.userPermission.upsert({
        where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission.id } },
        create: { userId: TEST_USER.id, permissionId: permission.id, granted: false },
        update: { granted: false },
      });
    }
    await db.recordAccess.create({
      data: {
        entity: "fuelTransaction",
        entityId: fuelTx.id,
        userId: TEST_USER.id,
        grantedBy: TEST_ADMIN.id,
        accessType: "edit",
      },
    });
    try {
      const getRes = await GET_TRANSACTION(
        buildRequest(`/api/fuel-transactions/${fuelTx.id}`, { token: tokens.userToken }),
        { params: Promise.resolve({ id: fuelTx.id }) }
      );
      expect(getRes.status).toBe(404);

      const put = await PUT_TRANSACTION(
        buildRequest(`/api/fuel-transactions/${fuelTx.id}`, {
          token: tokens.userToken,
          method: "PUT",
          body: { notes: "Should not update" },
        }),
        { params: Promise.resolve({ id: fuelTx.id }) }
      );
      expect(put.status).toBe(404);

      const del = await DELETE_TRANSACTION(
        buildRequest(`/api/fuel-transactions/${fuelTx.id}`, {
          token: tokens.userToken,
          method: "DELETE",
        }),
        { params: Promise.resolve({ id: fuelTx.id }) }
      );
      expect(del.status).toBe(404);

      const unchanged = await db.fuelTransaction.findUniqueOrThrow({ where: { id: fuelTx.id } });
      expect(unchanged.notes).toBeNull();
    } finally {
      await db.recordAccess.deleteMany({
        where: { userId: TEST_USER.id, entityId: fuelTx.id },
      });
      await db.userPermission.deleteMany({
        where: { userId: TEST_USER.id, permissionId: deletePermission!.id },
      });
      for (const permission of contentPermissions) {
        await db.userPermission.deleteMany({
          where: { userId: TEST_USER.id, permissionId: permission.id },
        });
      }
    }
  });
});

describe("/api/fuel-transactions/[id] — linked fuel usage consistency", () => {
  it("refuses clearing a parent while a fuel usage record is linked", async () => {
    const container = await createContainer("Linked usage consistency tank", "DIESEL", 500);
    await txn({
      type: "PURCHASE",
      fuelType: "DIESEL",
      quantity: 100,
      unitPrice: 50,
      totalCost: 5000,
      containerId: container.id,
    });
    const contractor = await createContractor("Linked usage consistency contractor");
    const machinery = await createMachinery(contractor.id, "Linked usage consistency machine");
    const created = await POST_USAGE(
      buildRequest("/api/fuel-usage", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: contractor.id,
          machineryId: machinery.id,
          fuelType: "DIESEL",
          quantity: 5,
          unitPrice: 50,
          date: new Date().toISOString(),
          containerId: container.id,
        },
      })
    );
    expect(created.status).toBe(201);
    const usage = (await created.json()).data;
    const usageId = usage.id as string;
    const fuelTransactionId = usage.fuelTransactionId as string;

    const clearContractor = await PUT_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${fuelTransactionId}`, {
        token: tokens.adminToken,
        method: "PUT",
        body: { contractorId: null },
      }),
      { params: Promise.resolve({ id: fuelTransactionId }) }
    );
    expect(clearContractor.status).toBe(409);

    const clearMachinery = await PUT_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${fuelTransactionId}`, {
        token: tokens.adminToken,
        method: "PUT",
        body: { machineryId: null },
      }),
      { params: Promise.resolve({ id: fuelTransactionId }) }
    );
    expect(clearMachinery.status).toBe(409);

    const txnAfter = await db.fuelTransaction.findUniqueOrThrow({ where: { id: fuelTransactionId } });
    expect(txnAfter.contractorId).toBe(contractor.id);
    expect(txnAfter.machineryId).toBe(machinery.id);
    const usageAfter = await db.fuelUsage.findUniqueOrThrow({ where: { id: usageId } });
    expect(usageAfter.contractorId).toBe(contractor.id);
    expect(usageAfter.machineryId).toBe(machinery.id);
  });
});
