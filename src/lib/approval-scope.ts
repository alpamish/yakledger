import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { buildAccessScope } from "@/lib/access-control";
import { lockAttendanceEmployee } from "@/lib/attendance-access";
import type { AuthUser } from "@/lib/permissions";

type ApprovalScopeActor = Pick<AuthUser, "id" | "role">;
type DbClient = typeof db | Prisma.TransactionClient;

/**
 * Cash transactions inherit visibility from the employee whose balance they
 * affect. Creator ownership of the cash row is not sufficient.
 */
export async function buildCashTransactionApprovalWhere(
  user: ApprovalScopeActor,
  client: DbClient = db
): Promise<Record<string, unknown>> {
  const employeeScope = await buildAccessScope(user as AuthUser, "employee", client);
  if (Object.keys(employeeScope).length === 0) return {};
  return { employee: { is: employeeScope } };
}

/**
 * Transfers affect both employees. Require access to both ends of the transfer.
 */
export async function buildTransferApprovalWhere(
  user: ApprovalScopeActor,
  client: DbClient = db
): Promise<Record<string, unknown>> {
  const employeeScope = await buildAccessScope(user as AuthUser, "employee", client);
  if (Object.keys(employeeScope).length === 0) return {};
  return {
    AND: [
      { fromEmployee: { is: employeeScope } },
      { toEmployee: { is: employeeScope } },
    ],
  };
}

/**
 * Serialize approval mutations with payroll, loan, repayment and other wallet
 * mutations. Acquire employee row locks in deterministic order to avoid
 * deadlocks when a transfer touches two employees.
 *
 * This uses the target branch's existing employee advisory-lock convention
 * (also used by employee access grant/revoke), followed by the Employee row
 * lock shared with payroll, loan and wallet mutations.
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
