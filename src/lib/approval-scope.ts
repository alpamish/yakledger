import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { buildAccessScope } from "./access-control";
import { lockAttendanceEmployee } from "./attendance-access";
import type { AuthUser } from "./permissions";

type ApprovalScopeActor = { id: string; role: string };
type DbClient = typeof db | Prisma.TransactionClient;

/**
 * Generic approvals for employee-owned records derive visibility and approval
 * authority from the related employee's real access scope (ownership or an
 * explicit employee grant), never from who happened to create the financial
 * row. Administrators keep company-wide visibility through buildAccessScope.
 */
export async function buildCashTransactionApprovalWhere(
  user: ApprovalScopeActor,
  client: DbClient = db
): Promise<Record<string, unknown>> {
  const employeeScope = await buildAccessScope(
    user as AuthUser,
    "employee",
    client
  );
  if (Object.keys(employeeScope).length === 0) return {};
  return { employee: { is: employeeScope } };
}

/**
 * A transfer touches two employees. Both legs must be inside the actor's
 * employee scope, matching the employee-wallet transfer route and balance
 * recomputation.
 */
export async function buildTransferApprovalWhere(
  user: ApprovalScopeActor,
  client: DbClient = db
): Promise<Record<string, unknown>> {
  const employeeScope = await buildAccessScope(
    user as AuthUser,
    "employee",
    client
  );
  if (Object.keys(employeeScope).length === 0) return {};
  return {
    AND: [
      { fromEmployee: { is: employeeScope } },
      { toEmployee: { is: employeeScope } },
    ],
  };
}

/**
 * Serialize an approval mutation with employee-scope grant/revoke changes and
 * with other payroll/wallet mutations for every affected employee. Locks are
 * acquired in sorted order so transfers touching two employees cannot
 * deadlock each other.
 */
export async function lockApprovalEmployees(
  tx: Prisma.TransactionClient,
  employeeIds: string[]
): Promise<void> {
  const ids = [...new Set(employeeIds)].sort();
  for (const employeeId of ids) {
    await lockAttendanceEmployee(tx, employeeId);
  }
  for (const employeeId of ids) {
    const locked = await tx.$executeRaw`
      UPDATE "Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ${employeeId}
    `;
    if (locked !== 1) throw new Error("Record not found");
  }
}
