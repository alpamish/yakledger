# Phase 2.5 — Project Budget Controls Acceptance Audit

| Field | Value |
|---|---|
| Branch | `phase1c/financial-data-integrity` |
| Scope | Project budgets, versioning, approval, PostgreSQL immutability, expense posting controls, budget variance, reversal behavior, and integrated UI acceptance |
| Status | **Backend and integrated browser acceptance passed; final frontend CI rerun pending** |
| Latest overall CI head | `d73ab3622439bacfbf90b179d933b630f69fc056` |
| Browser acceptance | PR browser workflow `48368078171` passed all 9 Playwright tests, including real WARN/STOP/IGNORE posting, reversal, budget variance, permission denial, and tenant isolation. Rust PR workflow `48368077898` also passed. Frontend tests were rerun after fixing a test-only browser-storage setup failure; that rerun is pending. |
| Related implementation | `docs/implementation/PROJECT_BUDGET_CONTROLS.md` |
| Safety | Isolated PostgreSQL CI only; no production migration, import, or cutover |

## 1. Executive result

The Phase 2.5 budget-control backend is implemented and has database-backed verification for budget versioning, approval serialization, approved-budget immutability, STOP/WARN/IGNORE expense behavior, exact dimension matching, concurrency, variance reporting, and reversal effects.

The project-expense panel is integrated into the Expenses page through the Rust BFF. It displays WARN details after a successful post, reports STOP/API rejections, and refreshes budget variance.

The real-browser workflow now exercises the panel against disposable PostgreSQL. It verifies an in-budget WARN posting, an over-budget WARN posting with the visible structured warning, reversal of both posted expenses and return of actual spend to zero, STOP rejection with no persisted expense, and IGNORE posting without a warning. The same suite verifies real login/reload, project viewer scope, cross-tenant isolation, refresh rotation, logout, permission denial, and cross-tenant budget-query denial.

**Phase 2.5's integrated budget browser acceptance is passed.** Keep the phase open only until the frontend CI rerun after the test-environment fix passes and the final audit is recorded.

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
- Rust validation passed on `d73ab3622439bacfbf90b179d933b630f69fc056` (PR run `48368077898`).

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

Frontend typecheck passed on the integrated UI changes. The 9-scenario Playwright suite now exercises the panel against disposable PostgreSQL; the final frontend Vitest rerun after a test-only browser-storage fix is pending.

## 3. Integrated browser acceptance — passed

On commit `d73ab3622439bacfbf90b179d933b630f69fc056`, the isolated PR browser workflow `48368078171` passed all nine Playwright scenarios:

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

These results validate the authentication and project-scope foundation and the integrated WARN/STOP/IGNORE expense workflow through the UI and Rust BFF. The browser assertions also read persisted expense records and budget variance from the real disposable PostgreSQL-backed API.

## 4. Remaining acceptance work

The integrated browser/API workflow is complete. The remaining Phase 2.5 gate is to obtain a green frontend CI run on the current branch head after correcting the test-only browser-storage setup in `tests/services/legacy-api-auth.test.ts`, then record the final audit result. The browser acceptance itself uses disposable PostgreSQL fixtures and real browser/API requests; it does not mock posting responses.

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
| Real browser authentication/session/project-scope baseline | Passed |
| Integrated browser/API WARN, STOP, IGNORE, reversal and variance acceptance | Passed on `d73ab362` (PR run `48368078171`, 9/9) |
| Permission-denial and cross-tenant budget workflow acceptance | Passed on `d73ab362` |
| Frontend CI rerun after test-only browser-storage fix | **Pending** |
| Production migration/cutover approval | Not part of this checkpoint; separate approval required |

## 6. Next execution order

1. Integrated budget fixtures and nine real browser acceptance scenarios have passed on `d73ab362`.
2. Re-run frontend CI on the current head after the test-only browser-storage fix.
3. Confirm browser, frontend, and Rust checks are green on the same branch head.
4. Record Phase 2.5 as complete; keep production migration/cutover as a separately approved operation.

No production database was modified. Prisma remains operational until Rust parity and the separately approved cutover gates are complete.
