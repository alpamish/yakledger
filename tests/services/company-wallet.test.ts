import { describe, it, expect, beforeEach } from "vitest";
import { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { companyWalletService } from "@/services/company-wallet.service";

async function makeUser(role: Role, email: string) {
  return db.user.create({ data: { email, name: email, password: "x", role } });
}

describe("Company wallet service", () => {
  let user: any;

  beforeEach(async () => {
    user = await makeUser("MANAGER", `wallet-svc-${Date.now()}-${Math.random()}@t.co`);
  });

  it("creates a wallet and seeds its balance from the initial amount", async () => {
    const wallet = await companyWalletService.create({
      name: "Main Bank",
      type: "BANK",
      currency: "AFN",
      initialBalance: 50000,
      createdBy: user.id,
    });
    expect(wallet.name).toBe("Main Bank");
    expect(wallet.balance).toBe(50000);
    expect(wallet.isActive).toBe(true);
  });

  it("keeps the balance derived from the transaction ledger", async () => {
    const wallet = await companyWalletService.create({
      name: "Cash",
      currency: "AFN",
      initialBalance: 10000,
      createdBy: user.id,
    });
    await companyWalletService.fund(wallet.id, 5000, user.id, "top up");
    await companyWalletService.adjust(wallet.id, -2000, user.id, "correction");
    await companyWalletService.recomputeBalance(wallet.id);

    const after = await companyWalletService.get(wallet.id);
    expect(after!.balance).toBe(13000);
  });

  it("transfers money between wallets", async () => {
    const a = await companyWalletService.create({
      name: "A",
      currency: "AFN",
      initialBalance: 10000,
      createdBy: user.id,
    });
    const b = await companyWalletService.create({
      name: "B",
      currency: "AFN",
      initialBalance: 0,
      createdBy: user.id,
    });

    await companyWalletService.transfer(a.id, b.id, 4000, user.id, "move");

    expect((await companyWalletService.get(a.id))!.balance).toBe(6000);
    expect((await companyWalletService.get(b.id))!.balance).toBe(4000);
  });

  it("rejects a transfer that exceeds the source balance", async () => {
    const a = await companyWalletService.create({
      name: "A",
      currency: "AFN",
      initialBalance: 100,
      createdBy: user.id,
    });
    const b = await companyWalletService.create({
      name: "B",
      currency: "AFN",
      initialBalance: 0,
      createdBy: user.id,
    });

    await expect(
      companyWalletService.transfer(a.id, b.id, 1000, user.id, "nope")
    ).rejects.toThrow(/Insufficient balance/);
  });


  it("serializes concurrent debits so a wallet cannot be overspent", async () => {
    const wallet = await companyWalletService.create({
      name: `Concurrent debit ${Date.now()}`,
      currency: "AFN",
      initialBalance: 10000,
      createdBy: user.id,
    });

    const attempts = await Promise.allSettled([
      db.$transaction((tx) =>
        companyWalletService.deductForAdvance(tx, wallet.id, 7000, user.id, "first concurrent debit")
      ),
      db.$transaction((tx) =>
        companyWalletService.deductForAdvance(tx, wallet.id, 7000, user.id, "second concurrent debit")
      ),
    ]);

    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(1);

    const stored = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    const ledger = await db.walletTransaction.aggregate({
      _sum: { amount: true },
      where: { walletId: wallet.id },
    });
    expect(stored.balance).toBe(3000);
    expect(ledger._sum?.amount ?? 0).toBe(3000);
  });

  it("serializes concurrent batch expense debits so a wallet cannot be overspent", async () => {
    const wallet = await companyWalletService.create({
      name: `Concurrent batch debit ${Date.now()}`,
      currency: "AFN",
      initialBalance: 10000,
      createdBy: user.id,
    });
    const expense = await db.expense.create({
      data: {
        title: "Concurrent batch expense",
        category: "MISCELLANEOUS",
        amount: 7000,
        paymentMethod: "CASH",
        paidTo: "Vendor",
        paidBy: "Company",
        expenseDate: new Date(),
        createdBy: user.id,
        approvalStatus: "APPROVED",
      },
    });

    const batch = () =>
      db.$transaction((tx) =>
        companyWalletService.deductForExpenses(
          tx,
          wallet.id,
          [{ amount: 7000, expenseId: expense.id, note: "batch" }],
          user.id
        )
      );
    const attempts = await Promise.allSettled([batch(), batch()]);

    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(1);

    const stored = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    const ledger = await db.walletTransaction.aggregate({
      _sum: { amount: true },
      where: { walletId: wallet.id },
    });
    expect(stored.balance).toBe(3000);
    expect(ledger._sum?.amount ?? 0).toBe(3000);
  });

  it("serializes balance recomputation with concurrent ledger writes", async () => {
    const wallet = await companyWalletService.create({
      name: `Recompute race ${Date.now()}`,
      currency: "AFN",
      initialBalance: 1000,
      createdBy: user.id,
    });

    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let releaseWriter!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });

    const writer = db.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE "Wallet" SET "balance" = "balance" WHERE "id" = ${wallet.id}
      `;
      await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          type: "ADJUSTMENT",
          amount: -500,
          note: "concurrent write",
          createdBy: user.id,
        },
      });
      markLocked();
      await gate;
    });
    await locked;

    const recompute = companyWalletService.recomputeBalance(wallet.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    releaseWriter();
    await Promise.all([writer, recompute]);

    const stored = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    const ledger = await db.walletTransaction.aggregate({
      _sum: { amount: true },
      where: { walletId: wallet.id },
    });
    expect(stored.balance).toBe(500);
    expect(ledger._sum?.amount ?? 0).toBe(500);
  });

  it("lists only active wallets in listActive", async () => {
    const a = await companyWalletService.create({
      name: "A",
      currency: "AFN",
      createdBy: user.id,
    });
    const b = await companyWalletService.create({
      name: "B",
      currency: "AFN",
      createdBy: user.id,
    });
    await companyWalletService.setActive(b.id, false);

    const active = await companyWalletService.listActive();
    const ids = active.map((w) => w.id);
    expect(ids).toContain(a.id);
    expect(ids).not.toContain(b.id);
  });
});