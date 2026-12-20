import type { AuthUser } from "@/lib/permissions";
import { buildAccessScope, buildListScope, withScope } from "@/lib/access-control";

/**
 * Single-record/list access filter for fuel usage. The record itself must be
 * visible/owned by the caller AND every referenced parent resource must be in
 * the caller's resource scope (same boundary as GET /api/fuel-usage).
 */
export async function fuelUsageAccessWhere<T extends Record<string, unknown>>(
  user: AuthUser,
  base: T,
  opts: { list?: boolean } = {}
): Promise<T> {
  const [usageScope, contractorScope, machineryScope, expenseScope, fuelTransactionScope] =
    await Promise.all([
      opts.list
        ? buildListScope(user, "fuelUsage")
        : buildAccessScope(user, "fuelUsage"),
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
 * Single-record/list access filter for fuel transactions. Enforces the
 * record's own scope plus the scopes of every referenced parent resource
 * (contractor, machinery, containers/assets, linked expenses).
 */
export async function fuelTransactionAccessWhere<T extends Record<string, unknown>>(
  user: AuthUser,
  base: T
): Promise<T> {
  const [txScope, contractorScope, machineryScope, assetScope, expenseScope] =
    await Promise.all([
      buildAccessScope(user, "fuelTransaction"),
      buildAccessScope(user, "contractor"),
      buildAccessScope(user, "machinery"),
      buildAccessScope(user, "asset"),
      buildAccessScope(user, "expense"),
    ]);

  return withScope(
    withScope(base, txScope),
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
