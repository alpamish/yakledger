import { POST } from "@/app/api/expenses/route";
import { PUT, DELETE } from "@/app/api/expenses/[id]/route";
import { POST as APPROVE } from "@/app/api/approvals/[entity]/[id]/route";
import { POST as BULK_DELETE } from "@/app/api/expenses/bulk-delete/route";
import { db } from "@/lib/db";
import { companyWalletService } from "@/services/company-wallet.service";
import { seedUsers, TEST_ADMIN, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;

beforeAll(async () => {
  tokens = await seedUsers();
});

async function createWallet(initial: number) {
  const wallet = await companyWalletService.create({
    name: `Test Wallet ${Date.now()}`,
    type: "CASH",
    currency: "AFN",
    initialBalance: initial,
    createdBy: TEST_ADMIN.id,
  });
  return wallet!;
}

function expenseBody(overrides: Record<string, unknown> = {}) {
  return {
    title: "Wallet Expense",
    category: "FUEL",
    amount: 100,
    paymentMethod: "CASH",
    paidTo: "Someone",
    paidBy: "Manager",
    expenseDate: new Date().toISOString(),
    ...overrides,
  };
}

const build = (token: string, path: string, method: string, body?: unknown) =>
  buildRequest(path, { token, method, body });

async function walletAccountBalance(employeeId: string): Promise<number | null> {
  const acc = await db.employeeCashAccount.findUnique({ where: { employeeId } });
  return acc?.currentBalance ?? null;
}

describe("Expense wallet deduction", () => {
  it("deducts from the company wallet on approved create and sets expense.walletId", async () => {
    const wallet = await createWallet(1000);
    const res = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({ walletId: wallet.id, deductFromWallet: false }))
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.walletId).toBe(wallet.id);

    const refreshed = await db.wallet.findUnique({ where: { id: wallet.id } });
    expect(refreshed!.balance).toBe(900);

    const txns = await db.walletTransaction.findMany({ where: { walletId: wallet.id, type: "EXPENSE" } });
    expect(txns).toHaveLength(1);
    expect(txns[0].amount).toBe(-100);
    expect(txns[0].expenseId).toBe(body.data.id);
  });

  it("fails the create when the company wallet cannot cover the expense", async () => {
    const wallet = await createWallet(50);
    const res = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({ walletId: wallet.id, deductFromWallet: false }))
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);

    const refreshed = await db.wallet.findUnique({ where: { id: wallet.id } });
    expect(refreshed!.balance).toBe(50);
    const expense = await db.expense.findFirst({
      where: { title: "Wallet Expense", walletId: wallet.id },
    });
    expect(expense).toBeNull();
  });

  it("deducts from the paying employee wallet by default (deductFromWallet true)", async () => {
    // Ensure the employee has an account with a known starting balance.
    await db.employeeCashAccount.upsert({
      where: { employeeId: tokens.employee.id },
      update: {},
      create: { employeeId: tokens.employee.id },
    });
    const before = (await walletAccountBalance(tokens.employee.id)) ?? 0;
    const res = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({ paidById: tokens.employee.id }))
    );
    expect(res.status).toBe(201);
    // Balance drops by the expense amount (derived from the expense, not a DEBIT).
    const after = (await walletAccountBalance(tokens.employee.id)) ?? 0;
    expect(after).toBe(before - 100);
    // No DEBIT cash transaction is created anymore.
    const debits = await db.cashTransaction.count({
      where: { employeeId: tokens.employee.id, type: "DEBIT" },
    });
    expect(debits).toBe(0);
  });

  it("skips the employee wallet deduction when deductFromWallet is false", async () => {
    await db.employeeCashAccount.upsert({
      where: { employeeId: tokens.employee.id },
      update: {},
      create: { employeeId: tokens.employee.id },
    });
    const before = (await walletAccountBalance(tokens.employee.id)) ?? 0;
    const res = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        paidById: tokens.employee.id,
        deductFromWallet: false,
      }))
    );
    expect(res.status).toBe(201);
    const after = (await walletAccountBalance(tokens.employee.id)) ?? 0;
    expect(after).toBe(before);
  });

  it("adjusts the company wallet when an approved expense amount is updated", async () => {
    const wallet = await createWallet(1000);
    const created = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        deductFromWallet: false,
        title: "Wallet Update",
        amount: 100,
      }))
    );
    const expense = (await created.json()).data as { id: string };

    const res = await PUT(
      build(tokens.adminToken, `/api/expenses/${expense.id}`, "PUT", { amount: 150 }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(res.status).toBe(200);

    const refreshed = await db.wallet.findUnique({ where: { id: wallet.id } });
    expect(refreshed!.balance).toBe(850);
  });

  it("credits the company wallet back when an approved expense is deleted", async () => {
    const wallet = await createWallet(1000);
    const created = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        deductFromWallet: false,
        title: "Wallet Delete",
      }))
    );
    const expense = (await created.json()).data as { id: string };

    const res = await DELETE(
      build(tokens.adminToken, `/api/expenses/${expense.id}`, "DELETE"),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(res.status).toBe(200);

    const refreshed = await db.wallet.findUnique({ where: { id: wallet.id } });
    expect(refreshed!.balance).toBe(1000);
  });

  it("blocks deleting an expense linked to an accounting entry and preserves the ledger link", async () => {
    const wallet = await createWallet(1000);
    const created = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        deductFromWallet: false,
        title: "Ledger-linked expense",
        amount: 125,
      }))
    );
    expect(created.status).toBe(201);
    const expense = (await created.json()).data as { id: string };
    const entry = await db.accountingEntry.create({
      data: {
        type: "EXPENSE_DELETE_GUARD_TEST",
        amountMinor: 12500,
        description: "Expense deletion ledger-link regression",
        expenseId: expense.id,
      },
    });

    const res = await DELETE(
      build(tokens.adminToken, `/api/expenses/${expense.id}`, "DELETE"),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/accounting entries/);
    expect(await db.expense.findUnique({ where: { id: expense.id } })).not.toBeNull();
    expect(await db.accountingEntry.findUnique({ where: { id: entry.id } })).toMatchObject({
      expenseId: expense.id,
      amountMinor: 12500,
    });
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(875);
  });

  it("skips accounting-linked expenses during bulk deletion and preserves the ledger link", async () => {
    const created = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        title: "Bulk ledger-linked expense",
        amount: 75,
        paidById: tokens.employee.id,
        deductFromWallet: false,
      }))
    );
    expect(created.status).toBe(201);
    const expense = (await created.json()).data as { id: string };
    const entry = await db.accountingEntry.create({
      data: {
        type: "EXPENSE_BULK_DELETE_GUARD_TEST",
        amountMinor: 7500,
        description: "Bulk expense deletion ledger-link regression",
        expenseId: expense.id,
      },
    });

    const res = await BULK_DELETE(
      build(tokens.adminToken, "/api/expenses/bulk-delete", "POST", {
        ids: [expense.id],
      })
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ deletedCount: 0, skipped: 1 });
    expect(await db.expense.findUnique({ where: { id: expense.id } })).not.toBeNull();
    expect(await db.accountingEntry.findUnique({ where: { id: entry.id } })).toMatchObject({
      expenseId: expense.id,
      amountMinor: 7500,
    });
  });

  it("deducts from the company wallet when a pending expense is approved", async () => {
    const wallet = await createWallet(1000);
    // A non-admin creates the expense → PENDING.
    const created = await POST(
      build(tokens.managerToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        deductFromWallet: false,
        title: "Wallet Approve",
      }))
    );
    expect(created.status).toBe(201);
    const expense = (await created.json()).data as { id: string; approvalStatus: string };
    expect(expense.approvalStatus).toBe("PENDING");

    const res = await APPROVE(
      build(tokens.adminToken, "/api/approvals/expense/approve", "POST", { action: "approve" }),
      { params: Promise.resolve({ entity: "expense", id: expense.id }) }
    );
    expect(res.status).toBe(200);

    const refreshed = await db.wallet.findUnique({ where: { id: wallet.id } });
    expect(refreshed!.balance).toBe(900);
    const txns = await db.walletTransaction.findMany({ where: { walletId: wallet.id, type: "EXPENSE" } });
    expect(txns).toHaveLength(1);
    expect(txns[0].expenseId).toBe(expense.id);
  });

  it("applies only one wallet deduction when a pending expense is approved concurrently", async () => {
    const wallet = await createWallet(1000);
    const created = await POST(
      build(tokens.managerToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        deductFromWallet: false,
        title: "Concurrent Approve",
        amount: 120,
      }))
    );
    expect(created.status).toBe(201);
    const expense = (await created.json()).data as { id: string; approvalStatus: string };
    expect(expense.approvalStatus).toBe("PENDING");

    const approve = () =>
      APPROVE(
        build(tokens.adminToken, "/api/approvals/expense/approve", "POST", { action: "approve" }),
        { params: Promise.resolve({ entity: "expense", id: expense.id }) }
      );
    const results = await Promise.all([approve(), approve()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);

    const refreshed = await db.wallet.findUnique({ where: { id: wallet.id } });
    expect(refreshed!.balance).toBe(880);
    const txns = await db.walletTransaction.findMany({
      where: { walletId: wallet.id, type: "EXPENSE", expenseId: expense.id },
    });
    expect(txns).toHaveLength(1);
    expect(txns[0].amount).toBe(-120);
  });

  it("rejects creating an expense with both a company wallet and employee wallet deduction", async () => {
    const wallet = await createWallet(1000);
    const res = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        paidById: tokens.employee.id,
        deductFromWallet: true,
      }))
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/not both/);
  });

  it("rejects updating an expense to set both a company wallet and employee wallet deduction", async () => {
    const wallet = await createWallet(1000);
    const created = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        title: "Mutual Exclusive",
        deductFromWallet: false,
      }))
    );
    expect(created.status).toBe(201);
    const expense = (await created.json()).data as { id: string };

    // Try to enable the employee deduction while a company wallet is set.
    const res = await PUT(
      build(tokens.adminToken, `/api/expenses/${expense.id}`, "PUT", { deductFromWallet: true }),
      { params: Promise.resolve({ id: expense.id }) }
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/not both/);
  });
});


async function holdWalletLock(walletId: string) {
  let markLocked!: () => void;
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holder = db.$transaction(async (tx) => {
    await tx.$executeRaw`
      UPDATE "Wallet" SET "balance" = "balance" WHERE "id" = ${walletId}
    `;
    markLocked();
    await gate;
  });
  await locked;
  return {
    release: () => release(),
    done: holder,
  };
}

async function waitForLockWaiters(count: number) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const rows = await db.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n
      FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
    `;
    if ((rows[0]?.n ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${count} lock waiters`);
}

describe("Expense wallet mutation concurrency", () => {
  it("applies only one wallet delta when an approved expense is edited concurrently", async () => {
    const wallet = await createWallet(1000);
    const created = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        deductFromWallet: false,
        title: "Concurrent Edit",
        amount: 100,
      }))
    );
    const expense = (await created.json()).data as { id: string };
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(900);

    const lock = await holdWalletLock(wallet.id);
    const edit = () =>
      PUT(
        build(tokens.adminToken, `/api/expenses/${expense.id}`, "PUT", { amount: 200 }),
        { params: Promise.resolve({ id: expense.id }) }
      );
    const pending = Promise.all([edit(), edit()]);
    await waitForLockWaiters(2);
    lock.release();
    const results = await pending;
    await lock.done;

    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const stored = await db.expense.findUniqueOrThrow({ where: { id: expense.id } });
    expect(stored.amount).toBe(200);
    const refreshed = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(refreshed.balance).toBe(800);
    const deductions = await db.walletTransaction.aggregate({
      _sum: { amount: true },
      where: { walletId: wallet.id, type: "EXPENSE", expenseId: expense.id },
    });
    expect(deductions._sum.amount).toBe(-200);
  });

  it("refunds only once when the same approved expense is deleted concurrently", async () => {
    const wallet = await createWallet(1000);
    const created = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        deductFromWallet: false,
        title: "Concurrent Delete",
        amount: 100,
      }))
    );
    const expense = (await created.json()).data as { id: string };
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(900);

    const lock = await holdWalletLock(wallet.id);
    const remove = () =>
      DELETE(
        build(tokens.adminToken, `/api/expenses/${expense.id}`, "DELETE"),
        { params: Promise.resolve({ id: expense.id }) }
      );
    const pending = Promise.all([remove(), remove()]);
    await waitForLockWaiters(2);
    lock.release();
    const results = await pending;
    await lock.done;

    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await db.expense.findUnique({ where: { id: expense.id } })).toBeNull();
    const refreshed = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(refreshed.balance).toBe(1000);
    expect(
      await db.walletTransaction.count({
        where: { walletId: wallet.id, type: "REVERSAL" },
      })
    ).toBe(1);
  });

  it("refunds only once when the same approved expense is bulk-deleted concurrently", async () => {
    const wallet = await createWallet(1000);
    const created = await POST(
      build(tokens.adminToken, "/api/expenses", "POST", expenseBody({
        walletId: wallet.id,
        deductFromWallet: false,
        title: "Concurrent Bulk Delete",
        amount: 100,
      }))
    );
    const expense = (await created.json()).data as { id: string };
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(900);

    const lock = await holdWalletLock(wallet.id);
    const remove = () =>
      BULK_DELETE(
        build(tokens.adminToken, "/api/expenses/bulk-delete", "POST", {
          ids: [expense.id],
        })
      );
    const pending = Promise.all([remove(), remove()]);
    await waitForLockWaiters(2);
    lock.release();
    const results = await pending;
    await lock.done;

    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const bodies = await Promise.all(results.map((r) => r.json()));
    expect(bodies.reduce((sum, body) => sum + body.data.deletedCount, 0)).toBe(1);
    expect(await db.expense.findUnique({ where: { id: expense.id } })).toBeNull();
    const refreshed = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(refreshed.balance).toBe(1000);
    expect(
      await db.walletTransaction.count({
        where: { walletId: wallet.id, type: "REVERSAL" },
      })
    ).toBe(1);
  });
});
