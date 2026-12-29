import type { AuthUser } from "@/lib/permissions";
import { buildAccessScope, buildListScope, withScope } from "@/lib/access-control";

/**
 * Scope fuel usage by both the usage record and every referenced resource.
 * A record grant must not expose a foreign contractor, machine, expense, or
 * fuel transaction through its included relations.
 */
export async function fuelUsageAccessWhere<T extends Record<string, unknown>>(
  user: AuthUser,
  base: T,
  opts: { list?: boolean } = {}
): Promise<T> {
  const [usageScope, contractorScope, machineryScope, expenseScope, fuelTransactionScope] =
    await Promise.all([
      opts.list ? buildListScope(user, "fuelUsage") : buildAccessScope(user, "fuelUsage"),
      buildAccessScope(user, "contractor"),
      buildAccessScope(user, "machinery"),
      buildAccessScope(user, "expense"),
      buildAccessScope(user, "fuelTransaction"),
    ]);

  return withScope(
    withScope(base, usageScope),
    {
      AND: [
        { contractor: { is: withScope({}, contractorScope) } },
        { OR: [{ machineryId: null }, { machinery: { is: withScope({}, machineryScope) } }] },
        { OR: [{ linkedExpenseId: null }, { linkedExpense: { is: withScope({}, expenseScope) } }] },
        {
          OR: [
            { fuelTransactionId: null },
            { fuelTransaction: { is: withScope({}, fuelTransactionScope) } },
          ],
        },
      ],
    }
  );
}

/**
 * Scope fuel transactions by the transaction itself and every referenced
 * contractor, machine, container/asset, and linked expense.
 */
export async function fuelTransactionAccessWhere<T extends Record<string, unknown>>(
  user: AuthUser,
  base: T
): Promise<T> {
  const [transactionScope, contractorScope, machineryScope, assetScope, expenseScope] =
    await Promise.all([
      buildAccessScope(user, "fuelTransaction"),
      buildAccessScope(user, "contractor"),
      buildAccessScope(user, "machinery"),
      buildAccessScope(user, "asset"),
      buildAccessScope(user, "expense"),
    ]);

  return withScope(
    withScope(base, transactionScope),
    {
      AND: [
        {
          OR: [
            { contractorId: null },
            { contractor: { is: withScope({}, contractorScope) } },
          ],
        },
        {
          OR: [
            { machineryId: null },
            { machinery: { is: withScope({}, machineryScope) } },
          ],
        },
        { OR: [{ assetId: null }, { asset: { is: withScope({}, assetScope) } }] },
        {
          OR: [
            { containerId: null },
            { container: { is: withScope({}, assetScope) } },
          ],
        },
        {
          OR: [
            { destinationContainerId: null },
            { destinationContainer: { is: withScope({}, assetScope) } },
          ],
        },
        { expenses: { every: withScope({}, expenseScope) } },
      ],
    }
  );
}
