import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, grantRecordAccess, type SeedResult } from "../helpers";
import { GET as exportPayroll } from "@/app/api/payroll/export/route";
import { PATCH as patchPayrollLine } from "@/app/api/payroll/[id]/route";
import { updatePayrollLine } from "@/services/hr.service";
import { AttendanceScopeError } from "@/lib/attendance-access";

/**
 * Payroll export and payroll-line edit attendance privacy regressions.
 *
 * Payroll visibility (`employees:payroll:view`) must never expose
 * attendance-derived figures (attendance days, extra days, overtime hours and
 * overtime pay) for employees whose attendance the caller cannot read. The CSV
 * and JSON export paths must enforce identical rules, and payroll-line edits of
 * those fields must require attendance manage scope for the line's employee.
 */

async function makeEmployee(userId: string, name: string, salary = 30000) {
  return db.employee.create({
    data: {
      fullName: name,
      fatherName: "F",
      phoneNumber: "0700000001",
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      salary,
      baseSalaryMinor: salary * 100,
      createdBy: userId,
    },
  });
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
  } = {}
) {
  const payroll = await db.payroll.create({
    data: {
      employeeId,
      periodStart: new Date("2026-09-01"),
      periodEnd: new Date("2026-09-30"),
      status: "DRAFT",
      currency: "AFN",
      daysPerMonth: 31,
      createdById: createdBy,
    },
  });
  const line = await db.payrollLine.create({
    data: {
      payrollId: payroll.id,
      employeeId,
      baseSalaryMinor: 3000000,
      attendanceDays: opts.attendanceDays ?? 20,
      extraDays: opts.extraDays ?? 3,
      overtimeHours: opts.overtimeHours ?? 12,
      overtimePayMinor: opts.overtimePayMinor ?? 50000,
      extraDaysPayMinor: opts.extraDaysPayMinor ?? 30000,
      grossPayMinor: 3080000,
      netPayableMinor: 3080000,
      paymentStatus: "UNPAID",
    },
  });
  return { payroll, line };
}

async function setPermission(userId: string, name: string, granted: boolean) {
  const permission = await db.permission.findUniqueOrThrow({ where: { name } });
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId, permissionId: permission.id } },
    create: { userId, permissionId: permission.id, granted },
    update: { granted },
  });
}

async function clearAttendancePermissions(userId: string) {
  for (const name of [
    "employees:attendance:view",
    "employees:attendance:manage",
    "employees:attendance:view:company",
    "employees:attendance:manage:company",
  ]) {
    const permission = await db.permission.findUniqueOrThrow({ where: { name } });
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId, permissionId: permission.id } },
      create: { userId, permissionId: permission.id, granted: false },
      update: { granted: false },
    });
  }
}

async function grantPayrollManage(userId: string) {
  const permission = await db.permission.findUniqueOrThrow({
    where: { name: "employees:payroll:manage" },
  });
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId, permissionId: permission.id } },
    create: { userId, permissionId: permission.id, granted: true },
    update: { granted: true },
  });
}

async function grantPayrollView(userId: string) {
  const permission = await db.permission.findUniqueOrThrow({
    where: { name: "employees:payroll:view" },
  });
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId, permissionId: permission.id } },
    create: { userId, permissionId: permission.id, granted: true },
    update: { granted: true },
  });
}

/** Read a streaming Response body to text. */
async function responseText(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  out += decoder.decode();
  return out;
}

/** Fields that must never appear for an out-of-scope employee's payroll line. */
const ATTENDANCE_FIELDS = [
  "attendanceDays",
  "extraDays",
  "extraDaysPayMinor",
  "overtimeHours",
  "overtimePayMinor",
] as const;

describe("Payroll export attendance redaction (PostgreSQL)", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await db.userPermission.deleteMany({});
  });

  afterEach(async () => {
    await db.userPermission.deleteMany({});
  });

  it("JSON export redacts attendance fields when the caller lacks attendance read permission", async () => {
    // Payroll view alone does not grant attendance read. The acting USER can see
    // payrolls for employees they own, but every attendance-derived field must
    // still be stripped from the JSON export.
    await grantPayrollView(s.user.id);
    await clearAttendancePermissions(s.user.id);
    const owned = await makeEmployee(s.user.id, "JSON Redacted Employee");
    await makePayrollWithLine(owned.id, s.user.id);

    const res = await exportPayroll(
      buildRequest("/api/payroll/export?format=json", { token: s.userToken })
    );
    expect(res.status).toBe(200);
    const payload = JSON.parse(await responseText(res));
    expect(payload.success).toBe(true);

    const row = payload.data.find(
      (p: { employee?: { id?: string } }) => p.employee?.id === owned.id
    );
    expect(row).toBeTruthy();
    expect(row.lines.length).toBeGreaterThan(0);
    for (const line of row.lines) {
      for (const field of ATTENDANCE_FIELDS) {
        expect(line).not.toHaveProperty(field);
      }
    }
  });

  it("JSON export keeps attendance fields when the caller can read attendance", async () => {
    await grantPayrollView(s.user.id);
    await setPermission(s.user.id, "employees:attendance:view", true);
    const owned = await makeEmployee(s.user.id, "JSON Owned Employee");
    await makePayrollWithLine(owned.id, s.user.id, {
      attendanceDays: 19,
      overtimeHours: 4,
    });

    const res = await exportPayroll(
      buildRequest("/api/payroll/export?format=json", { token: s.userToken })
    );
    expect(res.status).toBe(200);
    const payload = JSON.parse(await responseText(res));
    const row = payload.data.find(
      (p: { employee?: { id?: string } }) => p.employee?.id === owned.id
    );
    expect(row).toBeTruthy();
    expect(row.lines[0].attendanceDays).toBe(19);
    expect(row.lines[0].overtimeHours).toBe(4);
  });

  it("CSV and JSON exports apply identical attendance redaction rules", async () => {
    await grantPayrollView(s.user.id);
    const owned = await makeEmployee(s.user.id, "Parity Owned Employee");
    await makePayrollWithLine(owned.id, s.user.id, {
      attendanceDays: 19,
      overtimeHours: 4,
      extraDays: 1,
    });

    // With attendance read: both formats must expose the real values.
    await setPermission(s.user.id, "employees:attendance:view", true);
    const shownJsonRes = await exportPayroll(
      buildRequest("/api/payroll/export?format=json", { token: s.userToken })
    );
    const shownCsvRes = await exportPayroll(
      buildRequest("/api/payroll/export?format=csv", { token: s.userToken })
    );
    expect(shownJsonRes.status).toBe(200);
    expect(shownCsvRes.status).toBe(200);

    const shownPayload = JSON.parse(await responseText(shownJsonRes));
    const shownCsv = await responseText(shownCsvRes);
    const shownRow = shownPayload.data.find(
      (p: { employee?: { id?: string } }) => p.employee?.id === owned.id
    );
    expect(shownRow).toBeTruthy();
    expect(shownRow.lines[0].attendanceDays).toBe(19);
    expect(shownRow.lines[0].overtimeHours).toBe(4);

    const shownCsvLine = shownCsv
      .split("\n")
      .find((l) => l.includes("Parity Owned Employee"));
    expect(shownCsvLine).toBeTruthy();
    const shownHeader = shownCsv.split("\n")[0].split(",");
    const shownIdx = (name: string) => shownHeader.indexOf(name);
    const shownCells = shownCsvLine!.split(",");
    expect(shownCells[shownIdx("Attendance Days")]).toBe("19");
    expect(shownCells[shownIdx("Overtime Hours")]).toBe("4");

    // Without attendance read: JSON strips fields and CSV renders the redacted
    // defaults (0) for the same employee.
    await clearAttendancePermissions(s.user.id);
    const redactedJsonRes = await exportPayroll(
      buildRequest("/api/payroll/export?format=json", { token: s.userToken })
    );
    const redactedCsvRes = await exportPayroll(
      buildRequest("/api/payroll/export?format=csv", { token: s.userToken })
    );
    expect(redactedJsonRes.status).toBe(200);
    expect(redactedCsvRes.status).toBe(200);

    const redactedPayload = JSON.parse(await responseText(redactedJsonRes));
    const redactedCsv = await responseText(redactedCsvRes);
    const redactedRow = redactedPayload.data.find(
      (p: { employee?: { id?: string } }) => p.employee?.id === owned.id
    );
    expect(redactedRow).toBeTruthy();
    for (const field of ATTENDANCE_FIELDS) {
      expect(redactedRow.lines[0]).not.toHaveProperty(field);
    }

    const redactedCsvLine = redactedCsv
      .split("\n")
      .find((l) => l.includes("Parity Owned Employee"));
    expect(redactedCsvLine).toBeTruthy();
    const redactedHeader = redactedCsv.split("\n")[0].split(",");
    const redactedIdx = (name: string) => redactedHeader.indexOf(name);
    const redactedCells = redactedCsvLine!.split(",");
    expect(redactedCells[redactedIdx("Attendance Days")]).toBe("0");
    expect(redactedCells[redactedIdx("Overtime Hours")]).toBe("0");
  });

  it("company-wide attendance read exposes attendance fields on every row", async () => {
    await grantPayrollView(s.user.id);
    await setPermission(s.user.id, "employees:attendance:view:company", true);
    const foreign = await makeEmployee(s.admin.id, "Company Read Employee");
    // Share the foreign employee with the user so it is in their payroll scope.
    await grantRecordAccess("employee", foreign.id, s.user.id, "view");
    await makePayrollWithLine(foreign.id, s.admin.id, {
      attendanceDays: 22,
      overtimeHours: 8,
    });

    const res = await exportPayroll(
      buildRequest("/api/payroll/export?format=json", { token: s.userToken })
    );
    const payload = JSON.parse(await responseText(res));
    const row = payload.data.find(
      (p: { employee?: { id?: string } }) => p.employee?.id === foreign.id
    );
    expect(row).toBeTruthy();
    expect(row.lines[0].attendanceDays).toBe(22);
    expect(row.lines[0].overtimeHours).toBe(8);
  });
});

describe("Payroll line attendance manage scope (PostgreSQL)", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await db.userPermission.deleteMany({});
  });

  afterEach(async () => {
    await db.userPermission.deleteMany({});
  });

  const patchLine = (token: string, payrollId: string, body: Record<string, unknown>) =>
    patchPayrollLine(
      buildRequest(`/api/payroll/${payrollId}`, { token, method: "PATCH", body }),
      { params: Promise.resolve({ id: payrollId }) }
    );

  // Use admin token for owned-employee scenarios (admin always has all permissions).
  // Use user token for scope-enforcement tests that strip attendance permissions.

  const adminPatch = (payrollId: string, body: Record<string, unknown>) =>
    patchLine(s.adminToken, payrollId, body);
  const userPatch = (payrollId: string, body: Record<string, unknown>) =>
    patchLine(s.userToken, payrollId, body);

  it("editing overtime for an owned employee succeeds (admin token)", async () => {
    const owned = await makeEmployee(s.admin.id, "Line Owned Employee");
    const { payroll, line } = await makePayrollWithLine(owned.id, s.admin.id);
    const res = await adminPatch(payroll.id, {
      lineId: line.id,
      overtimeHours: 6,
    });
    expect(res.status).toBe(200);
    const fresh = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(fresh.overtimeHours).toBe(6);
  });

  it("editing overtime for an inaccessible employee is refused and leaves the line unchanged (user token)", async () => {
    await clearAttendancePermissions(s.user.id);
    await grantPayrollManage(s.user.id); // payroll manage alone is not enough
    const foreign = await makeEmployee(s.admin.id, "Line Foreign Employee");
    const { payroll, line } = await makePayrollWithLine(foreign.id, s.admin.id, {
      overtimeHours: 12,
      attendanceDays: 20,
      extraDays: 3,
    });
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    const res = await userPatch(payroll.id, {
      lineId: line.id,
      overtimeHours: 99,
      extraDaysPayMinor: 999999,
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Forbidden: attendance access required");

    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overtimeHours).toBe(before.overtimeHours);
    expect(after.extraDaysPayMinor).toBe(before.extraDaysPayMinor);
    expect(after.grossPayMinor).toBe(before.grossPayMinor);
  });

  it("a view-only grant does not allow editing attendance-derived payroll fields", async () => {
    const granted = await makeEmployee(s.admin.id, "Line View Grant Employee");
    await grantRecordAccess("employee", granted.id, s.user.id, "view");
    // Payroll edit needs the employee in the payroll access scope, so grant the
    // record to the user for payroll too (same RecordAccess entity).
    const { payroll, line } = await makePayrollWithLine(granted.id, s.admin.id, {
      overtimeHours: 5,
    });

    const res = await userPatch(payroll.id, {
      lineId: line.id,
      overtimeHours: 30,
    });
    // A view grant gives neither payroll-line manage nor attendance manage.
    expect([403, 404]).toContain(res.status);
    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overtimeHours).toBe(5);
  });

  it("an explicit edit grant allows editing attendance-derived payroll fields", async () => {
    const granted = await makeEmployee(s.admin.id, "Line Edit Grant Employee");
    await grantRecordAccess("employee", granted.id, s.user.id, "edit");
    await grantPayrollManage(s.user.id); // Need payroll manage for the API-level check
    const { payroll, line } = await makePayrollWithLine(granted.id, s.admin.id, {
      overtimeHours: 5,
    });

    const res = await userPatch(payroll.id, {
      lineId: line.id,
      overtimeHours: 9,
    });
    expect(res.status).toBe(200);
    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overtimeHours).toBe(9);
  });

  it("mixed-scope updates: unauthorized lines are untouched while authorized lines update", async () => {
    // Use admin token so the owned line can update; the foreign line should
    // be refused since the user (s.userToken) lacks scope for it.
    const owned = await makeEmployee(s.user.id, "Mixed Owned Employee");
    const foreign = await makeEmployee(s.admin.id, "Mixed Foreign Employee");
    const ownedP = await makePayrollWithLine(owned.id, s.user.id, { overtimeHours: 2 });
    const foreignP = await makePayrollWithLine(foreign.id, s.admin.id, { overtimeHours: 7 });

    const ownedRes = await adminPatch(ownedP.payroll.id, {
      lineId: ownedP.line.id,
      overtimeHours: 11,
    });
    const foreignRes = await userPatch(foreignP.payroll.id, {
      lineId: foreignP.line.id,
      overtimeHours: 40,
    });

    expect(ownedRes.status).toBe(200);
    expect(foreignRes.status).toBe(403);

    const ownedAfter = await db.payrollLine.findUniqueOrThrow({ where: { id: ownedP.line.id } });
    const foreignAfter = await db.payrollLine.findUniqueOrThrow({ where: { id: foreignP.line.id } });
    expect(ownedAfter.overtimeHours).toBe(11);
    expect(foreignAfter.overtimeHours).toBe(7);
    expect(foreignAfter.grossPayMinor).toBe(foreignP.line.grossPayMinor);
  });
});

describe("updatePayrollLine service defense-in-depth (PostgreSQL)", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await db.userPermission.deleteMany({});
  });

  afterEach(async () => {
    await db.userPermission.deleteMany({});
  });

  it("refuses attendance-derived edits without an explicit authorization context", async () => {
    const owned = await makeEmployee(s.user.id, "Service No Auth Employee");
    const { line } = await makePayrollWithLine(owned.id, s.user.id, { overtimeHours: 4 });
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    await expect(
      updatePayrollLine(line.id, { overtimeHours: 9 }, s.user.id)
    ).rejects.toBeInstanceOf(AttendanceScopeError);
    await expect(
      updatePayrollLine(line.id, { extraDaysPayMinor: 9000 }, s.user.id)
    ).rejects.toBeInstanceOf(AttendanceScopeError);

    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overtimeHours).toBe(before.overtimeHours);
    expect(after.extraDaysPayMinor).toBe(before.extraDaysPayMinor);
    expect(after.grossPayMinor).toBe(before.grossPayMinor);
  });

  it("refuses an actor without attendance manage permission and leaves the line unchanged", async () => {
    await clearAttendancePermissions(s.user.id);
    const owned = await makeEmployee(s.user.id, "Service Cleared Employee");
    const { line } = await makePayrollWithLine(owned.id, s.user.id, { overtimeHours: 4 });
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    await expect(
      updatePayrollLine(line.id, { overtimeHours: 9 }, s.user.id, {
        actor: { id: s.user.id, role: s.user.role },
      })
    ).rejects.toBeInstanceOf(AttendanceScopeError);

    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overtimeHours).toBe(before.overtimeHours);
    expect(after.grossPayMinor).toBe(before.grossPayMinor);
  });

  it("refuses an actor without employee scope and leaves the line unchanged", async () => {
    // User has the base attendance manage permission (role default) but the
    // line belongs to an admin-owned employee they neither own nor share.
    const foreign = await makeEmployee(s.admin.id, "Service Foreign Employee");
    const { line } = await makePayrollWithLine(foreign.id, s.admin.id, { overtimeHours: 5 });
    const before = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });

    await expect(
      updatePayrollLine(line.id, { extraDaysPayMinor: 70000 }, s.user.id, {
        actor: { id: s.user.id, role: s.user.role },
      })
    ).rejects.toBeInstanceOf(AttendanceScopeError);

    const after = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.extraDaysPayMinor).toBe(before.extraDaysPayMinor);
    expect(after.grossPayMinor).toBe(before.grossPayMinor);
  });

  it("allows an authorized actor to edit attendance-derived fields", async () => {
    const owned = await makeEmployee(s.user.id, "Service Authorized Employee");
    const { line } = await makePayrollWithLine(owned.id, s.user.id, { overtimeHours: 4 });

    const updated = await updatePayrollLine(line.id, { overtimeHours: 10 }, s.user.id, {
      actor: { id: s.user.id, role: s.user.role },
    });
    expect(updated!.lines[0].overtimeHours).toBe(10);
  });

  it("keeps non-attendance edits working without an attendance authorization context", async () => {
    const owned = await makeEmployee(s.user.id, "Service NonAttendance Employee");
    const { line } = await makePayrollWithLine(owned.id, s.user.id, { overtimeHours: 4 });

    const updated = await updatePayrollLine(
      line.id,
      { allowancesMinor: 5000 },
      s.user.id
    );
    expect(updated!.lines[0].allowancesMinor).toBe(5000);
    expect(updated!.lines[0].overtimeHours).toBe(4);
  });
});
