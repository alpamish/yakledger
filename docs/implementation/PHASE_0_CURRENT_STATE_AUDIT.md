# YakLedger Phase 0 — Current-State Audit

**Repository:** `alpamish/yakledger`  
**Audited branch:** `main-branch`  
**Audited commit:** `b3bf8a57baa162ffc1fb71cbf2605afae015559a`  
**Commit date:** 2026-12-06 06:57:14 UTC  
**Report status:** Preliminary static audit; runtime verification remains outstanding  
**Plan branch:** `planning/master-development-plan`

---

## 1. Executive summary

YakLedger is a substantial ERP codebase, not a blank-slate project. It has a broad Next.js/Prisma application, a Rust/Axum/PostgreSQL backend, accounting and operational domain modules, and a large test-file footprint. The architecture is already pursuing a strangler migration from legacy Next.js services to Rust.

The main risk is not a lack of code. It is **migration completeness, consistent authorization, and proof that the implemented workflows work end-to-end**.

### Overall assessment

| Area | Static evidence | Preliminary status |
|---|---|---|
| Next.js frontend and legacy API | 247 component files; 197 API route files | Broadly implemented; runtime status unverified |
| Prisma data model | 75 models in SQLite schema and 75 in PostgreSQL schema | Broad schema coverage; parity test exists; runtime generation not run |
| Rust backend | 6 workspace crates; 45 Rust source files | Substantial implementation |
| Rust API | 16 route modules; 100+ registered route patterns | Many core modules implemented; BFF cutover incomplete |
| PostgreSQL schema | 16 SQL migrations | Core and operational schema present; migration replay not run |
| Accounting | Posting, reversals, reports and reconciliation modules | Strong implementation evidence; integration execution unverified |
| Security | Argon2, server-side sessions, permissions, company IDs, project scope | Important project-scope and session-design risks require resolution |
| Automated tests | 93 TypeScript test files; Rust accounting integration test file | Test infrastructure exists; no current execution evidence |
| CI/CD | No workflow files found under `.github/workflows/`; 0 workflow runs reported | No GitHub Actions verification evidence |
| Documentation | Migration roadmap, assets plan, testing report, AGENTS instructions | Useful but inconsistent in age and status |

**No overall percentage-complete figure is assigned.** Counting files or models would create a misleading estimate. Completion must be measured by business workflow and acceptance evidence.

## 2. Repository inventory

The recursive tree at the audited commit contains 1,095 entries, including 810 files.

| Inventory item | Count / observation |
|---|---:|
| Total tree entries | 1,095 |
| Files | 810 |
| Next.js API route files | 197 |
| React/TypeScript component files under `src/components` | 247 |
| TypeScript test files | 93 |
| Rust source files | 45 |
| Rust API route modules | 16 |
| PostgreSQL migration files | 16 |
| Prisma models in `schema.prisma` | 75 |
| Prisma models in `schema.pg.prisma` | 75 |
| GitHub Actions workflow files | 0 found |
| Open pull requests | 0 |
| Open issues | 0 |
| GitHub Actions workflow runs for audited branch | 0 |

Counts are based on the committed repository tree, not generated files or a local working tree.

## 3. Architecture and ownership

### Existing architecture

```text
Browser / Next.js UI
        |
        v
Next.js BFF: /api/bff/*
        |
        +---- legacy route fallback ----> Next.js API / services ----> Prisma
        |
        +---- selected Rust prefixes ---> Rust / Axum API ----------> PostgreSQL
                                                |
                                                +--> accounting crate
                                                +--> domain / core / db
                                                +--> worker
```

The current architecture is a hybrid. The legacy application remains significant, while Rust has its own PostgreSQL schema, SQL migrations and domain services.

### Findings

- `src/app/api/bff/[...path]/route.ts` implements prefix-based smart routing.
- `backend/crates/api/src/routes/mod.rs` registers projects, accounts, journals, expenses, payments, wallets, contractors, claims, payroll, procurement, inventory, assets and reports.
- `backend/migrations/` contains 16 ordered PostgreSQL migrations.
- Both Prisma schemas contain 75 models. The repository instructions say they must remain in sync, and the test suite includes a schema-parity test.
- The migration roadmap explicitly requires one posting authority, no dual writes, route-level cutover, reconciliation and rollback. These remain the correct principles.

### BFF route migration gap

The BFF's `RUST_PREFIXES` currently includes:

`/wallets, /auth, /me, /expenses, /payroll, /inventory, /assets, /reports, /contractors, /employees, /loans, /reimbursement, /machinery, /settings, /backup, /sync`.

The Rust route registry also includes paths such as:

- `/projects`, `/company`, `/cost-centers`
- `/accounts`, `/account-roles`, `/fiscal-years`, `/periods`
- `/journals`, `/payments`
- `/claims`, `/contracts`
- `/suppliers`, `/purchase-orders`, `/goods-receipts`, `/supplier-invoices`

Those path families are not in the current BFF prefix list. Conversely, prefixes such as `/machinery`, `/loans`, and `/reimbursement` do not appear as top-level route families in the inspected Rust route registry. Some Rust endpoints may be intentionally not cut over, and some legacy endpoints may intentionally remain legacy; the problem is that there is no complete route-to-owner matrix proving the intended behavior.

**Required action:** create an explicit route mapping for every BFF endpoint: frontend caller, BFF destination, Rust/legacy handler, permission, data owner, and migration status. Replace broad prefix assumptions with exact segment-aware routing and tests. Do not change routing until that matrix is reviewed.

## 4. Module implementation matrix

Status labels:
- **Source present:** relevant models, routes or services exist.
- **Partial / migration:** implementation exists in more than one stack or the route cutover is incomplete.
- **Unverified:** no runtime, end-to-end or production evidence was collected in this static audit.

| Module | Evidence found | Preliminary assessment |
|---|---|---|
| Authentication and RBAC | Legacy auth routes; Rust auth/session middleware; permission extractor | Source present; security issues need resolution |
| Company and projects | Rust company/projects/cost-center/budget routes; project membership scope | Source present; BFF route cutover not mapped |
| Accounting | Rust account roles, journals, posting, periods, reports and reconciliation | Strong source implementation; DB integration proof outstanding |
| Expenses | Legacy API plus Rust expense routes and journal posting | Partial / migration |
| Payments | Legacy contractor/payment routes plus Rust payment routes | Partial / migration |
| Wallets | Legacy wallet models/services plus Rust wallet and transfer routes | Partial / migration |
| Contractors and claims | Extensive legacy models and APIs; Rust contractors, contracts and claims routes | Partial / migration |
| Employees and payroll | Extensive legacy HR/payroll models and screens; Rust payroll employees/runs/payment routes | Partial / migration |
| Machinery and fuel | Legacy machinery, rates, timesheets, fuel and maintenance evidence; no dedicated machinery route module in inspected Rust registry | Primarily legacy / migration gap |
| Procurement | Rust suppliers, purchase orders, goods receipts and supplier invoices | Source present; BFF cutover not mapped |
| Inventory | Legacy inventory/supply models; Rust warehouses, items, moves, issues and valuation posting | Partial; machinery supply lifecycle missing from Rust issue payload |
| Fixed assets | Legacy assets and maintenance models; Rust asset acquisition, register, depreciation and disposal routes | Source present; operational parity unverified |
| Reports | Legacy reports plus Rust financial statements, project P&L, GL and reconciliation | Partial / migration; project scoping concern |
| Dari/RTL documents | Existing RTL/Dari foundation and legacy PDF/report evidence in docs | Source evidence exists; report-by-report visual acceptance not verified |
| Backups and deployment | Backup script, Dockerfile, Caddyfile and build configuration | Source present; restore/deployment drill not performed |

A module is not marked “complete” merely because a route, model or screen exists.

## 5. Priority findings and risks

### F0-01 — Project-level authorization is not consistently applied

**Severity:** Critical to resolve before production access is granted  
**Evidence:**

- `backend/crates/core/src/session.rs` loads project membership into `AuthUser.project_scope`.
- `backend/crates/api/src/routes/projects.rs` filters project lists and checks project scope for individual project access.
- `backend/crates/api/src/routes/expenses.rs` filters by company and optional caller-supplied `project_id`, but does not check that the caller belongs to that project.
- `backend/crates/api/src/routes/reports.rs` calls project P&L and general-ledger report services using company ID, without passing the user's project scope.
- The inspected inventory and asset list queries are company-scoped, but do not apply project membership.

**Risk:** a user who has a module permission but is restricted to selected projects may be able to query company-wide records or supply another project ID. This is a source-level authorization gap candidate; reproduce it with two projects and two users before calling it a confirmed exploit.

**Required fix:** centralize project-scope enforcement and apply it to list, detail, create, update, reverse, export, reports and bulk operations. For mutations, validate every supplied project/cost-center dimension against company ownership and user scope. Add negative tests for every Rust route family.

**Acceptance:** User A, assigned only to Project A, cannot list, view, mutate, reverse or export Project B data; unscoped records follow an explicit approved policy. Super-admin and global-project roles continue to work.

### F0-02 — Access and refresh cookies carry the same token

**Severity:** High  
**Evidence:**

- `backend/crates/api/src/auth/mod.rs` uses the token returned by `session::create_session` for both the configured access cookie and `yl_rt`.
- The refresh handler similarly sets both cookies to the same newly created token.
- `backend/crates/core/src/session.rs` stores one token hash per session and validates it using the session's database expiry.
- The session is created with `refresh_token_ttl`, while the access cookie is given the shorter `session_ttl`.

**Risk:** the access and refresh credentials are not cryptographically separate. A copied access token may remain valid against the server-side session for the longer refresh-session lifetime even after the browser's access-cookie Max-Age expires.

**Required fix:** design separate short-lived access credentials and rotating refresh credentials, or formally document and harden an alternative design with equivalent server-enforced access expiry. Review refresh rotation atomically, reuse detection, revocation, logout and cookie paths. Do not patch this by merely changing cookie Max-Age.

**Acceptance:** stolen/expired access credentials cannot be used beyond the short access window; refresh token rotation and reuse tests pass; logout and revocation invalidate the correct credentials.

### F0-03 — BFF prefix matching and route ownership are ambiguous

**Severity:** High  
**Evidence:** BFF uses `pathSegments.startsWith(p)` for Rust prefix selection. Its prefixes do not match all Rust route families and include several families not present at the Rust router's top level.

**Risk:** path names sharing a prefix can be routed incorrectly; intended Rust routes may continue to hit legacy handlers; some prefixes may be sent to Rust when the expected handler is not registered.

**Required fix:** produce a complete route map, use exact path-segment matching, and add tests for every route and neighboring names (for example, a valid prefix and a path beginning with the same characters but not the same segment).

**Acceptance:** all routes have one documented owner and route tests prove the intended upstream for every path.

### F0-04 — Rust accounting integration tests can silently skip

**Severity:** High for confidence in financial correctness  
**Evidence:** `backend/crates/accounting/tests/integration.rs` resolves the database in this order: `YL_TEST_DATABASE_URL`, then `DATABASE_URL`, then `backend/.env`. If no connection is available it prints `SKIP` and returns successfully.

**Risk:** a green `cargo test` result may not mean accounting integration tests actually ran. The fallback can also point tests at a general database rather than an explicitly disposable test database.

**Required fix:** require `YL_TEST_DATABASE_URL` for integration tests; remove generic `DATABASE_URL` and local .env fallback from test connection resolution; make CI fail if mandatory integration tests are skipped. Keep the transaction rollback strategy only after verifying every test uses a transaction and cannot commit fixture data.

**Acceptance:** CI displays executed test counts; missing test DB fails the required integration job; configured test DB is positively identified as a test target.

### F0-05 — Machinery supply and contractor settlement lifecycle is not represented by Rust stock issue

**Severity:** High for the required construction workflow  
**Evidence:**

- Legacy Prisma schema has `MachinerySupply`, `SupplySettlement` and `InstallationRecord`, with machinery, contractor, supply purpose, deductible/free settlement method, issue date, installation/meter information and reversal relationships.
- Rust `IssueStock` in `backend/crates/api/src/routes/inventory.rs` accepts item, warehouse, quantity, project/cost center, expense account, description and idempotency key. It does not accept machinery ID, contractor ID, settlement method, meter reading or installation details.
- Rust issue posts stock valuation to accounting, but the inspected issue flow does not materialize a contractor deduction or machine installation record.

**Risk:** basic stock issue exists, but it does not yet prove parity with the machinery-consumables workflow required by the business.

**Required fix:** design the full Rust domain lifecycle before migrating the legacy supply models. Preserve free versus deductible issue, contractor settlement idempotency, machine history, meter reading, installation/replacement records, reversal and stock/GL reconciliation.

**Acceptance:** test purchase/receipt → issue to a specific machine → record meter/installation → choose free or deductible → apply deductible exactly once to contractor settlement → reverse and reconcile all effects.

### F0-06 — Build can ignore TypeScript errors

**Severity:** High for release confidence  
**Evidence:**

- `next.config.ts` sets `typescript.ignoreBuildErrors: true`.
- `package.json` has `test:types` for tests but no dedicated app `typecheck` script.
- `AGENTS.md` documents manual `bunx tsc -p tsconfig.json --noEmit` and notes that lint is not a meaningful gate because most rules are disabled.

**Required fix:** add a named app typecheck command and make it a mandatory independent gate. Re-enable build type validation only after the existing error baseline is understood and fixed incrementally. Restore meaningful linting module by module; do not mass-format the codebase.

**Acceptance:** build and typecheck fail on deliberate type errors; CI reports both separately.

### F0-07 — No current CI evidence

**Severity:** High  
**Evidence:** no files were found under `.github/workflows/`; GitHub reported zero workflow runs for `main-branch`.

**Required fix:** after reviewing current local verification commands and test safety, add CI for app typecheck, tests, build, Rust fmt, Clippy and Rust tests. Integration tests must use an isolated PostgreSQL service.

**Acceptance:** a clean CI run exists for every PR and main-branch commit; skipped required checks fail the job.

### F0-08 — Financial representation is mixed across legacy models

**Severity:** Medium / high migration risk  
**Evidence:** `AGENTS.md` documents payroll amounts in integer minor units, while legacy wallet and employee cash account balances are Float major units and are derived from ledger transactions. Employee schema also contains both a Float salary field and a minor-unit salary field.

**Risk:** migration or reconciliation can introduce rounding and conversion errors if amount units are not explicit and consistently converted.

**Required fix:** create a field-by-field money data dictionary: currency, unit (major/minor), scale, authoritative source, derivation rule and migration conversion. Avoid float arithmetic for financial calculations. Treat legacy derived balances as projections, not independent truth.

**Acceptance:** conversion tests cover boundaries, rounding, negative amounts and historical values; financial control totals reconcile before/after migration.

### F0-09 — Historical test report is not a current verification record

**Severity:** Medium  
**Evidence:** `TESTING_REPORT.md` is dated 2026-08-06 and reports 60 TypeScript tests in 7 files, with lint failures and database integrity issues. The current repository contains 93 TypeScript test files.

**Required fix:** generate a fresh report from the audited commit with actual commands, environment, pass/fail/skip counts, and test database identity. Retain the old report as historical evidence; do not overwrite it as though it were current.

## 6. Testing and quality baseline

### What source configuration says

- `package.json`: `bun run test` runs Vitest; `bun run test:types` typechecks test files; `bun run lint` runs ESLint.
- `vitest.config.ts`: test DB is configured as `file:./prisma/db/test-vitest.db`; file parallelism is disabled and a single fork is used.
- `tests/setup.ts` is documented in `AGENTS.md` as syncing the SQLite schema and wiping test rows per test file.
- `AGENTS.md` says the app typecheck command is `bunx tsc -p tsconfig.json --noEmit`.
- Rust accounting integration tests are live-PostgreSQL tests but can skip successfully without a reachable DB.

### What was not done in this audit

- No local checkout was executed.
- No Bun install, Vitest, TypeScript compiler, Next.js build, ESLint, Cargo fmt, Clippy or Cargo test command was run.
- No PostgreSQL/SQLite database was opened or modified.
- No migrations were applied.
- No API server or browser workflow was started.
- No deployment, backup or restore drill was performed.

Therefore the audit reports **source evidence only**, not a green test baseline.

## 7. Existing business-rule evidence

The repository's agent instructions and schemas document several important existing rules:

- Contractor claim lifecycle and posting guard; posted financial records are corrected by reversal.
- Contractor retention is snapshotted on the claim and released in capped tranches.
- Contractor advances are recovered FIFO.
- Contractor compliance documents can block payment.
- Wallet balances are derived from transaction ledgers and should be updated with their ledger effects atomically.
- Payroll has a `days_per_month` field and the recent payroll UI commit describes support for the monthly base and extra-day pay.
- Inventory stock moves are intended to be the source of on-hand quantity and value; the Rust issue route posts a matching journal.
- Assets have acquisition, depreciation and disposal flows in Rust.

These rules still need end-to-end acceptance tests. The user's specific attendance policy and contractor receivable adjustment rule must be checked against the current implementation and report/settlement context before any change is made.

## 8. Recommended Phase 0 task order

| Order | Task | Priority | Output |
|---:|---|---:|---|
| 1 | Complete route-to-owner/BFF matrix | P0 | Route ownership register |
| 2 | Complete project-scope authorization audit | P0 | Endpoint matrix + negative tests |
| 3 | Resolve access/refresh token design | P0 | Auth ADR + test plan |
| 4 | Verify financial posting/reversal transaction boundaries | P0 | Accounting integrity report |
| 5 | Make Rust integration DB opt-in and non-skipping in CI | P0 | Safe test contract |
| 6 | Build module-by-module workflow evidence matrix | P0 | Implemented/tested/verified status |
| 7 | Map legacy money fields and units | P0 | Money data dictionary |
| 8 | Audit machinery supply parity between legacy and Rust | P1 | Domain gap specification |
| 9 | Reconcile reports, Dari/RTL and PDF workflows | P1 | Report acceptance matrix |
| 10 | Add CI after commands and isolation rules are agreed | P0 | Required CI workflow |

## 9. Decisions required before implementation

The following are not assumed:

1. Whether project membership is intended to restrict every module/report or only selected operational modules. The security default should be deny unless an explicit global scope is granted.
2. Whether the Rust API should become the sole owner for all new financial operations immediately after each module's acceptance gate, with legacy routes read-only.
3. The approved access/refresh token lifetime and rotation model.
4. Whether machinery supply deductions are posted as contractor claim deductions, payment offsets, or a separate settlement subledger. The existing legacy schema suggests a staged settlement lifecycle; preserve its accounting semantics until confirmed.
5. The exact rule and target screen/report for the contractor receivable threshold of AFN 1,000.

## 10. Phase 0 exit recommendation

**Status: NOT READY TO EXIT.**

The source inventory is complete enough to identify major architecture and risk areas, but Phase 0 is not finished because no test suite was executed and no runtime workflow was verified. The project should not begin broad feature implementation yet.

### Immediate next checkpoint

Complete the focused read-only source audit for:
1. all Rust route authorization and project scoping;
2. all BFF callers and upstream route ownership;
3. accounting transaction boundaries and reversal/idempotency;
4. legacy/Rust parity for contractor, payroll, machinery, inventory and assets.

Then run the documented safe verification commands in the user's local environment using the explicitly isolated databases. Record results against the exact commit SHA.

**No application code changes are authorized by this report.**
