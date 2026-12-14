// Phase B.3 §2 — PostgreSQL regression for the employee wallet ledger.
//
// `walletService.getFilteredLedger` merges four event sources (CashTransaction,
// Expense, Transfer out, Transfer in) into one UNION in raw SQL. On PostgreSQL
// `CashTransaction.type` is a real enum while the Expense/Transfer branches
// contributed plain text literals, so the UNION failed to type-check and the
// endpoint returned 500. This suite pins the fix (`CAST(ct.type AS TEXT)`) and
// the financial invariants: sign convention, running balance, ordering,
// pagination, type and case-insensitive search filters.
import { describe, expect, it, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN } from "../helpers";
import { walletService } from "@/services/wallet.service";

const uniq = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

let employeeId: string;
let counterpartyId: string;

async function makeEmployee(fullName: string): Promise<string> {
  const emp = await db.employee.create({
    data: {
      fullName,
      fatherName: "Ledger",
      phoneNumber: `070${Math.floor(Math.random() * 1e7)}`,
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date("2026-01-01"),
      createdBy: TEST_ADMIN.id,
    },
  });
  return emp.id;
}

beforeAll(async () => {
  await seedUsers();
  employeeId = await makeEmployee("Ledger Subject");
  counterpartyId = await makeEmployee("Ledger Counterparty");
});

describe("PostgreSQL wallet ledger (getFilteredLedger / getLedger)", () => {
  it("unions cash, expense and transfer rows without a type error", async () => {
    const employee = await makeEmployee(`Union ${uniq()}`);

    // 1) Cash advance → positive (increases what the employee owes).
    await db.cashTransaction.create({
      data: {
        employeeId: employee,
        type: "ADVANCE",
        amount: 1000,
        approvalStatus: "APPROVED",
        createdBy: TEST_ADMIN.id,
        createdAt: new Date("2026-03-01T09:00:00Z"),
      },
    });

    // 2) Expense paid by the employee → negative.
    await db.expense.create({
      data: {
        title: "Fuel top-up",
        category: "FUEL",
        amount: 120,
        paymentMethod: "CASH",
        paidTo: "Station",
        paidBy: "Employee",
        expenseDate: new Date("2026-03-02T10:00:00Z"),
        approvalStatus: "APPROVED",
        paidById: employee,
        createdBy: TEST_ADMIN.id,
      },
    });

    // 3) Transfer out → negative.
    await db.transfer.create({
      data: {
        fromEmployeeId: employee,
        toEmployeeId: counterpartyId,
        amount: 200,
        approvalStatus: "APPROVED",
        createdBy: TEST_ADMIN.id,
      },
    });

    const page = await walletService.getFilteredLedger(employee);
    expect(page.total).toBe(3);
    expect(page.ledger).toHaveLength(3);

    const types = page.ledger.map((entry) => entry.type).sort();
    expect(types).toEqual(["ADVANCE", "EXPENSE", "TRANSFER"]);

    // Signs: advance positive, expense and transfer-out negative.
    const advance = page.ledger.find((e) => e.type === "ADVANCE")!;
    const expense = page.ledger.find((e) => e.type === "EXPENSE")!;
    const transfer = page.ledger.find((e) => e.type === "TRANSFER")!;
    expect(advance.amount).toBe(1000);
    expect(expense.amount).toBe(-120);
    expect(transfer.amount).toBe(-200);

    // Running balance accumulates in event order: 1000, then -120, then -200.
    const ordered = page.ledger;
    expect(ordered[ordered.length - 1].runningBalance).toBe(680);
  });

  it("preserves the running balance when a later page is fetched", async () => {
    const employee = await makeEmployee(`Paging ${uniq()}`);
    for (let i = 1; i <= 5; i += 1) {
      await db.cashTransaction.create({
        data: {
          employeeId: employee,
          type: "ADVANCE",
          amount: 100,
          approvalStatus: "APPROVED",
          note: `A${i}`,
          createdBy: TEST_ADMIN.id,
          createdAt: new Date(`2026-03-0${i}T10:00:00Z`),
        },
      });
    }

    const first = await walletService.getFilteredLedger(employee, { page: 1, pageSize: 2 });
    const second = await walletService.getFilteredLedger(employee, { page: 2, pageSize: 2 });

    expect(first.total).toBe(5);
    expect(first.ledger).toHaveLength(2);
    expect(second.ledger).toHaveLength(2);

    // Running balance is computed over the whole ledger, not the page slice.
    expect(second.ledger[0].runningBalance).toBe(300);
    expect(second.ledger[1].runningBalance).toBe(400);
  });

  it("filters by type and searches case-insensitively", async () => {
    const employee = await makeEmployee(`Filter ${uniq()}`);
    await db.cashTransaction.create({
      data: {
        employeeId: employee,
        type: "ADVANCE",
        amount: 300,
        approvalStatus: "APPROVED",
        note: "Advance for fuel",
        createdBy: TEST_ADMIN.id,
      },
    });
    await db.cashTransaction.create({
      data: {
        employeeId: employee,
        type: "RETURN",
        amount: 50,
        approvalStatus: "APPROVED",
        note: "Returned cash",
        createdBy: TEST_ADMIN.id,
      },
    });

    const advancesOnly = await walletService.getFilteredLedger(employee, { type: "ADVANCE" });
    expect(advancesOnly.ledger.map((e) => e.type)).toEqual(["ADVANCE"]);

    // PG `LOWER(description) LIKE` makes the search case-insensitive.
    const search = await walletService.getFilteredLedger(employee, { search: "FUEL" });
    expect(search.total).toBe(1);
    expect(search.ledger[0].type).toBe("ADVANCE");
  });

  it("getLedgerSummary returns the canonical wallet totals", async () => {
    const employee = await makeEmployee(`Summary ${uniq()}`);
    await db.cashTransaction.create({
      data: {
        employeeId: employee,
        type: "ADVANCE",
        amount: 900,
        approvalStatus: "APPROVED",
        createdBy: TEST_ADMIN.id,
      },
    });
    await db.cashTransaction.create({
      data: {
        employeeId: employee,
        type: "RETURN",
        amount: 150,
        approvalStatus: "APPROVED",
        createdBy: TEST_ADMIN.id,
      },
    });
    await db.expense.create({
      data: {
        title: "Materials",
        category: "MATERIALS",
        amount: 250,
        paymentMethod: "CASH",
        paidTo: "Supplier",
        paidBy: "Employee",
        expenseDate: new Date("2026-03-03T09:00:00Z"),
        approvalStatus: "APPROVED",
        paidById: employee,
        createdBy: TEST_ADMIN.id,
      },
    });
    await db.transfer.create({
      data: {
        fromEmployeeId: counterpartyId,
        toEmployeeId: employee,
        amount: 75,
        approvalStatus: "APPROVED",
        createdBy: TEST_ADMIN.id,
      },
    });

    const summary = await walletService.getLedgerSummary(employee);
    expect(summary.totalAdvances).toBe(900);
    expect(summary.totalReturns).toBe(150);
    expect(summary.totalExpenseSpend).toBe(250);
    expect(summary.transfersIn).toBe(75);
    expect(summary.transfersOut).toBe(0);
  });
});
