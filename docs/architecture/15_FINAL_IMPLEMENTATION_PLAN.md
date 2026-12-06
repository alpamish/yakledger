# Final Implementation Plan

| Field | Value |
|---|---|
| Product | YakhshiLedger 2.0 |
| Purpose | Turn the research and architecture into an executable plan |
| Date | 2026-11-20 |
| Status | Ready for approval; no implementation started |
| First release | Financial Core v1 |

---

## 1. Final recommendation

Adopt the **modular Rust monolith + Next.js BFF** architecture and execute a **strangler migration**.

Do not rewrite from scratch. Do not fork ERPNext. Do not add accounting to the legacy TypeScript services.

The order is non-negotiable:

1. PostgreSQL and migrations.
2. Company, project, cost center, period.
3. Chart of accounts and double-entry ledger.
4. Expense and payment posting.
5. Contractor claims and payroll posting.
6. Machinery, fuel, inventory, procurement, assets.
7. Reporting and decommission.

The reason is dependency: every operational event eventually needs a balanced journal, and every journal needs a company, project, account, and period. Building operations first would repeat the current structural gap.

---

## 2. Success definition

YakhshiLedger 2.0 is successful when:

- the trial balance balances every day,
- financial statements are generated from the ledger,
- contractor, payroll, inventory, and AP subledgers reconcile to GL,
- project P&L is trusted by project managers,
- posted data is immutable and corrections are auditable,
- period close is controlled,
- users keep their construction workflows,
- the legacy backend is retired,
- backup and restore are proven.

Technical completion without finance sign-off is not success.

---

## 3. Guiding constraints

| Constraint | Implication |
|---|---|
| Preserve financial data | Opening balances constructed and reconciled; no destructive migration |
| Preserve business rules | Claims, retention, advances, payroll, fuel, stock semantics kept |
| One posting authority | Feature flags and posting matrix; no dual posting |
| No GPL contamination | Clean-room ERPNext concepts only |
| Small team | Modular monolith, boring technology, strong tests |
| Live users | Incremental rollout, rollback per module |
| AFN-first | No FX complexity in v1; schema hooks only |
| Auditability | Immutable journals, append-only audit, request IDs |

---

## 4. Milestones

```mermaid
gantt
  title YakhshiLedger 2.0 milestones
  dateFormat YYYY-MM-DD
  axisFormat %b %Y
  section Foundation
  M0 Readiness                      :m0, 2026-12-01, 28d
  M1 Rust platform                  :m1, after m0, 42d
  section Core
  M2 Company and projects           :m2, after m1, 42d
  M3 Financial Core v1              :m3, after m2, 70d
  section Operations
  M4 Construction operations        :m4, after m3, 70d
  M5 Procurement and assets         :m5, after m4, 70d
  section Close
  M6 Decommission                   :m6, after m5, 56d
```

### M0 — Readiness (4 weeks)

**Goal:** know exactly what will be built and prove the data can move.

Deliverables:

- route-to-module map for 195 routes,
- data dictionary for 75 models,
- project string inventory,
- Postgres rehearsal on a production snapshot,
- CI with lint, typecheck, tests, secret scan,
- ADRs and risk register,
- baseline financial reconciliation pack,
- scope and non-goals signed off.

Exit:

- every route has an owner,
- rehearsal row counts and checksums match,
- CI green,
- no unexplained baseline differences.

---

### M1 — Rust platform (6 weeks)

**Goal:** production-grade identity and platform.

Scope:

- workspace and crates,
- PostgreSQL `core` schema,
- auth, Argon2id, sessions, cookies, rotation, CSRF, rate limit,
- RBAC and permission catalog,
- audit event and request context,
- idempotency,
- OpenAPI,
- Next.js BFF auth and `/me`,
- health, metrics, tracing,
- CI and deployment.

Exit:

- authorization matrix passes,
- cookie auth works end-to-end,
- no fallback secrets,
- audit covers auth and user changes,
- rollback flag tested.

---

### M2 — Company and projects (6 weeks)

**Goal:** make company and project first-class and dimension every future financial line.

Scope:

- company migration from `AppSettings`,
- project, member, cost center, budget, budget line,
- fiscal year and accounting period,
- project string extraction and mapping,
- project access,
- project selector and scoped queries,
- budget approval workflow.

Exit:

- 100% of project strings reviewed,
- 100% of financial rows mapped or approved `UNASSIGNED`,
- project access tests pass,
- budget schema and approval tested.

---

### M3 — Financial Core v1 (10 weeks)

**Goal:** the first production-ready financial system.

Scope:

- Chart of Accounts and defaults,
- journal entry and lines,
- posting engine, reversal, period guard, budget check,
- expense accrual and payment,
- payment allocation, cash/bank accounts, transfers,
- opening balances,
- trial balance, income statement, balance sheet, general ledger, project P&L,
- journal and CoA UI,
- period close (manual),
- audit, idempotency, concurrency tests.

Exit:

- trial balance balances,
- opening journal signed off,
- expense and payment reconcile to legacy with explained differences,
- concurrency tests pass,
- statements tie to trial balance,
- finance sign-off,
- rollback rehearsed.

**This is the first release that should be called YakhshiLedger 2.0.**

---

### M4 — Construction operations (10 weeks)

**Goal:** post the domain differentiators to GL.

Scope:

- contractors: contracts, rates, variations, schedule, claims, retention, advances, payments, compliance, ledger,
- payroll: employees, attendance, runs, lines, allocations, payments, advances, loans, adjustments,
- machinery: assignments, daily logs, timesheets, downtime, rates,
- fuel: transactions, usage, settlements, variance,
- workforce: contracts, documents, leave,
- posting adapters,
- reports with parity tests.

Exit:

- contractor, retention, advance, payroll subledgers reconcile to GL,
- project P&L includes all construction costs,
- UAT by site, payroll, and finance,
- 42 PDFs reproduced or formally deferred,
- per-module rollback tested.

---

### M5 — Procurement, inventory GL, assets, contracts (10 weeks)

**Goal:** complete the operational ERP.

Scope:

- suppliers, PO, goods receipt, purchase invoice, three-way match, payment,
- inventory GL, valuation, counts, adjustments,
- fuel inventory valuation,
- asset categories, depreciation, disposal, maintenance parts,
- generic leases/service contracts,
- budget commitments from POs and claims.

Exit:

- inventory and fuel valuation = GL,
- asset cost and accumulated depreciation reconcile,
- procurement cycle end-to-end,
- period close includes depreciation and accruals,
- finance sign-off.

---

### M6 — Reporting, performance, decommission (8 weeks)

**Goal:** retire the legacy backend and harden operations.

Scope:

- server-side reports and exports,
- dashboard KPIs from GL,
- performance tuning,
- backup/restore drill,
- penetration test,
- legacy read-only archive,
- remove legacy auth/services/tables after retention,
- multi-company hardening,
- SaaS tenancy decision.

Exit:

- legacy removed from production routing,
- no legacy write path,
- restore drill meets RTO/RPO,
- no critical/high security findings,
- runbooks complete,
- decommission report signed.

---

## 5. Prioritized backlog

### P0 — Required for Financial Core v1

| ID | Item | Module | Acceptance |
|---|---|---|---|
| P0-01 | Workspace, config, error model | core | Builds, no secrets, problem details |
| P0-02 | PostgreSQL migrations | db | Fresh DB migrates; CI checks |
| P0-03 | Sessions and cookies | auth | Rotation, revocation, tests |
| P0-04 | Permission catalog and guards | auth | Route matrix passes |
| P0-05 | Audit event | core | Before/after, request ID |
| P0-06 | Idempotency middleware | core | Replay and mismatch tests |
| P0-07 | Company entity | company | Migration from settings |
| P0-08 | Project, member, cost center | projects | Access and dimensions |
| P0-09 | Fiscal year and periods | accounting | Posting guard |
| P0-10 | Chart of Accounts | accounting | Seed + admin |
| P0-11 | Journal entry and lines | accounting | Balanced post, immutable |
| P0-12 | Posting service | accounting | Roles, validation, reversal |
| P0-13 | Account defaults | accounting | Role mapping |
| P0-14 | Expense accrual | expenses | Dr expense / Cr payable |
| P0-15 | Payment and allocation | payments | Partial, advance, reversal |
| P0-16 | Cash/bank accounts and transfer | payments | GL-backed |
| P0-17 | Opening balances | accounting | Reconciled and locked |
| P0-18 | Trial balance | reporting | Debit = credit |
| P0-19 | Income statement | reporting | Ties to GL |
| P0-20 | Balance sheet | reporting | Balances |
| P0-21 | General ledger | reporting | Drill-down |
| P0-22 | Project P&L | reporting | GL by project |
| P0-23 | Period close | accounting | Blocks postings |
| P0-24 | Journal/CoA/period UI | frontend | Typechecked, E2E |
| P0-25 | Backup/restore drill | ops | RTO/RPO met |

### P1 — Required for construction operations

| ID | Item | Module |
|---|---|---|
| P1-01 | Contractor master and contracts | contractors |
| P1-02 | Rates and variations | contractors |
| P1-03 | Claim state machine and posting | contractors |
| P1-04 | Retention and release | contractors |
| P1-05 | Advances and FIFO recovery | contractors |
| P1-06 | Contractor payments and compliance | contractors |
| P1-07 | Contractor subledger reconciliation | contractors |
| P1-08 | Payroll calculator port | payroll |
| P1-09 | Payroll accrual by project | payroll |
| P1-10 | Payroll payments, advances, loans | payroll |
| P1-11 | Machinery assignments and logs | machinery |
| P1-12 | Timesheets and cost posting | machinery |
| P1-13 | Fuel transactions and usage | fuel |
| P1-14 | Fuel settlement and variance | fuel |
| P1-15 | Employee and attendance | workforce |
| P1-16 | Report parity pack | reporting |
| P1-17 | UAT and training | product |

### P2 — Completeness and scale

| ID | Item | Module |
|---|---|---|
| P2-01 | Suppliers and PO | procurement |
| P2-02 | Goods receipt and invoice | procurement |
| P2-03 | Three-way match | procurement |
| P2-04 | Inventory GL | inventory |
| P2-05 | Stock counts | inventory |
| P2-06 | Asset categories | assets |
| P2-07 | Depreciation run | assets |
| P2-08 | Disposal | assets |
| P2-09 | Generic contracts | contracts |
| P2-10 | Server-side exports | reporting |
| P2-11 | Bank reconciliation | payments |
| P2-12 | Multi-currency FX | accounting |
| P2-13 | SaaS tenancy | platform |

### P3 — Later

- statutory tax engines,
- manufacturing/MRP,
- POS/e-commerce,
- CRM,
- advanced forecasting,
- mobile app,
- BI warehouse,
- workflow designer UI.

---

## 6. First 90 days

### Days 1–15

- Confirm sponsors, finance analyst, and team.
- Freeze v1 scope and non-goals.
- Create the route-to-module map.
- Start the data dictionary.
- Set up CI, Postgres, staging, backups.
- Write ADR-001…010.

### Days 16–30

- Postgres rehearsal on a production snapshot.
- Profile data quality and project strings.
- Build the Rust workspace skeleton.
- Implement config, errors, DB pool, health.
- Implement migrations for `core`.
- Start auth and sessions.

### Days 31–45

- Complete auth, RBAC, audit, idempotency.
- Build the Next.js BFF auth.
- Write the authorization matrix tests.
- Seed company, roles, permissions.
- Begin company and project schema.

### Days 46–60

- Company migration.
- Project, member, cost center.
- Project mapping tooling.
- Fiscal year and period schema.
- Project selector UI.

### Days 61–75

- Chart of Accounts and defaults.
- Journal schema and posting service.
- Expense accrual and payment.
- First balanced journal in staging.
- Trial balance query.

### Days 76–90

- Opening balance workbook v1.
- Trial balance, income statement, balance sheet.
- Period guard and close.
- Concurrency and property tests.
- Internal demo and go/no-go for M3 completion.

---

## 7. Team and effort

| Role | FTE | Notes |
|---|---|---|
| Architect / tech lead | 1.0 | Design, reviews, ADRs |
| Rust backend | 2.0 | Core, accounting, modules |
| Frontend | 1.0 | BFF, screens, TanStack Query |
| QA automation | 1.0 | Integration, E2E, reconciliation |
| Finance analyst | 0.5–1.0 | Opening balances, report parity |
| DBA/DevOps | 0.3–0.5 | Postgres, CI, backups |
| Domain experts | as needed | Site, payroll, contracts |

Indicative effort:

| Milestone | Person-weeks |
|---|---|
| M0 | 6–8 |
| M1 | 10–12 |
| M2 | 10–12 |
| M3 | 18–22 |
| M4 | 18–22 |
| M5 | 18–22 |
| M6 | 12–16 |
| **Total** | **92–114** |

Calendar time depends on parallel frontend/QA work and finance availability. The estimate excludes a full mobile app, statutory tax engines, and multi-currency.

---

## 8. Definition of ready

A backlog item is ready when:

- the user story and business rule are written,
- the posting rule is defined (debit/credit/accounts/dimensions),
- the state machine is defined,
- permissions are named,
- error cases are listed,
- acceptance tests are listed,
- data migration impact is assessed,
- UI sketch exists for user-facing work.

Financial items without a posting rule are not ready.

---

## 9. Definition of done

- [ ] Code reviewed and merged.
- [ ] Unit, property, integration, and concurrency tests pass.
- [ ] Trial balance remains balanced.
- [ ] Subledger reconciles.
- [ ] Reversal and idempotency tested.
- [ ] Authorization matrix tested.
- [ ] Audit event asserted.
- [ ] OpenAPI updated.
- [ ] Frontend typechecks.
- [ ] E2E path exists.
- [ ] Migration/backfill tested.
- [ ] Runbook and docs updated.
- [ ] Finance sign-off where financial.

---

## 10. Governance

| Forum | Frequency | Decision |
|---|---|---|
| Daily standup | Daily | Progress and blockers |
| Architecture review | Weekly | ADRs, boundaries, schema |
| Finance reconciliation | Weekly in M3–M5 | Balances, parity, opening |
| Phase gate | End of phase | Go/no-go |
| Steering | Monthly | Scope, budget, risk |
| Change control | As needed | Scope changes with impact |

Phase gate requires:

- exit criteria met,
- Critical risks mitigated,
- reconciliation signed,
- rollback tested,
- documentation updated.

---

## 11. Financial Core v1 release checklist

### Functional

- [ ] Login, logout, session rotation.
- [ ] Roles and project access.
- [ ] Company and two projects.
- [ ] Cost centers and periods.
- [ ] Chart of Accounts.
- [ ] Opening balances.
- [ ] Expense create, submit, post, pay.
- [ ] Payment allocation and reversal.
- [ ] Cash/bank and transfer.
- [ ] Manual journal.
- [ ] Trial balance, income statement, balance sheet, GL, project P&L.
- [ ] Period close.

### Non-functional

- [ ] Trial balance balanced.
- [ ] Subledgers reconciled.
- [ ] No `float` in financial schema.
- [ ] No fallback secrets.
- [ ] No localStorage token.
- [ ] Authorization matrix green.
- [ ] Concurrency tests green.
- [ ] Backup/restore drill passed.
- [ ] Load test passed.
- [ ] Runbooks complete.
- [ ] Rollback rehearsed.
- [ ] Finance sign-off archived.

---

## 12. Metrics

### Delivery

- phase gate on time,
- backlog burn-down,
- defect escape rate,
- migration reconciliation variance.

### Financial quality

- unbalanced journals: 0,
- duplicate source journals: 0,
- subledger differences: 0,
- postings in closed periods: 0,
- average time to close: target < 3 days,
- report reconciliation exceptions: 0.

### Operations

- API p95 latency,
- posting failure rate,
- outbox lag,
- backup success rate,
- restore drill success,
- security findings open.

### Adoption

- active users per module,
- claims posted in Rust vs legacy,
- payroll runs in Rust,
- reports used,
- support tickets per module.

---

## 13. Immediate next steps

1. Approve this architecture and the v1 scope.
2. Name the finance analyst and phase-gate approvers.
3. Create the route-to-module map and data dictionary.
4. Run the PostgreSQL rehearsal.
5. Establish CI, staging, and backup.
6. Start M0 deliverables.
7. Do not write application code until M0 exit criteria are met.

The first code should be the Rust workspace, migrations, auth, and audit — not a UI feature.

---

## 14. Document index

| Document | Contents |
|---|---|
| `01_EXECUTIVE_SUMMARY.md` | Verdict, findings, roadmap, recommendation |
| `02_YAKSHILEDGER_CURRENT_STATE.md` | Module-by-module audit with evidence |
| `03_ERPNEXT_ARCHITECTURE_ANALYSIS.md` | ERPNext v16.60.0 concepts and adopt/avoid |
| `04_FEATURE_COMPARISON_MATRIX.md` | 80-feature comparison and priorities |
| `05_BUSINESS_PROCESS_COMPARISON.md` | Current vs ERPNext vs target processes |
| `06_DATABASE_ARCHITECTURE.md` | Schemas, DDL, constraints, migrations |
| `07_RUST_BACKEND_ARCHITECTURE.md` | Workspace, layering, API, worker |
| `08_NEXTJS_FRONTEND_ARCHITECTURE.md` | App Router, BFF, TanStack Query, UI |
| `09_ACCOUNTING_ENGINE_DESIGN.md` | Posting rules, reversal, periods, statements |
| `10_MULTI_PROJECT_ARCHITECTURE.md` | Projects, budgets, shared resources, access |
| `11_SECURITY_AND_PERMISSION_DESIGN.md` | Auth, RBAC, SoD, audit, data protection |
| `12_MIGRATION_ROADMAP.md` | Phases, data migration, opening balances, rollback |
| `13_TESTING_AND_DATA_INTEGRITY.md` | Test pyramid, invariants, reconciliation, CI |
| `14_TECHNICAL_RISKS_AND_DECISIONS.md` | Risk register, ADRs, alternatives |
| `15_FINAL_IMPLEMENTATION_PLAN.md` | Milestones, backlog, 90-day plan, release checklist |

---

## 15. Closing statement

YakhshiLedger’s value is its construction domain: claims, retention, advances, payroll, machinery, fuel, inventory, and the people who use them. Its weakness is structural: no ledger, no projects, no company, no periods, no migrations, and a browser token.

The plan does not discard the value to fix the structure. It preserves the domain and replaces the structure underneath it:

- PostgreSQL instead of dual schemas,
- Rust instead of ad-hoc posting,
- one double-entry ledger instead of memo rows,
- projects and companies instead of strings,
- immutable journals instead of editable totals,
- periods and reconciliation instead of trust,
- server-side statements instead of operational aggregation.

That is the path from a capable operations system to an accountable construction ERP.
