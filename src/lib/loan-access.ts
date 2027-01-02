import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { buildAccessScope, withScope } from "@/lib/access-control";
import type { AuthUser } from "@/lib/permissions";

type LoanScopeActor = { id: string; role: string };
type DbClient = typeof db | Prisma.TransactionClient;

export class LoanAccessError extends Error {
  constructor(message = "Loan not found or not accessible") {
    super(message);
    this.name = "LoanAccessError";
  }
}

export class LoanPermissionError extends Error {
  constructor() {
    super("Forbidden: loan permission is no longer active");
    this.name = "LoanPermissionError";
  }
}

/** Employee-scope predicate for a loan (loans inherit employee visibility). */
export async function buildLoanScopeWhere(
  user: LoanScopeActor,
  client: DbClient = db
): Promise<Record<string, unknown>> {
  const employeeScope = await buildAccessScope(user as AuthUser, "employee", client);
  return { employee: { is: withScope({}, employeeScope) } };
}

/** Find a loan only when its employee is inside the actor's employee scope. */
export async function findScopedLoan(
  user: LoanScopeActor,
  loanId: string,
  client: DbClient = db
) {
  return client.loan.findFirst({
    where: withScope({ id: loanId }, await buildLoanScopeWhere(user, client)),
    select: {
      id: true,
      employeeId: true,
      status: true,
      approvalStatus: true,
      balanceMinor: true,
    },
  });
}

/** Find an employee only when it is inside the actor's employee scope. */
export async function findScopedLoanEmployee(
  user: LoanScopeActor,
  employeeId: string,
  client: DbClient = db
) {
  const employeeScope = await buildAccessScope(user as AuthUser, "employee", client);
  return client.employee.findFirst({
    where: withScope({ id: employeeId }, employeeScope),
    select: { id: true },
  });
}
