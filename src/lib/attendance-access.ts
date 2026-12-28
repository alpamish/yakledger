import type { AuthUser } from "./permissions";
import type { Prisma } from "@prisma/client";
import { checkUserPermission } from "./permissions";
import { db } from "./db";

export type AttendanceAccessMode = "read" | "manage";

type AttendanceAccessClient = typeof db | Prisma.TransactionClient;

/** Acquire the shared PostgreSQL transaction lock for one employee roster. */
export async function lockAttendanceEmployee(
  tx: Prisma.TransactionClient,
  employeeId: string
): Promise<void> {
  const lockKey = `yakledger:attendance:${employeeId}`;
  await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))) AS lock_result`;
}

/** Serialize project membership changes with assignment changes for that project. */
export async function lockAttendanceProject(
  tx: Prisma.TransactionClient,
  project: string
): Promise<void> {
  const lockKey = `yakledger:attendance:project:${project}`;
  await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))) AS lock_result`;
}

/** Lock multiple employee rosters in stable order to avoid batch deadlocks. */
export async function lockAttendanceEmployees(
  tx: Prisma.TransactionClient,
  employeeIds: string[]
): Promise<void> {
  for (const employeeId of [...new Set(employeeIds)].sort()) {
    await lockAttendanceEmployee(tx, employeeId);
  }
}

/**
 * Attendance visibility is based on active employee-project assignments
 * belonging to projects the caller can access, or explicit employee
 * attendance-specific RecordAccess grants. Generic employee visibility is
 * deliberately separate and cannot widen the attendance roster. Project READ
 * membership and employee READ grants cannot authorize writes. Company-wide access is controlled by dedicated
 * permissions, not ordinary attendance-manage.
 */
export async function buildAttendanceEmployeeScope(
  user: AuthUser,
  mode: AttendanceAccessMode = "read",
  client: AttendanceAccessClient = db
): Promise<{ shared: boolean; scope: Record<string, unknown> }> {
  const globalPermission =
    mode === "manage"
      ? "employees:attendance:manage_all"
      : "employees:attendance:view_all";
  if (
    await checkUserPermission(user.id, user.role, globalPermission, client)
  ) {
    return { shared: true, scope: {} };
  }

  const [grants, memberships] = await Promise.all([
    client.recordAccess.findMany({
      where: {
        entity: "attendance_employee",
        userId: user.id,
        accessType: mode === "manage" ? "edit" : { in: ["view", "edit"] },
      },
      select: { entityId: true },
    }),
    client.userProjectAccess.findMany({
      where: {
        userId: user.id,
        accessLevel: mode === "manage" ? "MANAGE" : { in: ["READ", "MANAGE"] },
      },
      select: { project: true },
    }),
  ]);
  const grantedIds = grants.map((grant) => grant.entityId);
  const projects = memberships.map((membership) => membership.project);

  const now = new Date();
  now.setUTCHours(0, 0, 0, 0);
  const or: Record<string, unknown>[] = [{ createdBy: user.id }];
  if (projects.length > 0) {
    or.push({
      assignments: {
        some: {
          project: { in: projects },
          startDate: { lte: now },
          OR: [{ endDate: null }, { endDate: { gte: now } }],
        },
      },
    });
  }
  if (grantedIds.length > 0) or.push({ id: { in: grantedIds } });

  // Prisma's empty OR can behave like an omitted filter in composed queries.
  // Use an explicit empty ID set so a user with no grants/projects is denied.
  if (or.length === 0) {
    return { shared: false, scope: { id: { in: [] } } };
  }
  return { shared: false, scope: { OR: or } };
}
