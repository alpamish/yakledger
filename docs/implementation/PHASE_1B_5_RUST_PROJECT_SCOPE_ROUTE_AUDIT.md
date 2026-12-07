# Phase 1B.5 — Rust Project-Scope Route Enforcement

**Branch:** `phase1b/auth-security-audit`  
**Status:** Implemented and validated by PostgreSQL-backed Rust CI.  
**Scope:** YakLedger Rust API authorization, project/cost-center dimensions, and company-boundary enforcement. No production deployment or database was changed.

## Outcome

The session project-membership snapshot from Phase 1B.3 is now enforced at the route and query level for project-scoped business records. The implementation also closes a separate cross-company dimension issue: `ProjectScope.all` means all projects in the authenticated company, not arbitrary project IDs across companies.

Reusable helpers in `backend/crates/api/src/auth_ext.rs` now provide:

- Required project authorization with a company-ownership check.
- Optional project/cost-center dimension validation.
- Company-only validation for project/cost-center IDs used by company-wide operations.
- Explicit company-wide project-scope authorization for reports and other unfiltered company aggregates.

Out-of-scope records return NotFound rather than revealing whether another project record exists.

## Route coverage

### Project and cost-center administration

File: `backend/crates/api/src/routes/projects.rs`

- Project list/detail/update and budget operations remain constrained by company and project scope.
- Creating a new project or company-wide cost center requires company-wide project scope.
- Project default cost centers, cost-center parents, and budget-line cost centers are checked against the authenticated company.

### Expenses

File: `backend/crates/api/src/routes/expenses.rs`

- Create validates project membership and company ownership of project/cost-center dimensions.
- List SQL applies the caller's project snapshot and excludes foreign-company project/cost-center references.
- Get and reverse validate the record's full project/cost-center dimensions.
- Project-unassigned/cost-center-only records remain company-wide only; project-scoped users cannot use them as a way around project membership.

### Journals

File: `backend/crates/api/src/routes/journals.rs`

- Create validates every journal line's project and cost-center dimensions.
- List SQL excludes journals with any line outside the caller's project scope. It also excludes journals with project/cost-center references belonging to another company.
- Get and reverse validate every line. A multi-project journal is denied as a whole when any line is outside scope; it is never partially returned.

### Contractor contracts, advances, and claims

Files: `backend/crates/api/src/routes/contractors.rs`, `backend/crates/api/src/routes/claims.rs`

- Contract and advance create/list/get paths enforce project scope and company ownership.
- Advance idempotency replay must match the original project; reusing a key for another project returns Conflict.
- Contractor master records and compliance-document endpoints are company-wide only because those records are shared across projects and contain company-wide contact/compliance information.
- Claim create/list/get and state transitions enforce project scope. Claim project must match its company-owned contract project.
- Claim header, line, and deduction cost-center references are company-validated.
- FIFO advance recovery during claim posting is restricted to open advances for the claim's own project. Advances from another project are not consumed.

### Company-wide modules

The following endpoints fail closed for project-scoped users until their query and mutation paths can enforce project filters consistently:

- Reports
- Payments
- Wallets
- Payroll
- Procurement
- Inventory
- Assets

Accounting master-data mutations also require company-wide project scope. Company-wide operations that accept project/cost-center dimensions validate those IDs against the authenticated company.

This is an intentional interim policy: it prevents company-wide totals or unfiltered records from being exposed to project-scoped users. It is functionally restrictive, not a claim that these modules already support project-level access.

## Regression tests

New database-backed coverage:

- `backend/crates/api/tests/project_scope.rs`
  - Same-company project A cannot read project B expenses, contracts, claims, or journals.
  - Cross-company project and expense records are not visible.
  - Cost-center-only expenses and journals with unassigned/out-of-scope lines are not exposed to project-scoped users.
  - Multi-project journals are denied as a whole.
  - Claim submit, verify, and finance-review transitions cannot mutate another project's claim.
  - Project-scoped users cannot access company-wide contractor master records or create company-wide project/cost-center metadata.
  - Company-wide scope still cannot authorize a project or cost center owned by another company.
- `backend/crates/api/src/routes/claims.rs`
  - FIFO advance recovery returns only advances assigned to the claim's project.

Validation evidence from Rust CI run **47690382659**:

- Workspace metadata and Rust workspace checks passed.
- Native PostgreSQL installed and isolated test database created.
- All SQLx migrations applied.
- Full Rust workspace test suite passed.
- Project-scope route integration tests: 2 passed.
- Project-scoped claim advance-recovery test: 1 passed.
- Project-scope authorization helper tests: 4 passed.

CI: https://github.com/alpamish/yakledger/actions/runs/47690382659

## Remaining limitations and boundaries

- Project-scoped access is intentionally unavailable in the company-wide modules listed above until dedicated project-aware query paths are implemented.
- Cost centers and chart-of-accounts reads remain company-level reference metadata; project-level cost-center visibility is not modeled because cost centers are not project-owned in the current schema.
- This closes the Phase 1B.5 route-scope work; it does not close all of Phase 1B or certify production readiness.
- No production data, secrets, deployment settings, or Docker configuration were changed.
- `main-branch` remains untouched. Do not merge this branch without explicit approval.



## Validation refresh — 2026-12-07

The later Phase 1B security branch changes retain the project-scope guards and regression tests described above. The full Rust CI run [47761811054](https://github.com/alpamish/yakledger/actions/runs/47761811054) passed workspace checks, PostgreSQL setup, all SQLx migrations, and the full Rust workspace/integration test suite, including the project-scope tests.

The company-wide restrictions listed above remain intentional fail-closed behavior. They have not been replaced with project-aware filtering. Phase 1B.5 is closed for the implemented route-scope policy, not for full project-level support across every ERP module.


## Final integrated validation — 2026-12-07

The latest integrated Rust CI run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322) again passed the native PostgreSQL setup, SQLx migrations, both database-backed tests in `tests/project_scope.rs`, the claim advance-recovery test, and the complete Rust workspace suite. Phase 1B.5 remains closed for the documented fail-closed policy.
