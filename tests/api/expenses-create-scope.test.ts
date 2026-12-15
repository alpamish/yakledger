import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { POST } from "@/app/api/expenses/route";
import { PUT } from "@/app/api/expenses/[id]/route";
import { buildRequest, seedUsers, TEST_ADMIN, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let employeeId = "";
let ownEmployeeId = "";
let contractorId = "";
let walletId = "";
let permissionId = "";
let contentPermissionId = "";

async function createExpense(body: Record<string, unknown>) {
  return POST(buildRequest("/api/expenses", {
    token: tokens.userToken,
    method: "POST",
    body: {
      title: "Single Expense Scope Test",
      category: "FUEL",
      amount: 100,
      paymentMethod: "CASH",
      paidTo: "Fuel vendor",
      paidBy: "Test payer",
      expenseDate: new Date().toISOString(),
      ...body,
    },
  }));
}

beforeAll(async () => {
  tokens = await seedUsers();
  const permission = await db.permission.findUnique({ where: { name: "expenses:create" } });
  expect(permission).toBeTruthy();
  permissionId = permission!.id;
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: TEST_USER.id, permissionId } },
    create: { userId: TEST_USER.id, permissionId, granted: true },
    update: { granted: true },
  });
  // expenses:create normally resolves content:contractors as a reference-list
  // dependency. Deny it so this actor is scoped to contractors it created.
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
      fullName: "Foreign Expense Payer",
      fatherName: "Test",
      phoneNumber: "0704444000",
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: TEST_ADMIN.id,
    },
  });
  employeeId = employee.id;
  const ownEmployee = await db.employee.create({
    data: {
      fullName: "Own Expense Payer",
      fatherName: "Test",
      phoneNumber: "0704444002",
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: TEST_USER.id,
    },
  });
  ownEmployeeId = ownEmployee.id;
  const contractor = await db.contractor.create({
    data: {
      contractorName: "Foreign Expense Contractor",
      fatherName: "Test",
      phoneNumber: "0704444001",
      contractorType: "INDIVIDUAL",
      createdBy: TEST_ADMIN.id,
    },
  });
  contractorId = contractor.id;
  const wallet = await db.wallet.create({
    data: { name: "Foreign Expense Wallet", type: "CASH", currency: "AFN", balance: 1000 },
  });
  walletId = wallet.id;
  await db.walletUser.create({ data: { walletId, userId: TEST_ADMIN.id } });
});

afterAll(async () => {
  await db.expense.deleteMany({ where: { title: "Single Expense Scope Test" } });
  await db.walletUser.deleteMany({ where: { walletId } });
  await db.wallet.deleteMany({ where: { id: walletId } });
  await db.contractor.deleteMany({ where: { id: contractorId } });
  await db.employee.deleteMany({ where: { id: { in: [employeeId, ownEmployeeId] } } });
  await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId } });
  if (contentPermissionId) {
    await db.userPermission.deleteMany({
      where: { userId: TEST_USER.id, permissionId: contentPermissionId },
    });
  }
});

describe("POST /api/expenses referenced-record access", () => {
  it("rejects a paying employee outside the caller's employee scope", async () => {
    const response = await createExpense({ paidById: employeeId });
    expect(response.status).toBe(404);
    expect(await db.expense.count({ where: { title: "Single Expense Scope Test" } })).toBe(0);
  });

  it("rejects a contractor outside the caller's contractor scope", async () => {
    const response = await createExpense({ paidById: ownEmployeeId, paidToContractorId: contractorId });
    expect(response.status).toBe(404);
    expect(await db.expense.count({ where: { title: "Single Expense Scope Test" } })).toBe(0);
  });

  it("rejects changing an expense to a contractor outside the caller's scope", async () => {
    const created = await createExpense({ paidById: ownEmployeeId, title: "Expense Update Scope Test" });
    expect(created.status).toBe(201);
    const expenseId = (await created.json()).data.id as string;
    const response = await PUT(
      buildRequest(`/api/expenses/${expenseId}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { paidToContractorId: contractorId },
      }),
      { params: Promise.resolve({ id: expenseId }) }
    );
    expect(response.status).toBe(404);
    const unchanged = await db.expense.findUniqueOrThrow({ where: { id: expenseId } });
    expect(unchanged.paidToContractorId).toBeNull();
    await db.expense.delete({ where: { id: expenseId } });
  });

  it("rejects a company wallet assigned to another user", async () => {
    const response = await createExpense({ walletId, deductFromWallet: false });
    expect(response.status).toBe(404);
    expect(await db.expense.count({ where: { title: "Single Expense Scope Test" } })).toBe(0);
  });
});
