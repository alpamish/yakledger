# YakLedger Phase 0 — Deep Audit Checkpoint 2

**Repository:** alpamish/yakledger  
**Audited branch:** main-branch  
**Audited commit:** b3bf8a57baa162ffc1fb71cbf2605afae015559a  
**Planning branch:** planning/master-development-plan  
**Audit type:** Read-only static source review  
**Status:** Additional high-priority findings; runtime verification still required

---

## 1. Executive summary

The second audit pass inspected all 14 Rust business route modules, the session/authentication implementation, accounting posting/reversal, project membership handling, contractor claims, and the relevant PostgreSQL migrations.

The backend has sound foundations in several areas: permission checks are present in route handlers, most business queries are company-scoped, journal entries are protected by a database uniqueness constraint for source identity, journal posting validates double-entry balance, and reversals lock the original journal row.

However, the review identified three high-priority cross-cutting problems and two concrete financial-integrity defects:

1. Project membership scope is not applied in the inspected business route modules outside project routes.
2. Access and refresh cookies carry the same bearer token, and refresh rotation ignores revocation errors.
3. Multiple partial retention releases reuse the same journal source identity.
4. A contractor claim's project is not checked against the contract's project.
5. Financial source idempotency is protected against duplicate rows by a unique index, but concurrent duplicate attempts may surface as a database error rather than a successful replay.

These findings warrant isolated tests before any production change.

## 2. Project-scope enforcement audit

### Evidence

- backend/crates/core/src/session.rs constructs AuthUser.project_scope from projects.project_member.
- The project route module defines scoped_project, which checks company ownership and user.project_scope.allows(project_id).
- The projects route module calls that helper for project-specific operations.
- A scan of the 14 Rust route modules found project-scope references only in projects.rs (3 occurrences; helper definition and uses). The other 13 modules had no project_scope or scoped_project references.
- Expense list/detail queries are company-scoped, but do not constrain returned rows to the caller's project membership.
- Project P&L and general-ledger reports pass company ID and date filters to accounting report services without passing project scope.
- Inventory, assets, payroll, contractor, procurement and wallet routes carry project dimensions in their data model or request/query fields but do not call the shared project-scope guard.

### Assessment

**Severity: Critical before exposing restricted-project users to production data.**

Company scoping prevents cross-company access, but it does not implement project-level confidentiality inside one company. The session model computes a user's allowed project IDs, but the business route modules do not consistently enforce them.

This is a source-level authorization gap. A live exploit has not been reproduced because the application and database were not executed.

### Required implementation design

Create one reusable project authorization layer, with explicit helpers for:

- require_project_access(user, project_id)
- require_optional_project_access(user, Option<project_id>)
- require_cost_center_access(user, cost_center_id)
- filter_project_scope(user) for list and report queries

The helper must distinguish:
- super-admin/global-scope users;
- users with explicit project membership;
- users with no project membership;
- records that are intentionally company-wide and have no project.

Do not silently treat project_id = NULL as permission to see all projects. Define and test the policy.

Apply the guard to:
- list and detail endpoints;
- create and update endpoints;
- journal line dimensions;
- expense, payment, inventory, asset and payroll dimensions;
- contractor contracts, advances, claims and claim deductions;
- procurement documents and supplier invoice dimensions;
- reports, KPIs, reconciliation exports and CSV downloads;
- reversals and bulk operations.

### Acceptance tests

Create at least two projects (A and B), two restricted users (A-only and B-only), and one global-scope administrator.

For every module:
- A-only cannot list or read B records;
- A-only cannot create or update a record with project B;
- A-only cannot reverse a B record;
- A-only cannot obtain B totals through a report, KPI or export;
- B-only cannot access A;
- global admin can access both;
- company-wide unassigned records follow a documented explicit policy.

## 3. Authentication and refresh-token review

### Confirmed design issue: same token used for access and refresh

Files: backend/crates/api/src/auth/mod.rs, backend/crates/api/src/middleware.rs, backend/crates/core/src/session.rs.

At login:
- session::create_session creates one token and stores one hash.
- The same token is placed in the access cookie and the yl_rt refresh cookie.
- The server-side session row expires at refresh_token_ttl.
- The access cookie's browser Max-Age is set to session_ttl.

The auth middleware validates the access cookie against the session row's expiry. Browser cookie expiry is not an independent server-side access-token expiry. A copied access token can therefore be replayed directly as a bearer cookie until the longer server-side refresh-session expiry, unless another control blocks it.

At refresh:
- the refresh token is looked up by its token hash;
- the old session is revoked;
- a new session token is created;
- that new token is again placed in both cookies.

**Severity: High.**

### Confirmed refresh rotation reliability issue

The refresh handler calls session::revoke_session(...).await but discards its result, then creates the new session. If revocation fails, the old session can remain valid while the new one is issued. The old token is not marked revoked, so the reuse-detection branch will not identify that old token as a replay.

The revocation and replacement are also separate database operations rather than one atomic transaction. Concurrent refresh requests may both observe the old session as active before either revokes it.

**Severity: High.**

### Required design

- Use independent access and refresh credentials.
- Access token/session must expire server-side at the short access TTL.
- Refresh token must be accepted only by the refresh endpoint, never by ordinary API middleware.
- Rotate refresh credentials atomically in one transaction, with conditional revocation/locking.
- Never ignore revocation failure.
- Ensure concurrent refresh requests result in exactly one successful rotation.
- Preserve refresh-family reuse detection and revoke the family on confirmed reuse.
- Review logout, password reset, user deactivation, session listing and administrator revocation.

### Acceptance tests

1. Access token expires server-side after access TTL even if copied and manually replayed.
2. Refresh token cannot authenticate ordinary API requests.
3. Successful refresh invalidates old refresh token and issues distinct new access/refresh tokens.
4. Concurrent refresh attempts result in one winner and no two valid descendants.
5. Simulated revocation failure creates no replacement session.
6. Reuse of a revoked refresh token revokes its family.
7. Logout and administrator revocation invalidate expected sessions.

## 4. Contractor retention-release defect

File: backend/crates/api/src/routes/claims.rs, release_retention  
Accounting helper: backend/crates/accounting/src/posting.rs  
Schema: backend/migrations/0003_accounting.sql, backend/migrations/0007_contractors.sql

### Source behavior

The retention release endpoint accepts a positive partial amount, checks the amount against the claim's remaining held retention, and supports repeated releases.

Each call builds the same accounting source identity:
- source_type = RETENTION_RELEASE
- source_id = claim.id

The accounting post function treats (company_id, source_type, source_id) as an exactly-once source. If a journal already exists for that identity, it returns the existing journal instead of posting another one.

The first partial release therefore posts a journal for the first amount. A later partial release can receive that same existing journal ID, insert a new retention-release subledger row for the new amount, and increment retention_released_minor, without creating the second corresponding journal.

The migration defines a unique constraint on (company_id, source_type, source_id) for journal entries, while the retention-release table allows multiple rows for one claim and has no unique journal ID constraint.

### Impact

The retention subledger can increase by more than the amount released in the general ledger. This can cause a mismatch between retention payable and contractor payable, and the reconciliation report may not agree with the claim's release history.

**Severity: High — concrete source-level financial-integrity defect.**

### Required fix

Give each retention-release event its own stable source identity, ideally using the newly created retention_release.id or a generated event ID. The event identity must be known before posting, and the row plus journal must be created in the same transaction. Add a unique idempotency key per release request so retries replay the same release event rather than create another release.

Do not simply change the source type to include a timestamp; retries must still map to the same event.

### Acceptance test

For a claim with AFN 10,000 retained:
- release AFN 2,000;
- release AFN 3,000;
- retry the second release using its same idempotency key;
- verify exactly two distinct release journals exist;
- verify subledger released total is AFN 5,000;
- verify retention payable is reduced by AFN 5,000 and contractor payable increased by AFN 5,000;
- verify retry did not change any balance;
- reverse a release using the approved correction process and reconcile all balances.

## 5. Contractor claim project/contract mismatch

File: backend/crates/api/src/routes/claims.rs  
Schema: backend/migrations/0007_contractors.sql

The contract table has a required project_id. In create_claim, the handler fetches only contractor_id and retention_percent from the selected contract, then inserts the caller-supplied payload.project_id into the claim.

The handler does not compare the supplied project with the contract's project. The claim table also stores its own project ID.

### Impact

A claim may be created against Project B while referencing a contract belonging to Project A. The posted journal uses the claim's project ID for accounting dimensions. This can misstate project costs and contractor payable reporting even though the contract itself belongs to another project.

**Severity: High — concrete source-level data-integrity gap.**

### Required fix

- Fetch the contract's project ID.
- Require claim project ID to equal the contract project ID unless a formally approved cross-project contract model exists.
- Enforce caller access to the project.
- Validate cost center belongs to the same company and project.
- Prefer database constraints where feasible so invalid associations cannot be inserted by another code path.

### Acceptance tests

- Contract on Project A + claim on Project B is rejected.
- Contract on Project A + claim on Project A succeeds for an authorized user.
- User restricted to Project B cannot create a claim on Project A.
- Cost center from another project is rejected.
- Claim posting preserves the contract's project dimension.

## 6. Accounting posting and reversal findings

### Positive controls confirmed

- backend/migrations/0003_accounting.sql has a unique constraint on (company_id, journal_no) and (company_id, source_type, source_id).
- Journal-entry database triggers guard posted entries against ordinary mutation/deletion.
- yl_accounting::posting::post rejects empty source types, fewer than two lines, negative amounts, invalid debit/credit direction, missing dimensions, unbalanced totals and invalid accounts/periods.
- The posting helper operates on the caller's database connection, allowing business document and journal writes to share a transaction.
- The reversal helper locks the original journal row with FOR UPDATE, checks it is still POSTED, checks for an existing reversal, creates equal-and-opposite lines, marks the original REVERSED and records an audit event.
- The reversal handler and inspected expense/payment/claim routes wrap business reversal work in a transaction.

### Remaining risks to verify

1. Concurrent source replay: posting first checks for an existing source journal, then inserts. The database unique constraint prevents duplicate journal rows, but concurrent duplicate requests can race and one may receive a unique-constraint error rather than the original successful result. Add a concurrency test and translate unique conflicts into a safe idempotent replay.
2. Request identity: the journal source uniqueness key is a domain source identity, not a general HTTP request idempotency mechanism. Each business endpoint still needs an explicit retry contract.
3. Project and cost-center dimensions: the accounting helper validates accounts and balanced amounts, but the inspected API handlers do not consistently validate that project/cost-center IDs belong to the user's allowed scope.
4. Subledger reversal: each module must reverse its own subledger effects in the same transaction as the journal. Expense and payment examples do this; every route requires equivalent review.
5. Retention partial release: see D2-04 above; current source identity is not event-specific.

### Acceptance

- Same source replay returns the same posted journal.
- Concurrent duplicate post produces exactly one journal and a deterministic idempotent response.
- A source cannot be posted twice with changed amount/content under the same identity without an explicit conflict.
- Reversal is exactly once under concurrency.
- Every financial module reconciles its subledger to the GL after post and reversal.

## 7. Route authorization scan

The 14 Rust business route modules generally call require(user, permission) in their public handlers. This is a positive foundation. However, a module permission such as expenses:view is not a substitute for project membership enforcement.

The source scan found project_scope references only in projects.rs among the business route modules. A permission-only review would therefore miss the project-scope gap.

The next source-audit pass should also verify:
- every path ID is fetched with company ID;
- child rows are fetched through a parent already validated for company;
- cost center and account IDs are company-bound;
- user-supplied project IDs are authorized;
- update/reversal endpoints lock records before state transitions;
- all mutating actions have audit records.

## 8. Updated priority register

| ID | Finding | Priority | Confidence |
|---|---|---:|---|
| D2-01 | Project membership scope absent from most business route modules | P0 | Strong source evidence; runtime reproduction pending |
| D2-02 | Same token used for access and refresh; server validates refresh-length session | P0 | Confirmed source behavior |
| D2-03 | Refresh rotation ignores old-session revocation errors and is not atomic | P0 | Confirmed source behavior |
| D2-04 | Partial retention releases reuse one journal source identity | P0 | Confirmed source-level accounting defect |
| D2-05 | Claim project is not validated against contract project | P0 | Confirmed source-level data-integrity gap |
| D2-06 | Concurrent accounting source replay may return unique-constraint error | P1 | Inferred race from source + DB constraint; concurrency test required |
| D2-07 | Cost-center/project/account dimension ownership needs consistent validation | P1 | Strong source evidence; full endpoint matrix pending |
| D2-08 | Project membership query silently defaults to empty list on database error | P2 | Confirmed source behavior; fail-closed but obscures failure |

## 9. Required implementation sequence after audit approval

Do not fix all findings in one broad task. Suggested order:

1. SEC-01: design and implement separate access/refresh credentials and atomic refresh rotation.
2. SEC-02: implement central project-scope guard and negative tests across all modules.
3. FIN-01: fix retention-release event identity and add multi-tranche/retry/reversal tests.
4. FIN-02: enforce contract-project/claim-project/cost-center consistency.
5. FIN-03: test concurrent source posting and return deterministic idempotent responses.
6. DATA-01: complete company/project ownership validation for every foreign key and dimension accepted by APIs.

Each task requires a short plan, isolated database tests, focused diff review, a separate commit and a checkpoint report. Do not run destructive migrations or modify production data.

## 10. Audit boundary

This report is based on GitHub source inspection at the exact commit stated above. No application server, local database, automated test suite, migration, or production environment was executed. These findings require isolated local reproduction and regression tests before a fix is merged.

**Checkpoint status:** source review has identified P0 issues. Phase 0 remains open until local verification and the route/data-ownership matrices are complete.
