# Phase 0 — Authentication, Permissions, and Project Access Audit (Checkpoint 6)

**Repository:** alpamish/yakledger  
**Application source ref reviewed:** main-branch  
**Planning branch:** planning/master-development-plan  
**Audit type:** Static source inspection; no application files changed.

## 1. Executive summary

The application currently has two authorization systems:

- Legacy Next.js routes authenticate Bearer JWTs, reload the user from Prisma, check the legacy role/permission catalog and per-user overrides, and rely on route-specific record-access scopes.
- Rust routes authenticate server-side session cookies, construct an AuthUser with permissions and project membership, and use route-level require checks.

Company isolation is not the same as project authorization. Rust computes project membership, but the earlier scan of 14 business route modules found project_scope/scoped_project usage only in projects.rs. Targeted reinspection confirms that several financially sensitive routes query by company and optional project filter without checking membership. This is a P0 authorization gap candidate for restricted-project users. It is a source-level finding, not a live exploit reproduction.

Do not expose restricted-project users to the Rust API until project authorization is consistently enforced and tested.

## 2. Authentication systems

### 2.1 Legacy Next.js

Inspected:
- src/lib/auth.ts
- src/lib/auth-middleware.ts
- src/lib/permissions.ts
- src/lib/bff-auth.ts
- src/app/api/auth/login/route.ts
- src/app/api/auth/me/route.ts

Observed:
1. generateToken signs JWTs using JWT_SECRET, but falls back to the hard-coded literal yakhshi-ledger-secret-key-2024 when the environment variable is absent.
2. JWT expiry is seven days.
3. getAuthenticatedUser accepts a Bearer token, verifies it, then reloads the user from Prisma and uses the current database role. It does not trust the role embedded in the JWT for authorization.
4. requirePermission returns 401 when unauthenticated and 403 when the permission is missing.
5. Role ADMIN bypasses permission checks. Other roles use resolved role permissions and per-user overrides.
6. Role permission results are cached in a process-local map keyed by role name. Direct overrides are queried separately.
7. The login adapter calls Rust login, forwards Rust session cookies, and also mints a legacy JWT for transition-era clients. The token is returned as data.token and set as auth_token.
8. The inspected legacy auth middleware reads the Authorization Bearer header; it does not directly authenticate using the Rust yl_at cookie.

Risks:
- **P0:** Remove the hard-coded JWT secret fallback. Production startup must fail if JWT_SECRET is absent or weak. Rotate any previously shared fallback secret and invalidate tokens signed with it.
- **P1:** Define one supported authentication contract. Do not assume Rust HttpOnly cookies authenticate direct legacy /api routes.
- **P1:** Test login, refresh, logout, expiry, role changes, permission revocation and token invalidation across both stacks.
- **P1:** Reconcile the seven-day JWT expiry with the legacy cookie helper's fifteen-minute Max-Age and the client token-storage behavior.
- **P2:** Define cache invalidation behavior when role permissions change at runtime.

### 2.2 Rust sessions

Inspected:
- backend/crates/core/src/session.rs
- backend/crates/api/src/auth_ext.rs
- backend/crates/api/src/auth/mod.rs

Observed:
1. Rust sessions use random 256-bit tokens; only a BLAKE3 hash is stored in core.session.
2. Validation checks token hash, revoked_at IS NULL and expires_at > now().
3. Effective permissions are role grants plus direct GRANT overrides minus DENY overrides.
4. AuthUser::has_permission allows super admins, explicit permission codes or wildcard *.
5. CurrentUser is extracted from an AuthUser inserted into request extensions; route handlers use require.
6. /auth/me exposes effective permissions and project-scope metadata.
7. Project membership is loaded from projects.project_member by user_id. The query uses unwrap_or_default(), so a database lookup failure silently becomes an empty project scope.

Risks:
- Verify every Rust route is behind session-validation middleware and test it.
- Do not suppress project-membership database errors. Fail with an observable internal error rather than masking the outage as an empty scope.
- Verify membership rows are company-consistent, preferably through schema constraints and company-aware joins.

### 2.3 Refresh and logout lifecycle

Checkpoint 2 previously identified that refresh revocation errors were ignored before creating the replacement session and that rotation was not atomic. Treat this as unresolved. Required tests: concurrent refresh, old-token replay, revocation failure, logout, and family-wide revocation after reuse.

## 3. Legacy permission and record-scope model

### 3.1 Permission checks

src/lib/permissions.ts provides:
- Authentication before permission evaluation.
- ADMIN bypass.
- Role-derived permissions and per-user allow/deny overrides.
- A fallback to role permissions when a matching permission catalog row does not exist.

The client UI's displayed permission state is not enforcement. Every API handler must enforce permissions server-side.

### 3.2 Record scopes

src/lib/access-control.ts provides:
- buildAccessScope: creator-owned records or explicitly granted record IDs.
- buildViewScope: creators can see their records at any approval status; granted records are visible only when approved.
- buildListScope: approval entities show creator records and approved/rejected shared records.
- buildAggregateScope: only approved records contribute to approval-entity financial aggregates.
- canViewRecord and canManageRecord: owner/admin/grant checks, with edit grants required for management.

Important limitations:
1. These are creator/grant record scopes, not project membership checks. They do not prove that the user belongs to the record's project.
2. recordAccess is queried by entity and user; tenant isolation still depends on the handler's base query being company-scoped.
3. These helpers are not automatic middleware. Every list, detail, aggregate, export, update, delete and workflow action must apply the correct scope.
4. ENTITY_CONTENT_PERMISSION intentionally grants broad visibility for selected reference entities. Confirm only trusted roles receive those permissions.
5. Admin list semantics for approval entities exclude pending records from ordinary lists; pending approval queues need separately controlled endpoints.

### 3.3 Representative legacy handlers

- src/app/api/expenses/route.ts GET checks expenses:view, builds buildListScope(user, "expense"), and applies withScope.
- src/app/api/payroll/route.ts GET checks employees:payroll:view, builds an employee access scope and limits the payroll query to scoped employee IDs.
- src/app/api/contractor-claims/route.ts GET checks contractors:claims:view and nests contractor scope into the claim query.
- src/app/api/wallets/route.ts checks wallets:view and delegates visibility to wallet service methods; those service methods require separate review.

Legacy access is therefore domain-dependent. The existence of shared helper functions does not prove every legacy endpoint applies them.

## 4. Rust project-scope model

### 4.1 Scope construction

Rust AuthUser contains company_id, permissions, is_super_admin and project_scope = { all, ids }.

The session code sets all=true only for super admins or users whose permission set contains *. Other users receive project IDs from projects.project_member.

The source comment refers to a global view permission, but the implementation checks only super-admin status or wildcard *. If a named permission is meant to grant company-wide project access, the comment and implementation disagree. Define the intended global-access permissions explicitly.

### 4.2 Enforcement gap

The earlier Checkpoint 2 scan found project_scope/scoped_project references only in routes/projects.rs across 14 business route modules. This checkpoint rechecked representative handlers:

| Rust route family | Permission check | Data filter observed | Project scope check observed |
|---|---|---|---|
| Projects / budgets | projects permissions | Company + membership-filtered project IDs; budget actions call scoped_project | Yes |
| Expenses | expenses:view / expenses:manage | Company; optional project_id filter | No |
| Payments | payments:view / payments:manage | Company; related entities and dimensions | No shared guard observed |
| Wallets | wallets:view / wallets:manage | Company and wallet IDs | No project membership guard observed |
| Contractors / contracts / advances | contractors:view / contractors:manage | Company and project dimensions | No guard observed |
| Claims | granular contractors.claim.* | Company; optional project filter on list | No guard observed |
| Payroll | payroll:view / payroll:manage and action permissions | Company; employee/run identifiers | No guard observed |
| Inventory | inventory:view / inventory:manage | Company; warehouse/item dimensions | No guard observed |
| Assets | assets:view / assets:manage and lifecycle permissions | Company and asset dimensions | No guard observed |
| Procurement | suppliers:* / procurement:* | Company; PO, receipt, invoice and project dimensions | No guard observed |
| Reports | reports:view | Company and date ranges; project P&L is company-wide | No project scope filter observed |
| Journals | accounting permissions | Company and optional project filter | No guard observed |

A query filtered by company_id and caller-supplied project_id is not sufficient: a user may request another project in the same company unless the handler checks project_scope.allows(project_id) or applies the allowed project ID set. An omitted project filter can also expose all company projects.

### 4.3 Financial reports

The inspected Rust trial balance, income statement, balance sheet, general ledger, KPI and reconciliation handlers require reports:view and pass company_id plus date filters to report services. Project P&L also aggregates company-wide and has no project-scope argument.

This may be intended for company-wide finance roles. The permission model must distinguish company-wide finance access from restricted-project access. Until then, do not grant reports:view to restricted-project users if project confidentiality is required.

## 5. Permission-code alignment

The two permission catalogs are not obviously equivalent:
- Legacy examples: expenses:view, expenses:create, wallets:view, employees:payroll:view, contractors:claims:view.
- Rust examples: expenses:view, expenses:manage, wallets:view, payroll:view, payroll:manage, contractors.claim.view, contractors.claim.create, procurement:approve, accounting:post.

Examples of naming divergence include employees:payroll:view vs payroll:view and contractors:claims:view vs contractors.claim.view.

A migration without a reviewed crosswalk can deny legitimate users or grant broader Rust permissions than intended. Create an explicit action-level mapping. Unknown permission codes must never default to allow.

## 6. Severity-ranked findings

### P0 — block production exposure for restricted-project users

**SEC-01: Rust project scope is computed but not consistently enforced.**  
Project membership is loaded into AuthUser, but reviewed business routes mostly query by company only. Expenses, payments, wallets, contractors/claims, payroll, inventory, assets, procurement and reports require systematic enforcement. A user with module permission may access records associated with another project in the same company. Source-level gap; not live-reproduced.

**SEC-02: Legacy JWT signing secret has a hard-coded fallback.**  
If JWT_SECRET is missing, tokens are signed with a known source-code literal. Production configuration must reject missing/weak secrets, rotate the secret and revoke old tokens.

### P1 — resolve before API migration

**SEC-03: Dual authentication and permission catalogs can diverge.**  
Legacy Bearer JWT + Prisma roles/overrides and Rust HttpOnly session + Rust role grants/overrides are separate authorities. Establish one identity/permission authority or a formally tested synchronization layer.

**SEC-04: Rust project-membership lookup suppresses database errors.**  
unwrap_or_default() converts query failures into empty membership. This is fail-closed for access but masks outages. Propagate an internal error and log it.

**SEC-05: Permission vocabulary differs.**  
Legacy and Rust names differ for payroll and contractor claims. A versioned crosswalk is required before routing features to Rust.

**SEC-06: Legacy record scopes depend on handler implementation.**  
The helpers are not automatic. Every endpoint must apply the appropriate scope to list, detail, export, aggregate, mutation and workflow actions.

### P2 — harden and verify

**SEC-07: Company-wide project access policy is ambiguous.**  
Comments mention a global view permission, but implementation grants all projects only to super admins or wildcard holders. Define intended roles and permissions.

**SEC-08: Role-permission cache has no visible invalidation.**  
Confirm whether runtime permission edits are supported; otherwise document restart/invalidation requirements.

**SEC-09: Wallet visibility is delegated to service methods.**  
Verify list, detail, transaction, transfer, funding and reimbursement enforce wallet ownership/assignment and company boundaries consistently.

## 7. Required authorization contract

Adopt one policy contract across both implementations:

1. Tenant boundary: every query is constrained by authenticated company; request IDs are not authorization.
2. Project boundary: allow company-wide access only to explicitly authorized roles; otherwise require project membership. Define unassigned-record policy.
3. Multi-project records: validate every project ID and referenced dimension in the same company.
4. Create: reject project IDs outside the caller's scope.
5. List/search/export/aggregate: restrict rows before pagination, totals, exports and dashboards.
6. Detail: return a consistent not-found response for out-of-scope records.
7. Update/delete/workflow: re-check persisted record scope and changed dimensions inside the transaction.
8. Cross-module references: verify access to referenced contractors, contracts, employees, wallets, warehouses, suppliers, assets, claims and payroll runs.
9. Company-wide finance: define explicit permissions for cross-project ledgers and reports.
10. Audit sensitive mutations with actor, company, project, operation, target and authorization outcome.

## 8. Mandatory security test matrix

Use an isolated database with:
- Company A / Projects A1 and A2;
- Company B / Project B1;
- Admin A;
- User A1 assigned only to A1;
- User A2 assigned only to A2;
- Company-wide finance user, if policy permits;
- User with no project memberships;
- User with a direct permission deny.

For every module, verify:
- A1 user can read/write permitted A1 records.
- A1 cannot list, fetch, update, reverse, approve, post, delete or export A2 records.
- A1 cannot access Company B records even with known IDs.
- A1 cannot create records in A2 or B1.
- Unassigned records follow an explicit policy.
- Filters, pagination totals, dashboards, CSV exports and reconciliation outputs do not leak inaccessible rows.
- Changing project_id cannot move a record across scope without authorization.
- Missing permission returns 403; absent/expired/revoked session returns 401.
- Permission revocation and role changes follow the documented cache/session policy.
- Concurrent refresh, replay and logout invalidation work correctly.

Minimum route coverage: expenses, payments, wallets, contractors/contracts/advances/claims, payroll, inventory, assets, procurement, journals and every report/reconciliation endpoint.

## 9. Remediation sequence

1. Do not expose Rust routes to restricted-project users until project scope is enforced.
2. Remove the JWT secret fallback and add startup validation.
3. Define project visibility, unassigned-record policy and company-wide finance roles.
4. Implement reusable Rust helpers to authorize one or many project IDs, filter list/report queries, and validate persisted record scope before detail/mutation.
5. Apply those helpers across all Rust route families and report services.
6. Audit all legacy handlers/services for equivalent policy.
7. Create the permission crosswalk and align identity authority.
8. Add the two-company/two-project adversarial test suite before endpoint migration.
9. Add CI security gates for route authorization coverage.

## 10. Audit limitations and closeout

This is a static source audit against main-branch. No local checkout, live API calls, database inspection, runtime exploit test, browser session or test suite was executed. Findings describe source-level gaps and high-risk patterns, not confirmed production incidents. Route coverage is based on the earlier 14-module Rust scan plus targeted reinspection of representative handlers and legacy access-control helpers. A complete per-handler authorization inventory and automated adversarial test run remain required.

**Checkpoint 6 recommendation:** Do not begin feature migration or production rollout for restricted-project users until SEC-01, SEC-02, SEC-03 and the mandatory test matrix have an accepted remediation plan.
