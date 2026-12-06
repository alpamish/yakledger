# Phase 1B.1 — Authentication and Project-Scope Security Audit

**Status:** AUDIT COMPLETE — no security code changed  
**Branch:** `phase1b/auth-security-audit`  
**Base:** `phase1a/engineering-foundations`  
**Scope:** Current-source review of legacy JWT secret handling and Rust project-scope enforcement. This is a source audit, not a penetration test or runtime certification.

## 1. Executive summary

The current branch still contains a critical legacy JWT configuration flaw and a project-scope enforcement gap in the Rust API.

- **Critical — legacy JWT signing secret has a hard-coded fallback.** `src/lib/auth.ts` sets `JWT_SECRET` to `process.env.JWT_SECRET || "yakhshi-ledger-secret-key-2024"`. Both token creation and verification use this value. Missing deployment configuration therefore does not fail closed.
- **High — project scope is not consistently applied to project-linked business data.** The Rust session loader builds `AuthUser.project_scope`, and the projects module uses it for project listing and individual project reads/updates. However, representative operational routes such as expenses and payments apply company filters and permissions without applying the user's project scope to list/detail/write operations.
- **High — project membership lookup errors are silently converted into an empty scope.** `backend/crates/core/src/session.rs` uses `.unwrap_or_default()` on the project-member query. This is fail-closed for visibility in that request, but it hides database/permission infrastructure errors and makes an outage look like a user with no project assignments.
- **Important — legacy and Rust authentication remain simultaneously active.** Next.js login proxies to Rust session auth but also mints a legacy JWT for older routes. The same JWT helper is used by legacy route auth and BFF token validation. Secret remediation must therefore account for all consumers and a safe token cutover.
- **Important — BFF routing uses raw prefix matching.** `src/app/api/bff/[...path]/route.ts` routes with `pathSegments.startsWith(prefix)`; this needs segment-aware matching and explicit boundary tests, but is outside the two primary fixes in this audit checkpoint.

## 2. Evidence — legacy JWT fallback

### Current implementation

File: [src/lib/auth.ts](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/src/lib/auth.ts)

The module-level constant resolves the secret as:

```ts
const JWT_SECRET = process.env.JWT_SECRET || "yakhshi-ledger-secret-key-2024";
```

`generateToken` signs with this constant and `verifyToken` verifies with the same constant. There is no fail-fast check for missing or weak `JWT_SECRET` in this module.

### Active consumers / transition path

- [src/app/api/auth/login/route.ts](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/src/app/api/auth/login/route.ts) authenticates through Rust, then mints a legacy token with `generateToken` and sets the `auth_token` cookie for transition-era clients.
- [src/lib/auth-middleware.ts](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/src/lib/auth-middleware.ts) extracts a Bearer token and calls `verifyToken`.
- [src/app/api/bff/[...path]/route.ts](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/src/app/api/bff/[...path]/route.ts) calls `verifyToken` on the Rust access-cookie value before forwarding it to legacy routes. This is a compatibility concern: Rust's cookie token is a random server-side session token, not a JWT signed by the legacy secret. The BFF should not use the legacy JWT verifier as a Rust session validator.
- [src/lib/bff-auth.ts](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/src/lib/bff-auth.ts) documents the parallel cookie/session and short-lived legacy-token migration model.

### Risk

Anyone who knows the fallback string can forge legacy JWTs accepted by code paths that call `verifyToken`, unless the deployment has a separately configured `JWT_SECRET`. The repository does not establish that production currently omits the environment variable, so actual deployment exposure is **not confirmed**; the unsafe fallback itself is confirmed.

### Required remediation design

1. Replace fallback resolution with a shared server-only configuration function that throws at startup/module initialization if `JWT_SECRET` is absent or below a documented minimum strength.
2. Validate the secret once, consistently for signing and verification; never silently downgrade to a default.
3. Inventory every `generateToken` / `verifyToken` consumer before rollout.
4. Plan explicit invalidation/rotation of legacy tokens signed with the fallback. Do not retain the known secret as a compatibility fallback.
5. Keep Rust opaque session-token validation separate from legacy JWT validation. The BFF must forward Rust session cookies to Rust without trying to validate them as JWTs.
6. Add tests proving missing/weak configuration fails closed and forged tokens signed with the historical fallback are rejected after cutover.

## 3. Evidence — project-scope enforcement

### Scope construction

File: [backend/crates/core/src/session.rs](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/backend/crates/core/src/session.rs)

`AuthUser` carries `company_id`, permissions, and `ProjectScope`. During `validate_session`, project scope is built from `projects.project_member` using `user_id`; super admins and users with wildcard permission receive `all = true`. The membership query ends in `.unwrap_or_default()`, suppressing database errors.

### Enforcement present in the projects module

File: [backend/crates/api/src/routes/projects.rs](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/backend/crates/api/src/routes/projects.rs)

- Project listing branches on `project_scope.all`; otherwise it filters IDs using `id = ANY(project_scope.ids)`.
- A `scoped_project` helper checks `project_scope.allows(project_id)` after the company-scoped lookup.
- Individual project read and update handlers call this helper.

This is useful enforcement but is local to the projects module; it is not a shared policy applied automatically to every business route.

### Gaps observed in operational routes

- [backend/crates/api/src/routes/expenses.rs](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/backend/crates/api/src/routes/expenses.rs): `list_expenses` filters by `company_id`, dates, optional caller-supplied `project_id`, and status. It does not intersect results with `user.project_scope.ids`; omitting the project filter can return expenses across all projects in the company. The single-record read and reversal paths also use company + expense ID without a project-scope check.
- [backend/crates/api/src/routes/payments.rs](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/backend/crates/api/src/routes/payments.rs): payment creation accepts an optional `project_id`; the reviewed create/list/read paths are company-scoped but do not consistently validate the project against the caller's project scope. Payment allocations can target other business records, so their target project and the supplied payment dimensions need authorization validation as part of the same transaction.
- [backend/crates/api/src/routes/inventory.rs](https://github.com/alpamish/yakledger/blob/phase1b/auth-security-audit/backend/crates/api/src/routes/inventory.rs): warehouses carry optional `project_id`; list/detail/create/update/stock movement paths need a consistent policy for project-bound warehouses and moves. The reviewed list queries use company scope, not the caller's project scope.

These are concrete examples, not a complete route-by-route inventory. Phase 1B.2 must enumerate every route and every project-bearing foreign key before implementation.

### Risk

A user with a restricted project assignment may still access project-linked operational records in their company through routes that check module permission and company ID but do not enforce project membership. Company isolation alone is not equivalent to project isolation.

### Required remediation design

1. Define one reusable authorization API in the Rust core/API boundary: authorize one project, authorize optional project dimension, and build SQL scope predicates for project-scoped lists.
2. Enforce scope in SQL for list/report queries, and before all reads, updates, reversals, postings, and allocation writes for individual records.
3. Validate project IDs, cost centers, warehouses, and allocation targets against the same company and project scope inside the write transaction.
4. Decide explicitly how company-wide records with `project_id IS NULL` behave for restricted users; do not silently treat NULL as global access.
5. Do not rely on frontend filtering or on a caller-provided `project_id` as authorization.
6. Change membership-query failure handling to propagate an internal error (or otherwise fail closed with observable diagnostics), not silently pretend the user has no memberships.
7. Add adversarial tests with two companies and multiple projects: cross-project list, direct ID read, update, reverse/post, report aggregates, null-project records, cost-center mismatch, warehouse mismatch, and allocation target mismatch.

## 4. Phase 1B.1 findings register

| ID | Severity | Finding | Status |
|---|---|---|---|
| AUTH-01 | Critical | Hard-coded legacy JWT secret fallback | Confirmed in source |
| AUTH-02 | High | Legacy JWT and Rust session tokens share BFF verification path | Confirmed in source; behavior requires focused tests |
| AUTHZ-01 | High | Project scope absent from representative operational route queries | Confirmed in source |
| AUTHZ-02 | Medium | Project membership query errors suppressed with default empty scope | Confirmed in source |
| AUTHZ-03 | High | Project scope helper is not a global route policy | Confirmed in source |
| ROUTE-01 | Medium | BFF routing uses `startsWith` prefix matching | Confirmed in source; separate remediation item |

## 5. Implementation sequence

1. **Checkpoint 1B.2 — JWT fail-closed remediation design and tests.** First trace every legacy JWT consumer, separate JWT from opaque Rust session tokens, then implement the secret requirement and cutover tests.
2. **Checkpoint 1B.3 — Shared Rust project-scope policy.** Define the policy API and test fixtures before bulk route changes.
3. **Checkpoint 1B.4 — Route-by-route enforcement.** Cover projects, expenses, payments, journals, claims, payroll, procurement, inventory, assets, wallets, and reports.
4. **Checkpoint 1B.5 — Session and permission consistency.** Review company-aware membership, refresh rotation atomicity, permission naming, role cache invalidation, and failure handling.
5. **Checkpoint 1B.6 — BFF route boundary hardening.** Segment-aware routing and regression tests for prefix lookalikes.

## 6. Audit limits and decision

- Review was performed against the current `phase1b/auth-security-audit` source snapshot, not the deployed environment.
- No credentials, secrets, production records, or live user sessions were accessed.
- No code, schema, or runtime behavior was modified in this audit checkpoint.
- No local build or live penetration test was performed.
- Phase 1B.1 is complete as a source audit. The next implementation checkpoint should begin with JWT consumer separation and fail-closed configuration; it must not merge to `main-branch` without explicit approval.
