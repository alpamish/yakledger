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
  grantAttendanceRecord,
  listAttendance,
  makeAttendanceEmployee,
  resetAttendanceActorState,
  setAttendancePermission,
  updateAttendanceRecord,
} from "./attendance-test-helpers";

/**
 * Target attendance authorization contract pinned in PostgreSQL.
 *
 * Differences from the source branch contract intentionally retained:
 *   - target permission names are view/manage/view_all/manage_all;
 *   - target grants live in RecordAccess entity "attendance_employee";
 *   - out-of-scope and nonexistent employees return the same 404;
 *   - active employee-project assignments are a target read/manage scope source
 *     (project READ can read attendance, project MANAGE can manage it).
 */
describe("PostgreSQL attendance authorization contract", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
    await resetAttendanceActorState(s);
  });

  it("owner creates attendance for an owned employee (200)", async () => {
    const owned = await makeAttendanceEmployee(s.user.id, "PG Contract Owned");
    const res = await createAttendance(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.approvalStatus).toBe("PENDING");
  });

  it("admin bypasses attendance scope (200)", async () => {
    const foreign = await makeAttendanceEmployee(s.user.id, "PG Contract Admin Bypass");
    const res = await createAttendance(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
  });

  it("an explicit attendance edit grant lets a user manage another employee's attendance (200)", async () => {
    const granted = await makeAttendanceEmployee(s.admin.id, "PG Contract Edit Grant");
    await grantAttendanceRecord(granted.id, s.user.id, "edit", s.admin.id);
    const res = await createAttendance(s.userToken, {
      employeeId: granted.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
  });

  it("a view-only attendance grant does not permit management (404, non-disclosing)", async () => {
    const viewOnly = await makeAttendanceEmployee(s.admin.id, "PG Contract View Grant");
    await grantAttendanceRecord(viewOnly.id, s.user.id, "view", s.admin.id);
    const res = await createAttendance(s.userToken, {
      employeeId: viewOnly.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Employee not found");
    expect(await db.attendance.count({ where: { employeeId: viewOnly.id } })).toBe(0);
  });

  it("base manage permission does not widen write scope to unshared employees (404)", async () => {
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Contract Base Manage Foreign");
    const res = await createAttendance(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(404);
    expect(await db.attendance.count({ where: { employeeId: foreign.id } })).toBe(0);
  });

  it("denied manage permission blocks writing even for an owned employee (403)", async () => {
    await setAttendancePermission(s.user.id, "employees:attendance:manage", false);
    await setAttendancePermission(s.user.id, "employees:attendance:manage_all", false);
    const owned = await makeAttendanceEmployee(s.user.id, "PG Contract No Manage");
    const res = await createAttendance(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
    expect(await db.attendance.count({ where: { employeeId: owned.id } })).toBe(0);
  });

  it("view_all reads company attendance but does not authorize writes (404)", async () => {
    await setAttendancePermission(s.user.id, "employees:attendance:view_all", true);
    const shared = await makeAttendanceEmployee(s.admin.id, "PG Contract View All");
    const seeded = await createAttendance(s.adminToken, {
      employeeId: shared.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(seeded.status).toBe(200);

    expect((await attendanceSummary(s.userToken, shared.id)).status).toBe(200);
    const res = await createAttendance(s.userToken, {
      employeeId: shared.id,
      date: "2026-09-21",
      status: "PRESENT",
    });
    expect(res.status).toBe(404);
  });

  it("manage_all writes any employee's attendance and does not imply company-wide read", async () => {
    await setAttendancePermission(s.user.id, "employees:attendance:manage_all", true);
    await setAttendancePermission(s.user.id, "employees:attendance:view", false);
    const shared = await makeAttendanceEmployee(s.admin.id, "PG Contract Manage All");
    const res = await createAttendance(s.userToken, {
      employeeId: shared.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.approvalStatus).toBe("PENDING");
    expect((await attendanceSummary(s.userToken, shared.id)).status).toBe(403);
  });

  it("an empty attendance scope denies access (403)", async () => {
    await clearAttendancePermissions(s.user.id);
    const owned = await makeAttendanceEmployee(s.user.id, "PG Contract Empty Scope");
    const res = await createAttendance(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(403);
  });

  it("nonexistent and out-of-scope employees return identical 404 responses", async () => {
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Contract Hidden Foreign");
    const existingRes = await createAttendance(s.userToken, {
      employeeId: foreign.id,
      date: "2026-09-20",
      status: "PRESENT",
    });
    const missingRes = await createAttendance(s.userToken, {
      employeeId: "cm111111111111111111111111",
      date: "2026-09-20",
      status: "PRESENT",
    });
    expect(existingRes.status).toBe(404);
    expect(missingRes.status).toBe(404);
    expect(await existingRes.json()).toEqual(await missingRes.json());
  });

  it("writing a foreign employee's record returns 404 and leaves the row unchanged", async () => {
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Contract Foreign Existing");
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

  it("project READ grants read-only scope and project MANAGE grants write scope", async () => {
    const project = `pg-contract-project-${Date.now()}`;
    const assigned = await makeAttendanceEmployee(s.admin.id, "PG Contract Assigned");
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
    expect(seeded.status).toBe(200);

    const summary = await attendanceSummary(s.userToken, assigned.id);
    expect(summary.status).toBe(200);
    expect((await summary.json()).data.presentDays).toBe(1);

    const readOnlyWrite = await createAttendance(s.userToken, {
      employeeId: assigned.id,
      date: "2026-09-21",
      status: "ABSENT",
    });
    expect(readOnlyWrite.status).toBe(404);

    await db.userProjectAccess.update({
      where: { userId_project: { userId: s.user.id, project } },
      data: { accessLevel: "MANAGE" },
    });
    const managedWrite = await createAttendance(s.userToken, {
      employeeId: assigned.id,
      date: "2026-09-21",
      status: "ABSENT",
    });
    expect(managedWrite.status).toBe(200);
  });

  it("list, day roster, and summary enforce the target read scope", async () => {
    const owned = await makeAttendanceEmployee(s.user.id, "PG Contract Read Owned");
    const foreign = await makeAttendanceEmployee(s.admin.id, "PG Contract Read Foreign");
    for (const employee of [owned, foreign]) {
      const seeded = await createAttendance(s.adminToken, {
        employeeId: employee.id,
        date: "2026-09-20",
        status: "PRESENT",
      });
      expect(seeded.status).toBe(200);
    }

    const list = await listAttendance(
      s.userToken,
      "dateFrom=2026-09-20&dateTo=2026-09-20"
    );
    expect(list.status).toBe(200);
    const listIds = ((await list.json()).data.data as Array<{ employeeId: string }>).map(
      (row) => row.employeeId
    );
    expect(listIds).toContain(owned.id);
    expect(listIds).not.toContain(foreign.id);

    const day = await getDayRoster(s.userToken, "date=2026-09-20");
    expect(day.status).toBe(200);
    const dayIds = ((await day.json()).data.rows as Array<{ employee: { id: string } }>).map(
      (row) => row.employee.id
    );
    expect(dayIds).toContain(owned.id);
    expect(dayIds).not.toContain(foreign.id);

    expect((await attendanceSummary(s.userToken, owned.id)).status).toBe(200);
    expect((await attendanceSummary(s.userToken, foreign.id)).status).toBe(404);
  });

  it("bulk writes touching two owned employees succeed without deadlock", async () => {
    const a = await makeAttendanceEmployee(s.user.id, "PG Contract Bulk A");
    const b = await makeAttendanceEmployee(s.user.id, "PG Contract Bulk B");
    const res = await bulkAttendance(s.userToken, [
      { employeeId: a.id, date: "2026-09-20", status: "PRESENT" },
      { employeeId: b.id, date: "2026-09-20", status: "PRESENT" },
    ]);
    expect(res.status).toBe(200);
    expect(await db.attendance.count({ where: { employeeId: { in: [a.id, b.id] } } })).toBe(2);
  });

  it("single-record edits require a target attendance MANAGE grant", async () => {
    const employee = await makeAttendanceEmployee(s.admin.id, "PG Contract Single Edit");
    const created = await createAttendance(s.adminToken, {
      employeeId: employee.id,
      date: "2026-09-27",
      status: "PRESENT",
    });
    expect(created.status).toBe(200);
    const recordId = (await created.json()).data.id as string;

    const denied = await updateAttendanceRecord(s.userToken, recordId, {
      status: "ABSENT",
    });
    expect(denied.status).toBe(404);

    await grantAttendanceRecord(employee.id, s.user.id, "edit", s.admin.id);
    const allowed = await updateAttendanceRecord(s.userToken, recordId, {
      status: "ABSENT",
    });
    expect(allowed.status).toBe(200);
    const saved = await db.attendance.findUniqueOrThrow({ where: { id: recordId } });
    expect(saved.status).toBe("ABSENT");
  });
});
