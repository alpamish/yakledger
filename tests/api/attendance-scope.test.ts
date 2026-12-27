import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, grantRecordAccess, type SeedResult } from "../helpers";
import { POST as createAttendance } from "@/app/api/attendance/route";
import { POST as bulkAttendance } from "@/app/api/attendance/bulk/route";
import { GET as getSummary } from "@/app/api/attendance/summary/route";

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
      workStartTime: "07:00",
      workEndTime: "18:00",
      breakMinutes: 60,
    },
  });
}


async function assignEmployeeToUser(employeeId: string, userId: string) {
  await db.employeeProjectAssignment.create({
    data: {
      employeeId,
      project: "Attendance Scope Project",
      startDate: new Date("2026-01-01"),
      createdById: userId,
    },
  });
}

async function grantAttendancePermission(userId: string, name: string) {
  const permission = await db.permission.findUniqueOrThrow({ where: { name } });
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId, permissionId: permission.id } },
    create: { userId, permissionId: permission.id, granted: true },
    update: { granted: true },
  });
}

async function revokeAttendanceManage(userId: string) {
  const permission = await db.permission.findUniqueOrThrow({
    where: { name: "employees:attendance:manage" },
  });
  await db.userPermission.upsert({
    where: {
      userId_permissionId: { userId, permissionId: permission.id },
    },
    create: { userId, permissionId: permission.id, granted: false },
    update: { granted: false },
  });
}

const postOne = (token: string, body: Record<string, unknown>) =>
  createAttendance(
    buildRequest("/api/attendance", {
      token,
      method: "POST",
      body,
    })
  );

const postBulk = (token: string, records: unknown[]) =>
  bulkAttendance(
    buildRequest("/api/attendance/bulk", {
      token,
      method: "POST",
      body: { records },
    })
  );

const summary = (token: string, employeeId: string) =>
  getSummary(
    buildRequest(`/api/attendance/summary?employeeId=${employeeId}`, {
      token,
    })
  );

describe("Attendance employee scoping", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
  });

  afterEach(async () => {
    await db.userPermission.deleteMany({
      where: { permission: { name: { in: ["employees:attendance:manage", "employees:attendance:manage_all"] } } },
    });
  });

  it("rejects a single create for an employee outside a non-manager's scope", async () => {
    const foreign = await makeEmployee(s.admin.id, "Foreign Attendance Single");

    const res = await postOne(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });

    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Employee not found");
    expect(
      await db.attendance.count({ where: { employeeId: foreign.id } })
    ).toBe(0);
  });

  it("rejects a single overwrite of a foreign employee without revealing or changing the record", async () => {
    const foreign = await makeEmployee(s.admin.id, "Foreign Attendance Existing");
    const seeded = await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-21",
      status: "PRESENT",
    });
    expect(seeded.status).toBe(200);

    const res = await postOne(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-21",
      status: "ABSENT",
    });

    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Employee not found");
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

  it("allows project-assigned employees and explicit edit grants for scoped attendance managers", async () => {
    const owned = await makeEmployee(s.user.id, "Owned Attendance Employee");
    const granted = await makeEmployee(s.admin.id, "Granted Attendance Employee");
    await assignEmployeeToUser(owned.id, s.user.id);
    await db.recordAccess.create({ data: { entity: "employee", entityId: granted.id, userId: s.user.id, grantedBy: s.admin.id, accessType: "edit" } });

    const ownedRes = await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-22",
      status: "PRESENT",
    });
    expect(ownedRes.status).toBe(200);
    expect((await ownedRes.json()).data.approvalStatus).toBe("PENDING");

    const grantedRes = await postOne(s.userToken, {
      employeeId: granted.id,
      date: "2026-09-22",
      status: "PRESENT",
    });
    expect(grantedRes.status).toBe(200);
    expect((await grantedRes.json()).data.approvalStatus).toBe("PENDING");
  });

  it("rejects a missing employee on single create with 404 instead of a database failure", async () => {
    const res = await postOne(s.adminToken, {
      employeeId: "missing-employee-id",
      date: "2026-09-23",
      status: "PRESENT",
    });

    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Employee not found");
  });

  it("requires the separate company-wide manage permission for a shared roster", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:manage_all");
    const shared = await makeEmployee(s.admin.id, "Shared Attendance Employee");

    const res = await postOne(s.userToken, {
      employeeId: shared.id,
      date: "2026-09-24",
      status: "PRESENT",
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.approvalStatus).toBe("PENDING");
    expect(body.data.createdBy).toBe(s.user.id);
  });

  it("rejects a mixed-scope bulk payload atomically", async () => {
    const owned = await makeEmployee(s.user.id, "Bulk Owned Attendance");
    await assignEmployeeToUser(owned.id, s.user.id);
    const foreign = await makeEmployee(s.admin.id, "Bulk Foreign Attendance");

    const res = await postBulk(s.userToken, [
      {
        employeeId: owned.id,
        date: "2026-09-25",
        status: "PRESENT",
      },
      {
        employeeId: foreign.id,
        date: "2026-09-25",
        status: "PRESENT",
      },
    ]);

    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe(
      "One or more employees were not found or are not accessible"
    );
    expect(
      await db.attendance.count({
        where: { date: new Date("2026-09-25") },
      })
    ).toBe(0);
  });

  it("does not disclose foreign attendance row details when refusing a bulk overwrite", async () => {
    const foreign = await makeEmployee(s.admin.id, "Bulk Foreign Row");
    const seeded = await postOne(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-26",
      status: "PRESENT",
    });
    expect(seeded.status).toBe(200);

    const res = await postBulk(s.userToken, [
      {
        employeeId: foreign.id,
        date: "2026-09-26",
        status: "ABSENT",
      },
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

  it("scopes attendance summary employee lookups for non-managers", async () => {
    const owned = await makeEmployee(s.user.id, "Summary Owned Attendance");
    await assignEmployeeToUser(owned.id, s.user.id);
    const foreign = await makeEmployee(s.admin.id, "Summary Foreign Attendance");

    const ownedRes = await summary(s.userToken, owned.id);
    expect(ownedRes.status).toBe(200);
    expect((await ownedRes.json()).data.totalDays).toBe(0);

    const foreignRes = await summary(s.userToken, foreign.id);
    expect(foreignRes.status).toBe(404);
    expect((await foreignRes.json()).error).toBe("Employee not found");
  });

  it("keeps attendance summary accessible with explicit company-wide read access", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:view_all");
    const shared = await makeEmployee(s.admin.id, "Summary Shared Attendance");

    const res = await summary(s.userToken, shared.id);
    expect(res.status).toBe(200);
  });
});
