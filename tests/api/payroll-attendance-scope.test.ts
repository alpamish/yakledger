import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { GET as listPayroll } from "@/app/api/payroll/route";
import { POST as generatePayroll } from "@/app/api/payroll/route";
import { PATCH as updatePayrollLine } from "@/app/api/payroll/[id]/route";
import { GET as listAttendance } from "@/app/api/attendance/route";
import { GET as employeePayroll } from "@/app/api/employees/[id]/payroll/route";
import { GET as payrollPaymentHistory } from "@/app/api/payroll/[id]/payments/route";
import { buildRequest, seedUsers, type SeedResult, TEST_ADMIN } from "../helpers";

let s: SeedResult;
let assignedEmployeeId = "";
let outsideEmployeeId = "";
let assignedPayrollId = "";
let outsidePayrollId = "";

async function makeEmployee(name: string, createdBy: string) {
  return db.employee.create({
    data: {
      fullName: name,
      fatherName: "Attendance Scope",
      phoneNumber: `07${Math.floor(Math.random() * 1_000_000_000).toString().padStart(9, "0")}`,
      jobTitle: "Worker",
      department: "LABOR",
      hireDate: new Date("2026-01-01"),
      createdBy,
      baseSalaryMinor: 100000,
    },
  });
}

beforeAll(async () => {
  s = await seedUsers();
  const assigned = await makeEmployee("Payroll Attendance Assigned", TEST_ADMIN.id);
  const outside = await makeEmployee("Payroll Attendance Outside", TEST_ADMIN.id);
  assignedEmployeeId = assigned.id;
  outsideEmployeeId = outside.id;
  await db.salaryHistory.create({
    data: {
      employeeId: assignedEmployeeId,
      amountMinor: 100000,
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
      createdById: TEST_ADMIN.id,
    },
  });

  await db.employeeProjectAssignment.create({
    data: {
      employeeId: assignedEmployeeId,
      project: "Payroll Attendance Scope Project",
      startDate: new Date("2026-01-01"),
      createdById: s.manager.id,
    },
  });
  await db.userProjectAccess.create({
    data: {
      userId: s.manager.id,
      project: "Payroll Attendance Scope Project",
      accessLevel: "MANAGE",
      grantedById: s.admin.id,
    },
  });

  const assignedPayroll = await db.payroll.create({
    data: {
      employeeId: assignedEmployeeId,
      periodStart: new Date("2026-09-01"),
      periodEnd: new Date("2026-09-30"),
      status: "APPROVED",
      type: "STANDARD",
      createdById: TEST_ADMIN.id,
      approvedById: TEST_ADMIN.id,
      approvedAt: new Date(),
      lines: {
        create: {
          employeeId: assignedEmployeeId,
          grossPayMinor: 100000,
          netPayableMinor: 100000,
          netPayMinor: 100000,
          paymentStatus: "UNPAID",
          attendanceDays: 20,
        },
      },
    },
  });
  assignedPayrollId = assignedPayroll.id;

  const outsidePayroll = await db.payroll.create({
    data: {
      employeeId: outsideEmployeeId,
      periodStart: new Date("2026-09-01"),
      periodEnd: new Date("2026-09-30"),
      status: "APPROVED",
      type: "STANDARD",
      createdById: TEST_ADMIN.id,
      approvedById: TEST_ADMIN.id,
      approvedAt: new Date(),
      lines: {
        create: {
          employeeId: outsideEmployeeId,
          grossPayMinor: 200000,
          netPayableMinor: 200000,
          netPayMinor: 200000,
          paymentStatus: "UNPAID",
          attendanceDays: 30,
        },
      },
    },
  });
  outsidePayrollId = outsidePayroll.id;
});

afterAll(async () => {
  if (assignedEmployeeId) {
    await db.userProjectAccess.deleteMany({
      where: { userId: s.manager.id, project: "Payroll Attendance Scope Project" },
    });
    await db.payroll.deleteMany({ where: { employeeId: { in: [assignedEmployeeId, outsideEmployeeId] } } });
    await db.payrollAuditLog.deleteMany({
      where: { employeeId: { in: [assignedEmployeeId, outsideEmployeeId] } },
    });
    await db.salaryHistory.deleteMany({ where: { employeeId: { in: [assignedEmployeeId, outsideEmployeeId] } } });
    await db.employeeProjectAssignment.deleteMany({ where: { employeeId: assignedEmployeeId } });
    await db.employee.deleteMany({ where: { id: { in: [assignedEmployeeId, outsideEmployeeId] } } });
  }
});

describe("Payroll attendance-derived data access", () => {
  it("limits payroll list rows and line details to attendance-readable employees", async () => {
    const response = await listPayroll(buildRequest("/api/payroll", { token: s.managerToken }));
    expect(response.status).toBe(200);
    const body = await response.json();
    const employeeIds = body.data.data.map((row: { employeeId: string }) => row.employeeId);
    expect(employeeIds).toContain(assignedEmployeeId);
    expect(employeeIds).not.toContain(outsideEmployeeId);
  });

  it("generates payroll only for attendance-readable employees in a locked transaction", async () => {
    const allowed = await generatePayroll(
      buildRequest("/api/payroll", {
        token: s.managerToken,
        method: "POST",
        body: {
          employeeIds: [assignedEmployeeId],
          periodStart: "2026-10-01",
          periodEnd: "2026-10-31",
          daysPerMonth: 31,
        },
      })
    );
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).data.generated).toBe(1);
    expect(
      await db.payroll.findUnique({
        where: {
          employeeId_periodStart_periodEnd: {
            employeeId: assignedEmployeeId,
            periodStart: new Date("2026-10-01"),
            periodEnd: new Date("2026-10-31"),
          },
        },
      })
    ).not.toBeNull();

    const denied = await generatePayroll(
      buildRequest("/api/payroll", {
        token: s.managerToken,
        method: "POST",
        body: {
          employeeIds: [outsideEmployeeId],
          periodStart: "2026-10-01",
          periodEnd: "2026-10-31",
          daysPerMonth: 31,
        },
      })
    );
    expect(denied.status).toBe(404);
  });

  it("allows attendance MANAGE without widening attendance READ", async () => {
    const [readPermission, managePermission] = await Promise.all([
      db.permission.findUniqueOrThrow({
        where: { name: "employees:attendance:view" },
      }),
      db.permission.findUniqueOrThrow({
        where: { name: "employees:attendance:manage" },
      }),
    ]);
    const previousOverrides = await db.userPermission.findMany({
      where: {
        userId: s.manager.id,
        permissionId: { in: [readPermission.id, managePermission.id] },
      },
    });
    await db.userPermission.upsert({
      where: {
        userId_permissionId: {
          userId: s.manager.id,
          permissionId: readPermission.id,
        },
      },
      create: {
        userId: s.manager.id,
        permissionId: readPermission.id,
        granted: false,
      },
      update: { granted: false },
    });
    await db.userPermission.upsert({
      where: {
        userId_permissionId: {
          userId: s.manager.id,
          permissionId: managePermission.id,
        },
      },
      create: {
        userId: s.manager.id,
        permissionId: managePermission.id,
        granted: true,
      },
      update: { granted: true },
    });

    try {
      const payroll = await db.payroll.findUniqueOrThrow({
        where: {
          employeeId_periodStart_periodEnd: {
            employeeId: assignedEmployeeId,
            periodStart: new Date("2026-10-01"),
            periodEnd: new Date("2026-10-31"),
          },
        },
        include: { lines: true },
      });
      const updated = await updatePayrollLine(
        buildRequest(`/api/payroll/${payroll.id}`, {
          token: s.managerToken,
          method: "PATCH",
          body: {
            lineId: payroll.lines[0].id,
            overtimeHours: 2,
          },
        }),
        { params: Promise.resolve({ id: payroll.id }) }
      );
      expect(updated.status).toBe(200);
      const updatedBody = await updated.json();
      expect(updatedBody.success).toBe(true);
      expect(updatedBody).not.toHaveProperty("data");

      const attendanceRead = await listAttendance(
        buildRequest("/api/attendance", { token: s.managerToken })
      );
      expect(attendanceRead.status).toBe(403);
    } finally {
      await db.userPermission.deleteMany({
        where: {
          userId: s.manager.id,
          permissionId: { in: [readPermission.id, managePermission.id] },
        },
      });
      if (previousOverrides.length > 0) {
        await db.userPermission.createMany({
          data: previousOverrides.map((permission) => ({
            userId: permission.userId,
            permissionId: permission.permissionId,
            granted: permission.granted,
          })),
        });
      }
    }
  });

  it("limits payroll payment history to attendance-readable employees", async () => {
    const allowed = await payrollPaymentHistory(
      buildRequest(`/api/payroll/${assignedPayrollId}/payments`, { token: s.managerToken }),
      { params: Promise.resolve({ id: assignedPayrollId }) }
    );
    expect(allowed.status).toBe(200);

    const denied = await payrollPaymentHistory(
      buildRequest(`/api/payroll/${outsidePayrollId}/payments`, { token: s.managerToken }),
      { params: Promise.resolve({ id: outsidePayrollId }) }
    );
    expect(denied.status).toBe(404);
  });

  it("limits employee payroll history to attendance-readable employees", async () => {
    const allowed = await employeePayroll(
      buildRequest(`/api/employees/${assignedEmployeeId}/payroll`, { token: s.managerToken }),
      { params: Promise.resolve({ id: assignedEmployeeId }) }
    );
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).data).toHaveLength(2);

    const denied = await employeePayroll(
      buildRequest(`/api/employees/${outsideEmployeeId}/payroll`, { token: s.managerToken }),
      { params: Promise.resolve({ id: outsideEmployeeId }) }
    );
    expect(denied.status).toBe(404);
  });
});
