import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

export type ProtectedExpenseLink =
  | "PAYROLL"
  | "CONTRACTOR_PAYMENT"
  | "CONTRACTOR_ADVANCE"
  | "FUEL";

type DbClient = Prisma.TransactionClient | typeof db;

/**
 * Classify expenses whose lifecycle is owned by another record. Such expenses
 * must be corrected through that source record instead of edited or deleted
 * directly, otherwise the source rows and the cash/wallet ledger drift apart.
 */
export async function classifyProtectedExpenses(
  expenses: Array<{ id: string; payrollId?: string | null; fuelTransactionId?: string | null }>,
  client: DbClient = db
): Promise<Map<string, ProtectedExpenseLink>> {
  const result = new Map<string, ProtectedExpenseLink>();
  const unresolved: string[] = [];

  for (const expense of expenses) {
    if (expense.payrollId) {
      result.set(expense.id, "PAYROLL");
    } else if (expense.fuelTransactionId) {
      result.set(expense.id, "FUEL");
    } else {
      unresolved.push(expense.id);
    }
  }

  if (unresolved.length > 0) {
    const [payments, advances] = await Promise.all([
      client.contractorPayment.findMany({
        where: { expenseId: { in: unresolved } },
        select: { expenseId: true },
      }),
      client.contractorAdvance.findMany({
        where: { expenseId: { in: unresolved } },
        select: { expenseId: true },
      }),
    ]);
    const paymentIds = new Set(payments.map((p) => p.expenseId).filter((id): id is string => Boolean(id)));
    const advanceIds = new Set(advances.map((a) => a.expenseId).filter((id): id is string => Boolean(id)));
    for (const id of unresolved) {
      if (paymentIds.has(id)) result.set(id, "CONTRACTOR_PAYMENT");
      else if (advanceIds.has(id)) result.set(id, "CONTRACTOR_ADVANCE");
    }
  }

  return result;
}

export async function classifyProtectedExpense(
  expense: { id: string; payrollId?: string | null; fuelTransactionId?: string | null },
  client: DbClient = db
): Promise<ProtectedExpenseLink | null> {
  return (await classifyProtectedExpenses([expense], client)).get(expense.id) ?? null;
}

export function protectedExpenseEditMessage(kind: ProtectedExpenseLink): string {
  switch (kind) {
    case "PAYROLL":
      return "Payroll-generated salary expenses cannot be edited. Revert the payroll instead.";
    case "CONTRACTOR_PAYMENT":
      return "Contractor payment expenses cannot be edited. Reverse the payment instead.";
    case "CONTRACTOR_ADVANCE":
      return "Contractor advance expenses cannot be edited. Correct the advance instead.";
    case "FUEL":
      return "Fuel purchase expenses are managed by the fuel transaction. Edit the fuel transaction instead.";
  }
}

export function protectedExpenseDeleteMessage(kind: ProtectedExpenseLink): string {
  switch (kind) {
    case "PAYROLL":
      return "Payroll-generated salary expenses cannot be deleted. Revert the payroll instead.";
    case "CONTRACTOR_PAYMENT":
      return "Contractor payment expenses cannot be deleted. Reverse the payment instead.";
    case "CONTRACTOR_ADVANCE":
      return "Contractor advance expenses cannot be deleted. Correct the advance instead.";
    case "FUEL":
      return "Fuel purchase expenses are managed by the fuel transaction. Delete the fuel transaction instead.";
  }
}
