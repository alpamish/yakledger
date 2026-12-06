# YakhshiLedger 2.0 — Executive Summary

| Field | Value |
|---|---|
| Status | Architecture research complete; implementation not started |
| Date | 2026-11-20 |
| Repository audited | `/home/yakhshi/Desktop/workspace/yakledger` |
| Branch / HEAD | `master` / `c6b20b9` |
| ERPNext reference | v16.60.0, commit `886ab6ae187244e7f1b852393384ab6019d56264` |
| Frappe reference | v16.60.0, commit `bf9581a7c1c8c373c2ab514a404e9094609381ee` |
| Target | Modular Rust construction ERP with Next.js frontend, PostgreSQL, double-entry accounting |

---

## 1. Verdict

YakhshiLedger should **not be rewritten from scratch**.

It contains substantial, hard-won construction-domain logic that generic ERP products do not provide: contractor claims with retention and advance recovery, machinery daily operations, fuel variance, machinery supply settlement, three-dimension inventory classification, payroll in integer minor units, compliance gates, and reversal/idempotency patterns.

What it lacks is an **accounting backbone** and a **project/company backbone**. Those are structural, but they can be added around the existing domain through a strangler migration:

1. Move to PostgreSQL with real migrations.
2. Build a Rust modular monolith for identity, company, projects, and double-entry accounting.
3. Route Next.js API calls to Rust module by module.
4. Keep Next.js as the UI and BFF.
5. Decommission the legacy backend only when each module has parity and financial reconciliation sign-off.

A complete rewrite would discard validated construction workflows, 884 tests, 42 PDF report documents, and years of business rules. There is no technical evidence that justifies that loss.

---

## 2. What was verified

The audit covered:

- All 75 Prisma models in `prisma/schema.prisma`.
- All 195 API route files under `src/app/api/**/route.ts`.
- All 46 service files in `src/services/`.
- All 246 React components, with targeted review of financial and reporting surfaces.
- The test suite (`tests/`, 884 `it/test` cases).
- Authentication, permissions, audit, backup, deployment, and build configuration.
- ERPNext v16.60.0 accounting, stock, projects, assets, procurement, workflow, and framework source.

**The single most important finding:**

> YakhshiLedger has no general ledger. `AccountingEntry` (`prisma/schema.prisma:464`) is a single signed `amountMinor` with optional links to payroll, cash transactions, wallets, and expenses. It has no account, no debit, no credit, no fiscal period, no cost center, and no project dimension.

Consequences:

- No trial balance, balance sheet, or income statement can be produced from the ledger, because there is no ledger.
- Financial reports are aggregations over operational tables.
- Operational expense, cash payment, and accounting expense are not separated.
- Company finances cannot be proven to balance.

A second structural finding:

> There is no `Project` model and no `Company` model. Project is a free-text string in contracts, assignments, payroll allocations, warehouses, and stock movements. Company is a singleton `AppSettings` row.

`prisma/schema.prisma:792` states it directly: “no Project model exists yet”.

---

## 3. Baseline metrics

| Metric | Value |
|---|---|
| Prisma models | 75 |
| PostgreSQL enums | 44 |
| API route files | 195 |
| Service files | 46 |
| React components | 246 |
| Tests | 884 |
| PDF report documents | 42 |
| Report tabs | 13 |
| Audit write call sites | 87 |
| `Float` money fields | 91 |
| Minor-unit money fields | 51 |
| Files using Zod | 83 |
| Files using TanStack Query | 1 |
| Prisma migrations | 0 |

---

## 4. Critical gaps

| # | Gap | Severity | Evidence |
|---|---|---|---|
| 1 | No double-entry general ledger | Critical | `AccountingEntry` only; no account/debit/credit models |
| 2 | No Chart of Accounts | Critical | Absent from schema |
| 3 | No first-class Project entity | Critical | Free-text `project` / `projectName` fields |
| 4 | No Company entity or multi-company support | High | Singleton `AppSettings` |
| 5 | No cost centers or project budgets | High | Absent |
| 6 | No financial statements | Critical | Reporting is operational aggregation |
| 7 | Mixed money representation (`Float` vs minor units) | High | 91 Float fields; `src/lib/money.ts` |
| 8 | No database migrations | High | `db push`; dual SQLite/Postgres schemas |
| 9 | Auth token in `localStorage`, 7-day JWT, fallback secret | High | `src/lib/auth.ts:4`; `src/hooks/use-expense-store.ts:87` |
| 10 | No procurement, depreciation, bank reconciliation | High | Modules absent |
| 11 | Ad-hoc approval statuses instead of workflows | High | `src/lib/approvals.ts` |
| 12 | Audit is not centralized or universal | High | 87 ad-hoc writes |
| 13 | TanStack Query almost unused; Zustand holds server state | Medium | One `useQuery` file |
| 14 | Build ignores TypeScript errors | Medium | `next.config.ts` |
| 15 | No CI/CD | Medium | No `.github/` |

---

## 5. What must be preserved

These are domain assets, not legacy debt:

1. **Contractor claims** — draft → submitted → verified → finance review → posted, with `postedAt` exactly-once guard and reversal (`src/services/contractor-claim.service.ts:688+`).
2. **Retention, advance recovery, partial payments, deductions** — `ContractorClaim`, `ContractorDeduction`, `RetentionRelease`, `ContractorAdvance`, `AdvanceRecovery`, `PaymentAllocation`.
3. **Contractor compliance gate** — expired documents block payment; authorization limits; idempotency keys (`contractor-compliance.service.ts`, `contractor-payment.service.ts`).
4. **Contractor ledger** — signed balance with `balanceAfter` projection (`contractor-ledger.service.ts`).
5. **Machinery operations** — assignment history, daily logs, meter readings, downtime, rates, utilization, fuel variance.
6. **Fuel stock replay and over-draw prevention** (`src/lib/fuel-stock.ts`).
7. **Inventory classification** — independent nature / tracking / accounting treatment dimensions (`prisma/schema.prisma:1882-1885`), append-only stock ledger, moving average, idempotency, reversal.
8. **Machinery supplies** — oil/filter issue, deduct-from-contractor or free company-supplied, one settlement per issue.
9. **Payroll** — integer minor units, attendance, overtime, advances, loans, adjustments, project allocation, audit.
10. **Access scoping and record grants** (`src/lib/access-control.ts`).
11. **AFN/Dari/RTL PDF reporting** — 42 PDF documents.
12. **Reversal and idempotency patterns** across stock, payments, supplies.

---

## 6. Target architecture

```mermaid
flowchart LR
  U[Browser<br/>Next.js App Router] -->|HTTPS + HttpOnly cookie| B[Next.js BFF]
  B -->|/api/v1/*| A[Rust Axum API]
  A -->|SQLx transactions| P[(PostgreSQL 16+)]
  A -->|transactional outbox| W[Rust Worker]
  W --> S3[(S3 / MinIO)]
  A --> O[OpenTelemetry]
```

| Layer | Choice |
|---|---|
| Frontend | Next.js App Router, React 19, TypeScript strict, Tailwind, shadcn/ui, TanStack Query, Zustand for UI only, React Hook Form |
| Backend | Rust, Axum, Tokio, SQLx, Serde, Utoipa/OpenAPI, `rust_decimal` |
| Database | PostgreSQL 16+, SQLx migrations, real constraints, transactions, indexes |
| Financial model | Double-entry general ledger, integer minor units, immutable posted entries, reversals |
| Architecture | Modular monolith, module-owned schemas, single deployment, background worker |
| Multi-project | Project as first-class entity and mandatory GL dimension |
| Multi-company | `company_id` from day one; SaaS tenancy later |

### Module map

`core`, `auth`, `company`, `projects`, `accounting`, `payments`, `expenses`, `workforce`, `payroll`, `contractors`, `machinery`, `fuel`, `inventory`, `procurement`, `assets`, `contracts`, `workflow`, `reporting`, `audit`.

---

## 7. Roadmap at a glance

```mermaid
gantt
  title YakhshiLedger 2.0 migration
  dateFormat  YYYY-MM-DD
  axisFormat  %b %Y
  section Foundation
  Phase 0 Audit and API boundaries      :p0, 2026-12-01, 21d
  Phase 1 Rust foundation               :p1, after p0, 28d
  section Core
  Phase 2 Company Projects Permissions  :p2, after p1, 28d
  Phase 3 Financial core                :p3, after p2, 56d
  section Operations
  Phase 4 Construction operations       :p4, after p3, 56d
  section Extended
  Phase 5 Procurement Inventory Assets  :p5, after p4, 56d
  Phase 6 Reporting and SaaS readiness  :p6, after p5, 42d
```

| Phase | Scope | Exit criterion |
|---|---|---|
| 0 | Audit, API boundaries, Postgres rehearsal, ADRs, CI | Signed boundary map; zero unexplained balances |
| 1 | Rust foundation, auth, RBAC, audit, OpenAPI | Rust auth production-ready behind flag |
| 2 | Company, projects, cost centers, periods, project access | Every legacy project string mapped |
| 3 | CoA, GL, expenses, payments, statements, opening balances | Trial balance balances; Rust sole posting authority |
| 4 | Contractors, payroll, machinery, fuel, workforce | All construction postings through Rust |
| 5 | Procurement, inventory GL, assets, contracts | P2P and stock-to-GL cycles complete |
| 6 | Reporting, performance, decommission, SaaS design | Legacy backend removed; DR drill passed |

---

## 8. First production-ready milestone

**Financial Core v1** — one company, AFN, PostgreSQL:

- Rust auth, RBAC, project access, audit.
- Company, two projects, cost centers, fiscal periods.
- Chart of Accounts and opening balances.
- Expenses as accruals, cash/bank accounts, payments, allocations, transfers.
- Contractor claims, retention, advances, payments.
- Payroll accrual and payment postings.
- Trial balance, income statement, balance sheet, project P&L, general ledger.
- Idempotency, reversal, period guard, immutable posting.
- Backup/restore drill and finance reconciliation sign-off.

Acceptance:

- Every posted journal balances.
- Trial balance balances.
- Subledgers reconcile to GL.
- Project P&L reconciles to legacy project cost.
- Concurrent approvals and retries produce no duplicate postings.
- Rollback rehearsed.

---

## 9. Key architecture decisions

| ADR | Decision |
|---|---|
| ADR-001 | Modular monolith, not microservices |
| ADR-002 | Integer minor units for amounts; `Decimal` for rates/quantities/FX; no floats |
| ADR-003 | PostgreSQL, module-owned schemas, SQLx migrations |
| ADR-004 | Rust is the sole financial posting authority after Phase 4 |
| ADR-005 | Next.js BFF + HttpOnly cookies; no tokens in browser storage |
| ADR-006 | Double-entry GL is the only source of financial statements |
| ADR-007 | Strangler migration; no big-bang rewrite |
| ADR-008 | ERPNext concepts only; no GPL code or Frappe runtime |
| ADR-009 | Project is a first-class entity and GL dimension |
| ADR-010 | Code-defined workflow with DB-configured states/thresholds |

---

## 10. What to adopt from ERPNext, and what not to

**Adopt:** Company → CoA → GL Entry → statements; debit/credit journals with project and cost-center dimensions; document lifecycle; Payment Entry with references and advances; budget validation at posting; fiscal periods; stock ledger with valuation and GL; procurement chain; asset depreciation; workflow states/transitions; naming series; server-side reports.

**Do not adopt:** Frappe DocType metadata runtime, Python hooks, generic `/api/resource` CRUD, GPL source code, full manufacturing/e-commerce/CRM/POS scope, serial/batch tracking without a requirement, multi-currency FX complexity in v1, nested-set trees.

---

## 11. Risk summary

| Risk | Impact | Mitigation |
|---|---|---|
| Opening balance construction is wrong | Critical | Build from subledgers; independent reconciliation; finance sign-off; explicit equity plug |
| Float-to-minor rounding differences | High | Round per document; record differences; reconcile to the fils |
| Dual posting during migration | Critical | Posting authority matrix; feature flags; CI guard |
| Project string mapping ambiguity | Medium | Mapping table + `UNASSIGNED` queue |
| Rust ramp-up | Medium | Start with core/accounting; strong domain tests |
| Reporting parity | High | Parallel reports; drill-down; sign-off per report |
| GPL contamination | High | Clean-room; no code copy; legal review |
| Postgres concurrency bugs hidden by SQLite tests | High | Testcontainers and concurrency tests from Phase 1 |

---

## 12. Document map

| Document | Purpose |
|---|---|
| `02_YAKSHILEDGER_CURRENT_STATE.md` | Full module audit with file evidence |
| `03_ERPNEXT_ARCHITECTURE_ANALYSIS.md` | ERPNext v16.60.0 study and adopt/avoid decisions |
| `04_FEATURE_COMPARISON_MATRIX.md` | 30-feature comparison and priority |
| `05_BUSINESS_PROCESS_COMPARISON.md` | Side-by-side process flows |
| `06_DATABASE_ARCHITECTURE.md` | Schemas, tables, constraints, ERDs |
| `07_RUST_BACKEND_ARCHITECTURE.md` | Workspace, crates, layering, API |
| `08_NEXTJS_FRONTEND_ARCHITECTURE.md` | App Router, BFF, data layer |
| `09_ACCOUNTING_ENGINE_DESIGN.md` | Double-entry design and posting rules |
| `10_MULTI_PROJECT_ARCHITECTURE.md` | Projects, budgets, shared resources |
| `11_SECURITY_AND_PERMISSION_DESIGN.md` | Auth, RBAC, SoD, audit |
| `12_MIGRATION_ROADMAP.md` | Phases, data migration, rollback |
| `13_TESTING_AND_DATA_INTEGRITY.md` | Tests, invariants, reconciliation |
| `14_TECHNICAL_RISKS_AND_DECISIONS.md` | Risk register and ADRs |
| `15_FINAL_IMPLEMENTATION_PLAN.md` | Ranked backlog and milestones |

---

## 13. Recommendation

Proceed with the incremental Rust migration. Do not attempt a parallel rewrite. Establish the financial core first, because every operational module ultimately depends on correct posting. Preserve the construction-specific domain logic that makes YakhshiLedger valuable, and replace only the structural layers that block financial correctness, multi-project reporting, and future multi-company growth.
