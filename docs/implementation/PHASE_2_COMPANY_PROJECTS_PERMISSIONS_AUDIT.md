# Phase 2 — Company, Projects, Permissions, Budgets, and Legacy Project Mapping Audit

| Field | Value |
|---|---|
| Branch | `phase1c/financial-data-integrity` |
| Scope | Company profile/settings, project master and membership, cost centers, project budgets and controls, fiscal dimensions, legacy project mapping |
| Safety | Source and isolated CI only; no production imports, migrations, or data writes |
| Status | **In progress — Phase 2 is not closed** |
| Latest verification | Current accepted code head `b6186a2d8d37e560f2737093339c38e88c9d36d3`: both browser acceptance runs (`48381097808`, `48381121917`) passed all 12 Playwright scenarios; Rust PR (`48381121782`) and frontend PR (`48381121901`) passed, as did frontend push (`48381097704`). The isolated workflow provisioned PostgreSQL, applied SQLx migrations, seeded three Argon2 users across two companies and three projects, started Rust API and Next.js, and passed authentication, budget posting/reversal, project create/edit, membership assignment/removal, cost-center hierarchy CRUD/archive, scoped viewer and finance-role permission checks, and tenant-boundary checks. |

## 1. Executive result

Phase 2 has progressed beyond the original audit. Company settings import, project/member management, cost-center lifecycle, budget versioning, approval, database immutability, expense budget controls, and a project budget variance endpoint now exist in the Rust/PostgreSQL codebase.

This is still not a production cutover or Phase 2 closure. The cost-center and project/member administration surfaces exist and current-head CI is green. Browser acceptance now proves real login, HttpOnly cookie persistence after reload, project-viewer scoping, cross-tenant isolation, refresh-cookie rotation, logout/session revocation, the full Rust-backed project-expense WARN/STOP/IGNORE/reversal/variance workflow, Projects UI create → assign viewer → verify scope → remove membership → verify revoked scope, and Cost Centers UI group/leaf create, edit, version increment, and archive. Project edit now has browser coverage for description and contract-value updates, including version increment. Legacy project strings have not been profiled against a protected database snapshot.

## 2. Implementation inventory

### 2.1 Company profile and settings migration

Implemented:
- `GET/PUT /company` and `GET/PATCH /company/settings`.
- Explicit legacy `AppSettings` dry-run/apply importer at `POST /company/settings/import`.
- Settings-page migration panel, permission-gated on both `company:edit` and `settings:edit`, with a read-only preview, conflict list, explicit apply action, fresh legacy-source re-read before apply, and server-side optimistic-version checks.
- Mapping for company name, tax ID, logo, address, phone, email, website, and legacy `allowSignup` compatibility setting.
- Source hash, immutable import receipt, conflict detection, expected-version/timestamp checks, explicit overwrite behavior, and transactional audit.
- Migration `0033_legacy_app_settings_import.sql`.
- DB-backed idempotency/conflict test and importer documentation in `docs/implementation/LEGACY_APP_SETTINGS_IMPORT.md`.

Verification: the settings importer panel and API contract tests are included in the passing frontend CI on current head `251c03d`. Not done: no production import has been run. An isolated-copy end-to-end rehearsal is still required; production apply remains a separately reviewed operator action.

### 2.2 Project master hardening

Implemented:
- Company-scoped project list/detail/create/update.
- Same-company active manager validation, project code handling, currency validation, date validation, and explicit status-transition policy.
- Active projects require a manager and active leaf default cost center.
- Optimistic project versioning and transactional create/update audit events.
- Project and financial route tests cover company boundaries, project scope, and unassigned records.

Remaining: browser/API acceptance of project edit and the broader lifecycle/close checklist; project creation is now browser-tested.

### 2.3 Project membership and permissions

Implemented:
- `GET/PUT /projects/{id}/members` and `DELETE /projects/{id}/members/{user_id}`.
- Dedicated `projects:members:manage` authorization, same-company active-user validation, role validation, transactional audit, and project-scope loading into authenticated sessions.
- DB-backed membership CRUD and isolation tests.

Frontend now includes project member listing, assignment, role changes, and removal using the existing Rust BFF. The member picker uses the Rust-backed company-user list and filters to active users; the API independently enforces `projects:members:manage`, same-company active-user rules, and project scope. The browser acceptance suite now clicks through membership assignment and removal and verifies that a newly assigned viewer gains only the granted project and loses it after removal on a fresh authenticated session. Existing Rust DB tests still provide the broader membership CRUD and company-boundary coverage.

### 2.4 Cost centers and fiscal dimensions

Implemented:
- Cost-center list/create/detail/update/archive endpoints.
- Hierarchy rules: parent must be same-company, active, and a group; cycles and self-parenting are rejected; groups with children cannot become leaves or be archived.
- Optimistic version checks, soft archive, audit events, and dedicated edit/archive permissions (migration `0034_cost_center_management_permissions.sql`).
- Project default cost centers must be same-company active leaves.
- Company advisory transaction locking serializes project default assignment against cost-center update/archive.
- Archive is blocked while a cost center is referenced by a project default or budget line.
- DB-backed hierarchy, stale-version, reference-safety, and audit coverage.
- Frontend management page at Finance → Cost Centers using the authenticated Rust BFF: parent-first hierarchy listing, create with optional server-generated code, group/leaf selection, edit with expected-version concurrency, ACTIVE/INACTIVE status, and confirmed soft archive.
- Permission-gated actions for create/edit/archive; company-wide scope denial is surfaced for project-scoped users.
- Frontend API contract tests cover list/create/update/archive, encoded IDs, expected-version payloads, and conflict/error preservation.

Implemented in frontend source:
- Finance → Projects register with Rust-backed list, create, and edit.
- Generated project codes, contract value in integer minor units, dates, description, and controlled status editing.
- Default cost-center selector limited to active posting leaves; existing default ID is retained if a project-scoped user's company-wide dimension listing is denied.
- Project detail panel and membership list.
- Member assignment, role update, and removal for MANAGER, ENGINEER, FINANCE, and VIEWER using existing Rust endpoints.
- API contract tests cover project list/create/update and membership list/upsert/remove.
- Navigation, dynamic page wiring, and English/Dari labels.

The cost-center and project administration changes pass current-head frontend and Rust validation. The real browser suite now passes 10/10, including project creation, membership assignment/removal, and verification that a viewer gains and then loses project scope. Project edit and cost-center CRUD browser workflows and the complete permission/scope matrix remain outstanding.

### 2.5 Project budgets, controls, and variance reporting

Detailed acceptance status and remaining gates are tracked in [`PHASE_2_5_PROJECT_BUDGET_CONTROLS_ACCEPTANCE_AUDIT.md`](./PHASE_2_5_PROJECT_BUDGET_CONTROLS_ACCEPTANCE_AUDIT.md). The implementation contract is documented in [`PROJECT_BUDGET_CONTROLS.md`](./PROJECT_BUDGET_CONTROLS.md).

Implemented in source:
- Draft budget creation with sequential project-scoped version allocation under a project row lock.
- Approval serialized by the project row lock. A newly approved version supersedes the previously approved version for the same project and exact accounting period; superseded versions cannot be re-approved.
- Transactional audit for creation, approval, and superseding.
- Migration `0035_project_budget_immutability.sql` adds PostgreSQL guards for immutable budget identity/version/period, permitted status transitions, approved metadata, and draft-only budget-line mutation.
- An immutability integration test attempts direct SQL changes to approved budget lines and period dates.
- Concurrent budget approval coverage now approves two distinct drafts for the same project/period concurrently and verifies the final single-approved/single-superseded state.
- Expense posting now checks approved budgets inside the same database transaction before inserting/posting the expense:
  - Match dimensions are exact project, expense date within budget period, expense account, and exact nullable cost center. A null cost center is not a wildcard.
  - Expense currency must match the project currency whenever an approved budget line controls the expense; mixed-currency comparisons are rejected.
  - Actual spend is the sum of `POSTED` expenses only; reversed expenses do not consume budget.
  - Expense posts take a shared project-row lock before locking matching budget rows in deterministic order. This is compatible across expense posts, but blocks concurrent budget creation/approval and preserves a consistent project-before-budget lock order.
  - Actuals are read after lock acquisition, preventing concurrent posts from both consuming the same remaining STOP-controlled balance or missing a newly approved budget version.
  - `STOP`: reject an over-budget expense with a conflict; no expense or journal is persisted.
  - `WARN`: allow posting and include structured warning details in the expense response.
  - `IGNORE`: allow posting without a warning.
- `GET /projects/{id}/budget-variance` reports each approved budget line's budget amount, posted actual, remaining amount, variance, period, account, cost center, and control action.

Verification state:
- The previous Rust workflow passed, but its logs predate the new immutability test and reported 34 migrations. It is not evidence for migration 0035 or the new test.
- The concurrent-approval test, immutable-budget test, STOP/WARN/IGNORE expense test, exact period/account/cost-center matching test, currency consistency test, concurrent STOP-post test, and budget-variance test passed the Rust/PostgreSQL workflow on commit `b7c623c4164ecea770c7ff880ba5cc0826c7483f`. The reversal regression also passed: the expense and original journal are marked `REVERSED`, and the budget variance returns actual spend to zero.
- Detailed behavior and API warning/report fields are documented in `docs/implementation/PROJECT_BUDGET_CONTROLS.md`.
- A separate Rust-backed project-expense panel is now integrated into the Expenses page. It selects Rust projects/accounts, posts integer minor-unit amounts through the BFF, displays structured WARN details after successful posting, surfaces STOP/API rejections, and refreshes the approved-budget variance view. The legacy Prisma expense form remains operational and unchanged. This UI integration passes frontend typecheck and Vitest CI. Integrated expense-posting/WARN/STOP/IGNORE/reversal/variance browser/API verification passed in the 9-scenario Playwright workflow on `d73ab362` (PR run `48368078171`).

Policy boundary: budget controls apply to expenses that carry a project ID. Expenses without a project are not matched to project budgets. Exact nullable cost-center matching is intentional to avoid accidental wildcard aggregation.

### 2.6 Legacy project-string profiling and review

Blocked pending a protected, read-only snapshot of the legacy SQLite database.

Required work:
- Extract every distinct legacy project string and its frequency.
- Profile linked financial rows and amounts.
- Group only safe normalization candidates; do not automatically merge ambiguous Dari/Arabic spellings or transliterations.
- Produce an operator review queue with source-row provenance and explicit decisions.

No values or mappings should be inferred from source code alone.

### 2.7 Project-ID backfill and dual-read boundary

Blocked until 2.6 has been reviewed and finance-approved.

Required work:
- Add nullable project IDs while retaining raw legacy strings.
- Perform resumable, idempotent batches.
- Reconcile row counts and financial amounts exactly.
- Keep unmapped rows explicitly unassigned; do not silently map them to demo or overhead projects.
- Do not switch legacy writers until every competing writer is migrated.

### 2.8 Next.js project experience

Implemented in source and current-head CI: the Expenses page contains a separate Rust-backed project-expense panel with project/account selection, optional cost-center selection where company-wide scope permits it, posting, WARN/STOP feedback, and approved-budget variance display. Finance → Projects provides Rust-backed project list/create/edit and membership administration. Finance → Cost Centers provides hierarchy and lifecycle administration. These surfaces have API contract tests and pass current-head frontend and Rust CI. Browser acceptance now covers project creation, member assignment/removal, resulting viewer-scope changes, and cost-center group/leaf create/edit/archive. The complete permission/scope matrix remains outstanding. Budget create/approve workflow UI remains incomplete.

Prisma remains operational until Rust parity is demonstrated. Do not remove Prisma or change the frontend stack as part of this checkpoint.

### 2.9 AI Assistant and chat (separate cross-cutting workstream)

Product requirement accepted: YakhshiLedger uses a floating AI chat widget (not a dedicated page or sidebar destination) mounted in the authenticated AppShell. A fixed bottom-right assistant icon opens a responsive dialog over the current ERP screen. It supports conversation history, English/Dari, and RTL.

The initial release is read-only. It must not create, edit, approve, post, reverse, settle, delete, or transfer ERP records. Every request must use the authenticated Rust session, enforce a dedicated `ai:chat` permission server-side, and scope all retrieval to the authenticated company and project permissions. The model receives only allowlisted, bounded, typed query results; it must never receive direct SQL/database access or unrestricted tools.

Conversation persistence belongs in Rust/PostgreSQL, not the legacy Prisma store. Provider credentials remain server-side, provider configuration is explicit, and missing configuration fails closed with a clear unavailable state. No provider has been selected or enabled and no production data is sent to an AI service yet.

The product/security/delivery specification is `docs/implementation/AI_ASSISTANT_CHAT_MODULE.md`. This is a separate workstream and does not block the Phase 2 financial integrity gates. Its own acceptance tests must cover permission denial, cross-company isolation, project scope, prompt/tool injection, bounded results, provider failure, retention, and read-only enforcement.

### 2.10 Integrated validation and Phase 2 closure

Pending:
- Browser/API acceptance of project edit and cost-center create/edit/archive workflows.
- Full project/member/finance permission and scope matrix. Browser coverage now includes project creation, membership assignment/removal and verified fresh-session scope revocation, alongside authentication, budget controls, permission denial, and tenant isolation (10/10 on `e5afdafa`).
- Protected legacy snapshot profiling, reviewed mappings, and financial reconciliation.
- Explicit operational sign-off before any production cutover.

Both browser workflows passed 12/12 on `b6186a2d8d37e560f2737093339c38e88c9d36d3` (push `48381097808`, PR `48381121917`); frontend validation passed on push/PR (`48381097704`, `48381121901`) and Rust validation passed on PR (`48381121782`).

## 3. Required budget-control behavior

| Action | When projected posted spend exceeds the approved line | Expense result |
|---|---|---|
| `STOP` | Reject | Conflict; no expense or journal is committed |
| `WARN` | Permit with warning | Posted expense response contains budget warning details |
| `IGNORE` | Permit silently | Posted expense; no warning |

Matching is by company, project, budget period containing the expense date, account, and exact nullable cost center. The budget report and posting control use the same matching definition. Only posted expenses count as actuals; reversed expenses are excluded.

## 4. Migration and safety rules

- Keep legacy free-text project fields until every mapping is reviewed and dependent workflows are migrated.
- Preserve raw source strings and source-row identity.
- Never automatically merge ambiguous Dari/Arabic spellings or transliterations.
- Use nullable project IDs first; do not add NOT NULL constraints before finance review.
- Keep unmapped rows explicitly unassigned and report counts and amounts.
- Enforce company ownership for project, membership, cost-center, budget, and expense dimensions.
- Keep all test writes in isolated PostgreSQL databases. Never run imports/backfills against a runtime or production database during implementation.
- Do not merge PR #1 or alter `main`; keep the PR draft until all agreed checkpoints and review gates are complete.

## 5. Phase 2 exit gates

Phase 2 remains open until all of the following are true:

1. Company settings importer is tested against a protected legacy snapshot and any production import is separately approved.
2. Every distinct legacy project string and every in-scope financial row is reviewed and reconciled.
3. Project/member/cost-center administration is usable through the frontend with the same access boundaries as the Rust APIs.
4. Budget creation, approval, concurrent approval, immutability, STOP/WARN/IGNORE behavior, warning display, reversal, and variance reporting pass database-backed and real-browser tests.
5. Full Rust/PostgreSQL and frontend CI pass on the same current head.
6. No production cutover occurs without a separate approved window.

## 6. Next execution order

1. Phase 2.5 is complete: migration 0035, immutability, concurrent approval, STOP/WARN/IGNORE, variance, reversal, and backup/restore coverage passed; the real browser budget workflow passed as part of 10/10 scenarios, and Rust/frontend CI passed on the accepted head. Production cutover remains separate.
2. Phase 2.1 importer and settings UI tests are green in current-head CI. Next perform an isolated-copy end-to-end rehearsal of preview, stale-source rejection, explicit apply, and conflict handling. Do not run a production import.
3. Phase 2.4 project administration now has browser coverage for project creation and member assignment/removal with verified viewer-scope revocation. Project create/edit, member assignment/removal, and cost-center CRUD/archive are browser-tested. Next complete the full permission/scope matrix, then perform the isolated-copy settings-import rehearsal.
4. Continue legacy project-string profiling only after a protected read-only snapshot is available.
6. Keep the AI Assistant as a separate cross-cutting workstream governed by `docs/implementation/AI_ASSISTANT_CHAT_MODULE.md`; do not enable provider calls or expose ERP data until its permission, Rust-owned conversation storage, provider configuration, and read-only data-tool gates are implemented and tested.

Inventory 2.0 remains a separate workstream. YakAssist remains a separate project and is not part of this audit.
