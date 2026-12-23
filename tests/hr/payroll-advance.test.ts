import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Role } from "@prisma/client";
import { db } from "@/lib/db";
import {
  generatePayroll,
  approvePayroll,
  revertPayroll,
  recordPayrollPayment,
  computeAttendanceHours,
} from "@/services/hr.service";
import { toMinor } from "@/lib/money";

async function makeUser(role: Role, email: string) {
  return db.user.create({ data: { email, name: email, password: "x", role } });
}

async function makeEmployee(userId: string, extra: any = {}) {
  return db.employee.create({
    data: {
      fullName: extra.fullName ?? "Adv Emp",
      fatherName: "F",
      phoneNumber: "0700000000",
      jobTitle: "Driver",
      department: "LABOR",
      employmentType: "FULL_TIME",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy: userId,
      baseSalaryMinor: extra.baseSalaryMinor ?? toMinor(25000),
      workStartTime: extra.workStartTime ?? "07:00",
      workEndTime: extra.workEndTime ?? "18:00",
      breakMinutes: extra.breakMinutes ?? 60,
      ...extra,
    },
  });
}

async function addSalary(empId: string, amount: number) {
  await db.salaryHistory.create({
    data: {
      employeeId: empId,
      amountMinor: toMinor(amount),
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
    },
  });
}

async function addAdvance(empId: string, amountMajor: number, createdAt: Date, user: any) {
  return db.cashTransaction.create({
    data: {
      employeeId: empId,
      type: "ADVANCE",
      amount: amountMajor,
      approvalStatus: "APPROVED",
      createdBy: user.id,
      approvedById: user.id,
      approvedAt: createdAt,
      createdAt,
    },
  });
}

async function walletBalance(empId: string) {
  const acc = await db.employeeCashAccount.findUnique({ where: { employeeId: empId } });
  return acc?.currentBalance ?? 0;
}

describe("Payroll advance / debt allocation", () => {
  let user: any;
  let emp: any;

  beforeEach(async () => {
    user = await makeUser("MANAGER", `adv-mgr-${Date.now()}-${Math.random()}@t.co`);
    emp = await makeEmployee(user.id);
    await addSalary(emp.id, 25000);
    // The real advance flow (walletService.createAdvance) creates the account
    // before any ledger activity; the tests bypass services, so seed it here
    // so approve's recompute can update the derived balance.
    await db.employeeCashAccount.create({ data: { employeeId: emp.id } });
  });

  afterEach(async () => {
    // cleanup handled by test DB reset; nothing needed here
  });

  it("employee who received more than earned owes the company (debt carried forward)", async () => {
    // Ahmed receives 30,000 advance in June
    await addAdvance(emp.id, 30000, new Date("2026-06-10T10:00:00Z"), user);

    const { payroll: june } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    const juneLine = june.lines[0];

    // Gross 25,000; carried-in debt from 30,000 advance = 30,000.
    // Applied 25,000 of it => net payable -5,000, remaining debt 5,000.
    expect(juneLine.grossPayMinor).toBe(Math.round(toMinor(25000) * 30 / 31));
    expect(juneLine.previousDebtMinor).toBe(toMinor(30000));
    expect(juneLine.amountAlreadyReceivedMinor).toBe(Math.round(toMinor(25000) * 30 / 31));
    expect(juneLine.netPayableMinor).toBe(Math.round(toMinor(25000) * 30 / 31) - toMinor(30000));
    expect(juneLine.remainingEmployeeDebtMinor).toBe(toMinor(30000) - Math.round(toMinor(25000) * 30 / 31));

    const approved = await approvePayroll(june.id, user.id);
    const aLine = approved.lines[0];
    expect(approved.status).toBe("APPROVED");
    // Negative net payable => nothing paid out
    expect(aLine.paymentStatus).toBe("UNPAID");

    // Wallet: the June partial-month debt is cleared by the July salary.
    expect(Math.round((await walletBalance(emp.id)) * 100)).toBe(toMinor(30000) - Math.round(toMinor(25000) * 30 / 31));

    // Advance allocated to June (FIFO): 25,000 of the 30,000 advance
    const alloc = await db.payrollAdvanceAllocation.aggregate({
      _sum: { amountMinor: true },
      where: { payrollId: june.id },
    });
    expect(alloc._sum.amountMinor).toBe(Math.round(toMinor(25000) * 30 / 31));
  });

  it("next month automatically recovers the previous debt", async () => {
    await addAdvance(emp.id, 30000, new Date("2026-06-10T10:00:00Z"), user);

    const { payroll: june } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    await approvePayroll(june.id, user.id);

    // July has 31 paid days; it first clears the carried June debt.
    const { payroll: july } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-07-01"),
      periodEnd: new Date("2026-07-31"),
      createdById: user.id,
    });
    const julyLine = july.lines[0];
    expect(julyLine.grossPayMinor).toBe(toMinor(25000));
    expect(julyLine.previousDebtMinor).toBe(toMinor(30000) - Math.round(toMinor(25000) * 30 / 31));
    expect(julyLine.amountAlreadyReceivedMinor).toBe(toMinor(30000) - Math.round(toMinor(25000) * 30 / 31));
    expect(julyLine.netPayableMinor).toBe(toMinor(25000) - (toMinor(30000) - Math.round(toMinor(25000) * 30 / 31)));

    // Approval alone does not move money — payment is a separate action.
    const approvedJuly = await approvePayroll(july.id, user.id);
    expect(approvedJuly.lines[0].paymentStatus).toBe("UNPAID");
    const paidJuly = await recordPayrollPayment(july.id, user.id, {
      paymentMethod: "CASH",
    });
    expect(paidJuly!.status).toBe("PAID");
    expect(paidJuly!.lines[0].paymentStatus).toBe("PAID");

    // Wallet now balanced: +30,000 advance +20,000 salary payment - 50,000 earned = 0
    expect(Math.round((await walletBalance(emp.id)) * 100)).toBe(0);

    // Total advance allocation across both months = full 30,000 (never double counted)
    const totalAlloc = await db.payrollAdvanceAllocation.aggregate({
      _sum: { amountMinor: true },
      where: {
        cashTransaction: { type: "ADVANCE", employeeId: emp.id },
      },
    });
    expect(totalAlloc._sum.amountMinor).toBe(toMinor(30000));
  });

  it("does not allocate an advance twice across payrolls", async () => {
    await addAdvance(emp.id, 10000, new Date("2026-06-10T10:00:00Z"), user);

    const { payroll: june } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    await approvePayroll(june.id, user.id);

    const { payroll: july } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-07-01"),
      periodEnd: new Date("2026-07-31"),
      createdById: user.id,
    });
    await approvePayroll(july.id, user.id);

    const totalAlloc = await db.payrollAdvanceAllocation.aggregate({
      _sum: { amountMinor: true },
      where: { cashTransaction: { type: "ADVANCE", employeeId: emp.id } },
    });
    // Only 10,000 advance exists; must not exceed that across both payrolls
    expect(totalAlloc._sum.amountMinor).toBe(toMinor(10000));
  });

  it("allocates the largest outstanding advance first (not FIFO)", async () => {
    const olderSmall = await addAdvance(emp.id, 5000, new Date("2026-06-01T10:00:00Z"), user);
    const largest = await addAdvance(emp.id, 20000, new Date("2026-06-05T10:00:00Z"), user);
    const mid = await addAdvance(emp.id, 10000, new Date("2026-06-10T10:00:00Z"), user);

    const { payroll: june } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    const approved = await approvePayroll(june.id, user.id);
    expect(approved.status).toBe("APPROVED");

    // Debt 35,000, June gross is 30/31 of monthly salary; allocate that
    // prorated amount against the largest advances first.
    const allocs = await db.payrollAdvanceAllocation.findMany({
      where: { payrollId: june.id },
    });
    const byAdvance = Object.fromEntries(
      allocs.map((a) => [a.cashTransactionId, a.amountMinor])
    );
    const juneGross = Math.round(toMinor(25000) * 30 / 31);
    expect(byAdvance[largest.id]).toBe(toMinor(20000));
    expect(byAdvance[mid.id]).toBe(juneGross - toMinor(20000));
    expect(byAdvance[olderSmall.id]).toBeUndefined();
    expect(allocs.reduce((s, a) => s + a.amountMinor, 0)).toBe(juneGross);

    // July: remaining debt 10,000 drains the two advances that still have an
    // outstanding balance (mid 5,000 left + oldest 5,000); the fully consumed
    // large advance is never touched again.
    const { payroll: july } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-07-01"),
      periodEnd: new Date("2026-07-31"),
      createdById: user.id,
    });
    expect(july.lines[0].previousDebtMinor).toBe(toMinor(35000) - juneGross);
    await approvePayroll(july.id, user.id);

    const julyByAdvance = Object.fromEntries(
      (
        await db.payrollAdvanceAllocation.findMany({
          where: { payrollId: july.id },
        })
      ).map((a) => [a.cashTransactionId, a.amountMinor])
    );
    expect(julyByAdvance[mid.id]).toBe(toMinor(10000) - (juneGross - toMinor(20000)));
    expect(julyByAdvance[olderSmall.id]).toBe(toMinor(5000));
    expect(julyByAdvance[largest.id]).toBeUndefined();
  });

  it("does not create an employee wallet when approving payroll for an employee with no cash activity", async () => {
    const clean = await makeEmployee(user.id, { fullName: "Clean Emp" });
    await addSalary(clean.id, 25000);

    const { payroll } = await generatePayroll({
      employeeId: clean.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    await approvePayroll(payroll.id, user.id);

    const account = await db.employeeCashAccount.findUnique({
      where: { employeeId: clean.id },
    });
    expect(account).toBeNull();
  });
});

describe("Attendance schedule & overtime", () => {
  let user: any;
  let emp: any;

  beforeEach(async () => {
    user = await makeUser("MANAGER", `sch-mgr-${Date.now()}-${Math.random()}@t.co`);
    // 07:00 - 18:00, 60 min break => 10 paid hours
    emp = await makeEmployee(user.id, { workStartTime: "07:00", workEndTime: "18:00", breakMinutes: 60 });
    await addSalary(emp.id, 25000);
  });

  it("computes worked hours and overtime from clock times", async () => {
    const { workedHours, overtimeHours } = await computeAttendanceHours(
      emp.id,
      "2026-06-15T07:00:00Z",
      "2026-06-15T19:30:00Z"
    );
    expect(workedHours).toBeCloseTo(12.5, 1);
    expect(overtimeHours).toBeCloseTo(2.5, 1);
  });

  it("honors explicit overtime override", async () => {
    const { overtimeHours } = await computeAttendanceHours(
      emp.id,
      "2026-06-15T07:00:00Z",
      "2026-06-15T19:30:00Z",
      3
    );
    expect(overtimeHours).toBe(3);
  });

  it("uses paid daily hours (schedule) for payroll overtime rate", async () => {
    for (let day = 1; day <= 30; day++) {
      if (day === 15) continue;
      await db.attendance.create({
        data: {
          employeeId: emp.id,
          date: new Date(`2026-06-${String(day).padStart(2, "0")}`),
          status: "PRESENT",
          approvalStatus: "APPROVED",
          createdBy: user.id,
        },
      });
    }

    await db.attendance.create({
      data: {
        employeeId: emp.id,
        date: new Date("2026-06-15"),
        status: "PRESENT",
        approvalStatus: "APPROVED",
        createdBy: user.id,
        checkInTime: new Date("2026-06-15T07:00:00Z"),
        checkOutTime: new Date("2026-06-15T19:30:00Z"),
        workedHours: 12.5,
        overtimeHours: 2.5,
      },
    });

    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    const line = payroll.lines[0];
    // hourly = round(2,500,000 / 31 / 10) = 8065; ot pay = round(8065 * 1.25 * 2.5) = 25203
    expect(line.overtimeHours).toBe(2.5);
    expect(line.overtimePayMinor).toBe(25203);
    expect(line.grossPayMinor).toBe(Math.round(toMinor(25000) * 30 / 31) + 25203);
  });
});

describe("Payroll correction (revert)", () => {
  let user: any;
  let emp: any;

  beforeEach(async () => {
    user = await makeUser("MANAGER", `rev-mgr-${Date.now()}-${Math.random()}@t.co`);
    emp = await makeEmployee(user.id);
    await addSalary(emp.id, 25000);
  });

  it("revert returns an approved payroll to DRAFT and preserves recorded payments", async () => {
    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    const approved = await approvePayroll(payroll.id, user.id);
    expect(approved.status).toBe("APPROVED");
    // A partial payment is enough to start the settlement.
    await recordPayrollPayment(payroll.id, user.id, {
      amountMinor: toMinor(10000),
      paymentMethod: "CASH",
    });

    const paidBefore = await db.cashTransaction.count({
      where: { payrollId: payroll.id, type: "SALARY_PAYMENT" },
    });
    expect(paidBefore).toBe(1);

    const reverted = await revertPayroll(payroll.id, user.id, "wrong amount");
    expect(reverted.status).toBe("DRAFT");
    expect(reverted.revertedAt).toBeTruthy();
    expect(reverted.reversalReason).toBe("wrong amount");

    // Financial history survives the correction (PDF §1): the salary payment,
    // its expense and the PayrollPayment row are all kept, and the paid total
    // stays attached to the payroll.
    const paidAfter = await db.cashTransaction.count({
      where: { payrollId: payroll.id, type: "SALARY_PAYMENT" },
    });
    expect(paidAfter).toBe(1);
    expect(reverted.totalPaidMinor).toBe(toMinor(10000));
    expect(
      await db.payrollPayment.count({ where: { payrollId: payroll.id } })
    ).toBe(1);

    // The salary accounting posted at approval is reversed, not rewritten.
    const reversals = await db.accountingEntry.findMany({
      where: { payrollId: payroll.id, type: "PAYROLL_REVERSAL" },
    });
    expect(reversals).toHaveLength(1);
    expect(reversals[0].reversalOfId).toBeTruthy();
    expect(reversals[0].amountMinor).toBe(Math.round(toMinor(25000) * 30 / 31));

    const { payroll: regen } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    const reApproved = await approvePayroll(regen.id, user.id);
    // The preserved payment re-attaches: still partially paid, not re-paid.
    expect(reApproved.status).toBe("PARTIALLY_PAID");
    expect(reApproved.totalPaidMinor).toBe(toMinor(10000));
  });

  it("cannot revert a draft payroll", async () => {
    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    await expect(revertPayroll(payroll.id, user.id)).rejects.toThrow();
  });
});
