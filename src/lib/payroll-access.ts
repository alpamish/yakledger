import { db } from "@/lib/db";
import { buildAccessScope, withScope } from "@/lib/access-control";
import type { AuthUser } from "@/lib/permissions";

export async function findScopedPayroll(user: AuthUser, payrollId: string) {
  const employeeScope = await buildAccessScope(user, "employee");
  return db.payroll.findFirst({
    where: {
      id: payrollId,
      employee: { is: withScope({}, employeeScope) },
    },
    select: { id: true, employeeId: true, status: true, walletId: true },
  });
}

export async function findScopedPayrollAdjustment(user: AuthUser, adjustmentId: string) {
  const employeeScope = await buildAccessScope(user, "employee");
  return db.payrollAdjustment.findFirst({
    where: {
      id: adjustmentId,
      employee: { is: withScope({}, employeeScope) },
    },
    select: { id: true, employeeId: true, payrollId: true },
  });
}
