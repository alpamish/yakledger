import { describe, it, expect, beforeEach } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, type SeedResult } from "../helpers";
import { POST as BULK_ACTION } from "@/app/api/employees/bulk-action/route";
import { generatePayroll } from "@/services/hr.service";
import { toMinor } from "@/lib/money";

describe("Employee bulk deactivation", () => {
  let s: SeedResult;
  let empId: string;

  beforeEach(async () => {
    s = await seedUsers();
    const emp = await db.employee.create({
      data: {
        fullName: "Bulk Deact Emp",
        fatherName: "F",
        phoneNumber: "0700000001",
        jobTitle: "Operator",
        department: "OPERATIONS",
        hireDate: new Date("2026-01-01"),
        status: "ACTIVE",
        createdBy: s.admin.id,
        baseSalaryMinor: toMinor(25000),
      },
    });
    empId = emp.id;
    await db.salaryHistory.create({
      data: {
        employeeId: empId,
        amountMinor: toMinor(25000),
        currency: "AFN",
        effectiveFrom: new Date("2026-01-01"),
      },
    });
  });

  it("persists quitingDate on bulk deactivation", async () => {
    const res = await BULK_ACTION(
      buildRequest("/api/employees/bulk-action", {
        token: s.adminToken,
        method: "POST",
        body: { ids: [empId], action: "deactivate" },
      })
    );
    expect(res.status).toBe(200);

    const emp = await db.employee.findUnique({ where: { id: empId } });
    expect(emp!.status).toBe("INACTIVE");
    expect(emp!.quitingDate).not.toBeNull();
  });

  it("does not overwrite an existing quitingDate on repeated deactivation", async () => {
    const firstDate = new Date("2026-05-10T00:00:00.000Z");
    await db.employee.update({
      where: { id: empId },
      data: { status: "INACTIVE", quitingDate: firstDate },
    });

    const res = await BULK_ACTION(
      buildRequest("/api/employees/bulk-action", {
        token: s.adminToken,
        method: "POST",
        body: { ids: [empId], action: "deactivate" },
      })
    );
    expect(res.status).toBe(200);

    const emp = await db.employee.findUnique({ where: { id: empId } });
    expect(emp!.status).toBe("INACTIVE");
    expect(new Date(emp!.quitingDate!).toISOString()).toBe(firstDate.toISOString());
  });

  it("clears quitingDate on bulk activation", async () => {
    await db.employee.update({
      where: { id: empId },
      data: { status: "INACTIVE", quitingDate: new Date("2026-05-10") },
    });

    const res = await BULK_ACTION(
      buildRequest("/api/employees/bulk-action", {
        token: s.adminToken,
        method: "POST",
        body: { ids: [empId], action: "activate" },
      })
    );
    expect(res.status).toBe(200);

    const emp = await db.employee.findUnique({ where: { id: empId } });
    expect(emp!.status).toBe("ACTIVE");
    expect(emp!.quitingDate).toBeNull();
  });

  it("gives zero gross in the next period after deactivation before that period", async () => {
    await db.employee.update({
      where: { id: empId },
      data: { status: "INACTIVE", quitingDate: new Date("2026-06-15") },
    });

    const { payroll } = await generatePayroll({
      employeeId: empId,
      periodStart: new Date("2026-07-01"),
      periodEnd: new Date("2026-07-31"),
      createdById: s.admin.id,
    });

    expect(payroll.lines[0].grossPayMinor).toBe(0);
    expect(payroll.lines[0].baseSalaryMinor).toBe(0);
  });

  it("keeps normal gross for active employees", async () => {
    const { payroll } = await generatePayroll({
      employeeId: empId,
      periodStart: new Date("2026-07-01"),
      periodEnd: new Date("2026-07-31"),
      createdById: s.admin.id,
    });

    expect(payroll.lines[0].grossPayMinor).toBe(toMinor(25000));
  });
});
