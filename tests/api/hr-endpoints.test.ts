import { afterAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, TEST_MANAGER, type SeedResult } from "../helpers";
import { buildRequest } from "../helpers";

import * as SalaryHistoryRoute from "@/app/api/employees/[id]/salary-history/route";
import * as ContractsRoute from "@/app/api/employees/[id]/contracts/route";
import * as DocumentsRoute from "@/app/api/employees/[id]/documents/route";
import * as LeaveRoute from "@/app/api/employees/[id]/leave/route";
import { PATCH as PATCH_LEAVE } from "@/app/api/employees/[id]/leave/[leaveId]/route";
import * as AssignmentsRoute from "@/app/api/employees/[id]/assignments/route";
import * as EmployeePayrollRoute from "@/app/api/employees/[id]/payroll/route";
import * as AlertsRoute from "@/app/api/employees/alerts/route";
import * as LeaveTypesRoute from "@/app/api/leave-types/route";
import * as PayrollRoute from "@/app/api/payroll/route";
import * as PayrollDetailRoute from "@/app/api/payroll/[id]/route";
import * as PeriodExpensesRoute from "@/app/api/payroll/period-expenses/route";
import * as PayrollExportRoute from "@/app/api/payroll/export/route";
import * as PayrollAllocationsRoute from "@/app/api/payroll/[id]/allocations/route";
import * as PayrollAuditRoute from "@/app/api/payroll/[id]/audit/route";
import * as PayrollPaymentsRoute from "@/app/api/payroll/[id]/payments/route";
import * as PayrollAdjustmentsRoute from "@/app/api/payroll/adjustments/route";
import { DELETE as DELETE_PAYROLL_ADJUSTMENT } from "@/app/api/payroll/adjustments/[id]/route";
import { generatePayroll } from "@/services/hr.service";

let tokens: SeedResult;
let adminEmpId: string;
let mgrEmpId: string;

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function json(res: Response) {
  return res.json();
}

beforeAll(async () => {
  tokens = await seedUsers();
  adminEmpId = tokens.employee.id;
  // Manager-owned employee so record-scoped access succeeds for MANAGER.
  const mgrEmp = await db.employee.create({
    data: {
      fullName: "Mgr HR Emp",
      fatherName: "M",
      phoneNumber: "0700000199",
      jobTitle: "Supervisor",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: TEST_MANAGER.id,
    },
  });
  mgrEmpId = mgrEmp.id;
  await db.employeeProjectAssignment.create({
    data: {
      employeeId: mgrEmpId,
      project: "Manager HR Project",
      startDate: new Date("2026-01-01"),
      createdById: tokens.manager.id,
    },
  });
  await db.userProjectAccess.upsert({
    where: {
      userId_project: {
        userId: tokens.manager.id,
        project: "Manager HR Project",
      },
    },
    create: {
      userId: tokens.manager.id,
      project: "Manager HR Project",
      accessLevel: "MANAGE",
      grantedById: tokens.admin.id,
    },
    update: { accessLevel: "MANAGE" },
  });
});

afterAll(async () => {
  await db.userProjectAccess.deleteMany({
    where: { userId: tokens.manager.id, project: "Manager HR Project" },
  });
});

describe("HR sub-resource permission gates (USER lacks sensitive perms)", () => {
  it("USER cannot view salary history (403)", async () => {
    const res = await SalaryHistoryRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/salary-history`, { token: tokens.userToken }),
      ctx(adminEmpId)
    );
    expect(res.status).toBe(403);
  });

  it("USER cannot view payroll (403)", async () => {
    const res = await EmployeePayrollRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/payroll`, { token: tokens.userToken }),
      ctx(adminEmpId)
    );
    expect(res.status).toBe(403);
  });

  it("USER cannot create a salary change (403)", async () => {
    const res = await SalaryHistoryRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/salary-history`, {
        token: tokens.userToken,
        method: "POST",
        body: { amount: 30000, effectiveFrom: "2026-01-01", reason: "raise" },
      }),
      ctx(adminEmpId)
    );
    expect(res.status).toBe(403);
  });

  it("USER cannot create a contract (403, lacks contract:manage)", async () => {
    const res = await ContractsRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/contracts`, {
        token: tokens.userToken,
        method: "POST",
        body: { contractNumber: "C-1", startDate: "2026-01-01" },
      }),
      ctx(adminEmpId)
    );
    expect(res.status).toBe(403);
  });

  it("USER cannot create a document (403, lacks documents:manage)", async () => {
    const res = await DocumentsRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/documents`, {
        token: tokens.userToken,
        method: "POST",
        body: { documentType: "ID_CARD" },
      }),
      ctx(adminEmpId)
    );
    expect(res.status).toBe(403);
  });

  it("USER cannot generate payroll (403, lacks payroll:manage)", async () => {
    const res = await PayrollRoute.POST(
      buildRequest(`/api/payroll`, {
        token: tokens.userToken,
        method: "POST",
        body: { periodStart: "2026-06-01", periodEnd: "2026-06-30", employeeIds: [adminEmpId] },
      })
    );
    expect(res.status).toBe(403);
  });

  it("USER with view perm but no record access gets 404 on another's contracts", async () => {
    const res = await ContractsRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/contracts`, { token: tokens.userToken }),
      ctx(adminEmpId)
    );
    expect(res.status).toBe(404);
  });
});

describe("HR sub-resource ADMIN access (unrestricted)", () => {
  it("reads and creates salary history", async () => {
    const get = await SalaryHistoryRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/salary-history`, { token: tokens.adminToken }),
      ctx(adminEmpId)
    );
    expect(get.status).toBe(200);
    const created = await SalaryHistoryRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/salary-history`, {
        token: tokens.adminToken,
        method: "POST",
        body: { amount: 30000, effectiveFrom: "2026-01-01", reason: "initial" },
      }),
      ctx(adminEmpId)
    );
    expect(created.status).toBe(201);
    const body = await json(created);
    expect(body.data.amountMinor).toBe(3000000);
  });

  it("reads and creates contracts", async () => {
    const get = await ContractsRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/contracts`, { token: tokens.adminToken }),
      ctx(adminEmpId)
    );
    expect(get.status).toBe(200);
    const created = await ContractsRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/contracts`, {
        token: tokens.adminToken,
        method: "POST",
        body: { contractNumber: "K-100", startDate: "2026-01-01", fileUrl: "/uploads/contract.pdf" },
      }),
      ctx(adminEmpId)
    );
    expect(created.status).toBe(201);
  });

  it("reads and creates documents", async () => {
    const get = await DocumentsRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/documents`, { token: tokens.adminToken }),
      ctx(adminEmpId)
    );
    expect(get.status).toBe(200);
    const created = await DocumentsRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/documents`, {
        token: tokens.adminToken,
        method: "POST",
        body: { documentType: "PASSPORT" },
      }),
      ctx(adminEmpId)
    );
    expect(created.status).toBe(201);
  });

  it("reads and creates leave requests", async () => {
    const get = await LeaveRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/leave`, { token: tokens.adminToken }),
      ctx(adminEmpId)
    );
    expect(get.status).toBe(200);
    const created = await LeaveRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/leave`, {
        token: tokens.adminToken,
        method: "POST",
        body: { startDate: "2026-06-10", endDate: "2026-06-12", reason: "vacation" },
      }),
      ctx(adminEmpId)
    );
    expect(created.status).toBe(201);
  });

  it("reads and creates assignments", async () => {
    const get = await AssignmentsRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/assignments`, { token: tokens.adminToken }),
      ctx(adminEmpId)
    );
    expect(get.status).toBe(200);
    const created = await AssignmentsRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/assignments`, {
        token: tokens.adminToken,
        method: "POST",
        body: { project: "Road A", startDate: "2026-06-01" },
      }),
      ctx(adminEmpId)
    );
    expect(created.status).toBe(201);
  });

  it("reads payroll for an employee", async () => {
    const get = await EmployeePayrollRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/payroll`, { token: tokens.adminToken }),
      ctx(adminEmpId)
    );
    expect(get.status).toBe(200);
  });

  it("reads HR alerts", async () => {
    const get = await AlertsRoute.GET(
      buildRequest(`/api/employees/alerts`, { token: tokens.adminToken })
    );
    expect(get.status).toBe(200);
  });

  it("reads and creates leave types", async () => {
    const get = await LeaveTypesRoute.GET(
      buildRequest(`/api/leave-types`, { token: tokens.adminToken })
    );
    expect(get.status).toBe(200);
    const created = await LeaveTypesRoute.POST(
      buildRequest(`/api/leave-types`, {
        token: tokens.adminToken,
        method: "POST",
        body: { name: "Annual", isPaid: true, defaultDays: 20 },
      })
    );
    expect(created.status).toBe(201);
  });
});

describe("HR access for MANAGER on its own employee", () => {
  it("rejects a payroll-line ID that does not belong to the route payroll", async () => {
    await db.employee.updateMany({
      where: { id: { in: [mgrEmpId, adminEmpId] } },
      data: { baseSalaryMinor: 2500000 },
    });
    await db.salaryHistory.deleteMany({
      where: { employeeId: { in: [mgrEmpId, adminEmpId] } },
    });
    for (const employeeId of [mgrEmpId, adminEmpId]) {
      await db.salaryHistory.create({
        data: {
          employeeId,
          amountMinor: 2500000,
          currency: "AFN",
          effectiveFrom: new Date("2026-01-01"),
        },
      });
    }

    const { payroll: ownPayroll } = await generatePayroll({
      employeeId: mgrEmpId,
      periodStart: new Date("2026-11-01"),
      periodEnd: new Date("2026-11-30"),
      createdById: tokens.manager.id,
    });
    const { payroll: foreignPayroll } = await generatePayroll({
      employeeId: adminEmpId,
      periodStart: new Date("2026-11-01"),
      periodEnd: new Date("2026-11-30"),
      createdById: tokens.admin.id,
    });
    const foreignLineId = foreignPayroll.lines[0].id;

    const res = await PayrollDetailRoute.PATCH(
      buildRequest(`/api/payroll/${ownPayroll.id}`, {
        token: tokens.managerToken,
        method: "PATCH",
        body: { lineId: foreignLineId, allowancesMinor: 500 },
      }),
      ctx(ownPayroll.id)
    );
    expect(res.status).toBe(404);

    const unchanged = await db.payrollLine.findUnique({ where: { id: foreignLineId } });
    expect(unchanged?.allowancesMinor).toBe(0);
  });

  it("scopes employee payroll history and binds approve/revert to the path employee", async () => {
    await db.employee.update({
      where: { id: adminEmpId },
      data: { baseSalaryMinor: 2500000 },
    });
    await db.salaryHistory.deleteMany({ where: { employeeId: adminEmpId } });
    await db.salaryHistory.create({
      data: {
        employeeId: adminEmpId,
        amountMinor: 2500000,
        currency: "AFN",
        effectiveFrom: new Date("2026-01-01"),
      },
    });
    const { payroll: foreignPayroll } = await generatePayroll({
      employeeId: adminEmpId,
      periodStart: new Date("2026-10-01"),
      periodEnd: new Date("2026-10-31"),
      createdById: tokens.admin.id,
    });

    const ownHistory = await EmployeePayrollRoute.GET(
      buildRequest(`/api/employees/${mgrEmpId}/payroll`, { token: tokens.managerToken }),
      ctx(mgrEmpId)
    );
    expect(ownHistory.status).toBe(200);

    const foreignHistory = await EmployeePayrollRoute.GET(
      buildRequest(`/api/employees/${adminEmpId}/payroll`, { token: tokens.managerToken }),
      ctx(adminEmpId)
    );
    expect(foreignHistory.status).toBe(404);

    const mismatchedAction = await EmployeePayrollRoute.POST(
      buildRequest(`/api/employees/${mgrEmpId}/payroll`, {
        token: tokens.managerToken,
        method: "POST",
        body: { action: "approve", payrollId: foreignPayroll.id },
      }),
      ctx(mgrEmpId)
    );
    expect(mismatchedAction.status).toBe(404);

    const unchanged = await db.payroll.findUnique({ where: { id: foreignPayroll.id } });
    expect(unchanged?.status).toBe("DRAFT");
  });

  it("allows period-expense preview only for employees within the manager's access scope", async () => {
    const own = await PeriodExpensesRoute.GET(
      buildRequest(
        `/api/payroll/period-expenses?employeeId=${mgrEmpId}&periodStart=2026-08-01&periodEnd=2026-08-31`,
        { token: tokens.managerToken }
      )
    );
    expect(own.status).toBe(200);

    const foreign = await PeriodExpensesRoute.GET(
      buildRequest(
        `/api/payroll/period-expenses?employeeId=${adminEmpId}&periodStart=2026-08-01&periodEnd=2026-08-31`,
        { token: tokens.managerToken }
      )
    );
    expect(foreign.status).toBe(404);
    expect((await foreign.json()).error).toContain("not accessible");
  });

  it("allows scoped payroll generation but rejects a mixed in-scope/foreign employee batch before any payroll is created", async () => {
    await db.employee.updateMany({
      where: { id: { in: [mgrEmpId, adminEmpId] } },
      data: { baseSalaryMinor: 2500000 },
    });
    await db.salaryHistory.deleteMany({
      where: { employeeId: { in: [mgrEmpId, adminEmpId] } },
    });
    await db.salaryHistory.create({
      data: {
        employeeId: mgrEmpId,
        amountMinor: 2500000,
        currency: "AFN",
        effectiveFrom: new Date("2026-01-01"),
      },
    });
    await db.salaryHistory.create({
      data: {
        employeeId: adminEmpId,
        amountMinor: 2500000,
        currency: "AFN",
        effectiveFrom: new Date("2026-01-01"),
      },
    });

    const allowed = await PayrollRoute.POST(
      buildRequest("/api/payroll", {
        token: tokens.managerToken,
        method: "POST",
        body: {
          periodStart: "2026-08-01",
          periodEnd: "2026-08-31",
          employeeIds: [mgrEmpId],
        },
      })
    );
    expect(allowed.status).toBe(200);

    const mixed = await PayrollRoute.POST(
      buildRequest("/api/payroll", {
        token: tokens.managerToken,
        method: "POST",
        body: {
          periodStart: "2026-09-01",
          periodEnd: "2026-09-30",
          employeeIds: [mgrEmpId, adminEmpId],
        },
      })
    );
    expect(mixed.status).toBe(404);
    expect((await mixed.json()).error).toContain("not accessible");

    const mixedPeriodPayrolls = await db.payroll.findMany({
      where: {
        employeeId: { in: [mgrEmpId, adminEmpId] },
        periodStart: new Date("2026-09-01"),
      },
    });
    expect(mixedPeriodPayrolls).toHaveLength(0);
  });

  it("scopes payroll allocations, audit, payments and adjustment deletion to the employee", async () => {
    await db.employee.update({ where: { id: adminEmpId }, data: { baseSalaryMinor: 2500000 } });
    await db.salaryHistory.deleteMany({ where: { employeeId: adminEmpId } });
    await db.salaryHistory.create({
      data: {
        employeeId: adminEmpId,
        amountMinor: 2500000,
        currency: "AFN",
        effectiveFrom: new Date("2026-01-01"),
      },
    });
    const { payroll: foreignPayroll } = await generatePayroll({
      employeeId: adminEmpId,
      periodStart: new Date("2026-12-01"),
      periodEnd: new Date("2026-12-31"),
      createdById: tokens.admin.id,
    });
    const adjustment = await db.payrollAdjustment.create({
      data: {
        employeeId: adminEmpId,
        payrollId: foreignPayroll.id,
        kind: "OTHER",
        amountMinor: 100,
        reason: "scope test",
        createdById: tokens.admin.id,
      },
    });

    const allocations = await PayrollAllocationsRoute.GET(
      buildRequest(`/api/payroll/${foreignPayroll.id}/allocations`, { token: tokens.managerToken }),
      ctx(foreignPayroll.id)
    );
    const audit = await PayrollAuditRoute.GET(
      buildRequest(`/api/payroll/${foreignPayroll.id}/audit`, { token: tokens.managerToken }),
      ctx(foreignPayroll.id)
    );
    const payments = await PayrollPaymentsRoute.GET(
      buildRequest(`/api/payroll/${foreignPayroll.id}/payments`, { token: tokens.managerToken }),
      ctx(foreignPayroll.id)
    );
    const payrollDelete = await PayrollDetailRoute.DELETE(
      buildRequest(`/api/payroll/${foreignPayroll.id}`, { token: tokens.managerToken, method: "DELETE" }),
      ctx(foreignPayroll.id)
    );
    const deleted = await DELETE_PAYROLL_ADJUSTMENT(
      buildRequest(`/api/payroll/adjustments/${adjustment.id}`, { token: tokens.managerToken, method: "DELETE" }),
      ctx(adjustment.id)
    );
    const createdForeignAdjustment = await PayrollAdjustmentsRoute.POST(
      buildRequest("/api/payroll/adjustments", {
        token: tokens.managerToken,
        method: "POST",
        body: {
          employeeId: adminEmpId,
          kind: "OTHER",
          amount: 50,
          reason: "foreign adjustment",
        },
      })
    );

    expect(allocations.status).toBe(404);
    expect(audit.status).toBe(404);
    expect(payments.status).toBe(404);
    expect(payrollDelete.status).toBe(404);
    expect(deleted.status).toBe(404);
    expect(await db.payroll.findUnique({ where: { id: foreignPayroll.id } })).toBeTruthy();
    expect(createdForeignAdjustment.status).toBe(404);
    expect(await db.payrollAdjustment.findUnique({ where: { id: adjustment.id } })).toBeTruthy();

    await db.payrollAdjustment.delete({ where: { id: adjustment.id } });
    await db.payroll.delete({ where: { id: foreignPayroll.id } });
  });

  it("MANAGER can read salary history of an employee it owns", async () => {
    const get = await SalaryHistoryRoute.GET(
      buildRequest(`/api/employees/${mgrEmpId}/salary-history`, { token: tokens.managerToken }),
      ctx(mgrEmpId)
    );
    expect(get.status).toBe(200);
  });

  it("does not let a leave ID from another employee be approved through the URL parent", async () => {
    const created = await LeaveRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/leave`, {
        token: tokens.adminToken,
        method: "POST",
        body: { startDate: "2026-12-20", endDate: "2026-12-21", reason: "parent binding test" },
      }),
      ctx(adminEmpId)
    );
    expect(created.status).toBe(201);
    const leaveId = (await created.json()).data.id as string;
    const response = await PATCH_LEAVE(
      buildRequest(`/api/employees/${mgrEmpId}/leave/${leaveId}`, {
        token: tokens.adminToken,
        method: "PATCH",
        body: { status: "APPROVED" },
      }),
      { params: Promise.resolve({ id: mgrEmpId, leaveId }) }
    );
    expect(response.status).toBe(404);
    const unchanged = await db.employeeLeave.findUniqueOrThrow({ where: { id: leaveId } });
    expect(unchanged.status).not.toBe("APPROVED");
    await db.employeeLeave.delete({ where: { id: leaveId } });
  });

  it("MANAGER cannot create contracts, documents or leave for an employee outside its scope", async () => {
    const permissionNames = [
      "employees:contract:manage",
      "employees:documents:manage",
      "employees:leave:manage",
    ];
    const previousGrants: Array<{ permissionId: string; granted: boolean } | null> = [];
    const grantedIds: string[] = [];
    for (const name of permissionNames) {
      const permission = await db.permission.findUnique({ where: { name } });
      expect(permission).toBeTruthy();
      grantedIds.push(permission!.id);
      const previous = await db.userPermission.findUnique({
        where: { userId_permissionId: { userId: tokens.manager.id, permissionId: permission!.id } },
      });
      previousGrants.push(previous ? { permissionId: permission!.id, granted: previous.granted } : null);
      await db.userPermission.upsert({
        where: { userId_permissionId: { userId: tokens.manager.id, permissionId: permission!.id } },
        create: { userId: tokens.manager.id, permissionId: permission!.id, granted: true },
        update: { granted: true },
      });
    }

    try {
      const contractNumber = "SCOPE-FOREIGN-CONTRACT";
      const contract = await ContractsRoute.POST(
        buildRequest(`/api/employees/${adminEmpId}/contracts`, {
          token: tokens.managerToken,
          method: "POST",
          body: { contractNumber, startDate: "2026-04-01" },
        }),
        ctx(adminEmpId)
      );
      const document = await DocumentsRoute.POST(
        buildRequest(`/api/employees/${adminEmpId}/documents`, {
          token: tokens.managerToken,
          method: "POST",
          body: { documentType: "PASSPORT", documentNumber: "FOREIGN-SCOPE-DOC" },
        }),
        ctx(adminEmpId)
      );
      const leave = await LeaveRoute.POST(
        buildRequest(`/api/employees/${adminEmpId}/leave`, {
          token: tokens.managerToken,
          method: "POST",
          body: { startDate: "2026-04-10", endDate: "2026-04-11", reason: "foreign scope" },
        }),
        ctx(adminEmpId)
      );

      expect(contract.status).toBe(404);
      expect(document.status).toBe(404);
      expect(leave.status).toBe(404);
      expect(await db.employeeContract.count({ where: { employeeId: adminEmpId, contractNumber } })).toBe(0);
      expect(await db.employeeDocument.count({ where: { employeeId: adminEmpId, documentNumber: "FOREIGN-SCOPE-DOC" } })).toBe(0);
      expect(await db.employeeLeave.count({ where: { employeeId: adminEmpId, reason: "foreign scope" } })).toBe(0);
    } finally {
      for (let i = 0; i < grantedIds.length; i++) {
        const previous = previousGrants[i];
        if (previous) {
          await db.userPermission.update({
            where: { userId_permissionId: { userId: tokens.manager.id, permissionId: previous.permissionId } },
            data: { granted: previous.granted },
          });
        } else {
          await db.userPermission.deleteMany({
            where: { userId: tokens.manager.id, permissionId: grantedIds[i] },
          });
        }
      }
    }
  });

  it("MANAGER cannot create an assignment for an employee outside its scope", async () => {
    const response = await AssignmentsRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/assignments`, {
        token: tokens.managerToken,
        method: "POST",
        body: { project: "Foreign Project", startDate: "2026-02-01" },
      }),
      ctx(adminEmpId)
    );
    expect(response.status).toBe(404);
    expect(await db.employeeProjectAssignment.count({ where: { employeeId: adminEmpId, project: "Foreign Project" } })).toBe(0);
  });

  it("MANAGER cannot create salary history for an employee outside its scope", async () => {
    const response = await SalaryHistoryRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/salary-history`, {
        token: tokens.managerToken,
        method: "POST",
        body: { amount: 50000, effectiveFrom: "2026-03-01", reason: "foreign raise" },
      }),
      ctx(adminEmpId)
    );
    expect(response.status).toBe(404);
    expect(await db.salaryHistory.findUnique({
      where: { employeeId_effectiveFrom: { employeeId: adminEmpId, effectiveFrom: new Date("2026-03-01") } },
    })).toBeNull();
  });

  it("MANAGER can create a salary change for an employee it owns", async () => {
    const created = await SalaryHistoryRoute.POST(
      buildRequest(`/api/employees/${mgrEmpId}/salary-history`, {
        token: tokens.managerToken,
        method: "POST",
        body: { amount: 28000, effectiveFrom: "2026-02-01", reason: "raise" },
      }),
      ctx(mgrEmpId)
    );
    expect(created.status).toBe(201);
  });
});

describe("Payroll generate + approve via API", () => {
  it("ADMIN generates then approves a payroll", async () => {
    await db.employee.update({
      where: { id: adminEmpId },
      data: { baseSalaryMinor: 2500000 },
    });

    const gen = await PayrollRoute.POST(
      buildRequest(`/api/payroll`, {
        token: tokens.adminToken,
        method: "POST",
        body: { periodStart: "2026-06-01", periodEnd: "2026-06-30", employeeIds: [adminEmpId] },
      })
    );
    expect(gen.status).toBe(200);

    const list = await PayrollRoute.GET(
      buildRequest(`/api/payroll`, { token: tokens.adminToken })
    );
    const listBody = await json(list);
    const payroll = listBody.data.data.find((p: any) => p.employeeId === adminEmpId);
    expect(payroll).toBeDefined();

    const approve = await EmployeePayrollRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/payroll`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "approve", payrollId: payroll.id, paymentMethod: "CASH" },
      }),
      ctx(adminEmpId)
    );
    expect(approve.status).toBe(200);
    const approvedBody = await json(approve);
    expect(approvedBody.data.status).toBe("APPROVED");

    // Revert the approved payroll back to DRAFT.
    const revert = await EmployeePayrollRoute.POST(
      buildRequest(`/api/employees/${adminEmpId}/payroll`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "revert", payrollId: payroll.id, reason: "correction" },
      }),
      ctx(adminEmpId)
    );
    expect(revert.status).toBe(200);
    const revertBody = await json(revert);
    expect(revertBody.data.status).toBe("DRAFT");
  });
});

describe("Payroll reporting (summary + CSV export)", () => {
  it("GET /api/payroll returns an aggregated summary", async () => {
    await db.employee.update({
      where: { id: adminEmpId },
      data: { baseSalaryMinor: 2500000, hireDate: new Date("2026-01-01") },
    });
    await db.salaryHistory.deleteMany({ where: { employeeId: adminEmpId } });
    await db.salaryHistory.create({
      data: {
        employeeId: adminEmpId,
        amountMinor: 2500000,
        currency: "AFN",
        effectiveFrom: new Date("2026-01-01"),
      },
    });
    await PayrollRoute.POST(
      buildRequest(`/api/payroll`, {
        token: tokens.adminToken,
        method: "POST",
        body: { periodStart: "2026-07-01", periodEnd: "2026-07-31", employeeIds: [adminEmpId] },
      })
    );

    const list = await PayrollRoute.GET(
      buildRequest(`/api/payroll`, { token: tokens.adminToken })
    );
    expect(list.status).toBe(200);
    const body = await json(list);
    expect(body.data.summary).toBeDefined();
    expect(body.data.summary.totalGrossMinor).toBeGreaterThanOrEqual(2500000);
  });

  it("GET /api/payroll/export returns CSV", async () => {
    const res = await PayrollExportRoute.GET(
      buildRequest(`/api/payroll/export`, { token: tokens.adminToken })
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.startsWith("Employee No,Employee,Department")).toBe(true);
    expect(text).toContain("Gross (AFN)");
  });

  it("USER cannot export payroll (403)", async () => {
    const res = await PayrollExportRoute.GET(
      buildRequest(`/api/payroll/export`, { token: tokens.userToken })
    );
    expect(res.status).toBe(403);
  });
});
