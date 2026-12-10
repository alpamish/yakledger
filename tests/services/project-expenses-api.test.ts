import { afterEach, describe, expect, it, vi } from "vitest";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Rust project expense API client", () => {
  it("posts the exact integer-minor-unit contract through the BFF", async () => {
    const expense = {
      id: "expense-1",
      expense_no: "EXP-0001",
      expense_date: "2026-01-15",
      expense_account_id: "account-1",
      amount_minor: 125050,
      currency: "AFN",
      project_id: "project-1",
      cost_center_id: "center-1",
      description: "Project fuel",
      status: "POSTED",
      budget_warnings: [{
        budget_id: "budget-1",
        currency: "AFN",
        budget_version: 2,
        budget_amount_minor: 100000,
        actual_before_minor: 90000,
        expense_amount_minor: 125050,
        projected_total_minor: 215050,
        over_budget_minor: 115050,
      }],
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(expense, 201));
    vi.stubGlobal("fetch", fetchMock);

    const { projectExpensesApi } = await import("@/services/api");
    const result = await projectExpensesApi.create({
      expense_date: "2026-01-15",
      account_id: "account-1",
      amount_minor: 125050,
      currency: "AFN",
      project_id: "project-1",
      cost_center_id: "center-1",
      description: "Project fuel",
    });

    expect(result).toEqual(expense);
    expect(result.budget_warnings?.[0]?.over_budget_minor).toBe(115050);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/bff/expenses");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      expense_date: "2026-01-15",
      account_id: "account-1",
      amount_minor: 125050,
      currency: "AFN",
      project_id: "project-1",
      cost_center_id: "center-1",
      description: "Project fuel",
    });
  });

  it("preserves STOP rejection status and server message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ error: "Budget limit exceeded" }, 409)),
    );

    const { ApiError, projectExpensesApi } = await import("@/services/api");
    await expect(projectExpensesApi.create({
      expense_date: "2026-01-15",
      account_id: "account-1",
      amount_minor: 100000,
      currency: "AFN",
      project_id: "project-1",
      description: "Blocked expense",
    })).rejects.toMatchObject({
      name: "ApiError",
      message: "Budget limit exceeded",
      status: 409,
    });
    expect(ApiError).toBeDefined();
  });

  it("encodes the project identifier in the variance endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    const { projectExpensesApi } = await import("@/services/api");
    await projectExpensesApi.budgetVariance("project/id with spaces");

    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "/api/bff/projects/project%2Fid%20with%20spaces/budget-variance",
    );
  });
});
