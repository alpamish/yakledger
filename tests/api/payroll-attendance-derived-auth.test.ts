import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { generateToken } from "@/lib/auth";
import { toMinor } from "@/lib/money";
import { PATCH as patchPayroll } from "@/app/api/payroll/[id]/route";
import { generatePayroll, updatePayrollLine } from "@/services/hr.service";
import { buildRequest, seedUsers, type SeedResult } from "../helpers";

let s: SeedResult;
let seq = 0;

async function makeUser(role: "MANAGER" | "WATCHER", createdBy?: string) {
  const n = ++seq;
  return db.user.create({
    data: {
      email: `payroll-derived-${role.toLowerCase()}-${n}-${Date.now()}@t.co`,
      name: `Payroll Derived ${role} ${n}`,
      password: "x",
      role,
      status: "ACTIVE",
      ...(createdBy ? { id: createdBy } : {}),
    },
  });
}

async function makeEmployee(createdBy: string) {
  const n = ++seq;
  const emp = await db.employee.create({
    data: {
      fullName: `Payroll Derived Emp ${n}`,
      fatherName: "F",
      phoneNumber: `07${String(100000000 + n).slice(-9)}`,
      jobTitle: "Worker",
      department: "LABOR",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy,
      baseSalaryMinor: toMinor(25000),
      workStartTime: "07:00",
      workEndTime: "18:00",
      breakMinutes: 60,
    },
  });
  await db.salaryHistory.create({
    data: {
      employeeId: emp.id,
      amountMinor: toMinor(25000),
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
      createdById: createdBy,
    },
  });
  await db.employeeCashAccount.create({ data: { employeeId: emp.id } });
  return emp;
}

async function makePayroll(employeeId: string, createdById: string) {
  const { payroll } = await generatePayroll({
    employeeId,
    periodStart: new Date("2026-06-01"),
    periodEnd: new Date("2026-06-30"),
    createdById,
  });
  return payroll;
}

beforeAll(async () => {
  s = await seedUsers();
});

describe("Attendance-derived payroll edit authorization", () => {
  it("route requires attendance manage permission to edit extraDaysPayMinor", async () => {
    const manager = await makeUser("MANAGER");
    const emp = await makeEmployee(manager.id);
    const payroll = await makePayroll(emp.id, manager.id);
    const line = payroll.lines[0];
    const token = generateToken({
      userId: manager.id,
      email: manager.email,
      role: manager.role,
    });

    const managePermission = await db.permission.findUniqueOrThrow({
      where: { name: "employees:attendance:manage" },
    });
    await db.userPermission.upsert({
      where: {
        userId_permissionId: {
          userId: manager.id,
          permissionId: managePermission.id,
        },
      },
      create: {
        userId: manager.id,
        permissionId: managePermission.id,
        granted: false,
      },
      update: { granted: false },
    });

    const denied = await patchPayroll(
      buildRequest(`/api/payroll/${payroll.id}`, {
        token,
        method: "PATCH",
        body: {
          lineId: line.id,
          extraDaysPayMinor: 100,
        },
      }),
      { params: Promise.resolve({ id: payroll.id }) }
    );
    expect(denied.status).toBe(403);

    await db.userPermission.delete({
      where: {
        userId_permissionId: {
          userId: manager.id,
          permissionId: managePermission.id,
        },
      },
    });

    const allowed = await patchPayroll(
      buildRequest(`/api/payroll/${payroll.id}`, {
        token,
        method: "PATCH",
        body: {
          lineId: line.id,
          extraDaysPayMinor: 100,
        },
      }),
      { params: Promise.resolve({ id: payroll.id }) }
    );
    expect(allowed.status).toBe(200);
    const updated = await db.payrollLine.findUniqueOrThrow({
      where: { id: line.id },
    });
    expect(updated.extraDaysPayMinor).toBe(toMinor(100));
  });

  it("service rejects attendance-derived edits without an authorization context or scope", async () => {
    const manager = await makeUser("MANAGER");
    const emp = await makeEmployee(s.admin.id);
    const payroll = await makePayroll(emp.id, s.admin.id);
    const line = payroll.lines[0];

    await expect(
      updatePayrollLine(
        line.id,
        { extraDaysPayMinor: toMinor(100) },
        manager.id
      )
    ).rejects.toThrow(/authorization context/i);

    await expect(
      updatePayrollLine(
        line.id,
        { overtimeHours: 1 },
        manager.id,
        { actor: manager }
      )
    ).rejects.toThrow(/attendance access denied|Employee not found/i);

    // An actor without the attendance manage permission cannot edit even an
    // employee they created.
    const watcher = await makeUser("WATCHER");
    const watcherEmp = await makeEmployee(watcher.id);
    const watcherPayroll = await makePayroll(watcherEmp.id, watcher.id);
    await expect(
      updatePayrollLine(
        watcherPayroll.lines[0].id,
        { extraDaysPayMinor: toMinor(100) },
        watcher.id,
        { actor: watcher }
      )
    ).rejects.toThrow(/Attendance manage permission is required/);
  });

  it("service allows scoped attendance-derived edits and ordinary non-attendance edits", async () => {
    const manager = await makeUser("MANAGER");
    const emp = await makeEmployee(manager.id);
    const payroll = await makePayroll(emp.id, manager.id);
    const line = payroll.lines[0];

    const updated = await updatePayrollLine(
      line.id,
      { extraDaysPayMinor: toMinor(100) },
      manager.id,
      { actor: manager }
    );
    expect(updated!.lines[0].extraDaysPayMinor).toBe(toMinor(100));

    const allowances = await updatePayrollLine(
      line.id,
      { allowancesMinor: toMinor(200) },
      manager.id
    );
    expect(allowances!.lines[0].allowancesMinor).toBe(toMinor(200));
  });
});
