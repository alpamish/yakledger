# Phase 2 — Company, Projects, Permissions, and Legacy Project Mapping Audit

| Field | Value |
|---|---|
| Branch | phase1c/financial-data-integrity |
| Baseline commit | 5a61dec0962b644b109ea7db9c6e3f96a651707a |
| Scope | Core company profile, project master, project membership, cost centers, budgets, fiscal dimensions, and migration from legacy project strings |
| Safety | Source-only audit; no production data access or writes |
| Status | Partial implementation exists; Phase 2 is not closed |

## 1. Executive result

Phase 2 is partially implemented in Rust/PostgreSQL, but it is not ready for project-management UI or legacy-data cutover.

Implemented foundations:

- PostgreSQL core.company, core.company_setting, projects.project, projects.project_member, projects.cost_center, projects.project_budget, and projects.budget_line schemas exist.
- Rust API exposes company profile read, project list/detail/create/update, cost-center list/create, and project budget list/detail/create/approve.
- Project membership is loaded into the authenticated session and used as a project-scope boundary.
- Company ownership is checked for project and cost-center dimensions in the Rust project API.
- Rust route-level project-scope tests cover cross-company and out-of-scope financial records.
- Fiscal-year and accounting-period schema/API exist in the accounting module.

Major gaps:

1. There is no API to add, update, or remove project members. The project_member table is therefore not manageable through the product; ordinary users cannot be assigned to projects through an authorized workflow.
2. There is no Next.js project administration page, project selector, cost-center management UI, project-member UI, or budget UI. The repository has no Prisma Project model and no Next.js /api/projects CRUD route.
3. core.company is populated through environment-driven bootstrap seeding, not migrated from legacy Prisma AppSettings. The company endpoint is read-only; company profile/settings update and a reviewed legacy import are absent.
4. No migration.project_string_map, project-string extraction report, normalization/review queue, import/backfill script, or row-level mapping audit exists. Legacy project references remain free text.
5. The canonical permission catalog has projects:view/create/edit, cost-center/budget permissions, and projects:approve, but no dedicated project-member management permission and no separate budget-view permission.
6. Project and budget mutations do not consistently write core.audit_event records. Project creation/update and budget approval need transactional audit events.
7. Project manager IDs are not validated as belonging to the same company. Project code input is not normalized, nullable project fields cannot reliably be cleared with the current Option/COALESCE update pattern, and project lifecycle transitions are not governed by explicit transition rules.
8. Budget version allocation uses MAX(version_no)+1 without serializing concurrent creates. Approved budgets are not immutable through a database trigger/policy, and no revision/supersede endpoint exists.
9. Project budgets are not yet connected to actuals/commitment calculations or budget controls at claim, expense, procurement, or posting boundaries.
10. No end-to-end project UI or browser-level workflow tests exist. Existing project_scope.rs is primarily a security boundary suite, not CRUD/membership/budget lifecycle coverage.

## 2. Current implementation inventory

### 2.1 PostgreSQL schema

- 0001_core.sql creates core.company, core.company_setting, users, roles, permissions, audit events, and sequences.
- 0002_projects.sql creates projects.project, projects.project_member, projects.cost_center, projects.project_budget, and projects.budget_line.
- 0003_accounting.sql creates fiscal years, accounting periods, and journal-line project/cost-center dimensions.
- The project schema is company-scoped, but several cross-company invariants are enforced only by application code rather than composite database foreign keys.

### 2.2 Rust API

Registered routes:

- GET /company
- GET/POST /projects
- GET/PATCH /projects/{id}
- GET/POST /cost-centers
- GET/POST /projects/{id}/budgets
- GET /projects/{id}/budgets/{budget_id}
- POST /projects/{id}/budgets/{budget_id}/approve
- GET/POST /fiscal-years and GET /periods (accounting module)

Not present:

- Company profile update
- Project member list/add/change-role/remove
- Cost-center detail/update/archive
- Budget revision/supersede/close
- Project close workflow and close checklist
- Project selector or project admin UI

### 2.3 Legacy SQLite/Prisma project references

The current Prisma schema has no Project model. Project identity is represented by free-text fields, including:

- EmployeeContract.project
- EmployeePositionHistory.project
- EmployeeProjectAssignment.project
- PayrollLineProjectAllocation.project
- ContractorContract.projectName
- MachineryAssignment.projectName
- AssetLog.project
- Warehouse.projectName
- StockTransaction.projectId (documented as free-form)
- MachinerySupply.projectId

AppSettings contains companyName, companyLogo, address, phone, email, website, taxId, and allowSignup. No verified importer maps this record into core.company/core.company_setting.

The actual distinct values, duplicates, orphan references, and financial amounts by project cannot be established from source code alone. They require a read-only profile of a protected legacy database snapshot. Do not guess mappings or merge Dari/Arabic transliterations automatically.

## 3. Phase 2 implementation checkpoints

| Checkpoint | Scope | Required evidence |
|---|---|---|
| 2.1 | Company profile and migration contract | Explicit AppSettings → core.company/core.company_setting mapping, dry-run/import tooling, idempotency tests |
| 2.2 | Project master hardening | Same-company manager validation, code normalization, status transition rules, audit events, database invariants |
| 2.3 | Project membership and permissions | Authorized member CRUD, role validation, company checks, session-scope refresh behavior, DB-backed isolation tests |
| 2.4 | Cost centers and fiscal dimensions | Complete CRUD/status policy, project default relationships, company checks, admin workflows |
| 2.5 | Project budgets | Concurrency-safe versioning, immutable approved versions, revision/supersede, audit, tests |
| 2.6 | Legacy project-string profiling and review | Read-only extraction, normalized candidate groups, review queue, 100% reviewed status |
| 2.7 | Project-ID backfill and dual-read boundary | Nullable IDs, raw-string retention, resumable idempotent batches, exact row/amount reconciliation |
| 2.8 | Next.js project experience | Project list/detail/create/edit, project selector, membership and budget UI, BFF/API integration |
| 2.9 | Integrated validation and Phase 2 closure | Rust/PostgreSQL CI, frontend CI, project access matrix, migration dry-run report, finance-approved mapping evidence |

## 4. Migration and safety rules

- Keep legacy free-text fields until mapping is reviewed and every dependent workflow is migrated.
- Never automatically merge ambiguous Dari/Arabic spellings or transliterations.
- Preserve each raw source string and source row identity in the mapping audit.
- Use nullable project_id columns first; do not add NOT NULL constraints until finance has reviewed every financial row.
- Unmapped rows must remain explicitly UNASSIGNED and be reported with counts and amounts; do not silently attach them to a demo or overhead project.
- Project IDs must always be company-owned; a project membership must never grant access across companies.
- Do not switch legacy writes to Rust while a legacy writer remains active for the same business event.
- Use isolated PostgreSQL and temporary SQLite fixtures for all tests. Never run import/backfill against the user's runtime or production database during this implementation phase.

## 5. Phase 2 exit gates

Phase 2 is not closed until:

1. Company settings have a tested, idempotent import path from AppSettings.
2. Every distinct legacy project string is extracted and reviewed; ambiguous mappings are approved by an operator.
3. Every in-scope financial row is mapped to a valid company project or explicitly approved UNASSIGNED classification.
4. Project membership is administrable through authenticated APIs and UI, with project-scope tests covering every project-linked route.
5. Budget versions, approvals, revisions, and budget controls are concurrency-safe and auditable.
6. Next.js project administration and selector workflows are usable end-to-end.
7. Full Rust/PostgreSQL and frontend CI pass; no production cutover is performed without a separate approved window.

## 6. Initial implementation decision

Start with 2.3 project membership and 2.2 project master integrity because they are prerequisites for safely using the existing project_scope session model. Then implement 2.1 company profile/import boundaries, followed by budgets and the data-mapping pipeline. Build the UI only against stable, tested API contracts. Production data profiling and actual string mapping remain blocked until a protected legacy snapshot is made available for a read-only dry run.
