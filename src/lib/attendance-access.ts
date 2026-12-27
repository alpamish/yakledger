import type { AuthUser } from "./permissions";
import { checkUserPermission } from "./permissions";
import { db } from "./db";

export type AttendanceAccessMode = "read" | "manage";

/**
 * Attendance visibility is based on active employee-project assignments
 * belonging to projects the caller can access, or explicit employee
 * RecordAccess grants. Project READ membership and employee READ grants
 * cannot authorize writes. Company-wide access is controlled by dedicated
 * permissions, not ordinary attendance-manage.
 */
export async function buildAttendanceEmployeeScope(
  user: AuthUser,
  mode: AttendanceAccessMode = "read"
): Promise<{ shared: boolean; scope: Record<string, unknown> }> {
  const globalPermission =
    mode === "manage"
      ? "employees:attendance:manage_all"
      : "employees:attendance:view_all";
  if (
    await checkUserPermission(user.id, user.role, globalPermission)
  ) {
    return { shared: true, scope: {} };
  }

  const [grants, memberships] = await Promise.all([
    db.recordAccess.findMany({
      where: {
        entity: "employee",
        userId: user.id,
        accessType: mode === "manage" ? "edit" : { in: ["view", "edit"] },
      },
      select: { entityId: true },
    }),
    db.userProjectAccess.findMany({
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
