import { describe, it, expect, beforeEach } from "vitest";
import { db } from "@/lib/db";
import { Role, Department, EmploymentType, EmployeeStatus, AttendanceStatus } from "@prisma/client";
import { generatePayroll, refreshPayrollAttendance } from "@/services/hr.service";
import { toMinor } from "@/lib/money";

async function makeUser(email: string) {
  return db.user.create({ data: { email, name: email, password: "x", role: Role.MANAGER } });
}

async function makeEmployee(userId: string) {
  const employee = await db.employee.create({
    data: {
      fullName: "31 Day Policy Employee",
      fatherName: "F",
      phoneNumber: `070${String(Date.now() + Math.floor(Math.random() * 100000)).slice(-7)}`,
      jobTitle: "Driver",
      department: Department.LABOR,
      employmentType: EmploymentType.FULL_TIME,
      hireDate: new Date("2026-01-01"),
      status: EmployeeStatus.ACTIVE,
      createdBy: userId,
      baseSalaryMinor: toMinor(28000),
      workStartTime: "07:00",
      workEndTime: "18:00",
      breakMinutes: 60,
    },
  });
  await db.salaryHistory.create({
    data: {
      employeeId: employee.id,
      amountMinor: toMinor(28000),
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
    },
  });
  return employee;
}

async function addAttendance(
  employeeId: string,
  date: string,
  userId: string,
  status: AttendanceStatus,
  approvalStatus = "APPROVED",
) {
  return db.attendance.create({
    data: {
      employeeId,
      date: new Date(date),
      status,
      createdBy: userId,
      approvalStatus,
      ...(approvalStatus === "APPROVED"
        ? { approvedById: userId, approvedAt: new Date() }
        : {}),
    },
  });
}

describe("Payroll 31-day attendance policy", () => {
  let user: any;
  let employee: any;

  beforeEach(async () => {
    user = await makeUser(`payroll-31-${Date.now()}-${Math.random()}@test.local`);
    employee = await makeEmployee(user.id);
  });

  it("uses a fixed 31-day divisor for new payrolls", async () => {
    const { payroll } = await generatePayroll({
      employeeId: employee.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    expect(payroll.daysPerMonth).toBe(31);
    expect(payroll.lines[0].workDays).toBe(30);
    expect(payroll.lines[0].baseSalaryMinor).toBe(Math.round(toMinor(28000) * 30 / 31));
  });

  it("pays present/holiday/off days at 100% and sick/half days at 50%", async () => {
    const statuses = [
      ...Array(10).fill("PRESENT"),
      ...Array(2).fill("HALF_DAY"),
      ...Array(2).fill("SICK"),
      ...Array(2).fill("HOLIDAY"),
      "OFF_DAY",
      ...Array(5).fill("ABSENT"),
      ...Array(6).fill("LEAVE"),
    ];
    for (const [index, status] of statuses.entries()) {
      await addAttendance(
        employee.id,
        `2026-06-${String(index + 1).padStart(2, "0")}`,
        user.id,
        status,
      );
    }

    const { payroll } = await generatePayroll({
      employeeId: employee.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    const line = payroll.lines[0];
    expect(payroll.daysPerMonth).toBe(31);
    expect(line.attendanceDays).toBe(15);
    expect(line.workDays).toBe(15);
    expect(line.baseSalaryMinor).toBe(Math.round(toMinor(28000) * 15 / 31));
    expect(line.grossPayMinor).toBe(line.baseSalaryMinor);
  });

  it("blocks payroll generation while any attendance is pending approval", async () => {
    await addAttendance(employee.id, "2026-06-01", user.id, "SICK", "PENDING");
    await expect(generatePayroll({
      employeeId: employee.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    })).rejects.toThrow(/pending attendance/i);
  });

  it("refreshes a draft base salary when approved attendance is added", async () => {
    const { payroll } = await generatePayroll({
      employeeId: employee.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: user.id,
    });
    expect(payroll.lines[0].baseSalaryMinor).toBe(Math.round(toMinor(28000) * 30 / 31));

    await addAttendance(employee.id, "2026-06-01", user.id, "SICK");
    const refreshed = await refreshPayrollAttendance(payroll.id, user.id);
    const current = await db.payroll.findUnique({
      where: { id: payroll.id },
      include: { lines: true },
    });
    expect(refreshed.changed).toBe(true);
    expect(current!.lines[0].attendanceDays).toBe(0.5);
    expect(current!.lines[0].workDays).toBe(0);
    expect(current!.lines[0].baseSalaryMinor).toBe(Math.round(toMinor(28000) * 0.5 / 31));
  });
});
