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

async function setPermission(userId: string, name: string, granted: boolean) {
  const permission = await db.permission.findUniqueOrThrow({ where: { name } });
  await db.userPermission.upsert({
    where: {
      userId_permissionId: { userId, permissionId: permission.id },
    },
    create: { userId, permissionId: permission.id, granted },
    update: { granted },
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

const summary = (token: string, employeeId: string, extra = "") =>
  getSummary(
    buildRequest(
      `/api/attendance/summary?employeeId=${employeeId}${extra}`,
      { token }
    )
  );

describe("Attendance employee scoping", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
  });

  afterEach(async () => {
    await db.userPermission.deleteMany({
      where: {
        permission: {
          name: {
            in: [
              "employees:attendance:manage",
              "employees:attendance:view",
              "employees:attendance:manage:company",
              "employees:attendance:view:company",
            ],
          },
        },
      },
    });
  });

  it("requires attendance manage permission even for an owned employee", async () => {
    await setPermission(s.user.id, "employees:attendance:manage", false);
    const owned = await makeEmployee(s.user.id, "Owned Without Manage Permission");

    const res = await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });

    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Forbidden: insufficient permissions");
    expect(await db.attendance.count({ where: { employeeId: owned.id } })).toBe(0);
  });

  it("rejects a single create for an employee outside a non-manager's scope without leaking existence", async () => {
    const foreign = await makeEmployee(s.admin.id, "Foreign Attendance Single");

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
      employeeId: "missing-employee-id",
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(missingRes.status).toBe(403);
    expect((await missingRes.json()).error).toBe(
      "You do not have permission to manage attendance for this employee"
    );
    expect(await db.attendance.count({ where: { employeeId: foreign.id } })).toBe(0);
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

  it("lets a manager mark an employee they own or were explicitly granted edit access to", async () => {
    const owned = await makeEmployee(s.user.id, "Owned Attendance Employee");
    const granted = await makeEmployee(s.admin.id, "Granted Attendance Employee");
    const viewOnly = await makeEmployee(s.admin.id, "View Only Attendance Employee");
    await grantRecordAccess("employee", granted.id, s.user.id, "edit");
    await grantRecordAccess("employee", viewOnly.id, s.user.id, "view");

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

    const viewOnlyRes = await postOne(s.userToken, {
      employeeId: viewOnly.id,
      date: "2026-09-22",
      status: "PRESENT",
    });
    expect(viewOnlyRes.status).toBe(403);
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

  it("does not allow a base attendance manager to write the shared company roster", async () => {
    const shared = await makeEmployee(s.admin.id, "Shared Attendance Employee");

    const res = await postOne(s.userToken, {
      employeeId: shared.id,
      date: "2026-09-24",
      status: "PRESENT",
    });

    expect(res.status).toBe(403);
    expect(await db.attendance.count({ where: { employeeId: shared.id } })).toBe(0);
  });

  it("allows explicit company-wide management permission to write any company employee", async () => {
    await setPermission(s.user.id, "employees:attendance:manage:company", true);
    const shared = await makeEmployee(s.admin.id, "Company Managed Attendance Employee");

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

  it("scopes attendance summary employee lookups and hides existence", async () => {
    const owned = await makeEmployee(s.user.id, "Summary Owned Attendance");
    const foreign = await makeEmployee(s.admin.id, "Summary Foreign Attendance");

    const ownedRes = await summary(s.userToken, owned.id);
    expect(ownedRes.status).toBe(200);
    expect((await ownedRes.json()).data.totalDays).toBe(0);

    const foreignRes = await summary(s.userToken, foreign.id);
    expect(foreignRes.status).toBe(403);
    expect((await foreignRes.json()).error).toBe(
      "You do not have permission to read this employee's attendance"
    );

    const missingRes = await summary(s.userToken, "missing-employee-id");
    expect(missingRes.status).toBe(403);
    expect((await missingRes.json()).error).toBe(
      "You do not have permission to read this employee's attendance"
    );
  });

  it("does not give base attendance managers shared-roster summary access", async () => {
    const shared = await makeEmployee(s.admin.id, "Summary Shared Attendance");

    const res = await summary(s.userToken, shared.id);
    expect(res.status).toBe(403);
  });

  it("validates summary date filters", async () => {
    const owned = await makeEmployee(s.user.id, "Summary Date Validation");
    const res = await summary(s.userToken, owned.id, "&dateFrom=2026-02-31");
    expect(res.status).toBe(400);
  });
});
