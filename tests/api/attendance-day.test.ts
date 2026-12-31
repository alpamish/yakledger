import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { db } from "@/lib/db";
import { EmployeeStatus, Department } from "@prisma/client";
import { seedUsers, buildRequest, type SeedResult } from "../helpers";
import { GET as getDay, POST as postDay } from "@/app/api/attendance/day/route";
import { POST as createAttendance } from "@/app/api/attendance/route";

async function makeEmployee(
  userId: string,
  name: string,
  status: EmployeeStatus = EmployeeStatus.ACTIVE
) {
  return db.employee.create({
    data: {
      fullName: name,
      fatherName: "F",
      phoneNumber: "0700000000",
      jobTitle: "Operator",
      department: Department.OPERATIONS,
      hireDate: new Date("2026-01-01"),
      status,
      createdBy: userId,
    },
  });
}


async function assignEmployeeToUser(employeeId: string, userId: string) {
  const project = "Attendance Day Test Project";
  await db.employeeProjectAssignment.create({
    data: {
      employeeId,
      project,
      startDate: new Date("2026-01-01"),
      createdById: userId,
    },
  });
  await db.userProjectAccess.upsert({
    where: { userId_project: { userId, project } },
    create: { userId, project, accessLevel: "MANAGE", grantedById: userId },
    update: { accessLevel: "MANAGE" },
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

const roster = (token: string, query: string) =>
  getDay(buildRequest(`/api/attendance/day?${query}`, { token }));

const markDay = (token: string, body: Record<string, unknown>) =>
  postDay(
    buildRequest("/api/attendance/day", {
      token,
      method: "POST",
      body,
    })
  );

describe("/api/attendance/day", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
  });

  afterEach(async () => {
    if (!s?.user?.id) return;
    await db.userProjectAccess.deleteMany({ where: { userId: s.user.id } });
    await db.userPermission.deleteMany({
      where: {
        userId: s.user.id,
        permission: { name: { in: ["employees:attendance:manage_all", "employees:attendance:view_all"] } },
      },
    });
  });

  it("requires a valid date", async () => {
    const res = await roster(s.adminToken, "date=2026-02-31");
    expect(res.status).toBe(400);
  });

  it("returns active employees with no record for an unmarked day", async () => {
    const emp = await makeEmployee(s.admin.id, "Roster Unmarked");
    const res = await roster(s.adminToken, "date=2026-10-19&search=Roster+Unmarked");
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data.date).toBe("2026-10-19");
    expect(body.data.rows).toHaveLength(1);
    expect(body.data.rows[0].employee.id).toBe(emp.id);
    expect(body.data.rows[0].record).toBeNull();
    expect(body.data.summary.unmarked).toBe(1);
  });

  it("returns the day's record and summary counts", async () => {
    const emp = await makeEmployee(s.admin.id, "Roster Marked");
    await createAttendance(
      buildRequest("/api/attendance", {
        token: s.adminToken,
        method: "POST",
        body: {
          employeeId: emp.id,
          date: "2026-10-19",
          status: "PRESENT",
          overtimeHours: 2,
        },
      })
    );

    const res = await roster(
      s.adminToken,
      "date=2026-10-19&search=Roster+Marked"
    );
    const body = await res.json();
    expect(body.data.rows[0].record.status).toBe("PRESENT");
    expect(body.data.rows[0].record.overtimeHours).toBe(2);
    expect(body.data.summary.present).toBe(1);
    expect(body.data.summary.totalOvertimeHours).toBe(2);
  });

  it("excludes inactive employees by default and includes them on request", async () => {
    await makeEmployee(s.admin.id, "Roster Inactive", "INACTIVE");

    const defaultRes = await roster(
      s.adminToken,
      "date=2026-10-19&search=Roster+Inactive"
    );
    expect((await defaultRes.json()).data.rows).toHaveLength(0);

    const allRes = await roster(
      s.adminToken,
      "date=2026-10-19&search=Roster+Inactive&includeInactive=1"
    );
    expect((await allRes.json()).data.rows).toHaveLength(1);
  });

  it("lets an admin see a pending record created by a non-admin", async () => {
    const emp = await makeEmployee(s.admin.id, "Roster Pending");
    await grantAttendancePermission(s.user.id, "employees:attendance:manage_all");
    await createAttendance(
      buildRequest("/api/attendance", {
        token: s.userToken,
        method: "POST",
        body: { employeeId: emp.id, date: "2026-10-19", status: "PRESENT" },
      })
    );

    const res = await roster(
      s.adminToken,
      "date=2026-10-19&search=Roster+Pending"
    );
    const body = await res.json();
    expect(body.data.rows[0].record).not.toBeNull();
    expect(body.data.rows[0].record.approvalStatus).toBe("PENDING");
  });

  it("rejects unauthenticated requests", async () => {
    const res = await getDay(buildRequest("/api/attendance/day?date=2026-10-19"));
    expect(res.status).toBe(401);
  });

  it("limits read-only attendance viewers to employees they own or are granted", async () => {
    const owned = await makeEmployee(s.user.id, "Roster Owned By Viewer");
    await assignEmployeeToUser(owned.id, s.user.id);
    const unrelated = await makeEmployee(s.admin.id, "Roster Outside Viewer Scope");
    const permission = await db.permission.findUnique({
      where: { name: "employees:attendance:manage" },
    });
    expect(permission).not.toBeNull();
    await db.userPermission.upsert({
      where: {
        userId_permissionId: {
          userId: s.user.id,
          permissionId: permission!.id,
        },
      },
      create: {
        userId: s.user.id,
        permissionId: permission!.id,
        granted: false,
      },
      update: { granted: false },
    });

    const res = await roster(s.userToken, "date=2026-10-19");
    expect(res.status).toBe(200);
    const body = await res.json();
    const employeeIds = body.data.rows.map(
      (row: { employee: { id: string } }) => row.employee.id
    );
    expect(employeeIds).toContain(owned.id);
    expect(employeeIds).not.toContain(unrelated.id);

    await db.recordAccess.create({
      data: {
        entity: "attendance_employee",
        entityId: unrelated.id,
        userId: s.user.id,
        grantedBy: s.admin.id,
        accessType: "view",
      },
    });
    const grantedRes = await roster(s.userToken, "date=2026-10-19");
    const grantedBody = await grantedRes.json();
    expect(
      grantedBody.data.rows.some(
        (row: { employee: { id: string } }) => row.employee.id === unrelated.id
      )
    ).toBe(true);
    await db.recordAccess.delete({
      where: {
        entity_entityId_userId: {
          entity: "attendance_employee",
          entityId: unrelated.id,
          userId: s.user.id,
        },
      },
    });

    await db.userPermission.delete({
      where: {
        userId_permissionId: {
          userId: s.user.id,
          permissionId: permission!.id,
        },
      },
    });
  });

  it("validates day POST input", async () => {
    const emp = await makeEmployee(s.admin.id, "Day Post Validation");

    const missing = await markDay(s.adminToken, { date: "2026-10-19" });
    expect(missing.status).toBe(400);

    const badDate = await markDay(s.adminToken, {
      employeeId: emp.id,
      date: "2026-02-31",
      status: "PRESENT",
    });
    expect(badDate.status).toBe(400);

    const badStatus = await markDay(s.adminToken, {
      employeeId: emp.id,
      date: "2026-10-19",
      status: "UNKNOWN",
    });
    expect(badStatus.status).toBe(400);
    expect(
      await db.attendance.count({ where: { employeeId: emp.id } })
    ).toBe(0);
  });

  it("creates and updates a calendar day for an authorized employee", async () => {
    const emp = await makeEmployee(s.admin.id, "Day Post Upsert");
    const created = await markDay(s.adminToken, {
      employeeId: emp.id,
      date: "2026-10-19",
      status: "PRESENT",
      notes: "first",
    });
    expect(created.status).toBe(200);
    const createdBody = await created.json();
    expect(createdBody.data.status).toBe("PRESENT");
    expect(createdBody.data.approvalStatus).toBe("APPROVED");
    expect(createdBody.data.createdBy).toBe(s.admin.id);

    const updated = await markDay(s.adminToken, {
      employeeId: emp.id,
      date: "2026-10-19",
      status: "ABSENT",
      notes: "corrected",
    });
    expect(updated.status).toBe(200);
    const updatedBody = await updated.json();
    expect(updatedBody.data.id).toBe(createdBody.data.id);
    expect(updatedBody.data.status).toBe("ABSENT");
    expect(updatedBody.data.notes).toBe("corrected");
    expect(
      await db.attendance.count({ where: { employeeId: emp.id } })
    ).toBe(1);
  });

  it("rejects day POST for an out-of-scope employee without mutating existing rows", async () => {
    const foreign = await makeEmployee(s.admin.id, "Day Post Foreign");
    const seeded = await markDay(s.adminToken, {
      employeeId: foreign.id,
      date: "2026-10-19",
      status: "PRESENT",
    });
    expect(seeded.status).toBe(200);

    const denied = await markDay(s.userToken, {
      employeeId: foreign.id,
      date: "2026-10-19",
      status: "ABSENT",
    });
    expect(denied.status).toBe(404);
    expect((await denied.json()).error).toBe("Employee not found");
    const saved = await db.attendance.findUniqueOrThrow({
      where: {
        employeeId_date: {
          employeeId: foreign.id,
          date: new Date("2026-10-19"),
        },
      },
    });
    expect(saved.status).toBe("PRESENT");

    const missing = await markDay(s.userToken, {
      employeeId: "missing-employee-id",
      date: "2026-10-19",
      status: "PRESENT",
    });
    expect(missing.status).toBe(404);
  });

  it("allows company-wide manage permission to mark any company employee", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:manage_all");
    const shared = await makeEmployee(s.admin.id, "Day Post Shared");
    const res = await markDay(s.userToken, {
      employeeId: shared.id,
      date: "2026-10-19",
      status: "HALF_DAY",
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe("HALF_DAY");
    expect(body.data.approvalStatus).toBe("PENDING");
    expect(body.data.createdBy).toBe(s.user.id);
  });

  it("keeps company-wide attendance read and manage permissions independent", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:manage_all");
    const shared = await makeEmployee(s.admin.id, "Roster Shared Attendance");

    const manageOnly = await roster(s.userToken, "date=2026-10-19");
    expect(manageOnly.status).toBe(200);
    const manageOnlyBody = await manageOnly.json();
    expect(
      manageOnlyBody.data.rows.some(
        (row: { employee: { id: string } }) => row.employee.id === shared.id
      )
    ).toBe(false);

    await grantAttendancePermission(s.user.id, "employees:attendance:view_all");
    const readAndManage = await roster(s.userToken, "date=2026-10-19");
    expect(readAndManage.status).toBe(200);
    const body = await readAndManage.json();
    expect(
      body.data.rows.some(
        (row: { employee: { id: string } }) => row.employee.id === shared.id
      )
    ).toBe(true);
  });
});
