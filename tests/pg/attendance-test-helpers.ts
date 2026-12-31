import { Department, EmployeeStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { buildRequest, grantRecordAccess, type SeedResult } from "../helpers";
import {
  GET as listAttendanceRoute,
  POST as createAttendanceRoute,
} from "@/app/api/attendance/route";
import { POST as bulkAttendanceRoute } from "@/app/api/attendance/bulk/route";
import { GET as summaryRoute } from "@/app/api/attendance/summary/route";
import {
  GET as dayRoute,
  POST as postDayRoute,
} from "@/app/api/attendance/day/route";
import { PUT as updateAttendanceRoute } from "@/app/api/attendance/[id]/route";
import {
  POST as grantAttendanceRoute,
  DELETE as revokeAttendanceRoute,
} from "@/app/api/attendance/grants/route";

export const ATTENDANCE_PERMISSIONS = [
  "employees:attendance:view",
  "employees:attendance:manage",
  "employees:attendance:view_all",
  "employees:attendance:manage_all",
] as const;

export async function makeAttendanceEmployee(
  createdBy: string,
  fullName: string,
  opts: {
    salary?: number;
    baseSalaryMinor?: number;
    status?: EmployeeStatus;
  } = {}
) {
  return db.employee.create({
    data: {
      fullName,
      fatherName: "Attendance",
      phoneNumber: "0700000000",
      jobTitle: "Operator",
      department: Department.OPERATIONS,
      hireDate: new Date("2026-01-01"),
      status: opts.status ?? EmployeeStatus.ACTIVE,
      salary: opts.salary ?? 0,
      baseSalaryMinor: opts.baseSalaryMinor ?? 0,
      workHoursPerDay: 9,
      workStartTime: "07:00",
      workEndTime: "18:00",
      breakMinutes: 60,
      createdBy,
    },
  });
}

export async function setAttendancePermission(
  userId: string,
  permissionName: string,
  granted: boolean
) {
  const permission = await db.permission.findUniqueOrThrow({
    where: { name: permissionName },
  });
  await db.userPermission.upsert({
    where: {
      userId_permissionId: { userId, permissionId: permission.id },
    },
    create: { userId, permissionId: permission.id, granted },
    update: { granted },
  });
}

export async function clearAttendancePermissions(userId: string) {
  for (const permissionName of ATTENDANCE_PERMISSIONS) {
    await setAttendancePermission(userId, permissionName, false);
  }
}

/**
 * Reset per-user overrides so every test starts from role defaults, then drop
 * any explicit attendance record grants left by an earlier test.
 */
export async function resetAttendanceActorState(s: SeedResult) {
  const userIds = [s.admin.id, s.user.id, s.manager.id];
  await db.userPermission.deleteMany({
    where: { userId: { in: userIds } },
  });
  await db.recordAccess.deleteMany({
    where: { userId: { in: userIds } },
  });
  await db.userProjectAccess.deleteMany({
    where: { userId: { in: userIds } },
  });
}

export async function grantAttendanceRecord(
  employeeId: string,
  userId: string,
  accessType: "view" | "edit",
  grantedBy: string
) {
  await grantRecordAccess(
    "attendance_employee",
    employeeId,
    userId,
    accessType,
    grantedBy
  );
}

export async function assignEmployeeToProject(
  employeeId: string,
  userId: string,
  project: string,
  accessLevel: "READ" | "MANAGE",
  createdById: string
) {
  await db.employeeProjectAssignment.create({
    data: {
      employeeId,
      project,
      startDate: new Date("2026-01-01"),
      createdById,
    },
  });
  await db.userProjectAccess.upsert({
    where: { userId_project: { userId, project } },
    create: { userId, project, accessLevel, grantedById: createdById },
    update: { accessLevel },
  });
}

export function createAttendance(token: string, body: Record<string, unknown>) {
  return createAttendanceRoute(
    buildRequest("/api/attendance", { token, method: "POST", body })
  );
}

export function bulkAttendance(token: string, records: unknown[]) {
  return bulkAttendanceRoute(
    buildRequest("/api/attendance/bulk", {
      token,
      method: "POST",
      body: { records },
    })
  );
}

export function listAttendance(token: string, query = "") {
  return listAttendanceRoute(
    buildRequest(`/api/attendance${query ? `?${query}` : ""}`, { token })
  );
}

export function attendanceSummary(
  token: string,
  employeeId: string,
  extraQuery = ""
) {
  return summaryRoute(
    buildRequest(
      `/api/attendance/summary?employeeId=${employeeId}${extraQuery}`,
      { token }
    )
  );
}

export function getDayRoster(token: string, query: string) {
  return dayRoute(buildRequest(`/api/attendance/day?${query}`, { token }));
}

export function markAttendanceDay(token: string, body: Record<string, unknown>) {
  return postDayRoute(
    buildRequest("/api/attendance/day", { token, method: "POST", body })
  );
}

export function updateAttendanceRecord(
  token: string,
  id: string,
  body: Record<string, unknown>
) {
  return updateAttendanceRoute(
    buildRequest(`/api/attendance/${id}`, { token, method: "PUT", body }),
    { params: Promise.resolve({ id }) }
  );
}

export function grantAttendanceAccessApi(
  token: string,
  body: Record<string, unknown>
) {
  return grantAttendanceRoute(
    buildRequest("/api/attendance/grants", { token, method: "POST", body })
  );
}

export function revokeAttendanceAccessApi(
  token: string,
  body: Record<string, unknown>
) {
  return revokeAttendanceRoute(
    buildRequest("/api/attendance/grants", { token, method: "DELETE", body })
  );
}

export async function responseText(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  out += decoder.decode();
  return out;
}
