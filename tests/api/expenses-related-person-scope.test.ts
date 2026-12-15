import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { GET as GET_EXPENSE } from "@/app/api/expenses/[id]/route";
import { buildRequest, seedUsers, TEST_ADMIN, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let employeeId = "";
let contractorId = "";
let expenseId = "";
let permissionId = "";
let contentPermissionId = "";

beforeAll(async () => {
  tokens = await seedUsers();
  const permission = await db.permission.findUnique({ where: { name: "expenses:view" } });
  expect(permission).toBeTruthy();
  permissionId = permission!.id;
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: TEST_USER.id, permissionId } },
    create: { userId: TEST_USER.id, permissionId, granted: true },
    update: { granted: true },
  });

  // expenses:view pulls in content:contractors as a reference dependency.
  // Deny it so contractor details are genuinely outside this actor's scope.
  const contentPermission = await db.permission.findUnique({
    where: { name: "content:contractors" },
  });
  expect(contentPermission).toBeTruthy();
  contentPermissionId = contentPermission!.id;
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: TEST_USER.id, permissionId: contentPermissionId } },
    create: { userId: TEST_USER.id, permissionId: contentPermissionId, granted: false },
    update: { granted: false },
  });

  const employee = await db.employee.create({
    data: {
      fullName: "Private Expense Employee",
      fatherName: "Test",
      phoneNumber: "0705555000",
      jobTitle: "Worker",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: TEST_ADMIN.id,
    },
  });
  employeeId = employee.id;

  const contractor = await db.contractor.create({
    data: {
      contractorName: "Private Expense Contractor",
      fatherName: "Test",
      phoneNumber: "0705555001",
      contractorType: "INDIVIDUAL",
      createdBy: TEST_ADMIN.id,
    },
  });
  contractorId = contractor.id;

  const expense = await db.expense.create({
    data: {
      title: "Related Person Privacy Test",
      category: "MISCELLANEOUS",
      amount: 100,
      paymentMethod: "CASH",
      paidTo: "Test recipient",
      paidBy: "Test payer",
      expenseDate: new Date(),
      createdBy: TEST_USER.id,
      paidById: employeeId,
      paidToId: employeeId,
      paidByContractorId: contractorId,
      paidToContractorId: contractorId,
    },
  });
  expenseId = expense.id;
});

afterAll(async () => {
  await db.expense.deleteMany({ where: { id: expenseId } });
  await db.contractor.deleteMany({ where: { id: contractorId } });
  await db.employee.deleteMany({ where: { id: employeeId } });
  if (permissionId) {
    await db.userPermission.deleteMany({
      where: { userId: TEST_USER.id, permissionId },
    });
  }
  if (contentPermissionId) {
    await db.userPermission.deleteMany({
      where: { userId: TEST_USER.id, permissionId: contentPermissionId },
    });
  }
});

describe("GET /api/expenses/[id] related-person privacy", () => {
  it("redacts employee and contractor details outside their independent scopes", async () => {
    const response = await GET_EXPENSE(
      buildRequest(`/api/expenses/${expenseId}`, { token: tokens.userToken }),
      { params: Promise.resolve({ id: expenseId }) }
    );
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.data.paidByEmployee).toBeNull();
    expect(payload.data.paidToEmployee).toBeNull();
    expect(payload.data.paidByContractor).toBeNull();
    expect(payload.data.paidToContractor).toBeNull();
  });
});
