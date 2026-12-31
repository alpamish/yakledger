import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, type SeedResult } from "../helpers";
import { GET as listAttendance, POST as createAttendance } from "@/app/api/attendance/route";
import { POST as bulkAttendance } from "@/app/api/attendance/bulk/route";
import { GET as getSummary } from "@/app/api/attendance/summary/route";
import { PUT as updateAttendance } from "@/app/api/attendance/[id]/route";
import { POST as createEmployeeAssignment } from "@/app/api/employees/[id]/assignments/route";
import { DELETE as revokeEmployeeAssignment } from "@/app/api/employees/[id]/assignments/[assignmentId]/route";
import { POST as approvalAction } from "@/app/api/approvals/[entity]/[id]/route";
import { GET as getEmployeeDetail } from "@/app/api/employees/[id]/route";
import { GET as getEmployeeFinancialSummary } from "@/app/api/employees/[id]/financial-summary/route";
import { POST as getEmployeesFinancialSummary } from "@/app/api/employees/financial-summary/route";
import { GET as getEmployeeAudit } from "@/app/api/employees/[id]/audit/route";
import { GET as getEmployeeStatement } from "@/app/api/employees/[id]/statement/route";
import {
  POST as grantAttendanceEmployee,
  DELETE as revokeAttendanceEmployee,
} from "@/app/api/attendance/grants/route";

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
  const project = "Attendance Scope Project";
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
    buildRequest(`/api/attendance/summary?employeeId=${employeeId}${extra}`, {
      token,
    })
  );

describe("Attendance employee scoping", () => {
  let s: SeedResult;
  let attendanceGrantEmployeeIds: string[] = [];

  beforeEach(async () => {
    s = await seedUsers();
    attendanceGrantEmployeeIds = [];
  });

  afterEach(async () => {
    await db.userProjectAccess.deleteMany({ where: { userId: s.user.id } });
    if (attendanceGrantEmployeeIds.length > 0) {
      await db.recordAccess.deleteMany({
        where: {
          entity: "attendance_employee",
          entityId: { in: attendanceGrantEmployeeIds },
        },
      });
    }
    await db.userPermission.deleteMany({
      where: {
        userId: { in: [s.user.id, s.manager.id] },
        permission: {
          name: {
            in: [
              "employees:attendance:manage",
              "employees:attendance:manage_all",
              "employees:attendance:view_all",
              "employees:attendance:view",
              "employees:view",
              "employees:payroll:view",
              "employees:salary:view",
              "employees:edit",
            ],
          },
        },
      },
    });
  });

  it("rejects a single create for an employee outside the caller's roster scope", async () => {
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

  it("rejects a single overwrite of an employee outside the caller's roster scope", async () => {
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

  it("allows an employee owner to manage attendance without a project assignment or explicit grant", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:manage");
    const owned = await makeEmployee(s.user.id, "Owner Only Attendance Employee");

    const res = await postOne(s.userToken, {
      employeeId: owned.id,
      date: "2026-09-22",
      status: "PRESENT",
    });

    expect(res.status).toBe(200);
    expect((await res.json()).data.employeeId).toBe(owned.id);
  });

  it("does not treat ordinary attendance MANAGE as company-wide access", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:view");
    await grantAttendancePermission(s.user.id, "employees:attendance:manage");
    const outside = await makeEmployee(s.admin.id, "Ordinary Manage Outside Roster");
    await postOne(s.adminToken, {
      employeeId: outside.id,
      date: "2026-09-22",
      status: "PRESENT",
    });

    const list = await listAttendance(buildRequest("/api/attendance", { token: s.userToken }));
    expect(list.status).toBe(200);
    const rows = (await list.json()).data.data;
    expect(rows.some((row: { employeeId: string }) => row.employeeId === outside.id)).toBe(false);

    const write = await postOne(s.userToken, {
      employeeId: outside.id,
      date: "2026-09-23",
      status: "ABSENT",
    });
    expect(write.status).toBe(404);
    expect(await db.attendance.count({
      where: { employeeId: outside.id, date: new Date("2026-09-23") },
    })).toBe(0);
  });

  it("does not let project membership alone create employee attendance scope", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:view");
    const project = "Membership Without Employee Assignment";
    await db.userProjectAccess.create({
      data: { userId: s.user.id, project, accessLevel: "MANAGE", grantedById: s.admin.id },
    });
    const employee = await makeEmployee(s.admin.id, "No Assignment Attendance Employee");
    await postOne(s.adminToken, {
      employeeId: employee.id,
      date: "2026-09-22",
      status: "PRESENT",
    });

    const list = await listAttendance(buildRequest("/api/attendance", { token: s.userToken }));
    expect(list.status).toBe(200);
    expect((await list.json()).data.data.some(
      (row: { employeeId: string }) => row.employeeId === employee.id
    )).toBe(false);

    const write = await postOne(s.userToken, {
      employeeId: employee.id,
      date: "2026-09-23",
      status: "ABSENT",
    });
    expect(write.status).toBe(404);
  });

  it("creates and revokes attendance-specific grants without using generic employee visibility", async () => {
    const employee = await makeEmployee(s.user.id, "Attendance Grant Route Employee");
    await grantAttendancePermission(s.user.id, "employees:attendance:manage");
    await grantAttendancePermission(s.user.id, "employees:attendance:access:manage");

    const created = await grantAttendanceEmployee(
      buildRequest("/api/attendance/grants", {
        token: s.userToken,
        method: "POST",
        body: { employeeId: employee.id, userId: s.manager.id, accessLevel: "READ" },
      })
    );
    expect(created.status).toBe(200);
    const createdBody = await created.json();
    const grantId = createdBody.data.id;
    const grantAudit = await db.auditLog.findFirst({
      where: {
        entity: "ATTENDANCE_EMPLOYEE_ACCESS",
        entityId: grantId,
        action: "CREATE",
      },
    });
    expect(grantAudit).not.toBeNull();
    await grantAttendancePermission(s.manager.id, "employees:attendance:view");

    // The list endpoint returns attendance records, not an employee roster.
    // Seed a record before asserting that the grantee can see it.
    const seededAttendance = await postOne(s.adminToken, {
      employeeId: employee.id,
      date: "2026-09-22",
      status: "PRESENT",
    });
    expect(seededAttendance.status).toBe(200);

    const list = await listAttendance(buildRequest("/api/attendance", { token: s.managerToken }));
    expect(list.status).toBe(200);
    expect((await list.json()).data.data.some(
      (row: { employeeId: string }) => row.employeeId === employee.id
    )).toBe(true);

    const revoked = await revokeAttendanceEmployee(
      buildRequest("/api/attendance/grants", {
        token: s.userToken,
        method: "DELETE",
        body: { employeeId: employee.id, userId: s.manager.id },
      })
    );
    expect(revoked.status).toBe(200);
    const revokeAudit = await db.auditLog.findFirst({
      where: {
        entity: "ATTENDANCE_EMPLOYEE_ACCESS",
        entityId: grantId,
        action: "DELETE",
      },
    });
    expect(revokeAudit).not.toBeNull();

    const afterRevoke = await listAttendance(
      buildRequest("/api/attendance", { token: s.managerToken })
    );
    expect((await afterRevoke.json()).data.data.some(
      (row: { employeeId: string }) => row.employeeId === employee.id
    )).toBe(false);
  });

  it("requires the dedicated permission to manage employee attendance grants", async () => {
    const accessPermission = await db.permission.findUniqueOrThrow({
      where: { name: "employees:attendance:access:manage" },
    });
    await db.userPermission.deleteMany({
      where: { userId: s.user.id, permissionId: accessPermission.id },
    });
    const employee = await makeEmployee(s.user.id, "Attendance Grant Permission Boundary");
    await grantAttendancePermission(s.user.id, "employees:attendance:manage");

    const denied = await grantAttendanceEmployee(
      buildRequest("/api/attendance/grants", {
        token: s.userToken,
        method: "POST",
        body: { employeeId: employee.id, userId: s.manager.id, accessLevel: "READ" },
      })
    );
    expect(denied.status).toBe(403);
  });

  it("allows project-assigned employees and explicit edit grants for scoped attendance managers", async () => {
    const owned = await makeEmployee(s.user.id, "Owned Attendance Employee");
    const granted = await makeEmployee(s.admin.id, "Granted Attendance Employee");
    attendanceGrantEmployeeIds.push(granted.id);
    await assignEmployeeToUser(owned.id, s.user.id);
    await db.recordAccess.create({ data: { entity: "attendance_employee", entityId: granted.id, userId: s.user.id, grantedBy: s.admin.id, accessType: "edit" } });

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

  it("does not let an employee manager assign staff to a project they cannot manage", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:manage");
    await grantAttendancePermission(s.user.id, "employees:edit");
    const employee = await makeEmployee(s.admin.id, "Unauthorized Project Assignment");
    const employeeGrant = await db.recordAccess.create({
      data: {
        entity: "attendance_employee",
        entityId: employee.id,
        userId: s.user.id,
        grantedBy: s.admin.id,
        accessType: "edit",
      },
    });

    try {
      const response = await createEmployeeAssignment(
        buildRequest("/api/employees/" + employee.id + "/assignments", {
          token: s.userToken,
          method: "POST",
          body: {
            project: "Project Without Manage Access",
            startDate: "2026-01-01",
            position: "Operator",
          },
        }),
        { params: Promise.resolve({ id: employee.id }) }
      );
      expect(response.status).toBe(404);
      expect(await db.employeeProjectAssignment.count({
        where: { employeeId: employee.id, project: "Project Without Manage Access" },
      })).toBe(0);
    } finally {
      await db.recordAccess.delete({ where: { id: employeeGrant.id } });
      await db.employee.delete({ where: { id: employee.id } });
    }
  });

  it("revokes an employee-project assignment and immediately removes its attendance scope", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:manage");
    await grantAttendancePermission(s.user.id, "employees:edit");
    const employee = await makeEmployee(s.admin.id, "Revoked Assignment Attendance");
    const project = "Revoked Assignment Attendance Project";
    const assignment = await db.employeeProjectAssignment.create({
      data: {
        employeeId: employee.id,
        project,
        startDate: new Date("2026-01-01"),
        createdById: s.admin.id,
      },
    });
    await db.userProjectAccess.upsert({
      where: { userId_project: { userId: s.user.id, project } },
      create: { userId: s.user.id, project, accessLevel: "MANAGE", grantedById: s.admin.id },
      update: { accessLevel: "MANAGE" },
    });

    const allowed = await postOne(s.userToken, {
      employeeId: employee.id,
      date: "2026-09-29",
      status: "PRESENT",
    });
    expect(allowed.status).toBe(200);

    const revoked = await revokeEmployeeAssignment(
      buildRequest("/api/employees/" + employee.id + "/assignments/" + assignment.id, {
        token: s.userToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: employee.id, assignmentId: assignment.id }) }
    );
    expect(revoked.status).toBe(200);

    const denied = await postOne(s.userToken, {
      employeeId: employee.id,
      date: "2026-09-30",
      status: "PRESENT",
    });
    expect(denied.status).toBe(404);
  });

  it("protects single-record history edits with employee MANAGE grants", async () => {
    const employee = await makeEmployee(s.admin.id, "Single Record Scope");
    attendanceGrantEmployeeIds.push(employee.id);
    const created = await postOne(s.adminToken, {
      employeeId: employee.id,
      date: "2026-09-27",
      status: "PRESENT",
    });
    const recordId = (await created.json()).data.id;

    const denied = await updateAttendance(
      buildRequest(`/api/attendance/${recordId}`, {
        token: s.userToken,
        method: "PUT",
        body: { status: "ABSENT" },
      }),
      { params: Promise.resolve({ id: recordId }) }
    );
    expect(denied.status).toBe(404);

    await db.recordAccess.create({
      data: {
        entity: "attendance_employee",
        entityId: employee.id,
        userId: s.user.id,
        grantedBy: s.admin.id,
        accessType: "edit",
      },
    });
    const allowed = await updateAttendance(
      buildRequest(`/api/attendance/${recordId}`, {
        token: s.userToken,
        method: "PUT",
        body: { status: "ABSENT" },
      }),
      { params: Promise.resolve({ id: recordId }) }
    );
    expect(allowed.status).toBe(200);
    const saved = await db.attendance.findUniqueOrThrow({ where: { id: recordId } });
    expect(saved.status).toBe("ABSENT");
  });

  it("does not approve a pending attendance record outside the caller's MANAGE scope", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:manage");
    const foreign = await makeEmployee(s.admin.id, "Foreign Approval Action Employee");
    const pending = await db.attendance.create({
      data: {
        employeeId: foreign.id,
        date: new Date("2026-09-28"),
        status: "PRESENT",
        createdBy: s.admin.id,
        approvalStatus: "PENDING",
      },
    });

    const response = await approvalAction(
      buildRequest(`/api/approvals/attendance/${pending.id}`, {
        token: s.userToken,
        method: "POST",
        body: { action: "approve" },
      }),
      { params: Promise.resolve({ entity: "attendance", id: pending.id }) }
    );
    expect(response.status).toBe(404);
    expect(
      (await db.attendance.findUniqueOrThrow({ where: { id: pending.id } })).approvalStatus
    ).toBe("PENDING");
  });

  it("uses project assignments as employee detail and financial-summary roster access", async () => {
    await grantAttendancePermission(s.user.id, "employees:view");
    await grantAttendancePermission(s.user.id, "employees:payroll:view");
    await grantAttendancePermission(s.user.id, "employees:attendance:view");
    await grantAttendancePermission(s.user.id, "employees:salary:view");

    const assigned = await makeEmployee(s.admin.id, "Project Assigned Financial Summary Employee");
    const outside = await makeEmployee(s.admin.id, "Outside Financial Summary Employee");
    const project = `Attendance Financial Summary ${Date.now()}`;
    await db.employeeProjectAssignment.create({
      data: {
        employeeId: assigned.id,
        project,
        startDate: new Date("2026-01-01"),
        createdById: s.admin.id,
      },
    });
    await db.userProjectAccess.create({
      data: {
        userId: s.user.id,
        project,
        accessLevel: "READ",
        grantedById: s.admin.id,
      },
    });

    try {
      const assignedDetail = await getEmployeeDetail(
        buildRequest(`/api/employees/${assigned.id}`, { token: s.userToken }),
        { params: Promise.resolve({ id: assigned.id }) }
      );
      expect(assignedDetail.status).toBe(200);

      const assignedFinancialSummary = await getEmployeeFinancialSummary(
        buildRequest(`/api/employees/${assigned.id}/financial-summary`, {
          token: s.userToken,
        }),
        { params: Promise.resolve({ id: assigned.id }) }
      );
      expect(assignedFinancialSummary.status).toBe(200);

      const aggregateFinancialSummary = await getEmployeesFinancialSummary(
        buildRequest("/api/employees/financial-summary", {
          token: s.userToken,
          method: "POST",
          body: { ids: [assigned.id, outside.id] },
        })
      );
      expect(aggregateFinancialSummary.status).toBe(200);
      const aggregateBody = await aggregateFinancialSummary.json();
      const aggregateIds = aggregateBody.data.employees.map(
        (row: { id: string }) => row.id
      );
      expect(aggregateIds).toContain(assigned.id);
      expect(aggregateIds).not.toContain(outside.id);

      const assignedAudit = await getEmployeeAudit(
        buildRequest(`/api/employees/${assigned.id}/audit`, {
          token: s.userToken,
        }),
        { params: Promise.resolve({ id: assigned.id }) }
      );
      expect(assignedAudit.status).toBe(200);

      const assignedStatement = await getEmployeeStatement(
        buildRequest(`/api/employees/${assigned.id}/statement`, {
          token: s.userToken,
        }),
        { params: Promise.resolve({ id: assigned.id }) }
      );
      expect(assignedStatement.status).toBe(200);

      const outsideDetail = await getEmployeeDetail(
        buildRequest(`/api/employees/${outside.id}`, { token: s.userToken }),
        { params: Promise.resolve({ id: outside.id }) }
      );
      expect(outsideDetail.status).toBe(404);

      const outsideFinancialSummary = await getEmployeeFinancialSummary(
        buildRequest(`/api/employees/${outside.id}/financial-summary`, {
          token: s.userToken,
        }),
        { params: Promise.resolve({ id: outside.id }) }
      );
      expect(outsideFinancialSummary.status).toBe(404);

      const outsideAudit = await getEmployeeAudit(
        buildRequest(`/api/employees/${outside.id}/audit`, {
          token: s.userToken,
        }),
        { params: Promise.resolve({ id: outside.id }) }
      );
      expect(outsideAudit.status).toBe(404);

      const outsideStatement = await getEmployeeStatement(
        buildRequest(`/api/employees/${outside.id}/statement`, {
          token: s.userToken,
        }),
        { params: Promise.resolve({ id: outside.id }) }
      );
      expect(outsideStatement.status).toBe(404);
    } finally {
      await db.employeeProjectAssignment.deleteMany({
        where: { employeeId: assigned.id, project },
      });
      await db.userProjectAccess.deleteMany({
        where: { userId: s.user.id, project },
      });
    }
  });

  it("limits attendance list records to employees in the read scope", async () => {
    const assigned = await makeEmployee(s.admin.id, "List Assigned Attendance");
    const outside = await makeEmployee(s.admin.id, "List Outside Attendance");
    await assignEmployeeToUser(assigned.id, s.user.id);
    await postOne(s.adminToken, { employeeId: assigned.id, date: "2026-09-28", status: "PRESENT" });
    await postOne(s.adminToken, { employeeId: outside.id, date: "2026-09-28", status: "ABSENT" });

    const res = await listAttendance(buildRequest("/api/attendance", { token: s.userToken }));
    expect(res.status).toBe(200);
    const body = await res.json();
    const employeeIds = body.data.data.map((row: { employeeId: string }) => row.employeeId);
    expect(employeeIds).toContain(assigned.id);
    expect(employeeIds).not.toContain(outside.id);
  });

  it("uses project membership READ and MANAGE levels for employee assignments", async () => {
    const employee = await makeEmployee(s.admin.id, "Project Membership Attendance");
    const project = "Project Membership Attendance Roster";
    await db.employeeProjectAssignment.create({
      data: {
        employeeId: employee.id,
        project,
        startDate: new Date("2026-01-01"),
        createdById: s.admin.id,
      },
    });
    await db.userProjectAccess.create({
      data: { userId: s.user.id, project, accessLevel: "READ", grantedById: s.admin.id },
    });
    await postOne(s.adminToken, {
      employeeId: employee.id,
      date: "2026-09-26",
      status: "PRESENT",
    });

    const list = await listAttendance(buildRequest("/api/attendance", { token: s.userToken }));
    expect(list.status).toBe(200);
    expect((await list.json()).data.data.some(
      (row: { employeeId: string }) => row.employeeId === employee.id
    )).toBe(true);

    const readOnlyWrite = await postOne(s.userToken, {
      employeeId: employee.id,
      date: "2026-09-25",
      status: "ABSENT",
    });
    expect(readOnlyWrite.status).toBe(404);

    await db.userProjectAccess.update({
      where: { userId_project: { userId: s.user.id, project } },
      data: { accessLevel: "MANAGE" },
    });
    const managedWrite = await postOne(s.userToken, {
      employeeId: employee.id,
      date: "2026-09-25",
      status: "ABSENT",
    });
    expect(managedWrite.status).toBe(200);
  });

  it("allows an explicit READ grant to view attendance but not manage it", async () => {
    const employee = await makeEmployee(s.admin.id, "Read Only Attendance Grant");
    attendanceGrantEmployeeIds.push(employee.id);
    await db.recordAccess.create({
      data: {
        entity: "attendance_employee",
        entityId: employee.id,
        userId: s.user.id,
        grantedBy: s.admin.id,
        accessType: "view",
      },
    });
    await postOne(s.adminToken, { employeeId: employee.id, date: "2026-09-29", status: "PRESENT" });

    const list = await listAttendance(buildRequest("/api/attendance", { token: s.userToken }));
    expect(list.status).toBe(200);
    const body = await list.json();
    expect(body.data.data.some((row: { employeeId: string }) => row.employeeId === employee.id)).toBe(true);

    const write = await postOne(s.userToken, {
      employeeId: employee.id,
      date: "2026-09-30",
      status: "ABSENT",
    });
    expect(write.status).toBe(404);
    expect(await db.attendance.count({ where: { employeeId: employee.id, date: new Date("2026-09-30") } })).toBe(0);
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

  it("does not let company-wide READ permission authorize attendance writes", async () => {
    await grantAttendancePermission(s.user.id, "employees:attendance:view_all");
    const shared = await makeEmployee(s.admin.id, "Read Only Shared Attendance");
    const res = await postOne(s.userToken, {
      employeeId: shared.id,
      date: "2026-10-20",
      status: "PRESENT",
    });
    expect(res.status).toBe(404);
    expect(
      await db.attendance.count({
        where: { employeeId: shared.id, date: new Date("2026-10-20") },
      })
    ).toBe(0);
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
        where: {
          employeeId: { in: [owned.id, foreign.id] },
          date: new Date("2026-09-25"),
        },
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

  it("scopes attendance summary employee lookups to assigned or granted employees", async () => {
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

  it("validates attendance summary date filters", async () => {
    const owned = await makeEmployee(s.user.id, "Summary Date Validation");

    const invalidFrom = await summary(
      s.userToken,
      owned.id,
      "&dateFrom=2026-02-31"
    );
    expect(invalidFrom.status).toBe(400);
    expect((await invalidFrom.json()).error).toBe(
      "dateFrom and dateTo must be YYYY-MM-DD"
    );

    const invalidTo = await summary(
      s.userToken,
      owned.id,
      "&dateTo=not-a-date"
    );
    expect(invalidTo.status).toBe(400);

    const valid = await summary(
      s.userToken,
      owned.id,
      "&dateFrom=2026-09-01&dateTo=2026-09-30"
    );
    expect(valid.status).toBe(200);
  });
});
