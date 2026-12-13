import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { buildRequest, seedUsers } from "../helpers";
import { PATCH as PATCH_PAYROLL } from "@/app/api/payroll/[id]/route";
import { generatePayroll } from "@/services/hr.service";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let payrollId = "";
let lineId = "";
let employeeId = "";

beforeAll(async () => {
  tokens = await seedUsers();
  employeeId = tokens.employee.id;
  await db.employee.update({
    where: { id: employeeId },
    data: { baseSalaryMinor: 2500000 },
  });
  await db.salaryHistory.deleteMany({ where: { employeeId } });
  await db.salaryHistory.create({
    data: {
      employeeId,
      amountMinor: 2500000,
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
    },
  });
  const generated = await generatePayroll({
    employeeId,
    periodStart: new Date("2026-11-01"),
    periodEnd: new Date("2026-11-30"),
    createdById: tokens.admin.id,
  });
  payrollId = generated.payroll.id;
  lineId = generated.payroll.lines[0].id;
});

afterAll(async () => {
  if (payrollId) {
    await db.payrollAuditLog.deleteMany({ where: { payrollId } });
    await db.payroll.deleteMany({ where: { id: payrollId } });
  }
});

describe("payroll line mutation audit atomicity", () => {
  it("records the line edit audit event with a successful payroll-line update", async () => {
    const before = await db.payrollAuditLog.count({
      where: { payrollId, action: "LINE_EDITED" },
    });
    const response = await PATCH_PAYROLL(
      buildRequest(`/api/payroll/${payrollId}`, {
        token: tokens.adminToken,
        method: "PATCH",
        body: { lineId, allowancesMinor: 125 },
      }),
      { params: Promise.resolve({ id: payrollId }) }
    );
    expect(response.status).toBe(200);
    expect(await db.payrollAuditLog.count({
      where: { payrollId, action: "LINE_EDITED" },
    })).toBe(before + 1);
  });
});
