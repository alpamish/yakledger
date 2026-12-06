# Technical Risks and Decisions

| Field | Value |
|---|---|
| Purpose | Record risks, alternatives, and architecture decisions |
| Status | Living document |
| Date | 2026-11-20 |
| Review cadence | Monthly and at each phase gate |

---

## 1. Risk register

Scoring: likelihood and impact are Low / Medium / High / Critical.

| # | Risk | Likelihood | Impact | Score | Mitigation | Owner |
|---|---|---|---|---|---|---|
| R1 | Opening balances are wrong or incomplete | High | Critical | Critical | Build from subledgers; independent reconciliation; finance sign-off; equity plug review | Finance + Architect |
| R2 | Float-to-minor rounding creates differences | High | High | High | Round per document; store integers; reconciliation workbook; no re-rounding in reports | Backend |
| R3 | Dual posting during migration | Medium | Critical | Critical | Posting authority matrix; feature flags; CI guard; legacy write endpoints disabled before cutover | Architect |
| R4 | Project string mapping is ambiguous | High | Medium | High | Mapping table; review queue; `UNASSIGNED` project; finance approval | Finance analyst |
| R5 | Rust ramp-up slows delivery | Medium | High | High | Start with core/accounting; pair programming; strong tests; hire experienced Rust if needed | Tech lead |
| R6 | Report parity is not achieved | High | High | High | Parallel reports; golden tests; drill-down; sign-off per report | QA + Finance |
| R7 | GPL contamination from ERPNext | Low | Critical | High | Clean-room; no code copy; dependency license checks; legal review | Architect + Legal |
| R8 | Postgres concurrency bugs hidden by SQLite | High | High | High | Testcontainers from Phase 1; row locks; concurrency tests | Backend |
| R9 | Payroll edge cases regress | Medium | High | High | Preserve calculator; port tests; property tests; parallel run | Payroll owner |
| R10 | Contractor claim reversal/retention bugs | Medium | High | High | Preserve state machine; cap tests; concurrency tests | Contractors owner |
| R11 | Missing chart-of-accounts mapping for legacy categories | High | Medium | High | Account role catalog; mapping review; default accounts; exception queue | Finance |
| R12 | Users post to wrong period or project | Medium | High | High | Period guard; project selector; validation; training | Product |
| R13 | Performance of GL reports degrades | Medium | Medium | Medium | Indexes; monthly materialization; read replica; query budgets | Backend + DBA |
| R14 | Session migration causes lockouts | Medium | Medium | Medium | Parallel auth; feature flag; support rota; rollback | DevOps |
| R15 | Data migration takes longer than planned | High | Medium | High | Profile early; batch; dry runs; buffer | DBA |
| R16 | Scope creep into manufacturing/CRM | High | Medium | High | Explicit non-goals; change control | Product |
| R17 | Key-person dependency | Medium | High | High | Documentation; pairing; ADRs; code ownership rotation | Tech lead |
| R18 | Insufficient finance involvement | Medium | Critical | Critical | Named finance analyst; phase gates require sign-off | Sponsor |
| R19 | Backup/restore never tested | Medium | Critical | Critical | Monthly restore drill; RTO/RPO; runbook | DevOps |
| R20 | Security breach via legacy token | Medium | High | High | Short expiry; HTTPS; CSP; migrate to cookies early | Security |
| R21 | Inventory valuation differs from legacy | High | Medium | High | Reconcile quantity/value; explain variance; finance approval | Inventory owner |
| R22 | Asset depreciation policy undefined | High | Medium | High | Decide policy per category; document; finance approval | Finance |
| R23 | Multi-company added too late | Medium | High | High | `company_id` from day one; company-scoped keys | Architect |
| R24 | Audit log insufficient for disputes | Medium | High | High | Before/after JSON; request ID; append-only; retention | Architect |
| R25 | Third-party dependency vulnerability | Medium | Medium | Medium | Audit, pin, SBOM, renovate | DevOps |

### Top five

1. **R1 opening balances** — no ledger exists; the opening entry is constructed, not migrated.
2. **R3 dual posting** — the fastest way to corrupt the ledger.
3. **R18 finance involvement** — technical success without financial sign-off is failure.
4. **R19 backup/restore** — an untested backup is not a backup.
5. **R6 report parity** — users trust what they can reconcile.

---

## 2. Architecture decision records

### ADR-001 — Modular monolith, not microservices

**Context:** One team, tightly coupled financial invariants, single database.

**Decision:** Build a modular Rust monolith with a separate worker. Modules are crates with explicit dependencies.

**Consequences:**

- One transaction per business event.
- Simple deployment and debugging.
- Boundaries enforced by Cargo and CI.
- A module can be extracted later if needed.

**Rejected:** Microservices (distributed transactions, operational overhead), serverless (cold starts, DB connections, long reports).

---

### ADR-002 — Integer minor units for money

**Context:** The legacy system mixes `Float` and integer minor units; rounding differences are likely.

**Decision:** Posted amounts are `i64` minor units. Rates, quantities, percentages, and FX use `rust_decimal::Decimal`. `f64` is forbidden in financial paths.

**Consequences:**

- Exact sums and equality.
- Explicit currency exponent.
- Conversion at boundaries.
- Some UI formatting work.

**Rejected:** `Decimal` for all amounts (slower, no need for posted precision), `f64` (incorrect), string amounts (error-prone).

---

### ADR-003 — PostgreSQL with SQLx migrations

**Context:** SQLite dev, Postgres prod, no migrations, dual schemas.

**Decision:** PostgreSQL only. SQLx migrations. No `db push`. Real constraints and indexes.

**Consequences:**

- Production parity.
- Concurrency tests possible.
- Migration discipline required.
- Local development needs Postgres (Docker).

**Rejected:** Prisma (not the target stack), SQLite (hides behavior), ORM-heavy abstraction (less control over SQL).

---

### ADR-004 — Rust is the sole financial posting authority

**Context:** Legacy services post memo `AccountingEntry` rows; no double entry.

**Decision:** After Phase 3, only the Rust accounting module writes journals. After Phase 4, only Rust posts construction events.

**Consequences:**

- One source of truth.
- Legacy write endpoints must be disabled per module.
- CI guard against dual posting.
- Clear rollback via feature flags.

**Rejected:** Dual posting (corruption risk), legacy remains authority (no GL), event sourcing (overkill).

---

### ADR-005 — Next.js BFF with HttpOnly cookies

**Context:** JWT in `localStorage`, 7-day expiry, fallback secret.

**Decision:** Rust owns auth. Next.js BFF handles cookies. HttpOnly, Secure, SameSite cookies. Rotating refresh tokens. CSRF double-submit.

**Consequences:**

- Tokens are not readable by JavaScript.
- Revocation and rotation possible.
- BFF adds a thin proxy layer.
- Server Components can use the session.

**Rejected:** Keep localStorage (XSS), token in memory only (refresh complexity), third-party identity provider (later option).

---

### ADR-006 — Double-entry GL is the only source of financial statements

**Context:** Reports aggregate operational tables; no trial balance.

**Decision:** All financial statements read `journal_line`. Operational reports may read operational tables but must reconcile to GL.

**Consequences:**

- Statements are auditable.
- Every module must post.
- Report definitions are SQL over one schema.
- Legacy memo rows are not migrated as ledger.

**Rejected:** Report directly from operational tables (unbalanced, unauditable), hybrid (ambiguous).

---

### ADR-007 — Strangler migration, no big-bang rewrite

**Context:** Valuable domain logic, 884 tests, 42 PDFs, live users.

**Decision:** Replace module by module behind routing and feature flags. Preserve legacy tables read-only until decommission.

**Consequences:**

- Lower risk.
- Longer calendar time.
- Coexistence complexity.
- Requires reconciliation at each step.

**Rejected:** Full rewrite (loses domain logic, high risk), stay on legacy (no GL, no growth).

---

### ADR-008 — ERPNext concepts only, no GPL code

**Context:** ERPNext is a useful accounting reference but GPL-3.0.

**Decision:** Adopt concepts and independently implement. No source, templates, or DocType JSON copied. Legal review before any reuse.

**Consequences:**

- Clean licensing.
- More design work.
- No Frappe runtime.

**Rejected:** Fork ERPNext (GPL, Python, wrong domain), copy accounting code (license), buy ERPNext (does not fit construction claims).

---

### ADR-009 — Project is a first-class entity and GL dimension

**Context:** Project is a free-text string; no project P&L or access.

**Decision:** `projects.project` with code, status, manager, contract value, cost center. `project_id` on every financial line. Project membership controls access.

**Consequences:**

- Project P&L from GL.
- Budgets and access possible.
- Migration mapping required.
- UI project selector everywhere.

**Rejected:** Keep strings (no integrity), project as tag only (no permissions/budgets).

---

### ADR-010 — Code-defined workflow with DB-configured thresholds

**Context:** Ad-hoc approval statuses; ERPNext uses metadata workflows.

**Decision:** Workflow states and transitions are Rust enums/functions. Thresholds and role assignments are database rows. Every transition is audited.

**Consequences:**

- Type-safe states.
- Configurable limits without code deploy.
- No arbitrary scripting.
- Clear tests.

**Rejected:** Frappe-style metadata runtime (complexity, security), hard-coded thresholds (inflexible).

---

### ADR-011 — Unified payment and allocation

**Context:** Contractor payments, payroll payments, wallet transactions, and expense payments are separate models.

**Decision:** One `payments.payment` + `payment_allocation` for settlement. Operational modules keep their own payment documents only as views or thin wrappers if needed.

**Consequences:**

- Partial payments and advances are uniform.
- One reconciliation path.
- Migration of existing payment tables.
- Contractor-specific authorization remains in the contractor module.

**Rejected:** A payment table per module (duplication, inconsistent reconciliation), direct cash journals (no allocation/aging).

---

### ADR-012 — No multi-currency in v1, but design for it

**Context:** AFN is the operating currency; FX adds significant complexity.

**Decision:** Store currency and FX rate on journals; enforce company currency for v1. Defer FX revaluation, gain/loss, and consolidation.

**Consequences:**

- Simpler v1.
- Schema ready for FX.
- Clear Phase 6 scope.

**Rejected:** Full multi-currency now (scope risk), ignore currency entirely (painful later).

---

### ADR-013 — Server-side reports and exports

**Context:** Client-side PDF/XLSX; large exports block the browser.

**Decision:** Report execution and file generation run in the Rust worker. Files stored in S3/MinIO with signed URLs.

**Consequences:**

- Scalable, schedulable, auditable.
- Template migration work.
- Async job UX.

**Rejected:** Keep client-side (memory, no scheduling), third-party report server (cost, integration).

---

### ADR-014 — No soft delete for financial documents

**Context:** Legacy deletes expenses and manually reverses wallet effects.

**Decision:** Financial documents use status and reversal. Deletion is prohibited. Drafts may be discarded.

**Consequences:**

- Full audit trail.
- No orphan effects.
- UI must offer reverse, not delete.

**Rejected:** Soft delete (hides data, complicates uniqueness), hard delete (audit loss).

---

## 3. Alternatives considered

### 3.1 Rewrite from scratch in Rust

**Why not:** Discards validated construction logic, 884 tests, 42 PDFs, and years of business rules. High risk, long time to value.

**When it would make sense:** If the domain logic were generic or the codebase unmaintainable. Neither is true.

### 3.2 Adopt ERPNext and customize

**Why not:** GPL license, Python/Frappe stack, no construction claims/retention/machinery/fuel, heavy customization, different UX, migration of all data.

**When it would make sense:** If the company wanted a generic ERP and could accept GPL and process change.

### 3.3 Keep Next.js and add accounting in TypeScript

**Why not:** The user’s target is Rust; TypeScript financial core would still need Postgres, migrations, and strict money handling. It could work, but it does not meet the stated architecture and would postpone the Rust competency.

**When it would make sense:** If Rust capacity were unavailable and speed were the only criterion.

### 3.4 Microservices

**Why not:** Distributed transactions across ledger, payments, and claims are a correctness hazard. Operational overhead is unjustified for one team.

### 3.5 Event sourcing

**Why not:** Powerful but complex. Immutable journals plus audit and outbox provide most benefits without the cost.

### 3.6 GraphQL

**Why not:** REST + OpenAPI is simpler for CRUD, reports, and file downloads. GraphQL adds caching and authorization complexity.

### 3.7 SQLite in production

**Why not:** Weak concurrency, no `NUMERIC`, no partial indexes/constraints parity, backup limitations.

---

## 4. Open questions

| # | Question | Needed by | Owner |
|---|---|---|---|
| Q1 | Which legal entity/companies must be supported at launch? | Phase 2 | Sponsor |
| Q2 | What is the opening balance date? | Phase 3 | Finance |
| Q3 | What depreciation policy per asset category? | Phase 5 | Finance |
| Q4 | Which statutory payroll deductions apply? | Phase 4 | HR/Finance |
| Q5 | Is multi-currency needed for any project? | Phase 3 | Finance |
| Q6 | What is the retention release policy by contract type? | Phase 4 | Contracts |
| Q7 | Which reports are legally required vs operational? | Phase 3 | Finance |
| Q8 | What is the RTO/RPO? | Phase 1 | Sponsor/DevOps |
| Q9 | Who are the approvers and limits? | Phase 2 | Finance |
| Q10 | Is SaaS multi-tenancy a near-term goal? | Phase 6 | Sponsor |
| Q11 | What is the data retention period? | Phase 1 | Legal |
| Q12 | Which legacy modules can be retired rather than migrated? | Phase 0 | Product |

---

## 5. Decision log

| Date | Decision | Rationale | Status |
|---|---|---|---|
| 2026-11-20 | Modular Rust monolith | Correctness, team size | Accepted |
| 2026-11-20 | PostgreSQL + SQLx | Parity, migrations | Accepted |
| 2026-11-20 | Integer minor units | Exact money | Accepted |
| 2026-11-20 | Double-entry GL | Auditability | Accepted |
| 2026-11-20 | Strangler migration | Preserve domain | Accepted |
| 2026-11-20 | Project first-class | Construction reporting | Accepted |
| 2026-11-20 | ERPNext concepts only | Licensing | Accepted |
| 2026-11-20 | BFF + HttpOnly cookies | Security | Accepted |
| 2026-11-20 | Unified payments | Reconciliation | Accepted |
| 2026-11-20 | Defer FX | Scope | Accepted |
| 2026-11-20 | Defer SaaS tenancy | Scope | Accepted |

---

## 6. Risk review process

- Monthly review of the register.
- Any new Critical/High risk gets an owner and a mitigation date.
- Phase gates require all Critical risks to have an accepted mitigation.
- Closed risks remain in the log with a resolution note.
- Post-incident reviews add risks and actions.

---

## 7. Conclusion

The technical risks are real but bounded. The largest are not code problems; they are data and governance problems:

- constructing correct opening balances,
- preventing dual posting,
- achieving report parity,
- keeping finance involved,
- testing restore.

The architecture decisions reduce technical risk by choosing boring, explicit, testable patterns: one database, one ledger, one posting authority, integer money, immutable journals, and a strangler migration.
