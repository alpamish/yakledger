import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { POST } from "@/app/api/employees/bulk-action/route";
import { buildRequest, seedUsers, TEST_ADMIN, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let ownEmployeeId = "";
let foreignEmployeeId = "";
let permissionId = "";

async function createEmployee(name: string, createdBy: string) {
  return db.employee.create({
    data: {
      fullName: name,
      fatherName: "Test",
      phoneNumber: "0700000002",
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date(),
      status: "ACTIVE",
      createdBy,
    },
  });
}

beforeAll(async () => {
  tokens = await seedUsers();
  const permission = await db.permission.findUnique({ where: { name: "employees:edit" } });
  expect(permission).toBeTruthy();
  permissionId = permission!.id;
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: TEST_USER.id, permissionId } },
    create: { userId: TEST_USER.id, permissionId, granted: true },
    update: { granted: true },
  });
  const own = await createEmployee("Bulk Action Own Employee", TEST_USER.id);
  const foreign = await createEmployee("Bulk Action Foreign Employee", TEST_ADMIN.id);
  ownEmployeeId = own.id;
  foreignEmployeeId = foreign.id;
});

afterAll(async () => {
  await db.employee.deleteMany({ where: { id: { in: [ownEmployeeId, foreignEmployeeId] } } });
  await db.auditLog.deleteMany({ where: { entity: "Employee", userId: TEST_USER.id, details: { contains: ownEmployeeId } } });
  await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId } });
});

describe("POST /api/employees/bulk-action", () => {
  it("rejects mixed in-scope and out-of-scope IDs without mutating any employee", async () => {
    const response = await POST(buildRequest("/api/employees/bulk-action", {
      token: tokens.userToken,
      method: "POST",
      body: { ids: [ownEmployeeId, foreignEmployeeId], action: "deactivate" },
    }));
    expect(response.status).toBe(404);
    const own = await db.employee.findUniqueOrThrow({ where: { id: ownEmployeeId } });
    const foreign = await db.employee.findUniqueOrThrow({ where: { id: foreignEmployeeId } });
    expect(own.status).toBe("ACTIVE");
    expect(foreign.status).toBe("ACTIVE");
  });

  it("updates only scoped employees and writes the audit in the same transaction", async () => {
    const response = await POST(buildRequest("/api/employees/bulk-action", {
      token: tokens.userToken,
      method: "POST",
      body: { ids: [ownEmployeeId], action: "deactivate" },
    }));
    expect(response.status).toBe(200);
    expect((await response.json()).data.affected).toBe(1);
    const own = await db.employee.findUniqueOrThrow({ where: { id: ownEmployeeId } });
    expect(own.status).toBe("INACTIVE");
    expect(own.quitingDate).toBeTruthy();
    const audit = await db.auditLog.findFirst({
      where: { action: "BULK_DEACTIVATE", entity: "Employee", userId: TEST_USER.id, details: { contains: ownEmployeeId } },
    });
    expect(audit).toBeTruthy();
  });

  it("rejects duplicate IDs instead of overcounting a batch", async () => {
    const response = await POST(buildRequest("/api/employees/bulk-action", {
      token: tokens.userToken,
      method: "POST",
      body: { ids: [ownEmployeeId, ownEmployeeId], action: "activate" },
    }));
    expect(response.status).toBe(400);
  });
});
