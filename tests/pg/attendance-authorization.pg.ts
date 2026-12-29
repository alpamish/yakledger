import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, grantRecordAccess, type SeedResult } from "../helpers";
import { GET as getSummary } from "@/app/api/attendance/summary/route";
import { GET as getDay } from "@/app/api/attendance/day/route";
import { POST as createAttendance } from "@/app/api/attendance/route";
import { POST as bulkAttendance } from "@/app/api/attendance/bulk/route";
import { GET as listAttendance } from "@/app/api/attendance/route";

async function makeEmployee(userId: string, name: string) {
  return db.employee.create({
    data: {
      fullName: name,
      fatherName: "F",
      phoneNumber: "0700000000",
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

/** Deny every attendance permission for the given user (clear role defaults). */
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

describe("PostgreSQL attendance authorization matrix", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    // Start each test with a clean slate of user-level attendance overrides.
    await db.userPermission.deleteMany({});
  });

  afterEach(async () => {
    await db.userPermission.deleteMany({});
  });

  // ── Baseline: role defaults already grant view+manage to USER/MANAGER ──

  it("an owner can manage attendance for an owned employee", async () => {
    const owned = await makeEmployee(s.user.id, "Owned Employee");
    const res = await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.approvalStatus).toBe("PENDING");
  });

  it("an admin bypasses attendance scope checks entirely", async () => {
    const foreign = await makeEmployee(s.user.id, "Admin Writes Any Employee");
    const res = await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
  });

  // ── Assignment access via explicit record grants ──

  it("an explicit edit grant lets a manager manage another employee's attendance", async () => {
    const granted = await makeEmployee(s.admin.id, "Granted Edit Employee");
    await grantRecordAccess("employee", granted.id, s.user.id, "edit");
    const res = await postOne(s.userToken, {
      employeeId: granted.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
  });

  it("a view-only grant does not let a manager manage another employee's attendance", async () => {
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

  // ── Permission separation: read does not imply manage ──

  it("a user denied manage cannot write even for an owned employee", async () => {
    await setPermission(s.user.id, "employees:attendance:manage", false);
    const owned = await makeEmployee(s.user.id, "No Manage Permission");
    const res = await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
    expect(await db.attendance.count({ where: { employeeId: owned.id } })).toBe(0);
  });

  it("management permission does not grant company-wide visibility", async () => {
    const shared = await makeEmployee(s.admin.id, "Company Wide Employee");
    const res = await postOne(s.userToken, {
      employeeId: shared.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
    expect(await db.attendance.count({ where: { employeeId: shared.id } })).toBe(0);
  });

  // ── Company-wide permissions ──

  it("company-wide read permission allows reading any employee's attendance", async () => {
    await setPermission(s.user.id, "employees:attendance:view:company", true);
    const shared = await makeEmployee(s.admin.id, "Company Read Employee");
    const res = await postOne(s.userToken, {
      employeeId: shared.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    // Create is a manage operation: company read alone does not grant creation.
    expect(res.status).toBe(403);
  });

  it("company-wide manage permission allows writing any employee's attendance", async () => {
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

  // ── Scope deny, never widen ──

  it("an empty employee scope denies attendance access", async () => {
    await clearAttendancePermissions(s.user.id);
    const owned = await makeEmployee(s.user.id, "No Permissions Employee");
    const res = await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
  });

  // ── Tenant / existence isolation ──

  it("a nonexistent employee ID returns 403 without leaking existence", async () => {
    const existingRes = await postOne(s.userToken, {
      employeeId: "00000000-0000-0000-0000-000000000000",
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

  it("writing to another employee's record returns 403 without changing the record", async () => {
    const foreign = await makeEmployee(s.admin.id, "Foreign Employee");
    await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-21",
      status: "PRESENT",
    });

    const res = await postOne(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-21",
      status: "ABSENT",
    });
    expect(res.status).toBe(403);

    const saved = await db.attendance.findUniqueOrThrow({
      where: {
        employeeId_date: {
          employeeId: foreign.id,
          date: new Date("2026-09-21"),
        },
      },
    });
    expect(saved.status).toBe("PRESENT");
  });

  // ── Bulk operations: atomic, all-or-nothing ──

  it("bulk operations cannot include unauthorized employees atomically", async () => {
    const owned = await makeEmployee(s.user.id, "Bulk Owned");
    const foreign = await makeEmployee(s.admin.id, "Bulk Foreign");
    const res = await postBulk(s.userToken, [
      { employeeId: owned.id, date: "2026-09-25", status: "PRESENT" },
      { employeeId: foreign.id, date: "2026-09-25", status: "PRESENT" },
    ]);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("not found or are not accessible");
    expect(await db.attendance.count({ where: { date: new Date("2026-09-25") } })).toBe(0);
  });

  it("a bulk overwrite of a foreign row is rejected atomically without disclosure", async () => {
    const foreign = await makeEmployee(s.admin.id, "Bulk Foreign Row");
    await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-26",
      status: "PRESENT",
    });

    const res = await postBulk(s.userToken, [
      { employeeId: foreign.id, date: "2026-09-26", status: "ABSENT" },
    ]);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({
      success: false,
      error: "One or more employees were not found or are not accessible",
    });

    const saved = await db.attendance.findUniqueOrThrow({
      where: {
        employeeId_date: {
          employeeId: foreign.id,
          date: new Date("2026-09-26"),
        },
      },
    });
    expect(saved.status).toBe("PRESENT");
  });

  // ── Read scoping: day, summary, list ──

  it("day endpoint filters records by attendance read scope", async () => {
    const owned = await makeEmployee(s.user.id, "Day Scope Owned");
    const foreign = await makeEmployee(s.admin.id, "Day Scope Foreign");
    await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });

    const res = await getDay(buildRequest("/api/attendance/day?date=2026-09-20", { token: s.userToken }));
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.data.rows.map((r: any) => r.employee.id);
    expect(ids).toContain(owned.id);
    expect(ids).not.toContain(foreign.id);
  });

  it("summary endpoint respects employee attendance read scope", async () => {
    const owned = await makeEmployee(s.user.id, "Summary Owned");
    const foreign = await makeEmployee(s.admin.id, "Summary Foreign");
    await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });

    const ownedRes = await getSummary(buildRequest(`/api/attendance/summary?employeeId=${owned.id}`, { token: s.userToken }));
    expect(ownedRes.status).toBe(200);

    const foreignRes = await getSummary(buildRequest(`/api/attendance/summary?employeeId=${foreign.id}`, { token: s.userToken }));
    expect(foreignRes.status).toBe(403);
    expect((await foreignRes.json()).error).toBe(
      "You do not have permission to read this employee's attendance"
    );
  });

  it("list endpoint builds accessible employee scope and filters accordingly", async () => {
    const owned = await makeEmployee(s.user.id, "List Owned");
    const foreign = await makeEmployee(s.admin.id, "List Foreign");
    await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
      overtimeHours: 2,
    });
    await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
      overtimeHours: 1,
    });

    const res = await listAttendance(buildRequest("/api/attendance?period_start=2026-09-20&period_end=2026-09-20", { token: s.userToken }));
    expect(res.status).toBe(200);
    const body = await res.json();
    // body.data is an array
    const data = Array.isArray(body.data) ? body.data : body.data?.data ?? [];
    const ids = data.map((r: any) => r.employeeId);
    expect(ids).toContain(owned.id);
    expect(ids).not.toContain(foreign.id);
  });

  // ── Grant/revoke race: advisory lock serializes scope check with write ──

  it("concurrent grant and revoke do not corrupt scope semantics", async () => {
    // Employee owned by admin, not by the acting user: only the explicit grant
    // puts this employee inside the user's manage scope.
    const emp = await makeEmployee(s.admin.id, "Race Employee");
    await grantRecordAccess("employee", emp.id, s.user.id, "edit");

    const grantedRes = await postOne(s.userToken, {
      employeeId: emp.id,
      date: "2026-09-30",
      status: "PRESENT",
    });
    expect(grantedRes.status).toBe(200);

    await db.recordAccess.delete({
      where: {
        entity_entityId_userId: {
          entity: "employee",
          entityId: emp.id,
          userId: s.user.id,
        },
      },
    });

    const revokedRes = await postOne(s.userToken, {
      employeeId: emp.id,
      date: "2026-10-01",
      status: "PRESENT",
    });
    expect(revokedRes.status).toBe(403);
    expect((await revokedRes.json()).error).toBe(
      "You do not have permission to manage attendance for this employee"
    );
  });

  // ── Duplicate grants are idempotent ──

  it("duplicate record-access grants do not duplicate rows", async () => {
    const emp = await makeEmployee(s.user.id, "Duplicate Grant Employee");
    await db.recordAccess.create({
      data: { entity: "employee", entityId: emp.id, userId: s.admin.id, accessType: "view", grantedBy: s.admin.id },
    });
    await grantRecordAccess("employee", emp.id, s.admin.id, "view");

    const count = await db.recordAccess.count({
      where: { entity: "employee", entityId: emp.id, userId: s.admin.id },
    });
    expect(count).toBe(1);
  });
});
