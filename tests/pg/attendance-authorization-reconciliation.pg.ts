import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { seedUsers, type SeedResult } from "../helpers";
import {
  assignEmployeeToProject,
  attendanceSummary,
  clearAttendancePermissions,
  createAttendance,
  getDayRoster,
  grantAttendanceRecord,
  listAttendance,
  makeAttendanceEmployee,
  resetAttendanceActorState,
  setAttendancePermission,
} from "./attendance-test-helpers";

/**
 * Attendance authorization reconciliation for the target PostgreSQL schema.
 *
 * Read-only with respect to authorization definitions: it creates test
 * employees/records and permission overrides inside the disposable PG test DB
 * and compares the target Next.js decisions against the target contract
 * (view/manage/view_all/manage_all, "attendance_employee" RecordAccess,
 * active project READ/MANAGE scope, and non-disclosing 404s).
 */
describe("PostgreSQL attendance authorization reconciliation", () => {
  let s: SeedResult;
  const mismatches: Array<{
    scenario: string;
    expected: string;
    actual: string;
    risk: string;
  }> = [];

  beforeEach(async () => {
    s = await seedUsers();
    await resetAttendanceActorState(s);
  });

  async function recordMismatch(
    scenario: string,
    expected: string,
    actual: string,
    risk: string
  ) {
    mismatches.push({ scenario, expected, actual, risk });
  }

  async function expectStatus(
    scenario: string,
    res: Response,
    expectedStatus: number,
    risk: string
  ) {
    if (res.status !== expectedStatus) {
      await recordMismatch(
        scenario,
        `HTTP ${expectedStatus}`,
        `HTTP ${res.status}`,
        risk
      );
    }
  }

  it("reconciles target authorization decisions with zero mismatches", async () => {
    mismatches.length = 0;

    // ── Admin bypass ──
    const adminTarget = await makeAttendanceEmployee(
      s.user.id,
      "PG Reconcile Admin Target"
    );
    await expectStatus(
      "admin writes employee owned by another user",
      await createAttendance(s.adminToken, {
        employeeId: adminTarget.id,
        date: "2026-09-20",
        status: "PRESENT",
      }),
      200,
      "Admin bypass must grant write access to any employee"
    );

    // ── Permission separation and explicit attendance grants ──
    const foreign = await makeAttendanceEmployee(
      s.admin.id,
      "PG Reconcile Foreign"
    );
    await expectStatus(
      "user writes foreign employee with no grant",
      await createAttendance(s.userToken, {
        employeeId: foreign.id,
        date: "2026-09-20",
        status: "PRESENT",
      }),
      404,
      "Base manage permission must not widen employee scope"
    );

    const editGranted = await makeAttendanceEmployee(
      s.admin.id,
      "PG Reconcile Edit Grant"
    );
    await grantAttendanceRecord(editGranted.id, s.user.id, "edit", s.admin.id);
    await expectStatus(
      "user with attendance edit grant writes granted employee",
      await createAttendance(s.userToken, {
        employeeId: editGranted.id,
        date: "2026-09-20",
        status: "PRESENT",
      }),
      200,
      "Explicit edit grant must authorize attendance manage"
    );

    const viewOnly = await makeAttendanceEmployee(
      s.admin.id,
      "PG Reconcile View Grant"
    );
    await grantAttendanceRecord(viewOnly.id, s.user.id, "view", s.admin.id);
    await expectStatus(
      "user with view-only grant writes granted employee",
      await createAttendance(s.userToken, {
        employeeId: viewOnly.id,
        date: "2026-09-20",
        status: "PRESENT",
      }),
      404,
      "View-only grant must not authorize attendance management"
    );

    // ── Company-wide variants ──
    await setAttendancePermission(s.user.id, "employees:attendance:view_all", true);
    await expectStatus(
      "view_all reads foreign employee attendance summary",
      await attendanceSummary(s.userToken, foreign.id),
      200,
      "Company-wide read must authorize summary reads for any employee"
    );
    await expectStatus(
      "view_all does not grant attendance writes",
      await createAttendance(s.userToken, {
        employeeId: foreign.id,
        date: "2026-09-21",
        status: "ABSENT",
      }),
      404,
      "Company-wide read must not imply company-wide manage"
    );

    const manageAllTarget = await makeAttendanceEmployee(
      s.admin.id,
      "PG Reconcile Manage All"
    );
    await setAttendancePermission(s.user.id, "employees:attendance:view_all", false);
    await setAttendancePermission(s.user.id, "employees:attendance:manage_all", true);
    await expectStatus(
      "manage_all writes any employee",
      await createAttendance(s.userToken, {
        employeeId: manageAllTarget.id,
        date: "2026-09-20",
        status: "PRESENT",
      }),
      200,
      "Explicit manage_all must authorize attendance writes for any employee"
    );
    await expectStatus(
      "manage_all alone does not grant summary reads",
      await attendanceSummary(s.userToken, manageAllTarget.id),
      404,
      "Manage capability must not widen read scope"
    );

    // ── Empty scope denial ──
    await clearAttendancePermissions(s.user.id);
    const emptyScopeEmployee = await makeAttendanceEmployee(
      s.user.id,
      "PG Reconcile Empty Scope"
    );
    await expectStatus(
      "empty scope denies attendance create",
      await createAttendance(s.userToken, {
        employeeId: emptyScopeEmployee.id,
        date: "2026-09-20",
        status: "PRESENT",
      }),
      403,
      "Missing attendance permissions must deny access"
    );

    // ── Existence isolation ──
    await resetAttendanceActorState(s);
    const hiddenForeign = await makeAttendanceEmployee(
      s.admin.id,
      "PG Reconcile Hidden Foreign"
    );
    const foreignRes = await createAttendance(s.userToken, {
      employeeId: hiddenForeign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    const missingRes = await createAttendance(s.userToken, {
      employeeId: "cm222222222222222222222222",
      date: "2026-09-20",
      status: "PRESENT",
    });
    if (foreignRes.status !== 404 || missingRes.status !== 404) {
      await recordMismatch(
        "out-of-scope and nonexistent employees return 404",
        "both HTTP 404",
        `out-of-scope=${foreignRes.status}, nonexistent=${missingRes.status}`,
        "Status divergence leaks employee existence"
      );
    }
    const foreignBody = await foreignRes.json();
    const missingBody = await missingRes.json();
    if (JSON.stringify(foreignBody) !== JSON.stringify(missingBody)) {
      await recordMismatch(
        "out-of-scope and nonexistent response bodies are identical",
        "identical non-disclosing body",
        `foreign=${JSON.stringify(foreignBody)}, missing=${JSON.stringify(missingBody)}`,
        "Body divergence leaks employee existence"
      );
    }

    // ── Project assignments follow target READ/MANAGE semantics ──
    const project = `pg-reconcile-project-${Date.now()}`;
    const assigned = await makeAttendanceEmployee(
      s.admin.id,
      "PG Reconcile Project Assigned"
    );
    await assignEmployeeToProject(
      assigned.id,
      s.user.id,
      project,
      "READ",
      s.admin.id
    );
    const seeded = await createAttendance(s.adminToken, {
      employeeId: assigned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    if (seeded.status !== 200) {
      await recordMismatch(
        "seed assigned employee attendance",
        "HTTP 200",
        `HTTP ${seeded.status}`,
        "Fixture setup failed"
      );
    }
    await expectStatus(
      "project READ grants attendance read",
      await attendanceSummary(s.userToken, assigned.id),
      200,
      "Active project READ membership should expose assigned employee attendance"
    );
    await expectStatus(
      "project READ does not grant attendance manage",
      await createAttendance(s.userToken, {
        employeeId: assigned.id,
        date: "2026-09-21",
        status: "ABSENT",
      }),
      404,
      "Project READ must remain read-only"
    );
    await db.userProjectAccess.update({
      where: { userId_project: { userId: s.user.id, project } },
      data: { accessLevel: "MANAGE" },
    });
    await expectStatus(
      "project MANAGE grants attendance manage",
      await createAttendance(s.userToken, {
        employeeId: assigned.id,
        date: "2026-09-21",
        status: "ABSENT",
      }),
      200,
      "Active project MANAGE membership should authorize attendance writes"
    );

    // ── List and day routes respect read scope ──
    const ownedList = await makeAttendanceEmployee(
      s.user.id,
      "PG Reconcile List Owned"
    );
    const foreignList = await makeAttendanceEmployee(
      s.admin.id,
      "PG Reconcile List Foreign"
    );
    for (const employee of [ownedList, foreignList]) {
      await createAttendance(s.adminToken, {
        employeeId: employee.id,
        date: "2026-09-22",
        status: "PRESENT",
      });
    }
    const listRes = await listAttendance(
      s.userToken,
      "dateFrom=2026-09-22&dateTo=2026-09-22"
    );
    if (listRes.status !== 200) {
      await recordMismatch(
        "list attendance returns 200 for scoped reader",
        "HTTP 200",
        `HTTP ${listRes.status}`,
        "Scoped attendance reader cannot list attendance"
      );
    } else {
      const listBody = await listRes.json();
      const ids = ((listBody.data?.data ?? []) as Array<{ employeeId: string }>).map(
        (row) => row.employeeId
      );
      if (!ids.includes(ownedList.id)) {
        await recordMismatch(
          "list includes owned employee attendance",
          "owned employee present",
          "owned employee absent",
          "Over-scoping hides owned attendance"
        );
      }
      if (ids.includes(foreignList.id)) {
        await recordMismatch(
          "list excludes out-of-scope employee attendance",
          "foreign employee absent",
          "foreign employee present",
          "Read-scope leak through attendance list"
        );
      }
    }

    const dayRes = await getDayRoster(s.userToken, "date=2026-09-22");
    if (dayRes.status !== 200) {
      await recordMismatch(
        "day roster returns 200 for scoped reader",
        "HTTP 200",
        `HTTP ${dayRes.status}`,
        "Scoped attendance reader cannot load day roster"
      );
    } else {
      const dayBody = await dayRes.json();
      const ids = ((dayBody.data?.rows ?? []) as Array<{
        employee: { id: string };
      }>).map((row) => row.employee.id);
      if (!ids.includes(ownedList.id) || ids.includes(foreignList.id)) {
        await recordMismatch(
          "day roster respects read scope",
          `owned present and foreign absent`,
          `owned=${ids.includes(ownedList.id)}, foreign=${ids.includes(foreignList.id)}`,
          "Day roster leaks or hides attendance scope"
        );
      }
    }

    // ── Scope helper parity with target permission names ──
    await resetAttendanceActorState(s);
    const actor = await db.user.findUniqueOrThrow({ where: { id: s.user.id } });
    const defaultRead = await buildAttendanceEmployeeScope(actor, "read");
    const defaultManage = await buildAttendanceEmployeeScope(actor, "manage");
    if (defaultRead.shared || defaultManage.shared) {
      await recordMismatch(
        "default attendance scope is not company-wide",
        "shared=false for read and manage",
        `read=${defaultRead.shared}, manage=${defaultManage.shared}`,
        "Ordinary attendance permissions must not become company-wide"
      );
    }
    await setAttendancePermission(s.user.id, "employees:attendance:view_all", true);
    const companyRead = await buildAttendanceEmployeeScope(actor, "read");
    const stillScopedManage = await buildAttendanceEmployeeScope(actor, "manage");
    if (!companyRead.shared || stillScopedManage.shared) {
      await recordMismatch(
        "view_all widens read only",
        "read shared=true, manage shared=false",
        `read=${companyRead.shared}, manage=${stillScopedManage.shared}`,
        "Company read must not widen manage scope"
      );
    }
    await setAttendancePermission(s.user.id, "employees:attendance:manage_all", true);
    const companyManage = await buildAttendanceEmployeeScope(actor, "manage");
    if (!companyManage.shared) {
      await recordMismatch(
        "manage_all widens manage scope",
        "manage shared=true",
        "manage shared=false",
        "Company manage permission was not honored"
      );
    }

    expect(mismatches).toEqual([]);
  });

  it("prints the explicit mismatch report when mismatches exist", async () => {
    if (mismatches.length > 0) {
      console.log("\n=== ATTENDANCE AUTHORIZATION MISMATCH REPORT (PG) ===");
      for (const mismatch of mismatches) {
        console.log(
          `[MISMATCH] ${mismatch.scenario}: expected ${mismatch.expected}, got ${mismatch.actual} - risk: ${mismatch.risk}`
        );
      }
      console.log("=== END MISMATCH REPORT ===\n");
    }
    expect(mismatches.length).toBe(0);
  });
});
