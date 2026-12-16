# Project Budget Controls

## Purpose

Approved project budget lines can control the posting of project expenses. Enforcement runs in the same PostgreSQL transaction as expense creation and journal posting.

## Matching rules

A budget line applies only when all of these match:

- Same company and project.
- Expense date falls inclusively between the budget's `period_start` and `period_end`.
- Exact expense account ID.
- Exact nullable cost-center ID. A budget line with `cost_center_id = NULL` matches only an expense with no cost center; it is not a wildcard.\n- Expense currency must match the project's currency whenever an approved budget line controls that expense; mixed-currency comparisons are rejected.
- Existing POSTED expenses that match an approved budget line but carry a different currency are treated as a data-integrity conflict. Posting is blocked and variance reporting returns a conflict until those legacy/imported records are reconciled; they are never silently added to or excluded from the project's currency totals.

Only `APPROVED` budget versions are enforced. If approved periods overlap, each matching approved line is evaluated. A matching STOP line blocks the expense even if another matching line uses WARN or IGNORE.

Actual spend is the sum of `expenses.expense.amount_minor` for matching records whose status is `POSTED`. `DRAFT` and `REVERSED` records do not consume budget. The current policy controls expenses posted through the Rust expense endpoint; it does not claim to control unrelated manual journals or legacy Prisma writes.

## Control actions

| Action | Projected spend above line amount | Result |
|---|---|---|
| `STOP` | Yes | Return a conflict and roll back the request. No expense or journal is committed. |
| `WARN` | Yes | Allow posting and include structured warning details in the expense response. |
| `IGNORE` | Yes | Allow posting without a warning. |

When projected spend is at or below the line amount, all three actions allow posting without a warning.

The warning object contains:

- `budget_id` and `budget_version`
- `currency` (the project's currency)\n- `budget_amount_minor`
- `actual_before_minor`
- `expense_amount_minor`
- `projected_total_minor`
- `over_budget_minor`

Example abbreviated WARN response:

```json
{
  "status": "POSTED",
  "amount_minor": 150,
  "budget_warnings": [
    {
      "budget_version": 1,
      "budget_amount_minor": 100,
      "actual_before_minor": 0,
      "expense_amount_minor": 150,
      "projected_total_minor": 150,
      "over_budget_minor": 50
    }
  ]
}
```

Clients should display `budget_warnings` prominently after a successful expense post. The current Rust-backed Expenses panel does this; an empty warning list is omitted from the serialized response. The panel sends expense posts through the BFF to the Rust API, inherits the selected project's default cost center unless an explicit active leaf is selected, and refreshes budget variance after posting.

## Concurrency and atomicity

Before reading actual spend, the expense transaction first takes a shared lock on the project row, then locks every matching approved budget row in deterministic ID order. The project lock is compatible with other expense posts but blocks concurrent budget creation/approval, using the same project-before-budget lock order as those workflows. Budget-row locks serialize concurrent posts consuming the same budget. The actuals query runs after lock acquisition, so a waiting transaction observes the expense committed by the preceding transaction and cannot miss a newly approved version.

The budget check happens before the expense document and journal are inserted. A STOP decision therefore leaves no partial document, journal, sequence allocation, or ledger effect; the transaction rolls back as a whole.

## Budget variance report

`GET /api/v1/projects/{project_id}/budget-variance`

Returns one row per line for every currently approved budget version on the project, including:

- Budget ID/version and accounting period.
- Account and cost-center dimensions.
- Control action and budget amount.
- Posted actual spend, remaining amount, and variance (actual minus budget).

The report uses the same company/project/date/account/exact-cost-center matching and POSTED-only actual definition as posting enforcement. A negative remaining amount means the line is over budget.

## Current boundaries

- Expenses without a project ID are not evaluated against project budgets.
- Project budget lines are immutable after approval at the PostgreSQL boundary. Revisions are created as new draft versions and approved; approval supersedes the prior approved version for the exact same project and exact same period.
- The Expenses page now includes a separate Rust-backed project-expense panel. It submits through the BFF to the Rust expense endpoint, displays structured WARN details after a successful post, reports STOP/API rejection messages, inherits the selected project's default cost center unless an explicit active leaf is selected, and refreshes the project's budget variance. The legacy Prisma expense form remains unchanged. Rust and frontend CI passed on commit `b7c623c4164ecea770c7ff880ba5cc0826c7483f`, including the reversal regression test, PostgreSQL migrations, full Rust workspace tests, frontend typechecks, full Vitest suite, and PostgreSQL backup/restore drill. Integrated browser/API verification is still pending.
- The database-backed budget-control test now exercises reversing the posted WARN expense through the expense reversal route and asserts that the expense and original journal are marked `REVERSED` and budget actuals return to zero. This assertion passed in the Rust PostgreSQL CI run on commit `b7c623c4164ecea770c7ff880ba5cc0826c7483f`.
- No production migration, import, or cutover is part of this implementation.
