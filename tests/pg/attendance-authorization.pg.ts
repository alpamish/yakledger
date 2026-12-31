import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, type SeedResult } from "../helpers";
import {
  assignEmployeeToProject,
  attendanceSummary,
  bulkAttendance,
  clearAttendancePermissions,
  createAttendance,
  getDayRoster,
  grantAttendanceAccessApi,
  grantAttendanceRecord,
  listAttendance,
  makeAttendanceEmployee,
  markAttendanceDay,
  resetAttendanceActorState,
  revokeAttendanceAccessApi,
  setAttendancePermission,
} from "./attendance-test-helpers";

describe("PostgreSQL attendance authorization", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await resetAttendanceActorState(s);
  });

  it("lets an employee owner manage attendance for the employee they created", async () => {
    const owned = await makeAttendanceEmployee(s.user.id, "PG Auth Owned");
    const res = await createAttendance(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.employeeId).toBe(owned.id);
    expect(body.data.approvalStatus).toBe("PENDING");
  });

  it("lets an admin bypass attendance scope", async () => {
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Admin Bypass");
    const res = await createAttendance(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.employeeId).toBe(foreign.id);
  });

  it("allows an explicit target-schema MANAGE grant on attendance_employee", async () => {
    const granted = await makeAttendanceEmployee(s.admin.id, "PG Auth Explicit Manage");
    await grantAttendanceRecord(granted.id, s.user.id, "edit", s.admin.id);
    const res = await createAttendance(s.userToken, {
      employeeId: granted.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.employeeId).toBe(granted.id);
  });

  it("does not let a READ grant authorize attendance management", async () => {
    const viewOnly = await makeAttendanceEmployee(s.admin.id, "PG Auth Read Only");
    await grantAttendanceRecord(viewOnly.id, s.user.id, "view", s.admin.id);
    const res = await createAttendance(s.userToken, {
      employeeId: viewOnly.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Employee not found");
    expect(
      await db.attendance.count({ where: { employeeId: viewOnly.id } })
    ).toBe(0);
  });

  it("denies a user without manage permission even for an owned employee", async () => {
    await setAttendancePermission(s.user.id, "employees:attendance:manage", false);
    const owned = await makeAttendanceEmployee(s.user.id, "PG Auth No Manage");
    const res = await createAttendance(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
    expect(await db.attendance.count({ where: { employeeId: owned.id } })).toBe(0);
  });

  it("does not treat base manage permission as company-wide write access", async () => {
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Base Manage Foreign");
    const res = await createAttendance(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(404);
    expect(await db.attendance.count({ where: { employeeId: foreign.id } })).toBe(0);
  });

  it("lets view_all read company attendance without granting writes", async () => {
    await setAttendancePermission(s.user.id, "employees:attendance:view_all", true);
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth View All");
    const seeded = await createAttendance(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(seeded.status).toBe(200);

    const summary = await attendanceSummary(s.userToken, foreign.id);
    expect(summary.status).toBe(200);
    expect((await summary.json()).data.presentDays).toBe(1);

    const list = await listAttendance(s.userToken, "dateFrom=2026-09-20&dateTo=2026-09-20");
    expect(list.status).toBe(200);
    const rows = (await list.json()).data.data as Array<{ employeeId: string }>;
    expect(rows.some((row) => row.employeeId === foreign.id)).toBe(true);

    const write = await createAttendance(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-21",
      status: "ABSENT",
    });
    expect(write.status).toBe(404);
    expect(
      await db.attendance.count({
        where: { employeeId: foreign.id, date: new Date("2026-09-21") },
      })
    ).toBe(0);
  });

  it("lets manage_all write company attendance without implying company-wide read", async () => {
    await setAttendancePermission(s.user.id, "employees:attendance:manage_all", true);
    await setAttendancePermission(s.user.id, "employees:attendance:view", false);
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Manage All");
    const res = await createAttendance(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.createdBy).toBe(s.user.id);

    const summary = await attendanceSummary(s.userToken, foreign.id);
    expect(summary.status).toBe(403);
  });

  it("denies an empty attendance permission scope", async () => {
    await clearAttendancePermissions(s.user.id);
    const owned = await makeAttendanceEmployee(s.user.id, "PG Auth Empty Scope");
    const res = await createAttendance(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
  });

  it("returns the same non-disclosing 404 for out-of-scope and nonexistent employees", async () => {
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Hidden Foreign");
    const foreignRes = await createAttendance(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    const missingRes = await createAttendance(s.userToken, {
      employeeId: "cm000000000000000000000000",
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(foreignRes.status).toBe(404);
    expect(missingRes.status).toBe(404);
    const foreignBody = await foreignRes.json();
    const missingBody = await missingRes.json();
    expect(foreignBody).toEqual(missingBody);
    expect(foreignBody.error).toBe("Employee not found");
  });

  it("refuses a foreign overwrite without mutating the existing record", async () => {
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Foreign Existing");
    const seeded = await createAttendance(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-21",
      status: "PRESENT",
    });
    expect(seeded.status).toBe(200);

    const res = await createAttendance(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-21",
      status: "ABSENT",
    });
    expect(res.status).toBe(404);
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

  it("rejects a mixed-scope bulk payload atomically", async () => {
    const owned = await makeAttendanceEmployee(s.user.id, "PG Auth Bulk Owned");
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Bulk Foreign");
    const res = await bulkAttendance(s.userToken, [
      { employeeId: owned.id, date: "2026-09-25", status: "PRESENT" },
      { employeeId: foreign.id, date: "2026-09-25", status: "PRESENT" },
    ]);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe(
      "One or more employees were not found or are not accessible"
    );
    expect(
      await db.attendance.count({
        where: {
          employeeId: { in: [owned.id, foreign.id] },
          date: new Date("2026-09-25"),
        },
      })
    ).toBe(0);
  });

  it("rejects a bulk overwrite of a foreign row without disclosure", async () => {
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Bulk Foreign Row");
    const seeded = await createAttendance(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-26",
      status: "PRESENT",
    });
    expect(seeded.status).toBe(200);

    const res = await bulkAttendance(s.userToken, [
      { employeeId: foreign.id, date: "2026-09-26", status: "ABSENT" },
    ]);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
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

  it("filters the day roster to the caller's attendance read scope", async () => {
    const owned = await makeAttendanceEmployee(s.user.id, "PG Auth Day Owned");
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Day Foreign");
    await createAttendance(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    await createAttendance(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });

    const res = await getDayRoster(s.userToken, "date=2026-09-20");
    expect(res.status).toBe(200);
    const rows = (await res.json()).data.rows as Array<{
      employee: { id: string };
    }>;
    const ids = rows.map((row) => row.employee.id);
    expect(ids).toContain(owned.id);
    expect(ids).not.toContain(foreign.id);
  });

  it("scopes summary reads and validates summary date filters", async () => {
    const owned = await makeAttendanceEmployee(s.user.id, "PG Auth Summary Owned");
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Summary Foreign");

    const ownedRes = await attendanceSummary(s.userToken, owned.id);
    expect(ownedRes.status).toBe(200);

    const foreignRes = await attendanceSummary(s.userToken, foreign.id);
    expect(foreignRes.status).toBe(404);
    expect((await foreignRes.json()).error).toBe("Employee not found");

    const invalidFrom = await attendanceSummary(
      s.userToken,
      owned.id,
      "&dateFrom=2026-02-31"
    );
    expect(invalidFrom.status).toBe(400);
    expect((await invalidFrom.json()).error).toBe(
      "dateFrom and dateTo must be YYYY-MM-DD"
    );
    const invalidTo = await attendanceSummary(
      s.userToken,
      owned.id,
      "&dateTo=not-a-date"
    );
    expect(invalidTo.status).toBe(400);

    await setAttendancePermission(s.user.id, "employees:attendance:view_all", true);
    const companyRes = await attendanceSummary(s.userToken, foreign.id);
    expect(companyRes.status).toBe(200);
  });

  it("filters the attendance list to owned, granted, and project-accessible employees", async () => {
    const owned = await makeAttendanceEmployee(s.user.id, "PG Auth List Owned");
    const granted = await makeAttendanceEmployee(s.admin.id, "PG Auth List Granted");
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth List Foreign");
    await grantAttendanceRecord(granted.id, s.user.id, "view", s.admin.id);
    const project = `pg-attendance-list-${Date.now()}`;
    const assigned = await makeAttendanceEmployee(s.admin.id, "PG Auth List Assigned");
    await assignEmployeeToProject(
      assigned.id,
      s.user.id,
      project,
      "READ",
      s.admin.id
    );
    for (const employee of [owned, granted, foreign, assigned]) {
      const res = await createAttendance(s.adminToken, {
        employeeId: employee.id,
        date: "2026-09-20",
        status: "PRESENT",
      });
      expect(res.status).toBe(200);
    }

    const res = await listAttendance(
      s.userToken,
      "dateFrom=2026-09-20&dateTo=2026-09-20"
    );
    expect(res.status).toBe(200);
    const ids = ((await res.json()).data.data as Array<{ employeeId: string }>).map(
      (row) => row.employeeId
    );
    expect(ids).toContain(owned.id);
    expect(ids).toContain(granted.id);
    expect(ids).toContain(assigned.id);
    expect(ids).not.toContain(foreign.id);
  });

  it("serializes concurrent grant/revoke with attendance writes using the target lock", async () => {
    const employee = await makeAttendanceEmployee(s.admin.id, "PG Auth Grant Race");
    const granted = await grantAttendanceAccessApi(s.adminToken, {
      employeeId: employee.id,
      userId: s.user.id,
      accessLevel: "MANAGE",
    });
    expect(granted.status).toBe(200);

    const [writeRes, revokeRes] = await Promise.all([
      createAttendance(s.userToken, {
        employeeId: employee.id,
        date: "2026-09-30",
        status: "PRESENT",
      }),
      revokeAttendanceAccessApi(s.adminToken, {
        employeeId: employee.id,
        userId: s.user.id,
      }),
    ]);
    expect(revokeRes.status).toBe(200);
    expect([200, 404]).toContain(writeRes.status);
    expect(
      await db.attendance.count({
        where: { employeeId: employee.id, date: new Date("2026-09-30") },
      })
    ).toBe(writeRes.status === 200 ? 1 : 0);

    const afterRevoke = await createAttendance(s.userToken, {
      employeeId: employee.id,
      date: "2026-10-01",
      status: "PRESENT",
    });
    expect(afterRevoke.status).toBe(404);
    expect(
      await db.attendance.count({
        where: { employeeId: employee.id, date: new Date("2026-10-01") },
      })
    ).toBe(0);
  });

  it("keeps duplicate target attendance grants unique and updatable", async () => {
    const employee = await makeAttendanceEmployee(s.admin.id, "PG Auth Duplicate Grant");
    const created = await db.recordAccess.create({
      data: {
        entity: "attendance_employee",
        entityId: employee.id,
        userId: s.user.id,
        accessType: "view",
        grantedBy: s.admin.id,
      },
    });
    await expect(
      db.recordAccess.create({
        data: {
          entity: "attendance_employee",
          entityId: employee.id,
          userId: s.user.id,
          accessType: "edit",
          grantedBy: s.admin.id,
        },
      })
    ).rejects.toThrow();

    await grantAttendanceRecord(employee.id, s.user.id, "edit", s.admin.id);
    const rows = await db.recordAccess.findMany({
      where: {
        entity: "attendance_employee",
        entityId: employee.id,
        userId: s.user.id,
      },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(created.id);
    expect(rows[0].accessType).toBe("edit");
  });

  it("supports the target POST /api/attendance/day with scope and date validation", async () => {
    const owned = await makeAttendanceEmployee(s.user.id, "PG Auth Day Post Owned");
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Auth Day Post Foreign");

    const allowed = await markAttendanceDay(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-22",
      status: "PRESENT",
    });
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).data.employeeId).toBe(owned.id);

    const denied = await markAttendanceDay(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-22",
      status: "ABSENT",
    });
    expect(denied.status).toBe(404);
    expect((await denied.json()).error).toBe("Employee not found");
    expect(
      await db.attendance.count({
        where: { employeeId: foreign.id, date: new Date("2026-09-22") },
      })
    ).toBe(0);

    const invalid = await markAttendanceDay(s.userToken, {
      employeeId: owned.id,
      date: "2026-02-31",
      status: "PRESENT",
    });
    expect(invalid.status).toBe(400);
  });
});
