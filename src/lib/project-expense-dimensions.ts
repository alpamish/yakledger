/**
 * Resolve the cost-center dimension for a project expense.
 * An explicit selection wins; otherwise inherit the project's configured default.
 */
export function resolveProjectExpenseCostCenterId(
  selectedCostCenterId: string,
  projectDefaultCostCenterId: string | null | undefined,
): string | undefined {
  return selectedCostCenterId || projectDefaultCostCenterId || undefined;
}
