import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import {
  checkUserPermission,
  isAdminUser,
  type AuthUser,
  type PermissionClient,
} from "./permissions";
import { getAuthenticatedUser } from "./auth-middleware";

export const ATTENDANCE_READ_PERMISSION = "employees:attendance:view";
export const ATTENDANCE_MANAGE_PERMISSION = "employees:attendance:manage";
export const ATTENDANCE_READ_COMPANY_PERMISSION = "employees:attendance:view:company";
export const ATTENDANCE_MANAGE_COMPANY_PERMISSION = "employees:attendance:manage:company";

export const ATTENDANCE_READ_PERMISSIONS = [
  ATTENDANCE_READ_PERMISSION,
  ATTENDANCE_READ_COMPANY_PERMISSION,
] as const;

export const ATTENDANCE_MANAGE_PERMISSIONS = [
  ATTENDANCE_MANAGE_PERMISSION,
  ATTENDANCE_MANAGE_COMPANY_PERMISSION,
] as const;

export interface AttendanceAccess {
  /** True when the user may read attendance for at least one scope. */
  canRead: boolean;
  /** True when the user may manage attendance for at least one scope. */
  canManage: boolean;
  /** True when company-wide read is explicit (company permission or admin). */
  companyRead: boolean;
  /** True when company-wide manage is explicit (company permission or admin). */
  companyManage: boolean;
  /** Employee IDs the user can read attendance for (non-company scope). */
  readableEmployeeIds: string[];
  /** Employee IDs the user can manage attendance for (non-company scope). */
  manageableEmployeeIds: string[];
  /** Prisma employee where-clause for readable employees. Empty when company-wide. */
  employeeReadScope: Prisma.EmployeeWhereInput;
  /** Prisma employee where-clause for manageable employees. Empty when company-wide. */
  employeeManageScope: Prisma.EmployeeWhereInput;
}

/**
 * Minimal identity needed to resolve attendance scope. Services that perform
 * defense-in-depth checks can pass an explicit actor without holding a full
 * request-scoped AuthUser.
 */
export type AttendanceActor = Pick<AuthUser, "id" | "role">;

/**
 * Raised when attendance capabilities or employee scope are missing. Callers
 * map this to an HTTP 403 without leaking whether the employee exists.
 */
export class AttendanceScopeError extends Error {
  readonly status = 403;
  constructor(message = "Forbidden: attendance access required") {
    super(message);
    this.name = "AttendanceScopeError";
  }
}

/**
 * Resolve the employee ownership/grant scope for one mode.
 * Ownership: Employee.createdBy === user.id.
 * Grants: RecordAccess(entity="employee", userId=user.id) with accessType:
 *   - read mode: either "view" or "edit" grants
 *   - manage mode: only "edit" grants
 */
async function resolveEmployeeGrants(
  user: Pick<AttendanceActor, "id">,
  mode: "read" | "manage",
  client: PermissionClient
): Promise<string[]> {
  const grants = await client.recordAccess.findMany({
    where: {
      entity: "employee",
      userId: user.id,
      ...(mode === "manage" ? { accessType: "edit" } : {}),
    },
    select: { entityId: true },
  });
  return [...new Set(grants.map((grant) => grant.entityId))];
}

/**
 * Resolve attendance capabilities from explicit permissions and the employee
 * ownership/grant scope. Attendance read and management are deliberately
 * independent: neither base management nor company-wide management widens
 * reading, and only an explicit company-wide permission grants the company
 * roster. Administrators retain the existing explicit administrative policy.
 */
/**
 * Require attendance permission: accepts either the base permission (employees:attendance:view|manage)
 * or the company-wide variant (employees:attendance:view:company|manage:company).
 * Admin users always pass.
 */
export async function requireAttendancePermission(
  request: NextRequest,
  permission: string
): Promise<{ user: AuthUser } | NextResponse> {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  // Accept the base permission OR the company-wide variant
  const hasBase = await checkUserPermission(user.id, user.role, permission);
  const companyPerm =
    permission === "employees:attendance:view"
      ? "employees:attendance:view:company"
      : "employees:attendance:manage:company";
  const hasCompany = await checkUserPermission(user.id, user.role, companyPerm);

  if (hasBase || hasCompany || isAdminUser(user)) {
    return { user };
  }

  return NextResponse.json(
    { success: false, error: "Forbidden: insufficient permissions" },
    { status: 403 }
  );
}

export async function resolveAttendanceAccess(
  user: AttendanceActor,
  client: PermissionClient = db
): Promise<AttendanceAccess> {
  const [hasBaseRead, hasCompanyRead, hasBaseManage, hasCompanyManage] =
    await Promise.all([
      checkUserPermission(user.id, user.role, ATTENDANCE_READ_PERMISSION, client),
      checkUserPermission(user.id, user.role, ATTENDANCE_READ_COMPANY_PERMISSION, client),
      checkUserPermission(user.id, user.role, ATTENDANCE_MANAGE_PERMISSION, client),
      checkUserPermission(user.id, user.role, ATTENDANCE_MANAGE_COMPANY_PERMISSION, client),
    ]);

  const admin = isAdminUser(user);
  const companyRead = admin || hasCompanyRead;
  const companyManage = admin || hasCompanyManage;

  const [readGrants, manageGrants] = await Promise.all([
    companyRead ? Promise.resolve<string[]>([]) : resolveEmployeeGrants(user, "read", client),
    companyManage ? Promise.resolve<string[]>([]) : resolveEmployeeGrants(user, "manage", client),
  ]);

  // Build employee where-clauses: owner OR explicit grants. Empty scope for a
  // non-company user means no employees match (deny), never unrestricted.
  const buildScope = (grantedIds: string[]): Prisma.EmployeeWhereInput => {
    const or: Prisma.EmployeeWhereInput[] = [{ createdBy: user.id }];
    if (grantedIds.length > 0) or.push({ id: { in: grantedIds } });
    return { OR: or };
  };

  const employeeReadScope = companyRead ? {} : buildScope(readGrants);
  const employeeManageScope = companyManage ? {} : buildScope(manageGrants);

  // Employee IDs the user may access via explicit grants. Ownership is checked
  // separately (and in the database) so this list is only the granted set.
  const readableEmployeeIds = companyRead ? [] : readGrants;
  const manageableEmployeeIds = companyManage ? [] : manageGrants;

  return {
    canRead: admin || hasBaseRead || hasCompanyRead,
    canManage: admin || hasBaseManage || hasCompanyManage,
    companyRead,
    companyManage,
    readableEmployeeIds,
    manageableEmployeeIds,
    employeeReadScope,
    employeeManageScope,
  };
}

/**
 * Check whether an employee is inside the resolved employee scope (owner OR
 * explicit grants, or company-wide when the scope is empty). Callers must run
 * this inside the attendance write transaction after acquiring the employee
 * advisory lock.
 */
export async function employeeInAttendanceScope(
  client: PermissionClient,
  employeeId: string,
  employeeScope: Prisma.EmployeeWhereInput
): Promise<boolean> {
  const match = await client.employee.findFirst({
    where: { AND: [{ id: employeeId }, employeeScope] },
    select: { id: true },
  });
  return Boolean(match);
}

/**
 * Convert an employee access scope into an attendance employee relation filter.
 */
export function attendanceEmployeeWhere(
  employeeScope: Prisma.EmployeeWhereInput
): Prisma.AttendanceWhereInput {
  if (Object.keys(employeeScope).length === 0) return {};
  return { employee: { is: employeeScope } };
}

/**
 * Serialize access-grant changes and attendance writes for one employee on
 * PostgreSQL. The transaction-scoped advisory lock is released on commit or
 * rollback and is shared by the access grant/revoke routes.
 */
export async function lockEmployeeAccess(
  tx: Prisma.TransactionClient,
  employeeId: string
): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('yakledger-attendance-employee'), hashtext(${employeeId}::text))::text AS locked`;
}

/** Lock several employees in a stable order to avoid deadlocks in bulk writes. */
export async function lockEmployeesAccess(
  tx: Prisma.TransactionClient,
  employeeIds: string[]
): Promise<void> {
  for (const employeeId of [...new Set(employeeIds)].sort()) {
    await lockEmployeeAccess(tx, employeeId);
  }
}

/**
 * Return the subset of employee IDs the caller may read attendance for.
 * Requires an AttendanceAccess resolved for the same client.
 */
export async function attendanceReadableEmployeeIds(
  access: AttendanceAccess,
  employeeIds: string[],
  client: PermissionClient = db
): Promise<Set<string>> {
  if (!access.canRead || employeeIds.length === 0) return new Set();
  if (access.companyRead) return new Set(employeeIds);
  const uniqueIds = [...new Set(employeeIds)];
  const rows = await client.employee.findMany({
    where: {
      AND: [{ id: { in: uniqueIds } }, access.employeeReadScope],
    },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

/**
 * Remove attendance-derived fields from a payroll line when the caller may view
 * payroll but may not read the underlying employee's attendance.
 */
export function redactPayrollLineAttendance<T extends Record<string, unknown>>(
  line: T
): T {
  const next = { ...line };
  delete next.attendanceDays;
  delete next.extraDays;
  delete next.extraDaysPayMinor;
  delete next.overtimeHours;
  delete next.overtimePayMinor;
  return next;
}
