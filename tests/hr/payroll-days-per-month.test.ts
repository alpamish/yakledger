import { describe, it, expect, beforeEach } from "vitest";
import { db } from "@/lib/db";
import {
  generatePayroll,
  updatePayrollLine,
  refreshPayrollAttendance,
  recalculatePayroll,
} from "@/services/hr.service";
import { toMinor } from "@/lib/money";

async function makeUser(role: string, email: string) {
  return db.user.create({ data: { email, name: email, password: "x", role } });
}

async function makeEmployee(userId: string) {
  return db.employee.create({
    data: {
      fullName: "Days Base Emp",
      fatherName: "F",
      phoneNumber: "0700000000",
      jobTitle: "Driver",
      department: "LABOR",
      employmentType: "FULL_TIME",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy: userId,
      baseSalaryMinor: toMinor(28000),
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
      amountMinor: toMinor(28000),
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
    },
  });
}

async function addAttendance(empId: string, date: string, userId: string) {
  return db.attendance.create({
    data: {
      employeeId: empId,
      date: new Date(date),
      status: "PRESENT",
      createdBy: userId,
      approvalStatus: "APPROVED",
      approvedById: userId,
      approvedAt: new Date(),
    },
  });
}

/**
 * Month base 28/30 (daysPerMonth) on Payroll:
 * - base salary prorates over the chosen base
 * - worked days beyond the base become extraDays with a suggested
 *   extraDaysPayMinor (plain daily rate), editable before approval
 */
describe("Payroll month base (daysPerMonth 28/30)", () => {
  let user: any;
  let emp: any;

  beforeEach(async () => {
    user = await makeUser("MANAGER", `dpm-${Date.now()}-${Math.random()}@t.co`);
    emp = await makeEmployee(user.id);
    await addSalary(emp.id);
  });

  it("stores daysPerMonth and prorates base salary over 28 when selected", async () => {
    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
      workDays: 14,
      daysPerMonth: 28,
    });
    expect(payroll.daysPerMonth).toBe(28);
    const line = payroll.lines[0];
    // 28000 * 14 / 28 = 14000
    expect(line.baseSalaryMinor).toBe(toMinor(14000));
    expect(line.extraDays).toBe(0);
    expect(line.extraDaysPayMinor).toBe(0);
  });

  it("caps HR-entered workDays at the month base", async () => {
    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
      workDays: 30,
      daysPerMonth: 28,
    });
    expect(payroll.lines[0].workDays).toBe(28);
    expect(payroll.lines[0].baseSalaryMinor).toBe(toMinor(28000));
  });

  it("auto-calculated workDays for a 30-day month is capped at 28 when the base is 28", async () => {
    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
      daysPerMonth: 28,
    });
    expect(payroll.lines[0].workDays).toBe(28);
    expect(payroll.lines[0].baseSalaryMinor).toBe(toMinor(28000));
  });

  it("pays 2 extra days when 30 attendance days exceed a 28-day base", async () => {
    // 30 approved PRESENT days in June 2026
    const dates: string[] = [];
    for (let d = 1; d <= 30; d++) {
      dates.push(`2026-06-${String(d).padStart(2, "0")}`);
    }
    for (const date of dates) {
      await addAttendance(emp.id, date, user.id);
    }

    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
      daysPerMonth: 28,
    });
    const line = payroll.lines[0];
    expect(payroll.daysPerMonth).toBe(28);
    expect(line.attendanceDays).toBe(30);
    expect(line.extraDays).toBe(2);
    // Suggested at the plain daily rate: 28000 / 28 * 2 = 2000 AFN
    expect(line.extraDaysPayMinor).toBe(toMinor(2000));
    // Gross = base (full month at 28) + extra pay (no OT hours here)
    expect(line.grossPayMinor).toBe(toMinor(30000));
  });

  it("keeps default 30-day behaviour: 30 attendance days on a 30 base have no extra pay", async () => {
    const dates: string[] = [];
    for (let d = 1; d <= 30; d++) {
      dates.push(`2026-06-${String(d).padStart(2, "0")}`);
    }
    for (const date of dates) {
      await addAttendance(emp.id, date, user.id);
    }

    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    const line = payroll.lines[0];
    expect(payroll.daysPerMonth).toBe(30);
    expect(line.attendanceDays).toBe(30);
    expect(line.extraDays).toBe(0);
    expect(line.extraDaysPayMinor).toBe(0);
    expect(line.grossPayMinor).toBe(toMinor(28000));
  });

  it("lets HR override extra-day pay and the override survives an attendance refresh", async () => {
    const dates: string[] = [];
    for (let d = 1; d <= 30; d++) {
      dates.push(`2026-06-${String(d).padStart(2, "0")}`);
    }
    for (const date of dates) {
      await addAttendance(emp.id, date, user.id);
    }

    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
      daysPerMonth: 28,
    });
    const line = payroll.lines[0];
    expect(line.extraDaysPayMinor).toBe(toMinor(2000));

    // HR edits the extra-day pay to 3500 AFN (service takes minor units)
    const updated = await updatePayrollLine(line.id, { extraDaysPayMinor: toMinor(3500) });
    const edited = updated!.lines[0];
    expect(edited.extraDaysPayMinor).toBe(toMinor(3500));
    expect(edited.grossPayMinor).toBe(toMinor(31500));

    // Refresh (e.g. another attendance approval) keeps the manual amount
    await addAttendance(emp.id, "2026-06-15", user.id).catch(() => null); // duplicate date is fine to skip
    const { changed } = await refreshPayrollAttendance(payroll.id);
    const refreshed = await db.payroll.findUnique({
      where: { id: payroll.id },
      include: { lines: true },
    });
    if (changed) {
      expect(refreshed!.lines[0].extraDaysPayMinor).toBe(toMinor(3500));
    } else {
      expect(refreshed!.lines[0].extraDaysPayMinor).toBe(toMinor(3500));
    }
  });

  it("recalculates an approved payroll with the stored month base", async () => {
    const dates: string[] = [];
    for (let d = 1; d <= 28; d++) {
      dates.push(`2026-06-${String(d).padStart(2, "0")}`);
    }
    for (const date of dates) {
      await addAttendance(emp.id, date, user.id);
    }

    const { payroll } = await generatePayroll({
      employeeId: emp.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
      daysPerMonth: 28,
    });
    expect(payroll.lines[0].extraDays).toBe(0);

    // Approve attendance for two more days → approved payroll is flagged and
    // recalculated against its stored 28-day base.
    await addAttendance(emp.id, "2026-06-29", user.id);
    await addAttendance(emp.id, "2026-06-30", user.id);
    await db.payroll.update({
      where: { id: payroll.id },
      data: { status: "APPROVED", approvedAt: new Date(), approvedById: user.id },
    });

    await recalculatePayroll(payroll.id, user.id);
    const refreshed = await db.payroll.findUnique({
      where: { id: payroll.id },
      include: { lines: true },
    });
    expect(refreshed!.status).toBe("NEEDS_RECALCULATION");
    expect(refreshed!.lines[0].extraDays).toBe(2);
    expect(refreshed!.lines[0].extraDaysPayMinor).toBe(toMinor(2000));
    expect(refreshed!.lines[0].grossPayMinor).toBe(toMinor(30000));
  });
});
