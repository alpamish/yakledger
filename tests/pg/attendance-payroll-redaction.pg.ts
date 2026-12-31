import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { toMinor } from "@/lib/money";
import { seedUsers, buildRequest, type SeedResult } from "../helpers";
import { GET as exportPayroll } from "@/app/api/payroll/export/route";
import { PATCH as patchPayrollLine } from "@/app/api/payroll/[id]/route";
import { updatePayrollLine } from "@/services/hr.service";
import {
  clearAttendancePermissions,
  grantAttendanceRecord,
  makeAttendanceEmployee,
  resetAttendanceActorState,
  responseText,
  setAttendancePermission,
} from "./attendance-test-helpers";

/**
 * Target payroll export policy (A11): payroll export requires attendance view
 * and scopes rows to the caller's attendance roster. This is stricter than the
 * source branch's per-row redaction; these PostgreSQL tests pin the target
 * all-or-nothing scope contract and the attendance authorization on payroll
 * line edits (overtimeHours and extraDaysPayMinor).
 */

async function makePayrollEmployee(
  createdBy: string,
  fullName: string
) {
  const employee = await makeAttendanceEmployee(createdBy, fullName, {
    salary: 30000,
    baseSalaryMinor: toMinor(30000),
  });
  await db.salaryHistory.create({
    data: {
      employeeId: employee.id,
      amountMinor: toMinor(30000),
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
      createdById: createdBy,
    },
  });
  await db.employeeCashAccount.create({ data: { employeeId: employee.id } });
  return employee;
}

async function makePayrollWithLine(
  employeeId: string,
  createdBy: string,
  opts: {
    attendanceDays?: number;
    extraDays?: number;
    overtimeHours?: number;
    overtimePayMinor?: number;
    extraDaysPayMinor?: number;
    grossPayMinor?: number;
  } = {}
) {
  const grossPayMinor = opts.grossPayMinor ?? 3080000;
  const payroll = await db.payroll.create({
    data: {
      employeeId,
      periodStart: new Date("2026-09-01"),
      periodEnd: new Date("2026-09-30"),
      status: "DRAFT",
      currency: "AFN",
      daysPerMonth: 31,
      createdById: createdBy,
      lines: {
        create: {
          employeeId,
          baseSalaryMinor: 3000000,
          attendanceDays: opts.attendanceDays ?? 20,
          extraDays: opts.extraDays ?? 3,
          extraDaysPayMinor: opts.extraDaysPayMinor ?? 30000,
          overtimeHours: opts.overtimeHours ?? 12,
          overtimePayMinor: opts.overtimePayMinor ?? 50000,
          grossPayMinor,
          netPayableMinor: grossPayMinor,
          netPayMinor: grossPayMinor,
          paymentStatus: "UNPAID",
        },
      },
    },
    include: { lines: true },
  });
  return { payroll, line: payroll.lines[0] };
}

const patchLine = (token: string, payrollId: string, body: Record<string, unknown>) =>
  patchPayrollLine(
    buildRequest(`/api/payroll/${payrollId}`, {
      token,
      method: "PATCH",
      body,
    }),
    { params: Promise.resolve({ id: payrollId }) }
  );

async function payrollExportJson(token: string) {
  const res = await exportPayroll(
    buildRequest("/api/payroll/export?format=json", { token })
  );
  expect(res.status).toBe(200);
  return JSON.parse(await responseText(res)) as {
    success: boolean;
    data: Array<{
      employee: { id: string; fullName: string };
      lines: Array<Record<string, unknown>>;
    }>;
  };
}

async function payrollExportCsv(token: string) {
  const res = await exportPayroll(
    buildRequest("/api/payroll/export?format=csv", { token })
  );
  expect(res.status).toBe(200);
  return responseText(res);
}

describe("PostgreSQL payroll export attendance scope", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await resetAttendanceActorState(s);
  });

  it("denies payroll export when payroll view is held but attendance view is denied", async () => {
    await setAttendancePermission(s.user.id, "employees:payroll:view", true);
    await clearAttendancePermissions(s.user.id);
    const res = await exportPayroll(
      buildRequest("/api/payroll/export?format=json", { token: s.userToken })
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(
      "Attendance view permission is required for payroll export"
    );
  });

  it("exports only in-scope payroll rows with attendance fields in JSON and CSV", async () => {
    await setAttendancePermission(s.user.id, "employees:payroll:view", true);
    const owned = await makePayrollEmployee(s.user.id, "PG Export Owned");
    const foreign = await makePayrollEmployee(s.admin.id, "PG Export Foreign");
    await makePayrollWithLine(owned.id, s.user.id, {
      attendanceDays: 19,
      overtimeHours: 4,
    });
    await makePayrollWithLine(foreign.id, s.admin.id);

    const payload = await payrollExportJson(s.userToken);
    const ownedRow = payload.data.find((row) => row.employee.id === owned.id);
    const foreignRow = payload.data.find((row) => row.employee.id === foreign.id);
    expect(ownedRow).toBeTruthy();
    expect(foreignRow).toBeUndefined();
    expect(ownedRow!.lines[0].attendanceDays).toBe(19);
    expect(ownedRow!.lines[0].overtimeHours).toBe(4);
    expect(ownedRow!.lines[0].extraDaysPayMinor).toBe(30000);
    for (const field of [
      "attendanceDays",
      "extraDays",
      "extraDaysPayMinor",
      "overtimeHours",
      "overtimePayMinor",
    ]) {
      expect(ownedRow!.lines[0]).toHaveProperty(field);
    }

    const csv = await payrollExportCsv(s.userToken);
    expect(csv).toContain("PG Export Owned");
    expect(csv).not.toContain("PG Export Foreign");
    const lines = csv.split("\n");
    const header = lines[0].split(",");
    const index = (name: string) => header.indexOf(name);
    const ownedCsvLine = lines.find((line) => line.includes("PG Export Owned"));
    expect(ownedCsvLine).toBeTruthy();
    const cells = ownedCsvLine!.split(",");
    expect(cells[index("Attendance Days")]).toBe("19");
    expect(cells[index("Overtime Hours")]).toBe("4");
    expect(cells[index("Extra Day Pay (AFN)")]).toBe("300");
  });

  it("uses view_all to expose foreign attendance fields in both export formats", async () => {
    await setAttendancePermission(s.user.id, "employees:payroll:view", true);
    await setAttendancePermission(s.user.id, "employees:attendance:view_all", true);
    const foreign = await makePayrollEmployee(s.admin.id, "PG Export View All");
    await makePayrollWithLine(foreign.id, s.admin.id, {
      attendanceDays: 22,
      extraDays: 1,
      overtimeHours: 8,
    });

    const payload = await payrollExportJson(s.userToken);
    const row = payload.data.find((entry) => entry.employee.id === foreign.id);
    expect(row).toBeTruthy();
    expect(row!.lines[0].attendanceDays).toBe(22);
    expect(row!.lines[0].overtimeHours).toBe(8);
    expect(row!.lines[0].extraDays).toBe(1);

    const csv = await payrollExportCsv(s.userToken);
    const lines = csv.split("\n");
    const header = lines[0].split(",");
    const index = (name: string) => header.indexOf(name);
    const csvLine = lines.find((line) => line.includes("PG Export View All"));
    expect(csvLine).toBeTruthy();
    const cells = csvLine!.split(",");
    expect(cells[index("Attendance Days")]).toBe("22");
    expect(cells[index("Overtime Hours")]).toBe("8");
    expect(cells[index("Extra Days")]).toBe("1");
  });
});

describe("PostgreSQL payroll line attendance manage scope", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await resetAttendanceActorState(s);
  });

  it("allows an owned employee's overtime and extraDaysPayMinor to be edited", async () => {
    await setAttendancePermission(s.user.id, "employees:payroll:manage", true);
    const owned = await makePayrollEmployee(s.user.id, "PG Line Owned");
    const { payroll, line } = await makePayrollWithLine(owned.id, s.user.id, {
      overtimeHours: 4,
    });

    const overtimeRes = await patchLine(s.userToken, payroll.id, {
      lineId: line.id,
      overtimeHours: 6,
    });
    expect(overtimeRes.status).toBe(200);
    expect(
      (await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } }))
        .overtimeHours
    ).toBe(6);

    const extraDaysRes = await patchLine(s.userToken, payroll.id, {
      lineId: line.id,
      extraDaysPayMinor: 250,
    });
    expect(extraDaysRes.status).toBe(200);
    const updated = await db.payrollLine.findUniqueOrThrow({
      where: { id: line.id },
    });
    expect(updated.extraDaysPayMinor).toBe(toMinor(250));
  });

  it("requires attendance manage permission for extraDaysPayMinor", async () => {
    await setAttendancePermission(s.user.id, "employees:payroll:manage", true);
    await setAttendancePermission(s.user.id, "employees:attendance:manage", false);
    await setAttendancePermission(s.user.id, "employees:attendance:manage_all", false);
    const owned = await makePayrollEmployee(s.user.id, "PG Line No Attendance Manage");
    const { payroll, line } = await makePayrollWithLine(owned.id, s.user.id);
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    const res = await patchLine(s.userToken, payroll.id, {
      lineId: line.id,
      extraDaysPayMinor: 100,
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(
      "Attendance manage permission is required to change attendance-derived payroll fields"
    );
    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.extraDaysPayMinor).toBe(before.extraDaysPayMinor);
    expect(after.grossPayMinor).toBe(before.grossPayMinor);
  });

  it("refuses attendance-derived edits for an inaccessible employee without mutation", async () => {
    await setAttendancePermission(s.user.id, "employees:payroll:manage", true);
    const foreign = await makePayrollEmployee(s.admin.id, "PG Line Foreign");
    const { payroll, line } = await makePayrollWithLine(foreign.id, s.admin.id, {
      overtimeHours: 12,
      extraDaysPayMinor: 30000,
    });
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    const res = await patchLine(s.userToken, payroll.id, {
      lineId: line.id,
      overtimeHours: 99,
      extraDaysPayMinor: 250,
    });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Payroll not found or not accessible");
    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overtimeHours).toBe(before.overtimeHours);
    expect(after.extraDaysPayMinor).toBe(before.extraDaysPayMinor);
    expect(after.grossPayMinor).toBe(before.grossPayMinor);
  });

  it("does not let a view-only attendance grant authorize attendance-derived edits", async () => {
    await setAttendancePermission(s.user.id, "employees:payroll:manage", true);
    const granted = await makePayrollEmployee(s.admin.id, "PG Line View Grant");
    await grantAttendanceRecord(granted.id, s.user.id, "view", s.admin.id);
    const { payroll, line } = await makePayrollWithLine(granted.id, s.admin.id, {
      overtimeHours: 5,
    });

    const res = await patchLine(s.userToken, payroll.id, {
      lineId: line.id,
      overtimeHours: 30,
    });
    expect(res.status).toBe(404);
    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overtimeHours).toBe(5);
  });

  it("allows an explicit edit grant to authorize attendance-derived edits", async () => {
    await setAttendancePermission(s.user.id, "employees:payroll:manage", true);
    const granted = await makePayrollEmployee(s.admin.id, "PG Line Edit Grant");
    await grantAttendanceRecord(granted.id, s.user.id, "edit", s.admin.id);
    const { payroll, line } = await makePayrollWithLine(granted.id, s.admin.id, {
      overtimeHours: 5,
    });

    const res = await patchLine(s.userToken, payroll.id, {
      lineId: line.id,
      overtimeHours: 9,
    });
    expect(res.status).toBe(200);
    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overtimeHours).toBe(9);
  });

  it("updates an owned line while refusing a foreign line in the same session", async () => {
    await setAttendancePermission(s.user.id, "employees:payroll:manage", true);
    const owned = await makePayrollEmployee(s.user.id, "PG Mixed Owned");
    const foreign = await makePayrollEmployee(s.admin.id, "PG Mixed Foreign");
    const ownedPayroll = await makePayrollWithLine(owned.id, s.user.id, {
      overtimeHours: 2,
    });
    const foreignPayroll = await makePayrollWithLine(foreign.id, s.admin.id, {
      overtimeHours: 7,
    });
    const foreignBefore = await db.payrollLine.findUniqueOrThrow({
      where: { id: foreignPayroll.line.id },
    });

    const ownedRes = await patchLine(s.userToken, ownedPayroll.payroll.id, {
      lineId: ownedPayroll.line.id,
      overtimeHours: 11,
    });
    const foreignRes = await patchLine(s.userToken, foreignPayroll.payroll.id, {
      lineId: foreignPayroll.line.id,
      overtimeHours: 40,
    });

    expect(ownedRes.status).toBe(200);
    expect(foreignRes.status).toBe(404);
    expect(
      (await db.payrollLine.findUniqueOrThrow({ where: { id: ownedPayroll.line.id } }))
        .overtimeHours
    ).toBe(11);
    const foreignAfter = await db.payrollLine.findUniqueOrThrow({
      where: { id: foreignPayroll.line.id },
    });
    expect(foreignAfter.overtimeHours).toBe(foreignBefore.overtimeHours);
    expect(foreignAfter.grossPayMinor).toBe(foreignBefore.grossPayMinor);
  });
});

describe("PostgreSQL updatePayrollLine service defense-in-depth", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await resetAttendanceActorState(s);
  });

  it("rejects attendance-derived edits without an explicit authorization context", async () => {
    const owned = await makePayrollEmployee(s.user.id, "PG Service No Auth");
    const { line } = await makePayrollWithLine(owned.id, s.user.id, {
      overtimeHours: 4,
    });
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    await expect(
      updatePayrollLine(line.id, { overtimeHours: 9 }, s.user.id)
    ).rejects.toThrow(/authorization context/i);
    await expect(
      updatePayrollLine(line.id, { extraDaysPayMinor: 9000 }, s.user.id)
    ).rejects.toThrow(/authorization context/i);

    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overtimeHours).toBe(before.overtimeHours);
    expect(after.extraDaysPayMinor).toBe(before.extraDaysPayMinor);
    expect(after.grossPayMinor).toBe(before.grossPayMinor);
  });

  it("rejects an actor without attendance manage permission", async () => {
    await clearAttendancePermissions(s.user.id);
    const owned = await makePayrollEmployee(s.user.id, "PG Service Cleared");
    const { line } = await makePayrollWithLine(owned.id, s.user.id, {
      overtimeHours: 4,
    });
    const actor = await db.user.findUniqueOrThrow({ where: { id: s.user.id } });
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    await expect(
      updatePayrollLine(
        line.id,
        { extraDaysPayMinor: 9000 },
        s.user.id,
        { actor }
      )
    ).rejects.toThrow(/Attendance manage permission is required/);

    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.extraDaysPayMinor).toBe(before.extraDaysPayMinor);
    expect(after.grossPayMinor).toBe(before.grossPayMinor);
  });

  it("rejects an actor without employee attendance scope", async () => {
    const foreign = await makePayrollEmployee(s.admin.id, "PG Service Foreign");
    const { line } = await makePayrollWithLine(foreign.id, s.admin.id, {
      overtimeHours: 5,
    });
    const actor = await db.user.findUniqueOrThrow({ where: { id: s.user.id } });
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    await expect(
      updatePayrollLine(
        line.id,
        { extraDaysPayMinor: 70000 },
        s.user.id,
        { actor }
      )
    ).rejects.toThrow(/attendance access denied|Employee not found/i);

    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.extraDaysPayMinor).toBe(before.extraDaysPayMinor);
    expect(after.grossPayMinor).toBe(before.grossPayMinor);
  });

  it("allows a scoped actor to edit attendance-derived fields and keeps non-attendance edits working", async () => {
    const owned = await makePayrollEmployee(s.user.id, "PG Service Authorized");
    const { line } = await makePayrollWithLine(owned.id, s.user.id, {
      overtimeHours: 4,
    });
    const actor = await db.user.findUniqueOrThrow({ where: { id: s.user.id } });

    const updated = await updatePayrollLine(
      line.id,
      { overtimeHours: 10 },
      s.user.id,
      { actor }
    );
    expect(updated!.lines[0].overtimeHours).toBe(10);

    const nonAttendance = await updatePayrollLine(
      line.id,
      { allowancesMinor: 5000 },
      s.user.id
    );
    expect(nonAttendance!.lines[0].allowancesMinor).toBe(5000);
    expect(nonAttendance!.lines[0].overtimeHours).toBe(10);
  });
});
