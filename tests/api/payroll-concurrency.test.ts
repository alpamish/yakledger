import { describe, it, expect, beforeEach } from "vitest";
import { db } from "@/lib/db";
import { Role, Department, EmploymentType, EmployeeStatus } from "@prisma/client";
import {
  generatePayroll,
  approvePayroll,
  recordPayrollPayment,
  revertPayroll,
} from "@/services/hr.service";
import { toMinor } from "@/lib/money";

const JUNE = { periodStart: new Date("2026-06-01"), periodEnd: new Date("2026-06-30") };
const JULY = { periodStart: new Date("2026-07-01"), periodEnd: new Date("2026-07-31") };
const JUNE_GROSS = Math.round(toMinor(25000) * 30 / 31);

async function makeUser(role: Role, email: string) {
  return db.user.create({ data: { email, name: email, password: "x", role } });
}

async function makeEmployee(userId: string) {
  return db.employee.create({
    data: {
      fullName: "Concurrent Emp",
      fatherName: "F",
      phoneNumber: "0700000001",
      jobTitle: "Driver",
      department: Department.LABOR,
      employmentType: EmploymentType.FULL_TIME,
      hireDate: new Date("2026-01-01"),
      status: EmployeeStatus.ACTIVE,
      createdBy: userId,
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

async function addCashAccount(empId: string) {
  await db.employeeCashAccount.create({ data: { employeeId: empId } });
}

describe("Payroll concurrency remediation", () => {
  let user: any;
  let emp: any;

  beforeEach(async () => {
    user = await makeUser("MANAGER", `cc-${Date.now()}-${Math.random()}@t.co`);
    emp = await makeEmployee(user.id);
    await addSalary(emp.id);
    await addCashAccount(emp.id);
  });

  it("payment reprices a later unpaid approved payroll inside the payment transaction", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    await approvePayroll(june.payroll.id, user.id);
    const july = await generatePayroll({ employeeId: emp.id, ...JULY, createdById: user.id });
    await approvePayroll(july.payroll.id, user.id);

    const beforeJuly = await db.payroll.findUnique({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(beforeJuly!.lines[0].netPayMinor).toBe(JUNE_GROSS + toMinor(25000));

    await recordPayrollPayment(june.payroll.id, user.id, { paymentMethod: "CASH" });

    const afterJuly = await db.payroll.findUnique({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(afterJuly!.lines[0].netPayMinor).toBe(toMinor(25000));
    expect(afterJuly!.status).toBe("APPROVED");

    await recordPayrollPayment(july.payroll.id, user.id, { paymentMethod: "CASH" });
    const paidJuly = await db.payroll.findUnique({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(paidJuly!.status).toBe("PAID");
    expect(paidJuly!.totalPaidMinor).toBe(toMinor(25000));

    const paidOut = await db.cashTransaction.aggregate({
      _sum: { amount: true },
      where: { employeeId: emp.id, type: "SALARY_PAYMENT" },
    });
    expect(Math.round((paidOut._sum.amount ?? 0) * 100)).toBe(JUNE_GROSS + toMinor(25000));
  });

  it("repricing a partially paid later payroll never reduces its recorded paid amount", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    await approvePayroll(june.payroll.id, user.id);
    const july = await generatePayroll({ employeeId: emp.id, ...JULY, createdById: user.id });
    await approvePayroll(july.payroll.id, user.id);

    await recordPayrollPayment(july.payroll.id, user.id, {
      paymentMethod: "CASH",
      amountMinor: toMinor(30000),
    });
    const julyBefore = await db.payroll.findUnique({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    const paidBefore = julyBefore!.totalPaidMinor;
    expect(paidBefore).toBeGreaterThan(0);

    await approvePayroll(july.payroll.id, user.id);
    const julyAfter = await db.payroll.findUnique({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(julyAfter!.totalPaidMinor).toBe(paidBefore);
    expect(julyAfter!.lines[0].netPayMinor).toBeGreaterThanOrEqual(paidBefore);
  });

  it("concurrent payments for the same employee are serialized without double-paying", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    await approvePayroll(june.payroll.id, user.id);
    const july = await generatePayroll({ employeeId: emp.id, ...JULY, createdById: user.id });
    await approvePayroll(july.payroll.id, user.id);

    const results = await Promise.allSettled([
      recordPayrollPayment(june.payroll.id, user.id, { paymentMethod: "CASH" }),
      recordPayrollPayment(july.payroll.id, user.id, { paymentMethod: "CASH" }),
    ]);

    expect(results.some((r) => r.status === "fulfilled")).toBe(true);

    const paidOut = await db.cashTransaction.aggregate({
      _sum: { amount: true },
      where: { employeeId: emp.id, type: "SALARY_PAYMENT" },
    });
    const paidOutMinor = Math.round((paidOut._sum.amount ?? 0) * 100);
    expect(paidOutMinor).toBeLessThanOrEqual(JUNE_GROSS + toMinor(25000));

    const payrolls = await db.payroll.findMany({ where: { employeeId: emp.id } });
    const storedTotal = payrolls.reduce((s, p) => s + p.totalPaidMinor, 0);
    expect(storedTotal).toBe(paidOutMinor);
  });

  it("a failing payment leaves no partial financial rows", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    await approvePayroll(june.payroll.id, user.id);

    const before = {
      payments: await db.payrollPayment.count({ where: { payrollId: june.payroll.id } }),
      cash: await db.cashTransaction.count({ where: { employeeId: emp.id } }),
      expenses: await db.expense.count({ where: { payrollId: june.payroll.id } }),
      entries: await db.accountingEntry.count({ where: { payrollId: june.payroll.id } }),
    };

    await expect(
      recordPayrollPayment(june.payroll.id, user.id, {
        paymentMethod: "CASH",
        amountMinor: JUNE_GROSS + toMinor(100000),
      })
    ).rejects.toThrow();

    const after = {
      payments: await db.payrollPayment.count({ where: { payrollId: june.payroll.id } }),
      cash: await db.cashTransaction.count({ where: { employeeId: emp.id } }),
      expenses: await db.expense.count({ where: { payrollId: june.payroll.id } }),
      entries: await db.accountingEntry.count({ where: { payrollId: june.payroll.id } }),
    };
    expect(after).toEqual(before);

    const payroll = await db.payroll.findUnique({ where: { id: june.payroll.id } });
    expect(payroll!.totalPaidMinor).toBe(0);
    expect(payroll!.status).toBe("APPROVED");
  });

  it("an approval racing a payment for the same employee settles consistently", async () => {
    // June stays a DRAFT to be approved; July is approved first so it is
    // immediately payable. The two operations then contend for the same
    // employee lock: approval reprices July's carry-forward while the payment
    // settles it.
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    const july = await generatePayroll({ employeeId: emp.id, ...JULY, createdById: user.id });
    await approvePayroll(july.payroll.id, user.id);

    const results = await Promise.allSettled([
      approvePayroll(june.payroll.id, user.id),
      recordPayrollPayment(july.payroll.id, user.id, { paymentMethod: "CASH" }),
    ]);

    // One of them must settle; the loser, if any, must fail on the
    // state-revalidation guard rather than silently double-writing.
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    for (const r of results) {
      if (r.status === "rejected") {
        expect(String(r.reason)).toMatch(/changed during (approval|payment)/);
      }
    }

    // Ledger and stored balances agree regardless of which operation won.
    const cashOut = await db.cashTransaction.aggregate({
      _sum: { amount: true },
      where: { employeeId: emp.id, type: "SALARY_PAYMENT" },
    });
    const cashOutMinor = Math.round((cashOut._sum.amount ?? 0) * 100);

    const payrolls = await db.payroll.findMany({
      where: { employeeId: emp.id },
      include: { lines: true },
    });
    const storedTotal = payrolls.reduce((s, p) => s + p.totalPaidMinor, 0);
    expect(storedTotal).toBe(cashOutMinor);

    // No payroll may ever be paid beyond its own net, even after a reprice.
    for (const p of payrolls) {
      expect(Math.max(p.lines[0].netPayMinor, 0)).toBeGreaterThanOrEqual(p.totalPaidMinor);
    }

    // June was approved (possibly after being settled by July's payment) and
    // must not be left in a draft or "needs recalculation" limbo.
    const juneAfter = payrolls.find((p) => p.id === june.payroll.id)!;
    expect(["APPROVED", "PARTIALLY_PAID", "PAID"]).toContain(juneAfter.status);
  });

  it("serializes payroll reversion against a concurrent payment and keeps carry-forward consistent", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    await approvePayroll(june.payroll.id, user.id);
    const july = await generatePayroll({ employeeId: emp.id, ...JULY, createdById: user.id });
    await approvePayroll(july.payroll.id, user.id);

    await Promise.allSettled([
      revertPayroll(june.payroll.id, user.id, "Concurrency regression"),
      recordPayrollPayment(july.payroll.id, user.id, { paymentMethod: "CASH" }),
    ]);

    const payrolls = await db.payroll.findMany({
      where: { employeeId: emp.id },
      include: { lines: true, payments: true },
      orderBy: { periodStart: "asc" },
    });
    const juneAfter = payrolls.find((p) => p.id === june.payroll.id)!;
    const julyAfter = payrolls.find((p) => p.id === july.payroll.id)!;

    const cashOut = await db.cashTransaction.aggregate({
      _sum: { amount: true },
      where: { employeeId: emp.id, type: "SALARY_PAYMENT" },
    });
    const cashOutMinor = Math.round((cashOut._sum.amount ?? 0) * 100);
    const storedPaidMinor = payrolls.reduce((sum, p) => sum + p.totalPaidMinor, 0);
    expect(storedPaidMinor).toBe(cashOutMinor);

    // Either payment wins first (both periods settle and reversion is rejected),
    // or reversion wins first (June becomes draft and July is repriced before
    // a payment can settle it). No intermediate carry-forward is observable.
    if (juneAfter.status === "DRAFT") {
      expect(juneAfter.totalPaidMinor).toBe(0);
      expect(julyAfter.lines[0].netPayMinor).toBe(toMinor(25000));
      expect(julyAfter.totalPaidMinor).toBeLessThanOrEqual(toMinor(25000));
    } else {
      expect(juneAfter.status).toBe("PAID");
      expect(julyAfter.status).toBe("PAID");
      expect(juneAfter.totalPaidMinor).toBe(JUNE_GROSS);
      expect(julyAfter.totalPaidMinor).toBe(toMinor(25000));
    }

    for (const payroll of payrolls) {
      expect(payroll.totalPaidMinor).toBe(
        payroll.payments.reduce((sum, payment) => sum + payment.amountMinor, 0)
      );
      expect(Math.max(payroll.lines[0].netPayMinor, 0)).toBeGreaterThanOrEqual(
        payroll.totalPaidMinor
      );
    }
  });

});
