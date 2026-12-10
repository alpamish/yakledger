// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectExpensePanel } from "@/components/expense/project-expense-panel";

const mocks = vi.hoisted(() => ({
  listProjects: vi.fn(),
  listAccounts: vi.fn(),
  listCostCenters: vi.fn(),
  budgetVariance: vi.fn(),
  createExpense: vi.fn(),
}));

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    canCreate: () => true,
    hasPermission: () => true,
  }),
}));

vi.mock("@/services/api", () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.name = "ApiError";
      this.status = status;
    }
  },
  projectsApi: { list: mocks.listProjects },
  projectExpensesApi: {
    listAccounts: mocks.listAccounts,
    listCostCenters: mocks.listCostCenters,
    budgetVariance: mocks.budgetVariance,
    create: mocks.createExpense,
  },
}));

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function renderPanel() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(createElement(ProjectExpensePanel));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return host;
}

function control(labelText: string, selector: string): HTMLInputElement | HTMLSelectElement {
  const label = Array.from(host?.querySelectorAll("label") ?? [])
    .find((candidate) => candidate.textContent?.includes(labelText));
  const element = label?.querySelector(selector);
  if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement)) {
    throw new Error(`Could not find ${selector} for ${labelText}`);
  }
  return element;
}

async function changeValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    // React tracks controlled values through its own property descriptor.
    // Use the native setter so the subsequent event is observed as a real change.
    const prototype = Object.getPrototypeOf(element) as object;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (!setter) throw new Error("Native value setter is unavailable");
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function submitForm() {
  const form = host?.querySelector("form");
  if (!form) throw new Error("Project expense form was not rendered");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.listProjects.mockResolvedValue([{
    id: "project-1",
    code: "PRJ-001",
    name: "Road project",
    currency: "AFN",
    default_cost_center_id: "center-default",
  }]);
  mocks.listAccounts.mockResolvedValue([{
    id: "expense-account",
    code: "5100",
    name: "Fuel expense",
    root_type: "EXPENSE",
    is_group: false,
    is_active: true,
  }]);
  mocks.listCostCenters.mockResolvedValue([{
    id: "center-default",
    code: "CC-01",
    name: "Road works",
    is_group: false,
    status: "ACTIVE",
  }]);
  mocks.budgetVariance.mockResolvedValue([{
    budget_id: "budget-1",
    version_no: 1,
    period_start: "2026-01-01",
    period_end: "2026-12-31",
    currency: "AFN",
    account_id: "expense-account",
    cost_center_id: "center-default",
    control_action: "WARN",
    budget_amount_minor: 100000,
    actual_minor: 0,
    remaining_minor: 100000,
    variance_minor: -100000,
  }]);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
  }
  host?.remove();
  root = null;
  host = null;
});

describe("Rust project expense panel acceptance", () => {
  it("posts minor units with the project default cost center, displays WARN, and refreshes variance", async () => {
    mocks.createExpense.mockResolvedValue({
      id: "expense-1",
      expense_no: "EXP-0001",
      expense_date: "2026-12-08",
      expense_account_id: "expense-account",
      amount_minor: 125000,
      currency: "AFN",
      project_id: "project-1",
      cost_center_id: "center-default",
      description: "Fuel for road works",
      status: "POSTED",
      budget_warnings: [{
        budget_id: "budget-1",
        currency: "AFN",
        budget_version: 1,
        budget_amount_minor: 100000,
        actual_before_minor: 0,
        expense_amount_minor: 125000,
        projected_total_minor: 125000,
        over_budget_minor: 25000,
      }],
    });
    mocks.budgetVariance
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        budget_id: "budget-1",
        version_no: 1,
        period_start: "2026-01-01",
        period_end: "2026-12-31",
        currency: "AFN",
        account_id: "expense-account",
        cost_center_id: "center-default",
        control_action: "WARN",
        budget_amount_minor: 100000,
        actual_minor: 125000,
        remaining_minor: -25000,
        variance_minor: 25000,
      }]);

    await renderPanel();
    await changeValue(control("Project", "select"), "project-1");
    await changeValue(control("Expense account", "select"), "expense-account");
    await changeValue(control("Amount", "input"), "1250.00");
    await changeValue(control("Description", "input"), "Fuel for road works");
    await submitForm();

    expect(mocks.createExpense).toHaveBeenCalledWith({
      expense_date: expect.any(String),
      account_id: "expense-account",
      amount_minor: 125000,
      currency: "AFN",
      project_id: "project-1",
      cost_center_id: "center-default",
      description: "Fuel for road works",
    });
    expect(host?.querySelector('[role="status"]')?.textContent).toContain("Budget warning");
    // The UI formats AFN in major units; the API payload above is in minor units.
    expect(host?.textContent).toMatch(/250\.00/);
    expect(mocks.budgetVariance).toHaveBeenCalledTimes(2);
    expect(host?.textContent).toMatch(/1,250\.00/);
  });

  it("shows a STOP rejection and does not display a successful-post warning", async () => {
    mocks.createExpense.mockRejectedValue(new (class extends Error {
      status = 409;
      name = "ApiError";
    })("Budget limit exceeded"));

    await renderPanel();
    await changeValue(control("Project", "select"), "project-1");
    await changeValue(control("Expense account", "select"), "expense-account");
    await changeValue(control("Amount", "input"), "2000");
    await changeValue(control("Description", "input"), "Blocked expense");
    await submitForm();

    expect(host?.querySelector('[role="alert"]')?.textContent).toContain("Budget limit exceeded");
    expect(host?.querySelector('[role="status"]')).toBeNull();
  });
});
