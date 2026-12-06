# Migration Roadmap

| Field | Value |
|---|---|
| Strategy | Strangler fig, module by module, PostgreSQL first |
| Principle | No big-bang rewrite; no dual posting |
| Duration | Indicative 12–18 months for full scope; Financial Core v1 in ~6 months |
| Team assumption | 1 architect, 2 backend, 1 frontend, 1 QA/finance analyst, part-time DBA/DevOps |
| Status | Target plan |

---

## 1. Migration principles

1. **Preserve the business.** The system runs while it is replaced.
2. **Postgres first.** Move the database before moving modules.
3. **One posting authority.** At any time, exactly one component may post a given financial event.
4. **No dual writes.** Never write the same journal from both systems.
5. **Reconcile before cutover.** Every module must prove parity.
6. **Feature flags and routing.** Traffic moves by route, not by release day.
7. **Reversible steps.** Each phase has a rollback.
8. **Finance signs off.** Technical parity is not enough; numbers must reconcile.
9. **No source deletion until decommission.** Legacy tables remain read-only after migration.
10. **Documentation is part of the deliverable.**

```mermaid
flowchart LR
  L[Legacy Next.js + Prisma] -->|route by route| B[Next.js BFF]
  B -->|new modules| R[Rust API]
  R --> P[(PostgreSQL)]
  L -->|read-only legacy| P
  L -. decommission .-> X[Retired]
```

---

## 2. Posting authority matrix

| Event | Phase 0–2 | Phase 3 | Phase 4 | Phase 5 | Phase 6 |
|---|---|---|---|---|---|
| Auth/session | Legacy | Rust | Rust | Rust | Rust |
| Company/project | Legacy | Rust | Rust | Rust | Rust |
| Expense | Legacy memo | Rust | Rust | Rust | Rust |
| Payment | Legacy | Rust | Rust | Rust | Rust |
| Contractor claim | Legacy memo | Legacy memo | Rust | Rust | Rust |
| Payroll | Legacy memo | Legacy memo | Rust | Rust | Rust |
| Inventory | Legacy | Legacy | Legacy | Rust | Rust |
| Fuel | Legacy | Legacy | Rust | Rust | Rust |
| Asset | Legacy | Legacy | Legacy | Rust | Rust |
| Procurement | — | — | — | Rust | Rust |
| Financial statements | — | Rust | Rust | Rust | Rust |

Rules:

- A module may be **read** from legacy while **written** by Rust only if the write path is fully owned and no legacy writer remains.
- Feature flags disable legacy write endpoints before Rust writes are enabled.
- CI guards fail if a legacy service calls a posting function after its cutover phase.

---

## 3. Phase 0 — Audit, boundaries, and readiness

**Duration:** 3–4 weeks.

### Objectives

- Freeze the scope of v1.
- Map every API route to its target module.
- Establish CI, environments, and backups.
- Rehearse PostgreSQL migration.
- Write ADRs.

### Deliverables

| Deliverable | Owner |
|---|---|
| Route-to-module map (195 routes) | Architect |
| Data dictionary for 75 models | Backend |
| Project string inventory and mapping draft | Finance analyst |
| Postgres rehearsal on a production snapshot | DBA |
| CI pipeline: lint, typecheck, tests, secret scan | DevOps |
| ADR-001…010 | Architect |
| Risk register | Architect |
| Baseline financial reconciliation pack | Finance |

### Exit gate

- Every route has an owner and target module.
- Postgres rehearsal completes with row counts and checksums.
- CI is green on the current test suite.
- No unexplained balance differences in the baseline pack.
- Scope signed off by product and finance.

### Rollback

None needed; no production change.

---

## 4. Phase 1 — Rust foundation

**Duration:** 4–6 weeks.

### Objectives

- Stand up the Rust API and worker.
- Implement auth, sessions, RBAC, audit, OpenAPI.
- Establish database migrations and environments.

### Scope

- Workspace and crates.
- PostgreSQL schema `core`.
- Company seed and user migration.
- Argon2id, sessions, cookies, CSRF, rate limiting.
- Permission catalog port with tests.
- Audit event and request context.
- Idempotency middleware.
- Health, metrics, tracing.
- OpenAPI generation.
- Next.js BFF auth and `/me`.

### Exit gate

- Rust auth passes the full authorization matrix.
- No fallback secrets.
- Cookie auth works end-to-end behind a flag.
- Audit events are written for auth and user changes.
- Load test: 200 req/s auth/me with p95 < 100 ms.
- Rollback: flag returns to legacy auth.

### Risks

- Session/cookie handling in the BFF.
- Permission catalog drift.
- Postgres concurrency differences from SQLite.

---

## 5. Phase 2 — Company, projects, permissions

**Duration:** 4–6 weeks.

### Objectives

- Make company and project first-class.
- Introduce cost centers, periods, and project access.
- Map all legacy project strings.

### Scope

- `core.company` migration from `AppSettings`.
- `projects.project`, `project_member`, `cost_center`, `project_budget`, `budget_line`.
- Project CRUD and access.
- Fiscal year and accounting period (schema and admin UI; posting in Phase 3).
- Project string extraction, normalization, mapping, review queue.
- Backfill `project_id` on legacy tables (nullable first).
- Project selector in the UI.
- Project-scoped query filters.

### Exit gate

- 100% of distinct project strings reviewed.
- 100% of financial rows mapped or explicitly `UNASSIGNED` with finance approval.
- Project access tests pass for every project-scoped route.
- Budget schema and approval workflow tested.
- Rollback: legacy strings remain; new tables can be dropped after backup.

### Risks

- Ambiguous Dari transliterations.
- Historical data with no project.
- Users creating duplicate projects.

---

## 6. Phase 3 — Financial core

**Duration:** 8–10 weeks.

This is the pivotal phase.

### Objectives

- Build the double-entry ledger.
- Make Rust the sole posting authority for expenses, payments, and transfers.
- Produce financial statements.
- Construct opening balances.

### Scope

- `accounting.account`, `company_account_default`, `fiscal_year`, `accounting_period`, `journal_entry`, `journal_line`, `account_balance`.
- Chart of Accounts seed and admin.
- Posting service, validation, reversal, period guard, budget check.
- Expense document → accrual journal.
- Payment document + allocation → settlement journal.
- Transfer and cash/bank accounts.
- Opening balance import and journal.
- Trial balance, income statement, balance sheet, general ledger, project P&L.
- Financial period close (manual first).
- Audit, idempotency, concurrency tests.
- Next.js screens for journals, CoA, periods, statements.

### Exit gate

- Trial balance balances every day.
- Opening journal balances; equity plug reviewed.
- Expense and payment reconciliation: legacy expense totals vs GL by category, with explained differences.
- Concurrent posting tests pass.
- Period close blocks postings.
- Statements tie to trial balance.
- Finance sign-off.
- Rollback: legacy expense/payment writes re-enabled; Rust journals retained read-only.

### Risks

- Opening balance errors.
- Float-to-minor rounding.
- Missing accounts for legacy categories.
- Users posting to wrong periods.
- Reports disagreeing with legacy operational reports.

---

## 7. Phase 4 — Construction operations

**Duration:** 8–10 weeks.

### Objectives

- Move contractor claims, payroll, machinery, and fuel to Rust.
- Post all construction events to GL.
- Preserve existing workflows exactly.

### Scope

- Contractors: contractor, contract, rates, variations, schedule, claim, deduction, retention, advance, payment, compliance, ledger.
- Payroll: employee, salary history, attendance, payroll run, lines, allocations, payments, advances, loans, adjustments.
- Machinery: machine, assignment, daily log, timesheet, downtime, rates.
- Fuel: transactions, usage, settlement, variance.
- Workforce: employees, contracts, documents, leave.
- Posting adapters for claims, retention, advances, payroll, machinery cost, fuel.
- Reports ported with parity tests.
- Legacy write endpoints disabled per module.

### Exit gate

- Contractor subledger = GL control account.
- Retention and advance balances reconcile.
- Payroll net payable = GL.
- Project P&L includes contractor, payroll, machinery, and fuel.
- All 42 PDFs either reproduced or explicitly deferred with approval.
- User acceptance testing by site, payroll, and finance teams.
- Rollback per module.

### Risks

- Payroll edge cases (final settlement, adjustments, loans).
- Claim reversal and retention cap.
- Machinery/fuel project attribution.
- Report parity.

---

## 8. Phase 5 — Procurement, inventory GL, assets, contracts

**Duration:** 8–10 weeks.

### Objectives

- Complete the operational ERP.
- Add procurement and asset accounting.
- Post inventory and fuel valuation to GL.

### Scope

- Suppliers, purchase orders, goods receipts, purchase invoices, three-way match, payments.
- Inventory GL postings, valuation, stock counts, adjustments.
- Fuel inventory GL and variance.
- Asset categories, depreciation, disposal, maintenance parts.
- Generic contracts for leases and services.
- Budget commitments from POs and claims.

### Exit gate

- Inventory valuation = GL balance.
- Fuel valuation = GL balance.
- Asset cost and accumulated depreciation reconcile.
- Three-way match tolerance tested.
- Procurement cycle end-to-end.
- Period close includes depreciation and accruals.
- Finance sign-off.

### Risks

- Valuation differences from legacy.
- Backdated receipts.
- Depreciation policy decisions.
- Supplier master data quality.

---

## 9. Phase 6 — Reporting, performance, decommission

**Duration:** 6–8 weeks.

### Objectives

- Move all reads and writes to Rust.
- Retire the legacy backend.
- Harden operations.
- Prepare SaaS readiness.

### Scope

- Server-side reports and exports.
- Dashboard KPIs from GL.
- Performance tuning and indexes.
- Backup/restore drill.
- Security penetration test.
- Legacy read-only archive.
- Remove legacy auth, services, and tables after retention.
- Multi-company hardening.
- SaaS tenancy decision (database-per-tenant vs RLS).

### Exit gate

- Legacy backend removed from production routing.
- No legacy write path remains.
- Restore drill meets RTO/RPO.
- Penetration test has no critical/high findings.
- Runbooks complete.
- Finance and operations sign-off.
- Decommission report.

---

## 10. Data migration workstream

```mermaid
flowchart TD
  E[Extract] --> P[Profile]
  P --> C[Cleanse]
  C --> M[Map]
  M --> L[Load]
  L --> R[Reconcile]
  R -->|fail| C
  R -->|pass| S[Sign off]
```

### 10.1 Extract

- Full snapshot of SQLite/Postgres.
- Row counts, checksums, min/max dates.
- Referential integrity report.
- Duplicate detection.

### 10.2 Profile

- Nulls and orphans.
- Free-text inconsistencies.
- Money type distribution.
- Date anomalies.
- Status values not in enums.

### 10.3 Cleanse

- Normalize strings.
- Fix orphan FKs.
- Resolve duplicate business numbers.
- Standardize currencies.
- Do not silently change amounts; log every correction.

### 10.4 Map

- Legacy table → target table.
- Column → column.
- Enum → enum.
- Project string → project.
- Legacy ID → new UUID + `legacy_id`.

### 10.5 Load

- Batched, resumable.
- Idempotent.
- Transaction per batch.
- Validation counts.
- Dry-run mode.

### 10.6 Reconcile

| Check | Tolerance |
|---|---|
| Row counts | Exact or explained |
| Sum of amounts by table | 0 fils difference or explained |
| Contractor balances | 0 |
| Payroll net payable | 0 |
| Inventory quantity/value | 0 or approved |
| Project cost | Explained variance |
| Trial balance | 0 |

### 10.7 Sign-off

Finance analyst, project manager, and architect sign a migration reconciliation report per module.

---

## 11. Opening balances

The legacy system has no ledger, so opening balances must be constructed.

```mermaid
flowchart LR
  A[Contractor balances] --> J[Opening journal]
  B[Payroll balances] --> J
  C[Inventory value] --> J
  D[Fuel value] --> J
  E[Fixed assets] --> J
  F[Cash and bank] --> J
  G[Receivables] --> J
  J --> EQ[Equity plug]
```

Steps:

1. Choose opening date (first day of a fiscal period).
2. Reconcile each subledger to source documents.
3. Value inventory at moving average in minor units.
4. Value fuel at cost.
5. Record fixed assets at cost; estimate accumulated depreciation if no history.
6. Record cash and bank from statements.
7. Record contractor payable, retention, advances.
8. Record payroll payable, employee advances, loans.
9. Post the opening journal.
10. Review the equity plug.
11. Lock the opening period.
12. Keep a reconciliation workbook as audit evidence.

**Rule:** do not migrate `AccountingEntry` memo rows into the journal. They have no counter-account.

---

## 12. Coexistence and routing

### 12.1 Routing

Next.js BFF routes by path prefix:

```ts
const RUST_PREFIXES = [
  "/auth",
  "/me",
  "/companies",
  "/projects",
  "/accounting",
  "/expenses",
  "/payments",
  "/contractor-claims",
  "/payroll",
];

export async function route(path: string) {
  return RUST_PREFIXES.some((p) => path.startsWith(p))
    ? proxyToRust(path)
    : proxyToLegacy(path);
}
```

### 12.2 Feature flags

- `auth.rust`
- `projects.rust`
- `accounting.rust`
- `expenses.rust`
- `payments.rust`
- `claims.rust`
- `payroll.rust`
- `inventory.rust`

Flags are per company and per environment. Kill switch per module.

### 12.3 Data ownership

- During coexistence, legacy tables may still be written by legacy modules.
- Rust reads legacy data only through explicit, documented views.
- Once a module moves, legacy write endpoints are disabled.
- Legacy tables become read-only views or archives.

### 12.4 No dual posting

If a legacy module still posts a memo entry, it must be disabled before the Rust module posts the same event. The posting authority matrix is enforced in code review and CI.

---

## 13. Rollback

| Phase | Rollback |
|---|---|
| 0 | No production change |
| 1 | Disable `auth.rust`; legacy auth resumes |
| 2 | Disable project features; legacy strings remain; new tables retained |
| 3 | Re-enable legacy expense/payment writes; Rust journals read-only; reconcile |
| 4 | Per-module flag; legacy module resumes; Rust data retained |
| 5 | Per-module flag; inventory legacy remains authoritative |
| 6 | Legacy image kept warm for 30 days; DNS/routing revert |

Rollback requires:

- a tested runbook,
- a data reconciliation after rollback,
- a decision log,
- no deletion of Rust data.

---

## 14. Cutover checklist

- [ ] All phase gates passed.
- [ ] Opening balances signed off.
- [ ] Trial balance balances.
- [ ] Subledgers reconcile.
- [ ] Period close tested.
- [ ] Backup and restore tested.
- [ ] Security test passed.
- [ ] User training completed.
- [ ] Support rota staffed.
- [ ] Rollback rehearsed.
- [ ] Communication sent.
- [ ] Legacy read-only archive verified.
- [ ] Monitoring and alerts live.
- [ ] Finance sign-off archived.

---

## 15. Timeline

```mermaid
gantt
  title Indicative migration timeline
  dateFormat YYYY-MM-DD
  axisFormat %b %Y
  section Foundation
  Phase 0 Audit and readiness        :p0, 2026-12-01, 28d
  Phase 1 Rust foundation             :p1, after p0, 42d
  section Core
  Phase 2 Company and projects        :p2, after p1, 42d
  Phase 3 Financial core              :p3, after p2, 70d
  section Operations
  Phase 4 Construction operations     :p4, after p3, 70d
  Phase 5 Procurement and assets      :p5, after p4, 70d
  section Close
  Phase 6 Reporting and decommission  :p6, after p5, 56d
```

Dates are indicative and depend on team size, data quality, and finance availability.

---

## 16. Resourcing

| Role | Allocation |
|---|---|
| Architect / tech lead | 1.0 |
| Rust backend | 2.0 |
| Frontend | 1.0 |
| QA / test automation | 1.0 |
| Finance analyst | 0.5–1.0 |
| DBA / DevOps | 0.3–0.5 |
| Domain experts (site, payroll, contracts) | as needed |

Critical: the finance analyst is not optional. Opening balances and reconciliation cannot be done by engineers alone.

---

## 17. Communication

- Weekly phase status with a red/amber/green gate.
- Monthly steering review with finance and operations.
- Decision log for every scope change.
- User-facing release notes per module.
- Training before each module cutover.
- A single “migration control room” channel during cutover week.

---

## 18. Success criteria

- No financial data loss.
- Trial balance balances.
- Subledgers reconcile to GL.
- Project P&L is trusted by project managers.
- Reports match signed-off definitions.
- Posting is idempotent and immutable.
- Period close is controlled.
- Legacy backend is retired.
- Security findings are closed.
- Users retain their workflows.

---

## 19. Conclusion

The migration is a sequence of controlled replacements, not a rewrite. The financial core comes first because every operational module depends on it. Projects come before the ledger because every financial line must be dimensioned. Contractors, payroll, machinery, and fuel follow because they are the domain differentiators. Procurement, inventory GL, and assets complete the ERP. Reporting and decommission close the loop.

The plan is deliberately conservative: preserve what works, replace what blocks correctness, and prove every step with reconciliation.
