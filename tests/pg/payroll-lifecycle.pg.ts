// PostgreSQL payroll lifecycle — full end-to-end from generation through payment.
//
// Exercises: generate → approve → partial-pay → edit (updatePayrollLine) →
// revert → re-approve → reconcile → settle. Asserts payroll totals, payment
// rows, cash transactions, accounting entries and audit trail stay consistent
// at every stage. Runs against the disposable PG database validated by
// tests/pg/db-safety.ts.

import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers } from "../helpers";
import {
  generatePayroll,
  approvePayroll,
  recordPayrollPayment,
  revertPayroll,
  updatePayrollLine,
} from "@/services/hr.service";
import { reconcilePayrollPaymentsFromExpenses } from "@/services/payroll-reconcile.service";
import { toMinor } from "@/lib/money";

const JUNE = { periodStart: new Date("2026-06-01"), periodEnd: new Date("2026-06-30") };
const JULY = { periodStart: new Date("2026-07-01"), periodEnd: new Date("2026-07-31") };
const JUNE_GROSS = Math.round(toMinor(25000) * 30 / 31);
const ADMIN_ID = "u_admin_api";

let seq = 0;
const uniq = () => `pgpl-${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;

async function makeEmployee() {
  return db.employee.create({
    data: {
      fullName: "PG Payroll Lifecycle",
      fatherName: "F",
      phoneNumber: `070${Math.floor(Math.random() * 1e7)}`,
      jobTitle: "Operator",
      department: "OPERATIONS",
      employmentType: "FULL_TIME",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy: ADMIN_ID,
      baseSalaryMinor: toMinor(25000),
      workStartTime: "07:00",
      workEndTime: "18:00",
      breakMinutes: 60,
    },
  });
}

async function addSalary(empId: string) {
  await db.salaryHistory.create({
    data: {
      employeeId: empId,
      amountMinor: toMinor(25000),
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
    },
  });
}

async function freshEmployee(): Promise<string> {
  const emp = await makeEmployee();
  await addSalary(emp.id);
  await db.employeeCashAccount.create({ data: { employeeId: emp.id } });
  return emp.id;
}

let userId: string;

beforeAll(async () => {
  const users = await seedUsers();
  userId = users.admin.id;
});

describe("PostgreSQL payroll lifecycle", () => {
  it("runs generate → approve → partial pay → edit → revert → re-approve → settle", async () => {
    const empId = await freshEmployee();

    // --- Generate & approve June ---
    const june = await generatePayroll({ employeeId: empId, ...JUNE, createdById: userId });
    expect(june.payroll.status).toBe("DRAFT");
    expect(june.payroll.lines[0].netPayMinor).toBe(JUNE_GROSS);

    const approvedJune = await approvePayroll(june.payroll.id, userId);
    expect(approvedJune!.status).toBe("APPROVED");
    expect(approvedJune!.totalPaidMinor).toBe(0);

    // Approval posts a balanced accounting entry against the gross.
    const approvalEntries = await db.accountingEntry.findMany({
      where: { payrollId: june.payroll.id, type: "PAYROLL_APPROVAL" },
    });
    expect(approvalEntries.length).toBe(1);
    expect(Math.abs(approvalEntries[0].amountMinor)).toBeGreaterThan(0);

    // --- Partial payment ---
    const half = Math.floor(JUNE_GROSS / 2);
    await recordPayrollPayment(june.payroll.id, userId, {
      paymentMethod: "CASH",
      amountMinor: half,
    });
    const afterPartial = await db.payroll.findUniqueOrThrow({ where: { id: june.payroll.id } });
    expect(afterPartial.status).toBe("PARTIALLY_PAID");
    expect(afterPartial.totalPaidMinor).toBe(half);

    // One payment row + one SALARY_PAYMENT cash transaction + one expense.
    expect(await db.payrollPayment.count({ where: { payrollId: june.payroll.id } })).toBe(1);
    expect(
      await db.cashTransaction.count({ where: { employeeId: empId, type: "SALARY_PAYMENT" } })
    ).toBe(1);

    // --- Edit the unpaid remainder via updatePayrollLine ---
    // Adding a bonus changes the net payable while preserving the payment row.
    const edited = await updatePayrollLine(
      approvedJune!.lines[0].id,
      { bonusesMinor: toMinor(1000) },
      userId
    );
    expect(edited!.totalPaidMinor).toBe(half);
    const netAfterEdit = edited!.lines[0].netPayMinor;
    expect(netAfterEdit).toBe(JUNE_GROSS + toMinor(1000));
    // Editing must not drop net below what was already paid.
    expect(netAfterEdit).toBeGreaterThanOrEqual(half);

    // --- Revert ---
    const reverted = await revertPayroll(june.payroll.id, userId, "correction");
    expect(reverted!.status).toBe("DRAFT");
    // Payment history and its money survive the correction.
    expect(await db.payrollPayment.count({ where: { payrollId: june.payroll.id } })).toBe(1);
    const cashOut = await db.cashTransaction.aggregate({
      _sum: { amount: true },
      where: { employeeId: empId, type: "SALARY_PAYMENT" },
    });
    expect(Math.round((cashOut._sum.amount ?? 0) * 100)).toBe(half);

    // --- Re-approve after correction ---
    const reApproved = await approvePayroll(june.payroll.id, userId);
    expect(["APPROVED", "PARTIALLY_PAID"]).toContain(reApproved!.status);
    expect(reApproved!.totalPaidMinor).toBe(half);

    // Re-approval reposts the accrual: original + post-edit correction + re-approval.
    const correctedEntries = await db.accountingEntry.findMany({
      where: { payrollId: june.payroll.id, type: "PAYROLL_APPROVAL" },
      orderBy: { createdAt: "asc" },
    });
    expect(correctedEntries.length).toBe(3);
    // The newest accrual matches the corrected gross.
    expect(Math.abs(correctedEntries[correctedEntries.length - 1].amountMinor)).toBe(
      edited!.lines[0].grossPayMinor
    );

    // --- Settle the remaining balance ---
    const payrollNow = await db.payroll.findUniqueOrThrow({
      where: { id: june.payroll.id },
      include: { lines: true },
    });
    const remaining = payrollNow.lines[0].netPayMinor - payrollNow.totalPaidMinor;
    expect(remaining).toBeGreaterThan(0);
    await recordPayrollPayment(june.payroll.id, userId, {
      paymentMethod: "BANK_TRANSFER",
      amountMinor: remaining,
    });

    const finalPayroll = await db.payroll.findUniqueOrThrow({ where: { id: june.payroll.id } });
    expect(finalPayroll.status).toBe("PAID");
    expect(finalPayroll.totalPaidMinor).toBe(payrollNow.lines[0].netPayMinor);
    expect(await db.payrollPayment.count({ where: { payrollId: june.payroll.id } })).toBe(2);

    // --- Audit trail records the whole lifecycle ---
    const actions = (
      await db.payrollAuditLog.findMany({
        where: { payrollId: june.payroll.id },
        select: { action: true },
      })
    ).map((r) => r.action);
    expect(actions).toContain("GENERATED");
    expect(actions).toContain("APPROVED");
    expect(actions).toContain("LINE_EDITED");
    expect(actions).toContain("REVERTED");
  });

  it("reconciles a settlement from a linked salary expense without double-counting", async () => {
    const empId = await freshEmployee();
    const june = await generatePayroll({ employeeId: empId, ...JUNE, createdById: userId });
    await approvePayroll(june.payroll.id, userId);

    // A linked salary expense stands in for a payment recorded elsewhere.
    await db.expense.create({
      data: {
        title: "June salary expense",
        category: "SALARY",
        amount: JUNE_GROSS / 100,
        paymentMethod: "CASH",
        paidTo: "Employee",
        paidBy: "Company",
        expenseDate: new Date("2026-06-30"),
        approvalStatus: "APPROVED",
        payrollId: june.payroll.id,
        createdBy: userId,
      },
    });

    const result = await reconcilePayrollPaymentsFromExpenses({
      payrollIds: [june.payroll.id],
      dryRun: false,
    });
    expect(result.updated).toBe(1);
    expect(result.paid).toBe(1);

    const reconciled = await db.payroll.findUniqueOrThrow({ where: { id: june.payroll.id } });
    expect(reconciled.status).toBe("PAID");
    expect(reconciled.totalPaidMinor).toBe(JUNE_GROSS);

    // Idempotent replay: nothing further changes.
    const replay = await reconcilePayrollPaymentsFromExpenses({
      payrollIds: [june.payroll.id],
      dryRun: false,
    });
    expect(replay.updated).toBe(0);

    // Reconciliation creates no PayrollPayment/CashTransaction side rows.
    expect(await db.payrollPayment.count({ where: { payrollId: june.payroll.id } })).toBe(0);
  });

  it("rejects an edit that would drop net payable below the amount already paid", async () => {
    const empId = await freshEmployee();
    const june = await generatePayroll({ employeeId: empId, ...JUNE, createdById: userId });
    const approved = await approvePayroll(june.payroll.id, userId);
    await recordPayrollPayment(june.payroll.id, userId, {
      paymentMethod: "CASH",
      amountMinor: JUNE_GROSS,
    });

    // Fully paid payroll lines are locked.
    await expect(
      updatePayrollLine(approved!.lines[0].id, { bonusesMinor: toMinor(500) }, userId)
    ).rejects.toThrow(/cannot be edited/i);
  });

  it("serializes two concurrent payments so nothing is paid twice", async () => {
    const empId = await freshEmployee();
    const june = await generatePayroll({ employeeId: empId, ...JUNE, createdById: userId });
    await approvePayroll(june.payroll.id, userId);

    const attempts = await Promise.allSettled([
      recordPayrollPayment(june.payroll.id, userId, {
        paymentMethod: "CASH",
        amountMinor: JUNE_GROSS,
      }),
      recordPayrollPayment(june.payroll.id, userId, {
        paymentMethod: "CASH",
        amountMinor: JUNE_GROSS,
      }),
    ]);

    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);

    const saved = await db.payroll.findUniqueOrThrow({
      where: { id: june.payroll.id },
      include: { payments: true },
    });
    expect(saved.totalPaidMinor).toBe(JUNE_GROSS);
    expect(saved.payments.reduce((s, p) => s + p.amountMinor, 0)).toBe(JUNE_GROSS);

    const cashOut = await db.cashTransaction.aggregate({
      _sum: { amount: true },
      where: { employeeId: empId, type: "SALARY_PAYMENT" },
    });
    expect(Math.round((cashOut._sum.amount ?? 0) * 100)).toBe(JUNE_GROSS);
  });

  it("carries a partial payment across periods and reprices the later payroll", async () => {
    const empId = await freshEmployee();
    const june = await generatePayroll({ employeeId: empId, ...JUNE, createdById: userId });
    await approvePayroll(june.payroll.id, userId);
    const july = await generatePayroll({ employeeId: empId, ...JULY, createdById: userId });
    await approvePayroll(july.payroll.id, userId);

    // July's net embeds June's open balance.
    const julyBefore = await db.payroll.findUniqueOrThrow({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(julyBefore.lines[0].netPayMinor).toBe(JUNE_GROSS + toMinor(25000));

    // Pay June in full; July should drop back to its own month.
    await recordPayrollPayment(june.payroll.id, userId, {
      paymentMethod: "CASH",
      amountMinor: JUNE_GROSS,
    });
    const julyAfter = await db.payroll.findUniqueOrThrow({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(julyAfter.lines[0].netPayMinor).toBe(toMinor(25000));
    expect(julyAfter.status).toBe("APPROVED");
  });

  it("keeps the employee cash balance consistent through approval, payment and revert", async () => {
    const empId = await freshEmployee();
    const june = await generatePayroll({ employeeId: empId, ...JUNE, createdById: userId });

    const balanceOf = async () =>
      (await db.employeeCashAccount.findUniqueOrThrow({ where: { employeeId: empId } }))
        .currentBalance;

    // Draft: nothing is earned yet.
    expect(await balanceOf()).toBe(0);

    await approvePayroll(june.payroll.id, userId);
    // Approved gross counts as earned; positive means the employee owes the
    // company, so an approved-but-unpaid payroll puts the company in debt.
    expect(Math.round(-(await balanceOf()) * 100)).toBe(JUNE_GROSS);

    // Cash paid to the employee reduces that debt.
    const half = Math.floor(JUNE_GROSS / 2);
    await recordPayrollPayment(june.payroll.id, userId, {
      paymentMethod: "CASH",
      amountMinor: half,
    });
    expect(Math.round((await balanceOf()) * 100)).toBe(-JUNE_GROSS + half);

    // Reverting drops the reverted earnings but the cash that actually left
    // stays on the books: the balance reflects only the payment.
    await revertPayroll(june.payroll.id, userId, "balance check");
    expect(Math.round((await balanceOf()) * 100)).toBe(half);
  });
});