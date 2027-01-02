import { PUT, DELETE } from "@/app/api/expenses/[id]/route";
import { POST as bulkDelete } from "@/app/api/expenses/bulk-delete/route";
import { POST as POST_FUEL_TRANSACTION } from "@/app/api/fuel-transactions/route";
import { db } from "@/lib/db";
import { companyWalletService } from "@/services/company-wallet.service";
import { recordPayment, reversePayment } from "@/services/contractor-payment.service";
import { createAdvance } from "@/services/contractor-advance.service";
import { seedUsers, TEST_ADMIN, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;

beforeAll(async () => {
  tokens = await seedUsers();
});

async function makeContractor(name: string) {
  return db.contractor.create({
    data: {
      contractorNumber: `CON-${Date.now()}-${Math.round(Math.random() * 1e6)}`,
      contractorName: name,
      fatherName: "Father",
      phoneNumber: "0700000777",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: TEST_ADMIN.id,
    },
  });
}

async function seedNormalExpense(id: string) {
  await db.expense.create({
    data: {
      id,
      title: `Normal expense ${id}`,
      category: "OFFICE_EXPENSE",
      amount: 50,
      paymentMethod: "CASH",
      paidTo: "Vendor",
      paidBy: "Manager",
      expenseDate: new Date(),
      createdBy: TEST_ADMIN.id,
      approvalStatus: "APPROVED",
    },
  });
}

const editExpense = (id: string, body: Record<string, unknown>) =>
  PUT(
    buildRequest(`/api/expenses/${id}`, { token: tokens.adminToken, method: "PUT", body }),
    { params: Promise.resolve({ id }) }
  );

const deleteExpense = (id: string) =>
  DELETE(
    buildRequest(`/api/expenses/${id}`, { token: tokens.adminToken, method: "DELETE" }),
    { params: Promise.resolve({ id }) }
  );

describe("Linked expense protection", () => {
  it("blocks editing, deleting and bulk-deleting contractor payment expenses", async () => {
    const contractor = await makeContractor("Guard Payment Contractor");
    const recorded = await recordPayment({
      contractorId: contractor.id,
      amount: 300,
      paymentDate: new Date("2026-06-01"),
      method: "BANK_TRANSFER",
      userId: TEST_ADMIN.id,
      authorize: async () => true,
    });
    const expenseId = recorded.payment.expenseId!;

    const editRes = await editExpense(expenseId, { title: "Tampered" });
    expect(editRes.status).toBe(400);
    expect((await editRes.json()).error).toMatch(/Reverse the payment/);

    const deleteRes = await deleteExpense(expenseId);
    expect(deleteRes.status).toBe(400);
    expect((await deleteRes.json()).error).toMatch(/Reverse the payment/);

    await seedNormalExpense("guard_linked_payment_ok");
    const bulkRes = await bulkDelete(
      buildRequest("/api/expenses/bulk-delete", {
        token: tokens.adminToken,
        method: "POST",
        body: { ids: [expenseId, "guard_linked_payment_ok"] },
      })
    );
    expect(bulkRes.status).toBe(200);
    const bulkBody = await bulkRes.json();
    expect(bulkBody.data).toEqual({ deletedCount: 1, skipped: 1 });
    expect(bulkBody.message).toMatch(/linked record\(s\) skipped/);
    expect(await db.expense.findUnique({ where: { id: expenseId } })).not.toBeNull();
    expect(await db.expense.findUnique({ where: { id: "guard_linked_payment_ok" } })).toBeNull();

    // Reversed payment expenses stay protected as history linked to the payment.
    await reversePayment({
      paymentId: recorded.payment.id,
      reason: "guard test reversal",
      userId: TEST_ADMIN.id,
      authorize: async () => true,
    });
    const postReverseEdit = await editExpense(expenseId, { title: "Resurrected" });
    expect(postReverseEdit.status).toBe(400);
    expect((await postReverseEdit.json()).error).toMatch(/Reverse the payment/);
  });

  it("blocks editing, deleting and bulk-deleting contractor advance expenses", async () => {
    const contractor = await makeContractor("Guard Advance Contractor");
    const advance = await createAdvance({
      contractorId: contractor.id,
      amount: 450,
      date: new Date("2026-06-02"),
      userId: TEST_ADMIN.id,
      authorize: async () => true,
    });
    const expenseId = advance.expenseId!;

    const editRes = await editExpense(expenseId, { title: "Tampered advance" });
    expect(editRes.status).toBe(400);
    expect((await editRes.json()).error).toMatch(/advance/);

    const deleteRes = await deleteExpense(expenseId);
    expect(deleteRes.status).toBe(400);
    expect((await deleteRes.json()).error).toMatch(/advance/);

    const bulkRes = await bulkDelete(
      buildRequest("/api/expenses/bulk-delete", {
        token: tokens.adminToken,
        method: "POST",
        body: { ids: [expenseId] },
      })
    );
    expect(bulkRes.status).toBe(400);
    expect((await bulkRes.json()).error).toMatch(/cannot be deleted/);
    expect(await db.expense.findUnique({ where: { id: expenseId } })).not.toBeNull();
  });

  it("blocks editing, deleting and bulk-deleting fuel purchase expenses", async () => {
    const container = await db.asset.create({
      data: {
        name: "Linked Guard Fuel Tank",
        category: "FUEL",
        purchaseDate: new Date(),
        purchasePrice: 0,
        currentValue: 0,
        fuelType: "DIESEL",
        createdBy: TEST_ADMIN.id,
      },
    });
    const wallet = await companyWalletService.create({
      name: `Linked Guard Wallet ${Date.now()}`,
      type: "CASH",
      currency: "AFN",
      initialBalance: 50000,
      createdBy: TEST_ADMIN.id,
    });
    const createdRes = await POST_FUEL_TRANSACTION(
      buildRequest("/api/fuel-transactions", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          type: "PURCHASE",
          fuelType: "DIESEL",
          quantity: 100,
          unitPrice: 50,
          totalCost: 5000,
          supplier: "Guard Fuel Supplier",
          containerId: container.id,
          createExpense: true,
          paymentMethod: "CASH",
          payNow: true,
          walletId: wallet!.id,
        },
      })
    );
    expect(createdRes.status).toBe(201);
    const transaction = (await createdRes.json()).data;
    const expense = await db.expense.findFirstOrThrow({
      where: { fuelTransactionId: transaction.id },
    });

    const editRes = await editExpense(expense.id, { amount: 1 });
    expect(editRes.status).toBe(400);
    expect((await editRes.json()).error).toMatch(/fuel transaction/);

    const deleteRes = await deleteExpense(expense.id);
    expect(deleteRes.status).toBe(400);
    expect((await deleteRes.json()).error).toMatch(/fuel transaction/);

    await seedNormalExpense("guard_linked_fuel_ok");
    const bulkRes = await bulkDelete(
      buildRequest("/api/expenses/bulk-delete", {
        token: tokens.adminToken,
        method: "POST",
        body: { ids: [expense.id, "guard_linked_fuel_ok"] },
      })
    );
    expect(bulkRes.status).toBe(200);
    expect((await bulkRes.json()).data).toEqual({ deletedCount: 1, skipped: 1 });
    expect(await db.expense.findUnique({ where: { id: expense.id } })).not.toBeNull();
    expect(await db.expense.findUnique({ where: { id: "guard_linked_fuel_ok" } })).toBeNull();
  });
});
