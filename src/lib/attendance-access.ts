import type { AuthUser } from "./permissions";
import { checkUserPermission } from "./permissions";
import { db } from "./db";

export type AttendanceAccessMode = "read" | "manage";

/**
 * Attendance visibility is based on an active employee-project assignment
 * created by the caller, or an explicit employee RecordAccess grant. READ
 * grants cannot authorize writes; EDIT grants support both read and manage.
 * Company-wide access is controlled by dedicated permissions, not the
 * ordinary attendance-manage permission.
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

  const grants = await db.recordAccess.findMany({
    where: {
      entity: "employee",
      userId: user.id,
      accessType: mode === "manage" ? "edit" : { in: ["view", "edit"] },
    },
    select: { entityId: true },
  });
  const grantedIds = grants.map((grant) => grant.entityId);

  const now = new Date();
  const assignedEmployees = {
    assignments: {
      some: {
        createdById: user.id,
        startDate: { lte: now },
        OR: [{ endDate: null }, { endDate: { gte: now } }],
      },
    },
  };

  const or: Record<string, unknown>[] = [assignedEmployees];
  if (grantedIds.length > 0) or.push({ id: { in: grantedIds } });

  return { shared: false, scope: { OR: or } };
}
