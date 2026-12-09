# Phase 2.5 — Project Budget Controls Acceptance Audit

| Field | Value |
|---|---|
| Branch | `phase1c/financial-data-integrity` |
| Scope | Project budgets, versioning, approval, PostgreSQL immutability, expense posting controls, budget variance, reversal behavior, and integrated UI acceptance |
| Status | **Implemented in backend; integrated budget browser acceptance remains open** |
| Latest overall CI head | `c91f2fd425d7fa9406cb0edb893220ff983080c0` |
| Browser acceptance | Push `48339911667` and PR `48339929448` passed; these five browser tests cover login/session, project scope, tenant isolation, refresh, and logout—not budget posting |
| Related implementation | `docs/implementation/PROJECT_BUDGET_CONTROLS.md` |
| Safety | Isolated PostgreSQL CI only; no production migration, import, or cutover |

## 1. Executive result

The Phase 2.5 budget-control backend is implemented and has database-backed verification for budget versioning, approval serialization, approved-budget immutability, STOP/WARN/IGNORE expense behavior, exact dimension matching, concurrency, variance reporting, and reversal effects.

The project-expense panel is integrated into the Expenses page through the Rust BFF. It displays WARN details after a successful post, reports STOP/API rejections, and refreshes budget variance.

**Phase 2.5 is not closed.** The real-browser acceptance workflow now proves the shared authentication, session, viewer project-scope, and tenant-isolation baseline. It does not yet execute the project-expense panel or verify budget warning/STOP/variance behavior end to end in a browser.

## 2. Implementation and verified behavior

### 2.1 Budget lifecycle and versioning

Implemented:
- Draft budget creation with sequential project-scoped version allocation under a project row lock.
- Approval serialized by the project row lock.
- A newly approved version supersedes the prior approved version for the same project and exact accounting period.
- Superseded versions cannot be re-approved.
- Creation, approval, and superseding are transactionally audited.
- Migration `0035_project_budget_immutability.sql` adds PostgreSQL guards for immutable budget identity/version/period, permitted status transitions, approved metadata, and draft-only budget-line mutation.
- Database tests exercise direct SQL attempts to alter approved budget lines and period dates.
- Concurrent approval coverage verifies two concurrent drafts for the same project/period cannot both remain approved.

Verification:
- The immutable-budget test, concurrent approval test, and related PostgreSQL integration tests passed in the Rust/PostgreSQL workflow on commit `b7c623c4164ecea770c7ff880ba5cc0826c7483f`.
- Rust validation also passed on current head `c91f2fd425d7fa9406cb0edb893220ff983080c0` (PR run `48337419590`).

### 2.2 Expense posting controls

Budget enforcement runs inside the same PostgreSQL transaction as Rust expense creation and journal posting.

A budget line matches only when all dimensions match:
- Same company and project.
- Expense date within the inclusive budget period.
- Exact expense account.
- Exact nullable cost center; NULL is not a wildcard.
- Expense currency consistent with the project currency.

Only approved budget versions are enforced. Only POSTED expenses count as actual spend; DRAFT and REVERSED expenses do not.

| Control | Over-budget behavior | Persistence result |
|---|---|---|
| `STOP` | Reject with conflict | No expense or journal is committed |
| `WARN` | Allow and return structured warning details | Expense and journal are posted |
| `IGNORE` | Allow without warning | Expense and journal are posted |

Concurrency/atomicity protections:
- Expense posting takes a shared project-row lock before matching budget-row locks.
- Matching budget rows are locked in deterministic order.
- Actual spend is read after lock acquisition.
- The lock order is compatible with budget creation/approval and prevents concurrent posts from consuming the same remaining STOP-controlled balance.
- A STOP decision occurs before document/journal insertion and the transaction rolls back as a whole.

Verification:
- Database-backed tests cover STOP/WARN/IGNORE, exact period/account/cost-center matching, currency consistency, concurrent STOP posting, and budget variance.
- The reversal regression posts a WARN expense, reverses it through the expense reversal route, verifies the expense and original journal are REVERSED, and verifies budget actuals return to zero.
- These budget-specific tests passed in Rust/PostgreSQL CI on commit `b7c623c4164ecea770c7ff880ba5cc0826c7483f`.

### 2.3 Budget variance reporting

Implemented endpoint:

`GET /api/v1/projects/{project_id}/budget-variance`

The report returns approved budget-line dimensions and period, control action, budget amount, POSTED actual spend, remaining amount, and variance. It uses the same exact matching definition as posting enforcement.

### 2.4 Frontend integration

Implemented:
- A separate Rust-backed project-expense panel on the Expenses page.
- Rust-backed project and account selection.
- Integer minor-unit expense amounts.
- Project default cost-center inheritance, with explicit active-leaf selection where permitted.
- Structured WARN display after successful posting.
- STOP/API rejection feedback.
- Budget variance refresh after posting.
- The legacy Prisma expense form remains operational and unchanged.

Frontend typecheck and Vitest coverage passed. The current Playwright suite does not yet exercise this panel.

## 3. Browser acceptance baseline — passed, budget workflow excluded

On commit `c91f2fd425d7fa9406cb0edb893220ff983080c0`, the isolated browser workflow passed all five scenarios on both push and pull-request events:

| Scenario | Result |
|---|---|
| Real login, HttpOnly cookies, full-page reload persistence | Passed |
| Viewer can access only the explicitly assigned project | Passed |
| Second tenant cannot access the first tenant's projects | Passed |
| Refresh-cookie rotation restores the session | Passed |
| Logout revokes the session and returns to sign-in | Passed |

The workflow also verified:
- Native disposable PostgreSQL provisioning.
- All backend SQLx migrations applied.
- Three users across two companies and three projects seeded using production Argon2 password hashing.
- Rust API readiness and Next.js startup.
- PostgreSQL Prisma client generation for the PostgreSQL runtime.
- Playwright TypeScript compilation and Chromium installation.

These results validate the browser authentication and project-scope foundation required by Phase 2.5. They are **not** evidence that WARN, STOP, or budget variance works through the UI.

## 4. Remaining acceptance work

Phase 2.5 remains open until a dedicated isolated browser/API test exercises the actual project-expense workflow:

1. Sign in as a user with the required project and expense permissions.
2. Open the Expenses page and select a seeded project/account/budget dimension.
3. Submit an expense that stays within budget and verify successful posting and refreshed variance.
4. Submit an over-budget WARN expense and verify the persisted expense plus structured warning are shown.
5. Submit an over-budget STOP expense and verify a clear rejection and no expense/journal persistence.
6. Verify IGNORE allows posting without a warning.
7. Reverse a posted expense and verify actual spend/variance returns to the expected value.
8. Verify a user without the necessary permission cannot use the panel or bypass the Rust API authorization.
9. Verify project and company boundaries remain enforced for budget and expense queries.

The test must use disposable PostgreSQL fixtures and real browser/API requests. It must not use mocked posting responses as a substitute for backend persistence assertions.

## 5. Exit gates

| Gate | Status |
|---|---|
| Budget lifecycle, version allocation, approval and superseding | Implemented; DB-tested |
| PostgreSQL approved-budget immutability | Implemented; DB-tested |
| STOP/WARN/IGNORE posting behavior | Implemented; DB-tested |
| Exact dimension and currency matching | Implemented; DB-tested |
| Concurrent posting and approval safety | Implemented; DB-tested |
| Budget variance report | Implemented; DB-tested |
| Reversal removes actual spend from budget calculations | Implemented; DB-tested |
| Expenses-page project-budget panel | Implemented; frontend CI-tested |
| Real browser authentication/session/project-scope baseline | Passed on `c91f2fd` |
| Integrated browser/API WARN, STOP, IGNORE and variance acceptance | **Pending** |
| Permission-denial and cross-tenant budget workflow acceptance | **Pending** |
| Production migration/cutover approval | Not part of this checkpoint; separate approval required |

## 6. Next execution order

1. Add seeded budget fixtures to the existing isolated browser acceptance environment.
2. Extend Playwright to exercise the Rust-backed project-expense panel with real POST requests and database assertions.
3. Cover WARN, STOP, IGNORE, variance refresh, reversal, permission denial, and tenant isolation.
4. Run push and PR browser workflows plus frontend and Rust validation on the same commit.
5. Update this audit only after the integrated tests pass. Keep Phase 2.5 open until then.

No production database was modified. Prisma remains operational until Rust parity and the separately approved cutover gates are complete.
