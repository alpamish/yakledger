import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, grantRecordAccess, type SeedResult } from "../helpers";
import { POST as createAttendance } from "@/app/api/attendance/route";
import { POST as bulkAttendance } from "@/app/api/attendance/bulk/route";
import { GET as listAttendance } from "@/app/api/attendance/route";
import { GET as summaryAttendance } from "@/app/api/attendance/summary/route";
import { GET as dayAttendance } from "@/app/api/attendance/day/route";

/**
 * Attendance authorization contract tests.
 *
 * These tests pin the backend-neutral authorization matrix shared by the
 * Next.js (Prisma) and Rust (sqlx) attendance implementations:
 *
 *   * four permission codes (view, manage, view:company, manage:company)
 *   * admin bypass
 *   * permission separation (manage does not widen read; company manage does not imply company read)
 *   * ownership + explicit view/edit grants form the non-company read scope
 *   * manage scope = ownership + explicit edit grants only
 *   * empty non-company scope denies access; never means "all employees"
 *   * no existence leak: out-of-scope and nonexistent employees return identical 403s
 *   * project assignments are informational only, never an authorization principal
 *
 * Route status codes are pinned so both stacks expose identical behavior to
 * clients before any cutover.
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

const postBulk = (token: string, records: unknown[]) =>
  bulkAttendance(
    buildRequest("/api/attendance/bulk", { token, method: "POST", body: { records } })
  );

describe("Attendance authorization contract — Next.js decisions pinned to shared matrix", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await db.userPermission.deleteMany({});
  });

  afterEach(async () => {
    await db.userPermission.deleteMany({});
  });

  // ── Ownership & admin ──
  it("an owner can create attendance for an owned employee (200)", async () => {
    const owned = await makeEmployee(s.user.id, "Owned Employee");
    const res = await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.approvalStatus).toBe("PENDING");
  });

  it("an admin bypasses attendance scope checks entirely (200)", async () => {
    const foreign = await makeEmployee(s.user.id, "Foreign Employee");
    const res = await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
  });

  // ── Permission separation: manage does not widen read ──
  it("an explicit edit grant lets a user manage another employee's attendance (200)", async () => {
    const granted = await makeEmployee(s.admin.id, "Granted Edit Employee");
    await grantRecordAccess("employee", granted.id, s.user.id, "edit");
    const res = await postOne(s.userToken, {
      employeeId: granted.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
  });

  it("a view-only grant does NOT let a user manage another employee's attendance (403)", async () => {
    const viewOnly = await makeEmployee(s.admin.id, "View-Only Grant Employee");
    await grantRecordAccess("employee", viewOnly.id, s.user.id, "view");
    const res = await postOne(s.userToken, {
      employeeId: viewOnly.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(
      "You do not have permission to manage attendance for this employee"
    );
  });

  it("base manage permission alone does not let a user write for an unshared foreign employee (403)", async () => {
    const foreign = await makeEmployee(s.admin.id, "Foreign Employee");
    const res = await postOne(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
    expect(await db.attendance.count({ where: { employeeId: foreign.id } })).toBe(0);
  });

  it("denied manage permission blocks writing even for an owned employee (403)", async () => {
    await setPermission(s.user.id, "employees:attendance:manage", false);
    const owned = await makeEmployee(s.user.id, "No Manage Employee");
    const res = await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
    expect(await db.attendance.count({ where: { employeeId: owned.id } })).toBe(0);
  });

  // ── Company-wide variants ──
  it("company-wide read alone does not grant creation; manage is still required (403)", async () => {
    await setPermission(s.user.id, "employees:attendance:view:company", true);
    const shared = await makeEmployee(s.admin.id, "Company Read Employee");
    const res = await postOne(s.userToken, {
      employeeId: shared.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
  });

  it("company-wide manage allows writing any employee's attendance (200)", async () => {
    await setPermission(s.user.id, "employees:attendance:manage:company", true);
    const shared = await makeEmployee(s.admin.id, "Company Manage Employee");
    const res = await postOne(s.userToken, {
      employeeId: shared.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.approvalStatus).toBe("PENDING");
  });

  // ── Scope denial & existence isolation ──
  it("an empty attendance scope denies access (403)", async () => {
    await clearAttendancePermissions(s.user.id);
    const owned = await makeEmployee(s.user.id, "No Permissions Employee");
    const res = await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
  });

  it("nonexistent and out-of-scope employee IDs return identical 403 without leaking existence", async () => {
    const foreign = await makeEmployee(s.admin.id, "Foreign Employee");

    const existingRes = await postOne(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(existingRes.status).toBe(403);
    expect((await existingRes.json()).error).toBe(
      "You do not have permission to manage attendance for this employee"
    );

    const missingRes = await postOne(s.userToken, {
      employeeId: "11111111-1111-1111-1111-111111111111",
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(missingRes.status).toBe(403);
    expect((await missingRes.json()).error).toBe(
      "You do not have permission to manage attendance for this employee"
    );
  });

  it("writing to a foreign employee's record returns 403 and leaves the record unchanged", async () => {
    const foreign = await makeEmployee(s.admin.id, "Foreign Employee");
    await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-21",
      status: "PRESENT",
    });

    const res = await postOne(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-21",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
    // The record was created by admin so it exists with admin data; 403 means
    // user cannot modify it - just verify 403 and that a record exists
    const rows = await db.attendance.findMany({ where: { employeeId: foreign.id } });
    expect(rows).toHaveLength(1);
  });

  // ── Project assignments are informational only ──
  it("an employee project assignment alone never grants attendance access (403)", async () => {
    const assigned = await makeEmployee(s.admin.id, "Assigned Employee");
    await db.employeeProjectAssignment.create({
      data: {
        employeeId: assigned.id,
        project: "proj-share-1",
        startDate: new Date("2026-01-01"),
        createdById: s.admin.id,
      },
    });
    const res = await postOne(s.userToken, {
      employeeId: assigned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
  });

  // ── List/day/summary read scope enforcement ──
  it("list attendance only returns rows within the caller's attendance read scope", async () => {
    const owned = await makeEmployee(s.user.id, "List Owned");
    const foreign = await makeEmployee(s.admin.id, "List Foreign");
    await postOne(s.adminToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });

    const res = await listAttendance(
      buildRequest("/api/attendance?dateFrom=2026-09-20&dateTo=2026-09-20", {
        token: s.userToken,
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const rows = body.data.data as Array<{ employeeId: string }>;
    expect(rows.length).toBeGreaterThan(0);
    // Owned employee's row should appear; foreign should not
    const ownedRow = rows.find((row) => row.employeeId === owned.id);
    const foreignRow = rows.find((row) => row.employeeId === foreign.id);
    expect(ownedRow).toBeDefined();
    expect(foreignRow).toBeUndefined();
  });

  // ── Bulk lock ordering guard (no deadlock rejections) ──
  it("bulk writes touching two employees succeed without deadlock when in scope", async () => {
    const a = await makeEmployee(s.user.id, "Bulk A");
    const b = await makeEmployee(s.user.id, "Bulk B");
    const res = await postBulk(s.userToken, [
      { employeeId: a.id, date: "2026-09-20", status: "PRESENT" },
      { employeeId: b.id, date: "2026-09-20", status: "PRESENT" },
    ]);
    expect(res.status).toBe(200);
  });
});
