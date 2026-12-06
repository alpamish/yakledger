# Phase 1B.5 — Rust Project-Scope Route Audit (Initial)

**Branch:** `phase1b/auth-security-audit`  
**Status:** Audit checkpoint only — implementation remains open.  
**Scope:** Read-only inspection of Rust API route handlers and their project-dimension handling. No runtime code was changed by this audit.

## Executive finding

The Phase 1B.3 session snapshot now loads project memberships fail-closed and constrains them to the authenticated company. That change does **not** automatically enforce the snapshot at each business endpoint. The route audit confirms that at least the expense and journal handlers accept, return, or mutate project-linked data without consistently applying `AuthUser.project_scope`. Company-wide report endpoints also need an explicit policy for users whose access is limited to selected projects.

## Confirmed findings

### 1. Expenses — project scope is not enforced

File: `backend/crates/api/src/routes/expenses.rs`

- `create_expense` accepts `project_id` from the request and inserts it after checking only company-level permission. It does not verify `user.project_scope.allows(project_id)`.
- `list_expenses` treats the optional `project_id` query parameter as a user-selected filter. It does not constrain results to the caller's membership set.
- `get_expense` and `reverse_expense` constrain by company and record ID, but do not check the record's project against the caller's scope.
- A cost-center-only expense has no project ID in this handler, so its effective visibility needs an explicit dimension policy rather than an assumed project check.

### 2. Journals — project scope is not enforced

File: `backend/crates/api/src/routes/journals.rs`

- `create_journal` accepts project IDs independently on each journal line and posts them without checking the caller's project scope.
- `list_journals` applies the optional project query as a filter but does not limit returned journals to projects the caller may access. Journals with lines across multiple projects require careful treatment: a journal must not be returned if doing so exposes lines from an inaccessible project.
- `get_journal` and `reverse_journal` load/post by company and journal ID without a project-scope check.

### 3. Financial reports — scope policy is unresolved

File: `backend/crates/api/src/routes/reports.rs`

- Trial balance, income statement, balance sheet, project P&L, general ledger, KPIs, and subledger reconciliation are currently called with company ID and date/account filters only.
- For a user with membership in only a subset of projects, company-wide totals can reveal financial information outside their project scope.
- This audit does not assume that every report should be project-filtered. The policy must be explicit: either these endpoints require a company-wide reporting permission, or the accounting/report query layer must accept and enforce project scope. Do not silently return company-wide figures to project-scoped users.

### 4. Existing project route helper is a useful pattern, but not universal

File: `backend/crates/api/src/routes/projects.rs`

- `scoped_project` checks company ownership and `project_scope.allows(project_id)`, returning NotFound for out-of-scope projects.
- Project detail, update, and budget operations use this helper.
- Other project-linked route modules must be audited individually; this helper's existence does not establish that they use it.

## Required implementation approach

1. Establish reusable authorization helpers for:
   - a required project ID;
   - optional project dimensions, including the chosen behavior for null project IDs and cost-center-only records;
   - validating every project ID in multi-line commands;
   - loading a record by ID only when its project is within the caller's scope.
2. Apply scope restrictions to list queries in SQL, not by filtering a page of results after retrieval.
3. For multi-project journals and similar aggregates, avoid returning partial documents that disclose inaccessible lines. Deny the whole document unless the caller has access to every project represented, or define a documented redaction model.
4. Protect create, update, reverse, approve, and delete/mutate paths—not just GET endpoints.
5. Define report authorization explicitly. Company-wide reports must require an appropriate company-wide permission; otherwise pass project scope into the accounting query layer.
6. Add database-backed regression tests for same-company cross-project access, cross-company IDs, multi-project documents, empty project scope, and global-scope users.

## Important constraints

- This is not a complete audit of all route modules. Payments, wallets, contractors, claims, payroll, procurement, inventory, assets, and cost-center-linked paths remain to be inspected.
- The audit does not certify Phase 1B security or production readiness.
- Keep `main-branch` untouched. Do not merge this branch.
