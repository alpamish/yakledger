import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { GET, POST } from "@/app/api/access/route";
import { DELETE } from "@/app/api/access/[id]/route";
import { buildRequest, seedUsers, TEST_ADMIN, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let expenseId = "";
const permissionIds: string[] = [];

async function grantPermission(name: string) {
  const permission = await db.permission.findUnique({ where: { name } });
  expect(permission).toBeTruthy();
  permissionIds.push(permission!.id);
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission!.id } },
    create: { userId: TEST_USER.id, permissionId: permission!.id, granted: true },
    update: { granted: true },
  });
  return permission!.id;
}

beforeAll(async () => {
  tokens = await seedUsers();
  const expense = await db.expense.create({
    data: {
      title: "Record access security test",
      category: "MISCELLANEOUS",
      amount: 100,
      paymentMethod: "CASH",
      paidBy: TEST_ADMIN.id,
      paidTo: "record-access-test",
      expenseDate: new Date(),
      createdBy: TEST_ADMIN.id,
    },
  });
  expenseId = expense.id;
});

afterAll(async () => {
  await db.recordAccess.deleteMany({ where: { entity: "expense", entityId: expenseId } });
  await db.auditLog.deleteMany({ where: { entity: "RecordAccess", entityId: expenseId } });
  await db.expense.deleteMany({ where: { id: expenseId } });
  await db.userPermission.deleteMany({
    where: { userId: TEST_USER.id, permissionId: { in: permissionIds } },
  });
});

describe("record access grant authorization", () => {
  it("does not list grants for a record outside the caller's scope", async () => {
    await grantPermission("expenses:view");
    const response = await GET(buildRequest(
      `/api/access?entity=expense&entityId=${expenseId}`,
      { token: tokens.userToken }
    ));
    expect(response.status).toBe(404);
  });

  it("creates a grant and audit event atomically for the record owner", async () => {
    const response = await POST(buildRequest("/api/access", {
      token: tokens.adminToken,
      method: "POST",
      body: { entity: "expense", entityId: expenseId, userId: TEST_USER.id, accessType: "view" },
    }));
    expect(response.status).toBe(201);
    const grant = await db.recordAccess.findUnique({
      where: { entity_entityId_userId: { entity: "expense", entityId: expenseId, userId: TEST_USER.id } },
    });
    expect(grant).toBeTruthy();
    const audit = await db.auditLog.findFirst({
      where: { action: "GRANT", entity: "RecordAccess", entityId: expenseId, userId: TEST_ADMIN.id },
    });
    expect(audit).toBeTruthy();
  });

  it("requires the dedicated attendance grant permission before sharing employee records", async () => {
    await grantPermission("expenses:edit");
    const employee = await db.employee.create({
      data: {
        fullName: "Employee Attendance Grant Permission Test",
        fatherName: "Test",
        phoneNumber: "0700000015",
        jobTitle: "Operator",
        department: "OPERATIONS",
        hireDate: new Date("2026-01-01"),
        createdBy: TEST_USER.id,
      },
    });
    const payload = {
      entity: "employee",
      entityId: employee.id,
      userId: TEST_ADMIN.id,
      accessType: "view",
    };

    try {
      const denied = await POST(buildRequest("/api/access", {
        token: tokens.userToken,
        method: "POST",
        body: payload,
      }));
      expect(denied.status).toBe(403);
      expect(await db.recordAccess.findUnique({
        where: {
          entity_entityId_userId: {
            entity: "employee",
            entityId: employee.id,
            userId: TEST_ADMIN.id,
          },
        },
      })).toBeNull();

      await grantPermission("employees:attendance:access:manage");
      const allowed = await POST(buildRequest("/api/access", {
        token: tokens.userToken,
        method: "POST",
        body: payload,
      }));
      expect(allowed.status).toBe(201);

      const grant = await db.recordAccess.findUniqueOrThrow({
        where: {
          entity_entityId_userId: {
            entity: "employee",
            entityId: employee.id,
            userId: TEST_ADMIN.id,
          },
        },
      });
      const revoked = await DELETE(
        buildRequest(`/api/access/${grant.id}`, {
          token: tokens.userToken,
          method: "DELETE",
        }),
        { params: Promise.resolve({ id: grant.id }) }
      );
      expect(revoked.status).toBe(200);
    } finally {
      await db.recordAccess.deleteMany({
        where: { entity: "employee", entityId: employee.id },
      });
      await db.employee.delete({ where: { id: employee.id } });
    }
  });

  it("does not let a non-owner with expenses:edit revoke another owner's grant", async () => {
    await grantPermission("expenses:edit");
    const grant = await db.recordAccess.findUniqueOrThrow({
      where: { entity_entityId_userId: { entity: "expense", entityId: expenseId, userId: TEST_USER.id } },
    });
    const response = await DELETE(
      buildRequest(`/api/access/${grant.id}`, { token: tokens.userToken, method: "DELETE" }),
      { params: Promise.resolve({ id: grant.id }) }
    );
    expect(response.status).toBe(404);
    expect(await db.recordAccess.findUnique({ where: { id: grant.id } })).toBeTruthy();
  });

  it("lets the owner revoke a grant and records the audit in the same transaction", async () => {
    const grant = await db.recordAccess.findUniqueOrThrow({
      where: { entity_entityId_userId: { entity: "expense", entityId: expenseId, userId: TEST_USER.id } },
    });
    const response = await DELETE(
      buildRequest(`/api/access/${grant.id}`, { token: tokens.adminToken, method: "DELETE" }),
      { params: Promise.resolve({ id: grant.id }) }
    );
    expect(response.status).toBe(200);
    expect(await db.recordAccess.findUnique({ where: { id: grant.id } })).toBeNull();
    const audit = await db.auditLog.findFirst({
      where: { action: "REVOKE", entity: "RecordAccess", entityId: expenseId, userId: TEST_ADMIN.id },
    });
    expect(audit).toBeTruthy();
  });
});
