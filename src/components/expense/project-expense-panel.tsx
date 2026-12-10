'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ApiError,
  projectExpensesApi,
  projectsApi,
  type RustAccountOption,
  type RustBudgetVarianceLine,
  type RustBudgetWarning,
  type RustCostCenterOption,
  type RustProjectOption,
} from "@/services/api";
import { usePermissions } from "@/hooks/use-permissions";
import { formatProjectExpenseMinor, parseProjectExpenseAmountMinor } from "@/lib/project-expense-money";
import { resolveProjectExpenseCostCenterId } from "@/lib/project-expense-dimensions";

export function ProjectExpensePanel() {
  const { canCreate, hasPermission } = usePermissions();
  const canCreateExpense = canCreate("expenses");
  const canViewAccounts = hasPermission("accounting:view");
  const [projects, setProjects] = useState<RustProjectOption[]>([]);
  const [accounts, setAccounts] = useState<RustAccountOption[]>([]);
  const [costCenters, setCostCenters] = useState<RustCostCenterOption[]>([]);
  const [variance, setVariance] = useState<RustBudgetVarianceLine[]>([]);
  const [projectId, setProjectId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [costCenterId, setCostCenterId] = useState("");
  const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [warnings, setWarnings] = useState<RustBudgetWarning[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [costCenterUnavailable, setCostCenterUnavailable] = useState(false);

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === projectId),
    [projects, projectId],
  );
  // Keep expenses on the project's default cost-center dimension unless the
  // user explicitly selects another active leaf cost center.
  const effectiveCostCenterId = resolveProjectExpenseCostCenterId(costCenterId, selectedProject?.default_cost_center_id);

  useEffect(() => {
    let active = true;
    async function loadOptions() {
      setLoadingOptions(true);
      setError("");
      try {
        const [projectRows, accountRows] = await Promise.all([
          projectsApi.list(),
          canViewAccounts ? projectExpensesApi.listAccounts() : Promise.resolve([]),
        ]);
        if (!active) return;
        setProjects(projectRows.filter((project) => project.currency));
        setAccounts(accountRows.filter((account) => account.is_active && !account.is_group && account.root_type === "EXPENSE"));
        try {
          const centers = await projectExpensesApi.listCostCenters();
          if (active) setCostCenters(centers.filter((center) => !center.is_group && center.status === "ACTIVE"));
        } catch {
          // The Rust API intentionally hides the company-wide cost-center list from project-scoped users.
          if (active) setCostCenterUnavailable(true);
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Could not load project expense options.");
      } finally {
        if (active) setLoadingOptions(false);
      }
    }
    void loadOptions();
    return () => { active = false; };
  }, [canViewAccounts]);

  useEffect(() => {
    let active = true;
    setVariance([]);
    if (!projectId) return;
    projectExpensesApi.budgetVariance(projectId)
      .then((rows) => { if (active) setVariance(rows); })
      .catch(() => { if (active) setVariance([]); });
    return () => { active = false; };
  }, [projectId]);

  const submit = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setWarnings([]);
    if (!selectedProject) {
      setError("Select a project.");
      return;
    }
    const amountMinor = parseProjectExpenseAmountMinor(amount);
    if (amountMinor === null) {
      setError("Enter a positive amount with no more than two decimal places.");
      return;
    }
    if (!accountId || !expenseDate || !description.trim()) {
      setError("Complete the account, date, and description fields.");
      return;
    }
    setLoading(true);
    try {
      const created = await projectExpensesApi.create({
        expense_date: expenseDate,
        account_id: accountId,
        amount_minor: amountMinor,
        currency: selectedProject.currency,
        project_id: selectedProject.id,
        ...(effectiveCostCenterId ? { cost_center_id: effectiveCostCenterId } : {}),
        description: description.trim(),
      });
      setWarnings(created.budget_warnings ?? []);
      setAmount("");
      setDescription("");
      const updatedVariance = await projectExpensesApi.budgetVariance(selectedProject.id).catch(() => null);
      if (updatedVariance) setVariance(updatedVariance);
    } catch (cause) {
      if (cause instanceof ApiError) {
        setError(cause.message);
      } else {
        setError(cause instanceof Error ? cause.message : "Expense could not be posted.");
      }
    } finally {
      setLoading(false);
    }
  }, [accountId, amount, description, effectiveCostCenterId, expenseDate, selectedProject]);

  if (!canCreateExpense) return null;
  if (!canViewAccounts) {
    return (
      <section className="rounded-lg border p-4">
        <h2 className="font-semibold">Project expense (Rust)</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          This posting flow requires the accounting:view permission to select an expense account.
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-4 rounded-lg border p-4 sm:p-5">
      <div>
        <h2 className="text-lg font-semibold">Project expense (Rust budget-controlled)</h2>
        <p className="text-sm text-muted-foreground">
          Posts directly through the Rust accounting API. Existing legacy expense entry remains unchanged.
        </p>
      </div>

      {loadingOptions ? (
        <p className="text-sm text-muted-foreground">Loading projects and accounts…</p>
      ) : (
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">
            Project
            <select required value={projectId} onChange={(event) => { setProjectId(event.target.value); setCostCenterId(""); }} className="h-10 rounded-md border bg-background px-3">
              <option value="">Select project</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>{project.code} — {project.name} ({project.currency})</option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Expense account
            <select required value={accountId} onChange={(event) => setAccountId(event.target.value)} className="h-10 rounded-md border bg-background px-3">
              <option value="">Select account</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>{account.code} — {account.name}</option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Expense date
            <input required type="date" value={expenseDate} onChange={(event) => setExpenseDate(event.target.value)} className="h-10 rounded-md border bg-background px-3" />
          </label>
          <label className="grid gap-1 text-sm">
            Amount ({selectedProject?.currency ?? "project currency"})
            <input required inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="e.g. 1250.00" className="h-10 rounded-md border bg-background px-3" />
          </label>
          <label className="grid gap-1 text-sm sm:col-span-2">
            Cost center
            <select value={costCenterId} onChange={(event) => setCostCenterId(event.target.value)} disabled={costCenterUnavailable} className="h-10 rounded-md border bg-background px-3">
              <option value="">{selectedProject?.default_cost_center_id ? "Use project default cost center" : "No cost center configured"}</option>
              {costCenters.map((center) => (
                <option key={center.id} value={center.id}>{center.code} — {center.name}</option>
              ))}
            </select>
            {costCenterUnavailable && <span className="text-xs text-muted-foreground">Cost-center selection is unavailable for this project-scoped account; the project's default cost center will be applied automatically when configured.</span>}
          </label>
          <label className="grid gap-1 text-sm sm:col-span-2">
            Description
            <input required maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Describe the project expense" className="h-10 rounded-md border bg-background px-3" />
          </label>
          {error && <p role="alert" className="text-sm text-destructive sm:col-span-2">{error}</p>}
          <div className="sm:col-span-2">
            <button type="submit" disabled={loading || projects.length === 0 || accounts.length === 0} className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {loading ? "Posting…" : "Post project expense"}
            </button>
          </div>
        </form>
      )}

      {warnings.length > 0 && (
        <div role="status" className="rounded-md border border-amber-500/50 bg-amber-500/5 p-3">
          <h3 className="font-medium text-amber-700 dark:text-amber-300">Budget warning — expense posted</h3>
          {warnings.map((warning) => (
            <p key={warning.budget_id} className="mt-1 text-sm">
              Budget v{warning.budget_version}: projected {formatProjectExpenseMinor(warning.projected_total_minor, warning.currency)};
              exceeds the {formatProjectExpenseMinor(warning.budget_amount_minor, warning.currency)} limit by {formatProjectExpenseMinor(warning.over_budget_minor, warning.currency)}.
            </p>
          ))}
        </div>
      )}

      {projectId && variance.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-medium">Approved budget variance</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left"><th className="p-2">Period</th><th className="p-2">Control</th><th className="p-2 text-right">Budget</th><th className="p-2 text-right">Actual</th><th className="p-2 text-right">Remaining</th></tr></thead>
              <tbody>
                {variance.map((line) => (
                  <tr key={`${line.budget_id}:${line.account_id}:${line.cost_center_id ?? "none"}`} className="border-b last:border-0">
                    <td className="p-2">{line.period_start} – {line.period_end}</td>
                    <td className="p-2">{line.control_action}</td>
                    <td className="p-2 text-right tabular-nums">{formatProjectExpenseMinor(line.budget_amount_minor, line.currency)}</td>
                    <td className="p-2 text-right tabular-nums">{formatProjectExpenseMinor(line.actual_minor, line.currency)}</td>
                    <td className="p-2 text-right tabular-nums">{formatProjectExpenseMinor(line.remaining_minor, line.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
