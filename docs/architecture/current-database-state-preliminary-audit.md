# Current database state versus final ERP target — preliminary audit

**Status:** Partial evidence-based audit; not a final schema review  
**Branch:** `phase1c/financial-data-integrity`  
**Audit basis:** Repository files fetched from this branch; no live database was queried.

> **Historical snapshot — not current branch state.** This preliminary audit records the earlier `phase1c/financial-data-integrity` architecture, when Prisma still used SQLite. On `phase-b/postgresql-only-migration`, the canonical Prisma schema and application/test harness target PostgreSQL only. Retain the sections below as historical migration evidence; use `docs/DATABASE_MIGRATION_POLICY.md` and `docs/architecture/06_DATABASE_ARCHITECTURE.md` for current policy.

## 1. Important separation

The repository contains two distinct persistence tracks:

1. **Legacy Prisma application model:** `prisma/schema.prisma` declares a SQLite datasource. This is the older YakLedger data model and compatibility source.
2. **Rust/PostgreSQL application model:** the Rust workspace uses SQLx with PostgreSQL and filesystem-backed migrations. The API applies migrations from `backend/migrations`.

The final YakLedger + NextErp database must be designed as the target model. The Prisma schema is evidence about legacy features and historical business behavior, not a template to copy. The Rust/PostgreSQL migrations are the current implementation baseline to audit for reuse and gaps, not automatically the final schema either.

## 2. Confirmed repository facts

- `prisma/schema.prisma` uses `provider = "sqlite"` and `DATABASE_URL`.
- The legacy Prisma model includes broad HR/payroll, expense, contractor, claims, retention, advances, payments, machinery, fuel, attendance, and asset-related concepts.
- The legacy schema contains project references as text in several places, including employee contracts, employee position history, employee assignments, payroll project allocations, and contractor contract `projectName`. A comment in the legacy contractor contract model explicitly says there is no Project model in that legacy design.
- The legacy schema contains both integer-minor-unit money fields and floating-point monetary fields. Examples visible in the inspected sections include `Employee.salary Float` alongside `baseSalaryMinor Int`, and `Expense.amount Float`, `ContractorContract.value Float`, `ContractorClaim.grossAmount Float`, and contractor ledger `amount Float`.
- The legacy schema uses a globally unique `User.email` and a string role on the user model. These choices require an explicit target identity/tenant decision; they should not be carried forward by default.
- The legacy schema has a single signed-amount `AccountingEntry` model for selected events. The final accounting design requires a balanced journal header/line model and explicit posting batches, unless the requirements review establishes a narrower accounting scope.
- The Rust workspace declares SQLx PostgreSQL and `rust_decimal`; the database crate owns pool creation and runs filesystem-backed migrations. The API resolves migrations from `backend/migrations`.
- Migration `0037_company_setting_domains.sql` creates company/domain-scoped JSONB settings with per-domain versions and fine-grained permissions. This is an existing PostgreSQL capability worth retaining or evolving after review.

## 3. Legacy design risks to resolve in the target model

These are target-design risks, not claims that the legacy application is currently malfunctioning.

| Legacy pattern observed | Target design question / direction |
|---|---|
| SQLite Prisma datasource | PostgreSQL is the final target; define a single authoritative write path and parity/cutover gates |
| Free-text project references | Replace with typed project foreign keys and same-company constraints |
| Mixed Float and integer-minor money | Define one currency/precision policy; migrate using explicit rounding/reconciliation rules |
| User email globally unique; role stored as string | Decide identity scope (global account vs company membership) and use explicit membership/role/permission relations |
| Payroll and contractor financial state spread across document totals and helper ledgers | Define authoritative subledgers, journal posting, and reconciliation rules |
| Status/type values stored as strings | Define constrained enums/check constraints and documented lifecycle transition graphs |
| File URLs embedded in domain records | Define centralized document metadata, storage ownership, access policy, and version retention |
| Several cascade deletes on historical business records | Define retention and immutable-history rules; posted records should not disappear through parent deletion |
| Denormalized balances and totals | Mark source-of-truth ledgers versus rebuildable projections and add reconciliation jobs |

## 4. Existing PostgreSQL foundations to inspect before reuse

The Rust/PostgreSQL track already has:
- a dedicated SQLx migration runner;
- PostgreSQL-specific schema organization (the settings migration uses the `core` schema);
- company-scoped settings domains with JSONB validation, versioning, and permissions;
- Rust decimal support in the workspace dependency set;
- separate crates for API, database infrastructure, domain, accounting, core, and worker responsibilities.

Before deciding the final schema, inventory **all** migrations in `backend/migrations` and map every created/altered table to its owning domain, tenant key, project key, constraints, indexes, and consuming routes/tests. This document does not yet claim that inventory is complete.

## 5. Open audit items

1. Enumerate all SQLx migration files in `backend/migrations` in order; extract table/constraint/index changes.
2. Inspect the full Prisma schema and produce a complete model inventory, including inventory, warehouse, asset, fuel, cash/wallet, settings, and document models.
3. Map every Rust/PostgreSQL table to its API/service owner and route-level authorization policy.
4. Identify which Prisma-backed features have PostgreSQL/Rust parity, partial parity, or no parity.
5. Identify any active runtime paths that still write to SQLite/Prisma; do not remove them until parity is proven.
6. Resolve target accounting basis, fiscal periods, multi-currency, AFN precision, stock valuation, document numbering, and migration scope with explicit requirements.
7. Produce a reviewed logical ERD and data dictionary before authoring target schema changes.

## 6. Guardrails

- Do not copy the Prisma schema into PostgreSQL wholesale.
- Do not treat the current Rust/PostgreSQL schema as final without the table/route/requirements audit.
- Do not drop or disable Prisma paths as part of this design phase.
- Do not write to `custom.db` or use it as the target database.
- Do not add speculative target migrations until the logical model and data ownership are reviewed.
- Continue using isolated disposable PostgreSQL for integration tests and migration rehearsals.
