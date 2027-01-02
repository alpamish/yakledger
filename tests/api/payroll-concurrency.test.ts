import { describe, it, expect, beforeEach } from "vitest";
import { db } from "@/lib/db";
import { Role, Department, EmploymentType, EmployeeStatus } from "@prisma/client";
import {
  generatePayroll,
  approvePayroll,
  recordPayrollPayment,
  revertPayroll,
  updatePayrollLine,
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


  it("approving a later payroll after a concurrent earlier payment freezes the updated carry-forward", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    await approvePayroll(june.payroll.id, user.id);
    const july = await generatePayroll({ employeeId: emp.id, ...JULY, createdById: user.id });

    const results = await Promise.allSettled([
      recordPayrollPayment(june.payroll.id, user.id, { paymentMethod: "CASH" }),
      approvePayroll(july.payroll.id, user.id),
    ]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);

    const juneAfter = await db.payroll.findUnique({
      where: { id: june.payroll.id },
      include: { lines: true },
    });
    const julyAfter = await db.payroll.findUnique({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(juneAfter!.status).toBe("PAID");
    expect(juneAfter!.totalPaidMinor).toBe(JUNE_GROSS);
    expect(julyAfter!.status).toBe("APPROVED");
    expect(julyAfter!.totalPaidMinor).toBe(0);
    // The approved later payroll must carry only its own period once June is
    // settled, whichever operation acquired the employee lock first.
    expect(julyAfter!.lines[0].netPayMinor).toBe(toMinor(25000));
  });

  it("editing an earlier approved payroll reprices later approved payroll carry-forward in the same transaction", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    await approvePayroll(june.payroll.id, user.id);
    const july = await generatePayroll({ employeeId: emp.id, ...JULY, createdById: user.id });
    await approvePayroll(july.payroll.id, user.id);

    await updatePayrollLine(
      june.payroll.lines[0].id,
      { allowancesMinor: toMinor(500) },
      user.id
    );

    const juneAfter = await db.payroll.findUnique({
      where: { id: june.payroll.id },
      include: { lines: true },
    });
    const julyAfter = await db.payroll.findUnique({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(juneAfter!.lines[0].grossPayMinor).toBe(JUNE_GROSS + toMinor(500));
    expect(julyAfter!.status).toBe("APPROVED");
    expect(julyAfter!.lines[0].netPayMinor).toBe(
      toMinor(25000) + JUNE_GROSS + toMinor(500)
    );
  });

  it("rolls back a payment and all derivative repricing when a later payroll cannot be repriced, then succeeds on retry", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    await approvePayroll(june.payroll.id, user.id);
    const july = await generatePayroll({ employeeId: emp.id, ...JULY, createdById: user.id });
    await approvePayroll(july.payroll.id, user.id);

    // A pending attendance row in July makes repricing July fail after the
    // payment rows and cash/expense/accounting rows were staged in the tx.
    const pending = await db.attendance.create({
      data: {
        employeeId: emp.id,
        date: new Date("2026-07-10"),
        status: "PRESENT",
        createdBy: user.id,
        approvalStatus: "PENDING",
      },
    });

    const before = {
      payments: await db.payrollPayment.count({ where: { payrollId: june.payroll.id } }),
      cash: await db.cashTransaction.count({ where: { employeeId: emp.id } }),
      expenses: await db.expense.count({ where: { payrollId: june.payroll.id } }),
      entries: await db.accountingEntry.count({ where: { payrollId: june.payroll.id } }),
      julyNet: (await db.payroll.findUnique({
        where: { id: july.payroll.id },
        include: { lines: true },
      }))!.lines[0].netPayMinor,
    };

    await expect(
      recordPayrollPayment(june.payroll.id, user.id, { paymentMethod: "CASH" })
    ).rejects.toThrow(/Pending attendance must be approved or rejected/);

    const afterFailed = {
      payments: await db.payrollPayment.count({ where: { payrollId: june.payroll.id } }),
      cash: await db.cashTransaction.count({ where: { employeeId: emp.id } }),
      expenses: await db.expense.count({ where: { payrollId: june.payroll.id } }),
      entries: await db.accountingEntry.count({ where: { payrollId: june.payroll.id } }),
      julyNet: (await db.payroll.findUnique({
        where: { id: july.payroll.id },
        include: { lines: true },
      }))!.lines[0].netPayMinor,
    };
    expect(afterFailed).toEqual(before);
    const juneStillOpen = await db.payroll.findUnique({
      where: { id: june.payroll.id },
    });
    expect(juneStillOpen!.status).toBe("APPROVED");
    expect(juneStillOpen!.totalPaidMinor).toBe(0);

    // Recovery: clear the blocking attendance and retry the same payment.
    await db.attendance.delete({ where: { id: pending.id } });
    await recordPayrollPayment(june.payroll.id, user.id, { paymentMethod: "CASH" });

    const junePaid = await db.payroll.findUnique({ where: { id: june.payroll.id } });
    const julyRepriced = await db.payroll.findUnique({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(junePaid!.status).toBe("PAID");
    expect(junePaid!.totalPaidMinor).toBe(JUNE_GROSS);
    expect(julyRepriced!.lines[0].netPayMinor).toBe(toMinor(25000));
  });

  it("concurrent duplicate approvals post accounting once and reprice dependent payrolls once", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    const july = await generatePayroll({ employeeId: emp.id, ...JULY, createdById: user.id });
    await approvePayroll(july.payroll.id, user.id);

    const results = await Promise.allSettled([
      approvePayroll(june.payroll.id, user.id),
      approvePayroll(june.payroll.id, user.id),
    ]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);

    const approvals = await db.accountingEntry.count({
      where: { payrollId: june.payroll.id, type: "PAYROLL_APPROVAL" },
    });
    expect(approvals).toBe(1);
    const approvedAudits = await db.employeeAuditEvent.count({
      where: {
        employeeId: emp.id,
        action: "PAYROLL_APPROVED",
        newValue: june.payroll.id,
      },
    });
    expect(approvedAudits).toBe(1);

    const julyAfter = await db.payroll.findUnique({
      where: { id: july.payroll.id },
      include: { lines: true },
    });
    expect(julyAfter!.lines[0].netPayMinor).toBe(JUNE_GROSS + toMinor(25000));
    const julyRepriceAudits = await db.payrollAuditLog.count({
      where: { payrollId: july.payroll.id, action: "RECALCULATED" },
    });
    expect(julyRepriceAudits).toBe(1);
  });

  it("concurrent generation of the same period returns one payroll without duplicates", async () => {
    const results = await Promise.all([
      generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id }),
      generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id }),
    ]);
    expect(results[0].payroll.id).toBe(results[1].payroll.id);
    expect(results.filter((r) => r.created).length).toBe(1);
    expect(await db.payroll.count({ where: { employeeId: emp.id } })).toBe(1);
  });


  it("rejects re-approval when preserved payments exceed the recalculated net and keeps all payment history intact", async () => {
    const june = await generatePayroll({ employeeId: emp.id, ...JUNE, createdById: user.id });
    await approvePayroll(june.payroll.id, user.id);
    await recordPayrollPayment(june.payroll.id, user.id, {
      paymentMethod: "CASH",
      amountMinor: toMinor(10000),
    });

    await revertPayroll(june.payroll.id, user.id, "Correct attendance before re-approval");

    // The corrected attendance now produces zero payable salary, while the
    // historical cash payment remains a real, non-reversible payment record.
    await db.attendance.createMany({
      data: Array.from({ length: 30 }, (_, day) => ({
        employeeId: emp.id,
        date: new Date(Date.UTC(2026, 5, day + 1)),
        status: "ABSENT" as const,
        createdBy: user.id,
        approvalStatus: "APPROVED" as const,
      })),
    });

    const before = {
      payroll: await db.payroll.findUnique({
        where: { id: june.payroll.id },
        include: { lines: true, payments: true },
      }),
      cash: await db.cashTransaction.count({
        where: { employeeId: emp.id, type: "SALARY_PAYMENT" },
      }),
      paymentEntries: await db.accountingEntry.count({
        where: { payrollId: june.payroll.id, type: "PAYROLL_PAYMENT" },
      }),
      approvalEntries: await db.accountingEntry.count({
        where: { payrollId: june.payroll.id, type: "PAYROLL_APPROVAL" },
      }),
    };

    await expect(approvePayroll(june.payroll.id, user.id)).rejects.toThrow(
      /Recorded payroll payments .* exceed the recalculated net pay/
    );

    const after = {
      payroll: await db.payroll.findUnique({
        where: { id: june.payroll.id },
        include: { lines: true, payments: true },
      }),
      cash: await db.cashTransaction.count({
        where: { employeeId: emp.id, type: "SALARY_PAYMENT" },
      }),
      paymentEntries: await db.accountingEntry.count({
        where: { payrollId: june.payroll.id, type: "PAYROLL_PAYMENT" },
      }),
      approvalEntries: await db.accountingEntry.count({
        where: { payrollId: june.payroll.id, type: "PAYROLL_APPROVAL" },
      }),
    };

    expect(after.payroll!.status).toBe("DRAFT");
    expect(after.payroll!.totalPaidMinor).toBe(toMinor(10000));
    expect(after.payroll!.payments.reduce((sum, p) => sum + p.amountMinor, 0)).toBe(
      toMinor(10000)
    );
    expect(after.cash).toBe(before.cash);
    expect(after.paymentEntries).toBe(before.paymentEntries);
    expect(after.approvalEntries).toBe(before.approvalEntries);
  });

});
