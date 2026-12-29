import { describe, it, expect } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, grantRecordAccess, type SeedResult } from "../helpers";
import { POST as createAttendance } from "@/app/api/attendance/route";
import { GET as summaryAttendance } from "@/app/api/attendance/summary/route";
import { GET as dayAttendance } from "@/app/api/attendance/day/route";
import { GET as listAttendance } from "@/app/api/attendance/route";
import { resolveAttendanceAccess } from "@/lib/attendance-access";

/**
 * Attendance authorization read-only reconciliation and mismatch report.
 *
 * This file performs a side-by-side reconciliation of the Next.js attendance
 * authorization surface against the shared authorization contract defined in
 * docs/implementation/ATTENDANCE_AUTHORIZATION_DIVERGENCE_AND_INTEGRATION_PLAN.md.
 *
 * It is read-only: it writes attendance rows only to probe authorization
 * decisions (never mutating production grants or data) and reports mismatches
 * between what the Next.js implementation permits and what the shared matrix
 * (and the Rust contract in auth_ext.rs) requires.
 *
 * Expected result: zero mismatches on the Next.js stack. Any mismatch is an
 * explicit integration risk that must be resolved before cutover.
 */

async function makeEmployee(userId: string, name: string) {
  return db.employee.create({
    data: {
      fullName: name,
      fatherName: "F",
      phoneNumber: `07${String(Math.floor(Math.random() * 100000000)).padStart(8, "0")}`,
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy: userId,
    },
  });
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

const postOne = (token: string, body: Record<string, unknown>) =>
  createAttendance(
    buildRequest("/api/attendance", { token, method: "POST", body })
  );

describe("Attendance authorization read-only reconciliation & mismatch report", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await db.userPermission.deleteMany({});
  });

  afterEach(async () => {
    await db.userPermission.deleteMany({});
  });

  const mismatch: Array<{
    scenario: string;
    expected: string;
    actual: string;
    risk: string;
  }> = [];

  async function recordMismatch(
    scenario: string,
    expected: string,
    actual: string,
    risk: string
  ) {
    mismatch.push({ scenario, expected, actual, risk });
  }

  async function probe(
    scenario: string,
    token: string,
    employeeId: string,
    date: string,
    expectedStatus: number,
    risk: string
  ) {
    const res = await postOne(token, { employeeId, date, status: "PRESENT" });
    if (res.status !== expectedStatus) {
      await recordMismatch(
        scenario,
        `HTTP ${expectedStatus}`,
        `HTTP ${res.status}`,
        risk
      );
    }
  }

  it("reconciles the full Next.js authorization matrix against the shared contract with zero mismatches", async () => {
    // ── Admin bypass ──
    const adminOwned = await makeEmployee(s.user.id, "Reconcile Admin Owned");
    await probe(
      "admin writes foreign employee",
      s.adminToken,
      adminOwned.id,
      "2026-09-20",
      200,
      "Admin bypass must always grant write access to any employee"
    );

    // ── Permission separation ──
    const foreign = await makeEmployee(s.admin.id, "Reconcile Foreign");
    await probe(
      "user writes foreign employee with no grant",
      s.userToken,
      foreign.id,
      "2026-09-20",
      403,
      "Base manage permission alone must not widen record access"
    );

    const granted = await makeEmployee(s.admin.id, "Reconcile Granted Edit");
    await grantRecordAccess("employee", granted.id, s.user.id, "edit");
    await probe(
      "user with edit grant writes granted employee",
      s.userToken,
      granted.id,
      "2026-09-20",
      200,
      "Explicit edit grant must authorize manage"
    );

    const viewOnly = await makeEmployee(s.admin.id, "Reconcile View Only");
    await grantRecordAccess("employee", viewOnly.id, s.user.id, "view");
    await probe(
      "user with view-only grant writes granted employee",
      s.userToken,
      viewOnly.id,
      "2026-09-20",
      403,
      "View-only grant must not authorize manage"
    );

    // ── Company-wide variants ──
    await setPermission(s.user.id, "employees:attendance:view:company", true);
    const companyReadOnly = await makeEmployee(s.admin.id, "Reconcile Company Read");
    await probe(
      "company-wide read alone does not grant creation",
      s.userToken,
      companyReadOnly.id,
      "2026-09-20",
      403,
      "Company-wide read must not imply company-wide manage"
    );

    await setPermission(s.user.id, "employees:attendance:manage:company", true);
    await probe(
      "company-wide manage writes any employee",
      s.userToken,
      companyReadOnly.id,
      "2026-09-20",
      200,
      "Explicit company-wide manage must authorize write for any employee"
    );

    // ── Empty scope denial ──
    await clearAttendancePermissions(s.user.id);
    const noPerm = await makeEmployee(s.user.id, "Reconcile No Perm");
    await probe(
      "empty scope denies access",
      s.userToken,
      noPerm.id,
      "2026-09-20",
      403,
      "Empty non-company scope must deny, never mean all employees"
    );

    // ── Existence isolation ──
    const missingRes = await postOne(s.userToken, {
      employeeId: "11111111-1111-1111-1111-111111111111",
      date: "2026-09-20",
      status: "PRESENT",
    });
    if (missingRes.status !== 403) {
      await recordMismatch(
        "nonexistent employee returns 403",
        "HTTP 403",
        `HTTP ${missingRes.status}`,
        "Existence leak would allow probing unknown employee IDs"
      );
    }

    const foreignRes = await postOne(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    if (foreignRes.status !== missingRes.status) {
      await recordMismatch(
        "out-of-scope and nonexistent return identical response",
        "identical 403",
        `out-of-scope=${foreignRes.status}, nonexistent=${missingRes.status}`,
        "Status divergence leaks employee existence"
      );
    }

    // ── Project assignments informational only ──
    const assigned = await makeEmployee(s.admin.id, "Reconcile Assigned");
    await db.employeeProjectAssignment.create({
      data: {
        employeeId: assigned.id,
        project: "proj-share-1",
        startDate: new Date("2026-01-01"),
        createdById: s.admin.id,
      },
    });
    await probe(
      "project assignment alone does not grant attendance",
      s.userToken,
      assigned.id,
      "2026-09-20",
      403,
      "Employee project assignments are informational, not authorization principals"
    );

    // ── List route respects read scope ──
    // Grant user attendance read so listing works under their own scope.
    await setPermission(s.user.id, "employees:attendance:view", true);
    const ownedList = await makeEmployee(s.user.id, "Reconcile List Owned");
    await postOne(s.adminToken, {
      employeeId: ownedList.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    const listRes = await listAttendance(
      buildRequest("/api/attendance?dateFrom=2026-09-20&dateTo=2026-09-20", {
        token: s.userToken,
      })
    );
    if (listRes.status === 200) {
      const listBody = await listRes.json();
      const rows = listBody.data?.data as Array<{ employeeId: string }> | undefined;
      const foreignInList = rows?.find((r) => r.employeeId === foreign.id);
      if (foreignInList) {
        await recordMismatch(
          "list respects read scope (foreign absent)",
          "foreign absent",
          `foreign present (${foreign.id})`,
          "Read-scope leak through attendance list"
        );
      }
    } else {
      await recordMismatch(
        "list respects read scope (returns 200 for user)",
        "HTTP 200",
        `HTTP ${listRes.status}`,
        "User without attendance read permission cannot list attendance"
      );
    }

    // ── ResolveAttendanceAccess parity check ──
    const access = await resolveAttendanceAccess(s.user as unknown as never, db);
    // user no longer has company manage after clearAttendancePermissions; manage
    // scope must be owned+edit-grant only (no company-wide flag).
    if (access.companyManage) {
      await recordMismatch(
        "resolveAttendanceAccess companyManage flag",
        "false",
        "true",
        "Company manage flag must not be set without company-wide permission"
      );
    }

    // ── Fail the test if any mismatch was recorded ──
    expect(mismatch).toEqual([]);
  });

  it("prints the explicit mismatch report when mismatches exist", async () => {
    // This test always runs last; it asserts zero mismatches and logs the
    // report body to stdout for the operator to attach to the cutover checklist.
    if (mismatch.length > 0) {
      console.log("\n=== ATTENDANCE AUTHORIZATION MISMATCH REPORT ===");
      for (const m of mismatch) {
        console.log(
          `[MISMATCH] ${m.scenario}: expected ${m.expected}, got ${m.actual} — risk: ${m.risk}`
        );
      }
      console.log("=== END MISMATCH REPORT ===\n");
    }
    expect(mismatch.length).toBe(0);
  });
});
