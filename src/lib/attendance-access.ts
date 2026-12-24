import type { AuthUser } from "./permissions";
import { checkUserPermission } from "./permissions";
import { buildAccessScope } from "./access-control";

/**
 * Attendance managers need a shared company roster so they can mark
 * attendance for employees they do not own (the day roster exposes that same
 * shared roster). Everyone else is limited to employees in their normal
 * employee record-access scope.
 */
export async function buildAttendanceEmployeeScope(user: AuthUser): Promise<{
  shared: boolean;
  scope: Record<string, unknown>;
}> {
  const shared = await checkUserPermission(
    user.id,
    user.role,
    "employees:attendance:manage"
  );
  return {
    shared,
    scope: shared ? {} : await buildAccessScope(user, "employee"),
  };
}
