import { describe, it, expect, beforeEach } from "vitest";
import { seedUsers, buildRequest, TEST_ADMIN, TEST_USER, TEST_MANAGER, type SeedResult } from "../helpers";
import { POST as createListTransaction } from "@/app/api/cash-transactions/route";
import { PATCH, DELETE } from "@/app/api/cash-transactions/[id]/route";
import { POST as APPROVE } from "@/app/api/approvals/[entity]/[id]/route";
import { generatePayroll, approvePayroll, recordPayrollPayment } from "@/services/hr.service";
import { companyWalletService } from "@/services/company-wallet.service";
import { db } from "@/lib/db";
import { toMinor } from "@/lib/money";

const JUNE_GROSS = Math.round(toMinor(25000) * 30 / 31);

async function issueAdvance(
  token: string,
  body: Record<string, unknown>
): Promise<{ id: string; approvalStatus: string }> {
  const res = await createListTransaction(
    buildRequest("/api/cash-transactions", {
      token,
      method: "POST",
      body: { type: "ADVANCE", ...body },
    })
  );
  const json = await res.json();
  if (res.status !== 201) throw new Error(`create failed: ${res.status} ${json.error}`);
  return json.data;
}


async function createUserOwnedEmployee() {
  return db.employee.create({
    data: {
      fullName: "User-Owned Advance Employee",
      fatherName: "Test",
      phoneNumber: `070${Date.now().toString().slice(-7)}`,
      jobTitle: "Worker",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: TEST_USER.id,
    },
  });
}

async function patchAdvance(token: string, id: string, body: Record<string, unknown>) {
  const res = await PATCH(
    buildRequest(`/api/cash-transactions/${id}`, { token, method: "PATCH", body }),
    { params: Promise.resolve({ id }) }
  );
  return { status: res.status, body: await res.json() };
}


describe("cash transaction employee scope", () => {
  it.each(["ADVANCE", "RETURN", "ADJUSTMENT"] as const)(
    "does not create a %s for an employee outside the actor's scope",
    async (type) => {
      const s = await seedUsers();
      const before = await db.cashTransaction.count({ where: { employeeId: s.employee.id } });

      const response = await createListTransaction(
        buildRequest("/api/cash-transactions", {
          token: s.userToken,
          method: "POST",
          body: { employeeId: s.employee.id, type, amount: 1000 },
        })
      );

      expect(response.status).toBe(404);
      expect(await db.cashTransaction.count({ where: { employeeId: s.employee.id } })).toBe(before);
      expect(await db.employeeCashAccount.findUnique({ where: { employeeId: s.employee.id } })).toBeNull();
    }
  );
});

describe("Editing cash advances (Plan-payroll.pdf §2 actions 3–4)", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await db.employee.update({
      where: { id: s.employee.id },
      data: {
        hireDate: new Date("2026-01-01"),
        baseSalaryMinor: toMinor(25000),
        workStartTime: "07:00",
        workEndTime: "18:00",
        breakMinutes: 60,
      },
    });
    await db.salaryHistory.create({
      data: {
        employeeId: s.employee.id,
        amountMinor: toMinor(25000),
        currency: "AFN",
        effectiveFrom: new Date("2026-01-01"),
      },
    });
  });

  async function junePayroll() {
    const { payroll } = await generatePayroll({
      employeeId: s.employee.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: TEST_ADMIN.id,
    });
    return payroll;
  }

  // Payroll only counts cash rows created inside the period, so the advance
  // has to be backdated into June like a real advance from that month.
  async function backdate(id: string) {
    await db.cashTransaction.update({
      where: { id },
      data: { createdAt: new Date("2026-06-10T10:00:00.000Z") },
    });
  }

  it("recalculates an unpaid payroll when the advance amount changes", async () => {
    const advance = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 30000,
    });
    await backdate(advance.id);

    const june = await junePayroll();
    const approved = await approvePayroll(june.id, TEST_ADMIN.id);
    expect(approved.status).toBe("APPROVED");
    expect(approved.totalPaidMinor).toBe(0);
    expect(approved.lines[0].paymentStatus).toBe("UNPAID");

    const { status, body } = await patchAdvance(s.adminToken, advance.id, {
      amount: 20000,
      note: "reduced after receipt",
    });
    expect(status).toBe(200);
    expect(body.payroll.recalculated).toContain(june.id);
    expect(body.payroll.adjustments).toHaveLength(0);
    expect(body.data.editedById).toBe(TEST_ADMIN.id);
    expect(body.data.editedAt).toBeTruthy();

    const after = await db.payroll.findUnique({
      where: { id: june.id },
      include: { lines: true },
    });
    expect(after!.status).toBe("NEEDS_RECALCULATION");
    expect(after!.lines[0].previousDebtMinor).toBe(toMinor(20000));
    expect(after!.lines[0].amountAlreadyReceivedMinor).toBe(toMinor(20000));

    const alloc = await db.payrollAdvanceAllocation.aggregate({
      _sum: { amountMinor: true },
      where: { payrollId: june.id },
    });
    expect(alloc._sum.amountMinor).toBe(toMinor(20000));

    const audit = await db.auditLog.findFirst({
      where: { entity: "CashTransaction", entityId: advance.id, action: "UPDATE" },
    });
    expect(audit).toBeTruthy();
    expect(audit!.details).toContain("amount");
  });

  it("posts an adjustment instead of touching a payroll that was already paid", async () => {
    const advance = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 10000,
    });
    await backdate(advance.id);

    const june = await junePayroll();
    await approvePayroll(june.id, TEST_ADMIN.id);
    // Payment is a separate action from approval (§2 action 6).
    const paid = await recordPayrollPayment(june.id, TEST_ADMIN.id, {
      paymentMethod: "CASH",
    });
    expect(paid!.status).toBe("PAID");
    expect(paid!.lines[0].paymentStatus).toBe("PAID");
    expect(paid!.totalPaidMinor).toBe(JUNE_GROSS - toMinor(10000));

    const { status, body } = await patchAdvance(s.adminToken, advance.id, {
      amount: 15000,
    });
    expect(status).toBe(200);
    expect(body.payroll.adjustments).toHaveLength(1);
    expect(body.payroll.recalculated).toHaveLength(0);

    const adjustment = await db.payrollAdjustment.findUnique({
      where: { id: body.payroll.adjustments[0] },
    });
    expect(adjustment!.kind).toBe("PREVIOUS_OVERPAYMENT_DEDUCTION");
    expect(adjustment!.amountMinor).toBe(toMinor(5000));
    expect(adjustment!.reason).toContain("Advance amount changed");
    expect(adjustment!.employeeId).toBe(s.employee.id);

    // Paid history is preserved: the payroll keeps its paid figures and the
    // recorded payment transaction is untouched.
    const after = await db.payroll.findUnique({ where: { id: june.id } });
    expect(after!.status).toBe("PAID");
    expect(after!.totalPaidMinor).toBe(JUNE_GROSS - toMinor(10000));

    const salaryPayment = await db.cashTransaction.count({
      where: { payrollId: june.id, type: "SALARY_PAYMENT" },
    });
    expect(salaryPayment).toBe(1);

    const auditEvent = await db.employeeAuditEvent.findFirst({
      where: { employeeId: s.employee.id, action: "ADVANCE_EDIT_ADJUSTMENT" },
    });
    expect(auditEvent).toBeTruthy();
  });

  it("refuses the edit from a user without cashAdvance:edit", async () => {
    const advance = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 1000,
    });
    const { status } = await patchAdvance(s.userToken, advance.id, { amount: 2000 });
    expect(status).toBe(403);
  });

  it("allows editing the due date without touching payroll", async () => {
    const advance = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 4000,
      dueDate: "2026-07-31",
    });
    const { status, body } = await patchAdvance(s.adminToken, advance.id, {
      dueDate: "2026-08-15",
    });
    expect(status).toBe(200);
    expect(body.payroll.recalculated).toHaveLength(0);
    expect(body.payroll.adjustments).toHaveLength(0);
    expect(new Date(body.data.dueDate).toISOString().slice(0, 10)).toBe("2026-08-15");
  });
});

describe("Deleting cash advances", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
  });

  it("rejects deleting an approved advance with 409", async () => {
    const advance = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 5000,
    });
    expect(advance.approvalStatus).toBe("APPROVED");

    const res = await DELETE(
      buildRequest(`/api/cash-transactions/${advance.id}`, {
        token: s.adminToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("cannot be deleted");

    expect(
      await db.cashTransaction.findUnique({ where: { id: advance.id } })
    ).toBeTruthy();
  });

  it("deletes an approved return with its audit and balance recomputation", async () => {
    const response = await createListTransaction(
      buildRequest("/api/cash-transactions", {
        token: s.adminToken,
        method: "POST",
        body: { employeeId: s.employee.id, type: "RETURN", amount: 5000 },
      })
    );
    expect(response.status).toBe(201);
    const transaction = (await response.json()).data;

    const before = await db.employeeCashAccount.findUniqueOrThrow({
      where: { employeeId: s.employee.id },
    });
    expect(before.currentBalance).toBe(-5000);

    const deleted = await DELETE(
      buildRequest(`/api/cash-transactions/${transaction.id}`, {
        token: s.adminToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: transaction.id }) }
    );
    expect(deleted.status).toBe(200);

    const after = await db.employeeCashAccount.findUniqueOrThrow({
      where: { employeeId: s.employee.id },
    });
    expect(after.currentBalance).toBe(0);
    expect(await db.cashTransaction.findUnique({ where: { id: transaction.id } })).toBeNull();
    expect(await db.auditLog.findFirst({
      where: { entity: "CashTransaction", entityId: transaction.id, action: "DELETE" },
    })).toBeTruthy();
  });

  it("blocks deleting a return linked to accounting entries and preserves the ledger link", async () => {
    const response = await createListTransaction(
      buildRequest("/api/cash-transactions", {
        token: s.adminToken,
        method: "POST",
        body: { employeeId: s.employee.id, type: "RETURN", amount: 2500 },
      })
    );
    expect(response.status).toBe(201);
    const transaction = (await response.json()).data;
    const entry = await db.accountingEntry.create({
      data: {
        type: "CASH_RETURN_TEST",
        amountMinor: toMinor(2500),
        description: "Cash return deletion guard regression",
        cashTransactionId: transaction.id,
      },
    });

    const res = await DELETE(
      buildRequest(`/api/cash-transactions/${transaction.id}`, {
        token: s.adminToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: transaction.id }) }
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("accounting entries");
    expect(await db.cashTransaction.findUnique({ where: { id: transaction.id } })).toBeTruthy();
    expect(await db.accountingEntry.findUnique({ where: { id: entry.id } })).toMatchObject({
      cashTransactionId: transaction.id,
      amountMinor: toMinor(2500),
    });
  });

  it("blocks deleting an advance allocated to payroll and preserves the allocation", async () => {
    const employee = await createUserOwnedEmployee();
    const advance = await issueAdvance(s.userToken, {
      employeeId: employee.id,
      amount: 5000,
    });
    expect(advance.approvalStatus).toBe("PENDING");

    const payroll = await db.payroll.create({
      data: {
        employeeId: employee.id,
        periodStart: new Date("2026-08-01"),
        periodEnd: new Date("2026-08-31"),
        createdById: TEST_ADMIN.id,
      },
    });
    const allocation = await db.payrollAdvanceAllocation.create({
      data: {
        payrollId: payroll.id,
        cashTransactionId: advance.id,
        amountMinor: toMinor(1500),
      },
    });

    const res = await DELETE(
      buildRequest(`/api/cash-transactions/${advance.id}`, {
        token: s.adminToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("allocated to payroll");
    expect(await db.cashTransaction.findUnique({ where: { id: advance.id } })).toBeTruthy();
    expect(await db.payrollAdvanceAllocation.findUnique({
      where: { id: allocation.id },
    })).toMatchObject({
      cashTransactionId: advance.id,
      payrollId: payroll.id,
      amountMinor: toMinor(1500),
    });
  });

  it("deletes a pending advance", async () => {
    const employee = await createUserOwnedEmployee();
    const advance = await issueAdvance(s.userToken, {
      employeeId: employee.id,
      amount: 5000,
    });
    expect(advance.approvalStatus).toBe("PENDING");

    const res = await DELETE(
      buildRequest(`/api/cash-transactions/${advance.id}`, {
        token: s.adminToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(res.status).toBe(200);
    expect(await db.cashTransaction.findUnique({ where: { id: advance.id } })).toBeNull();
    const audit = await db.auditLog.findFirst({
      where: { entity: "CashTransaction", entityId: advance.id, action: "DELETE" },
    });
    expect(audit).toBeTruthy();
  });
});

describe("Advance payment method (Plan-payroll.pdf §2 action 5)", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
  });

  it("records the payment, posts an accounting entry and debits the company wallet", async () => {
    const wallet = await companyWalletService.create({
      name: `Payroll Wallet ${Date.now()}`,
      type: "CASH",
      currency: "AFN",
      initialBalance: 50000,
      createdBy: TEST_ADMIN.id,
    });

    const res = await createListTransaction(
      buildRequest("/api/cash-transactions", {
        token: s.adminToken,
        method: "POST",
        body: {
          employeeId: s.employee.id,
          type: "ADVANCE",
          amount: 5000,
          paymentMethod: "COMPANY_WALLET",
          walletId: wallet.id,
        },
      })
    );
    expect(res.status).toBe(201);
    const txn = (await res.json()).data;

    expect(txn.paymentMethod).toBe("COMPANY_WALLET");
    expect(txn.paidAt).toBeTruthy();

    const refreshed = await db.wallet.findUnique({ where: { id: wallet.id } });
    expect(refreshed!.balance).toBe(45000);

    const walletTxn = await db.walletTransaction.findFirst({
      where: { walletId: wallet.id, type: "ADVANCE" },
    });
    expect(walletTxn).toBeTruthy();
    expect(walletTxn!.amount).toBeLessThan(0);

    const entry = await db.accountingEntry.findFirst({
      where: { cashTransactionId: txn.id, type: "ADVANCE_PAYMENT" },
    });
    expect(entry).toBeTruthy();
    expect(entry!.amountMinor).toBe(-toMinor(5000));
  });

  it("marks a cash advance paid on creation without a wallet entry", async () => {
    const txn = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 3000,
      paymentMethod: "CASH",
    });

    const stored = await db.cashTransaction.findUnique({ where: { id: txn.id } });
    expect(stored!.paymentMethod).toBe("CASH");
    expect(stored!.paidAt).toBeTruthy();

    const entry = await db.accountingEntry.findFirst({
      where: { cashTransactionId: txn.id, type: "ADVANCE_PAYMENT" },
    });
    expect(entry).toBeTruthy();
    expect(entry!.amountMinor).toBe(-toMinor(3000));
  });


  it("rejects an advance paid from a wallet assigned to a different employee", async () => {
    const foreignEmployee = await db.employee.create({
      data: {
        fullName: "Restricted Advance Wallet Employee",
        fatherName: "Test",
        phoneNumber: `071${Date.now().toString().slice(-7)}`,
        jobTitle: "Worker",
        department: "OPERATIONS",
        hireDate: new Date(),
        createdBy: TEST_ADMIN.id,
      },
    });
    const wallet = await db.wallet.create({
      data: {
        name: `Employee Restricted Advance Wallet ${Date.now()}`,
        employees: { create: { employeeId: foreignEmployee.id } },
      },
    });

    const response = await createListTransaction(
      buildRequest("/api/cash-transactions", {
        token: s.adminToken,
        method: "POST",
        body: {
          employeeId: s.employee.id,
          type: "ADVANCE",
          amount: 1000,
          paymentMethod: "COMPANY_WALLET",
          walletId: wallet.id,
        },
      })
    );

    expect(response.status).toBe(404);
    expect(await db.cashTransaction.count({
      where: { employeeId: s.employee.id, walletId: wallet.id, type: "ADVANCE" },
    })).toBe(0);
    expect(await db.walletTransaction.count({ where: { walletId: wallet.id } })).toBe(0);
  });

  it("rejects a company-wallet advance without a wallet", async () => {
    const res = await createListTransaction(
      buildRequest("/api/cash-transactions", {
        token: s.adminToken,
        method: "POST",
        body: {
          employeeId: s.employee.id,
          type: "ADVANCE",
          amount: 1000,
          paymentMethod: "COMPANY_WALLET",
        },
      })
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("requires a wallet");
  });
});

describe("Approving a pending advance", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
  });

  it("does not let an approver approve a cash transaction outside their record scope", async () => {
    const employee = await createUserOwnedEmployee();
    const advance = await issueAdvance(s.userToken, {
      employeeId: employee.id,
      amount: 5000,
    });
    const permission = await db.permission.findUnique({
      where: { name: "cashAdvance:approve" },
    });
    expect(permission).toBeTruthy();
    const previous = await db.userPermission.findUnique({
      where: {
        userId_permissionId: {
          userId: TEST_MANAGER.id,
          permissionId: permission!.id,
        },
      },
    });
    await db.userPermission.upsert({
      where: {
        userId_permissionId: {
          userId: TEST_MANAGER.id,
          permissionId: permission!.id,
        },
      },
      create: { userId: TEST_MANAGER.id, permissionId: permission!.id, granted: true },
      update: { granted: true },
    });

    try {
      const response = await APPROVE(
        buildRequest(`/api/approvals/cashTransaction/${advance.id}`, {
          token: s.managerToken,
          method: "POST",
          body: { action: "approve" },
        }),
        { params: Promise.resolve({ entity: "cashTransaction", id: advance.id }) }
      );
      expect(response.status).toBe(404);
      const unchanged = await db.cashTransaction.findUniqueOrThrow({
        where: { id: advance.id },
      });
      expect(unchanged.approvalStatus).toBe("PENDING");
      expect(unchanged.paidAt).toBeNull();
    } finally {
      if (previous) {
        await db.userPermission.update({
          where: {
            userId_permissionId: {
              userId: TEST_MANAGER.id,
              permissionId: permission!.id,
            },
          },
          data: { granted: previous.granted },
        });
      } else {
        await db.userPermission.deleteMany({
          where: { userId: TEST_MANAGER.id, permissionId: permission!.id },
        });
      }
    }
  });

  it("pays the advance once and does not double count the wallet balance", async () => {
    const employee = await createUserOwnedEmployee();
    const advance = await issueAdvance(s.userToken, {
      employeeId: employee.id,
      amount: 5000,
    });
    expect(advance.approvalStatus).toBe("PENDING");

    const res = await APPROVE(
      buildRequest(`/api/approvals/cashTransaction/${advance.id}`, {
        token: s.adminToken,
        method: "POST",
        body: { action: "approve" },
      }),
      { params: Promise.resolve({ entity: "cashTransaction", id: advance.id }) }
    );
    expect(res.status).toBe(200);

    const stored = await db.cashTransaction.findUnique({ where: { id: advance.id } });
    expect(stored!.approvalStatus).toBe("APPROVED");
    expect(stored!.paidAt).toBeTruthy();

    // +5000 owed by the employee — counted exactly once.
    const account = await db.employeeCashAccount.findUnique({
      where: { employeeId: employee.id },
    });
    expect(Math.round(account!.currentBalance * 100)).toBe(toMinor(5000));

    const debits = await db.cashTransaction.count({
      where: { employeeId: employee.id, type: "DEBIT" },
    });
    expect(debits).toBe(0);
  });
});


describe("Editing a paid advance keeps disbursement ledgers aligned", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
  });

  async function createWallet(initialBalance: number) {
    return companyWalletService.create({
      name: `Advance Edit Wallet ${Date.now()}-${Math.random()}`,
      type: "CASH",
      currency: "AFN",
      initialBalance,
      createdBy: TEST_ADMIN.id,
    });
  }

  it("adjusts the company wallet and accounting entry when the amount increases", async () => {
    const wallet = await createWallet(50000);
    const advance = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 5000,
      paymentMethod: "COMPANY_WALLET",
      walletId: wallet.id,
    });
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(45000);

    const { status } = await patchAdvance(s.adminToken, advance.id, { amount: 7000 });
    expect(status).toBe(200);

    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(43000);
    const walletEntries = await db.walletTransaction.aggregate({
      _sum: { amount: true },
      where: { walletId: wallet.id, type: "ADVANCE" },
    });
    expect(walletEntries._sum.amount).toBe(-7000);

    const entries = await db.accountingEntry.aggregate({
      _sum: { amountMinor: true },
      where: { cashTransactionId: advance.id, type: "ADVANCE_PAYMENT" },
    });
    expect(entries._sum.amountMinor).toBe(-toMinor(7000));

    const account = await db.employeeCashAccount.findUniqueOrThrow({
      where: { employeeId: s.employee.id },
    });
    expect(Math.round(account.currentBalance * 100)).toBe(toMinor(7000));
  });

  it("refunds the company wallet and reverses part of the accounting entry when the amount decreases", async () => {
    const wallet = await createWallet(50000);
    const advance = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 5000,
      paymentMethod: "COMPANY_WALLET",
      walletId: wallet.id,
    });

    const { status } = await patchAdvance(s.adminToken, advance.id, { amount: 3000 });
    expect(status).toBe(200);

    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(47000);
    const walletEntries = await db.walletTransaction.aggregate({
      _sum: { amount: true },
      where: { walletId: wallet.id, type: "ADVANCE" },
    });
    expect(walletEntries._sum.amount).toBe(-3000);

    const entries = await db.accountingEntry.aggregate({
      _sum: { amountMinor: true },
      where: { cashTransactionId: advance.id, type: "ADVANCE_PAYMENT" },
    });
    expect(entries._sum.amountMinor).toBe(-toMinor(3000));

    const account = await db.employeeCashAccount.findUniqueOrThrow({
      where: { employeeId: s.employee.id },
    });
    expect(Math.round(account.currentBalance * 100)).toBe(toMinor(3000));
  });

  it("rolls back the edit when the wallet cannot cover the increased advance", async () => {
    const wallet = await createWallet(5000);
    const advance = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 4000,
      paymentMethod: "COMPANY_WALLET",
      walletId: wallet.id,
    });

    const { status } = await patchAdvance(s.adminToken, advance.id, { amount: 6000 });
    expect(status).toBe(409);

    const stored = await db.cashTransaction.findUniqueOrThrow({ where: { id: advance.id } });
    expect(stored.amount).toBe(4000);
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(1000);
    const walletEntries = await db.walletTransaction.aggregate({
      _sum: { amount: true },
      where: { walletId: wallet.id, type: "ADVANCE" },
    });
    expect(walletEntries._sum.amount).toBe(-4000);
    const entries = await db.accountingEntry.aggregate({
      _sum: { amountMinor: true },
      where: { cashTransactionId: advance.id, type: "ADVANCE_PAYMENT" },
    });
    expect(entries._sum.amountMinor).toBe(-toMinor(4000));
    const account = await db.employeeCashAccount.findUniqueOrThrow({
      where: { employeeId: s.employee.id },
    });
    expect(Math.round(account.currentBalance * 100)).toBe(toMinor(4000));
  });

  it("rejects changing the payment method or wallet of a paid advance", async () => {
    const wallet = await createWallet(50000);
    const other = await createWallet(50000);
    const advance = await issueAdvance(s.adminToken, {
      employeeId: s.employee.id,
      amount: 5000,
      paymentMethod: "COMPANY_WALLET",
      walletId: wallet.id,
    });

    const { status } = await patchAdvance(s.adminToken, advance.id, {
      paymentMethod: "COMPANY_WALLET",
      walletId: other.id,
    });
    expect(status).toBe(400);
    const stored = await db.cashTransaction.findUniqueOrThrow({ where: { id: advance.id } });
    expect(stored.walletId).toBe(wallet.id);
    expect((await db.wallet.findUniqueOrThrow({ where: { id: other.id } })).balance).toBe(50000);
  });

  it("applies payment method/wallet edits to a pending advance before approval", async () => {
    const wallet = await createWallet(50000);
    const employee = await db.employee.create({
      data: {
        fullName: "Manager Pending Advance Employee",
        fatherName: "Test",
        phoneNumber: `072${Date.now().toString().slice(-7)}`,
        jobTitle: "Worker",
        department: "OPERATIONS",
        hireDate: new Date(),
        createdBy: TEST_MANAGER.id,
      },
    });
    const createdRes = await createListTransaction(
      buildRequest("/api/cash-transactions", {
        token: s.managerToken,
        method: "POST",
        body: {
          employeeId: employee.id,
          type: "ADVANCE",
          amount: 4000,
          paymentMethod: "CASH",
        },
      })
    );
    expect(createdRes.status).toBe(201);
    const pending = (await createdRes.json()).data as { id: string; approvalStatus: string };
    expect(pending.approvalStatus).toBe("PENDING");
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(50000);

    const { status, body } = await patchAdvance(s.managerToken, pending.id, {
      paymentMethod: "COMPANY_WALLET",
      walletId: wallet.id,
    });
    expect(status).toBe(200);
    expect(body.data.paymentMethod).toBe("COMPANY_WALLET");
    expect(body.data.walletId).toBe(wallet.id);
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(50000);

    const approveRes = await APPROVE(
      buildRequest(`/api/approvals/cashTransaction/${pending.id}`, {
        token: s.adminToken,
        method: "POST",
        body: { action: "approve" },
      }),
      { params: Promise.resolve({ entity: "cashTransaction", id: pending.id }) }
    );
    expect(approveRes.status).toBe(200);
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(46000);
    const entry = await db.accountingEntry.findFirst({
      where: { cashTransactionId: pending.id, type: "ADVANCE_PAYMENT" },
    });
    expect(entry!.walletId).toBe(wallet.id);
    expect(entry!.amountMinor).toBe(-toMinor(4000));
  });
});
