# Phase 1B — Authentication, Authorization, and Project-Scope Security Closure

**Status:** CLOSED — all Phase 1B checkpoints validated; legacy API scope gate is active and frontend CI passed  
**Branch:** phase1b/auth-security-audit  
**Validated implementation head:** 7247a9ef7222f027d0569e28df99824ed22ed4c7
**Closure documentation commit:** pending  
**Application branch:** main-branch (untouched)  
**Date:** 2026-12-07

## 1. Closure decision

The Rust API and identity/security checkpoints passed their integrated Rust and frontend CI suites. A final active-route audit then found that current frontend services still call legacy Next.js /api routes directly, while the BFF is separately mounted at /api/bff. The Prisma compatibility schema has no company_id/project_id on key financial models. Phase 1B is therefore reopened until the new production legacy-company/project-scope gate passes CI and the transitional boundary is documented accurately.

The earlier closure status is superseded by Phase 1B.11. The following Rust/BFF controls remain validated, but full-system project/company isolation is not yet certified. The following items are complete:
- Authentication and session security findings in the Phase 1B audit were remediated.
- Rust project-scope and company boundaries are enforced at route/query level or deliberately fail closed for company-wide modules.
- Rust route permission codes align with the shared canonical permission catalogue.
- Rust/PostgreSQL is the canonical identity/session authority.
- Existing Prisma identities can be explicitly linked as a compatibility bridge.
- User lifecycle and per-user permission administration are implemented.
- No merge, production deployment, or production database mutation occurred.

This is not a production-readiness certification. Deployment prerequisites and residual limitations are listed below.

## 2. Checkpoint closure

| Checkpoint | Result | Evidence |
|---|---|---|
| 1B.1 Authentication and project-scope audit | Complete | PHASE_1B_1_AUTH_AND_PROJECT_SCOPE_AUDIT.md |
| 1B.2 JWT secret hardening | Validated | Frontend run [47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115) |
| 1B.3 Membership snapshot fail-closed | Validated | Rust run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322) |
| 1B.4 BFF routing and token separation | Validated | Frontend run [47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115) |
| 1B.5 Rust project-scope route enforcement | Validated | Rust run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322) |
| 1B.6 Refresh-token rotation and session lifetime | Validated | Rust run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322) |
| 1B.7 Permission vocabulary and provisioning | Validated | Rust run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322); frontend run [47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115) |
| 1B.8 Legacy/Rust identity boundary | Validated | Rust run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322); frontend run [47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115) |
| 1B.9 Canonical identity and permission bridge | Validated | Rust run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322); frontend run [47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115) |
| 1B.10 User lifecycle and legacy session boundary | Validated | Rust run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322); frontend run [47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115) |
| 1B.11 Active legacy API runtime/scope boundary | Validated | Frontend run [47776747352](https://github.com/alpamish/yakledger/actions/runs/47776747352) |

Detailed checkpoint reports:
- PHASE_1B_2_JWT_SECRET_HARDENING.md
- PHASE_1B_3_PROJECT_MEMBERSHIP_FAIL_CLOSED.md
- PHASE_1B_4_BFF_ROUTING_AND_TOKEN_SEPARATION.md
- PHASE_1B_5_RUST_PROJECT_SCOPE_ROUTE_AUDIT.md
- PHASE_1B_6_REFRESH_TOKEN_ROTATION.md
- PHASE_1B_7_PERMISSION_VOCABULARY_AND_PROVISIONING_AUDIT.md
- PHASE_1B_8_LEGACY_RUST_IDENTITY_BOUNDARY_AUDIT.md
- PHASE_1B_9_IDENTITY_PERMISSION_BRIDGE_IMPLEMENTATION.md
- PHASE_1B_10_USER_LIFECYCLE_AND_LEGACY_SESSION_HARDENING.md

## 3. Final validation evidence

### Rust and PostgreSQL

Rust CI — run 47763969322 passed:
- Rust workspace metadata, checks, and compilation.
- Native PostgreSQL installation and isolated integration-test database creation.
- All SQLx migrations applied successfully.
- Full Rust workspace and integration test suite.

Relevant database-backed tests passed:
- Project-scope tests: 2 passed. They cover cross-project and cross-company visibility, unassigned dimensions, multi-project journal denial, contractor/contract/claim visibility, and blocked out-of-scope claim transitions.
- Claim advance-recovery scope test: 1 passed.
- Refresh/session expiry tests: 6 passed, including separate access/refresh credentials, server-side access expiry, concurrent/sequential replay revocation, and rollback behavior.
- Legacy identity mapping test: 1 passed.
- User lifecycle test: 1 passed, including account disable and Rust session revocation.
- User permission test: 1 passed, including explicit GRANT/DENY and privilege escalation rejection.
- Configuration tests verify production requires Secure cookies and HTTPS.

[GitHub Actions — Rust run 47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322)

### Frontend

Frontend CI — run 47766751115 passed:
- Bun dependency installation.
- Prisma client generation.
- Application TypeScript checks.
- Test TypeScript checks.
- Full Vitest suite.

[GitHub Actions — Frontend run 47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115)

## 4. Security controls now in place

### Authentication and sessions
- Removed the known hard-coded JWT secret fallback; JWT_SECRET must be configured and at least 32 characters.
- Restricted legacy JWT verification to HS256.
- Rust uses distinct opaque access and refresh credentials.
- Access expiry is checked server-side in PostgreSQL.
- Refresh rotation is transactional and serialized by token family.
- Refresh-token reuse revokes the entire family.
- BFF cookie names and paths are consistent; upstream Set-Cookie headers are preserved.
- Production startup rejects insecure auth-cookie configuration and non-HTTPS public URLs.
- Legacy Next.js routes require the HttpOnly legacy cookie and a live Rust access session.

### Identity and permissions
- Rust/PostgreSQL is the canonical identity and session authority.
- Legacy Prisma identities are linked explicitly by a super-admin; no automatic email matching is used.
- Mapping requires active accounts and matching email/role/super-admin semantics.
- Legacy route authorization checks mapping, canonical role, email, Prisma account status, and JWT/Prisma token version.
- Legacy-only self-registration is disabled; new users are provisioned through Rust.
- Rust and Next.js use a shared permission catalogue of 139 codes. A source audit found 65 distinct Rust route permission codes and zero unmatched codes.
- Rust-only users support per-user permission overrides.
- Delegated permission managers cannot grant permissions beyond their own effective set.
- User role/status changes are audited; account disable revokes active Rust sessions and invalidates legacy token versions.

### Project and company boundaries
- Rust project-scoped users see only authorized project records in expenses, journals, contracts, advances, claims, and project administration.
- A multi-project journal is hidden as a whole if any line is outside scope.
- Project-unassigned and cost-center-only records are not used to bypass project membership.
- Project scope is always bounded by the authenticated company.
- Reports, payments, wallets, payroll, procurement, inventory, and assets deliberately fail closed for project-scoped users until project-aware filtering is implemented.
- Company-level reference metadata such as chart-of-accounts reads remains available in Rust; company-wide mutations and cost-center catalogue access are restricted as documented.
- The active legacy Next.js API uses creator/record-grant/admin scope, not Rust project membership. The Prisma compatibility schema is single-company and lacks company/project foreign keys on key financial models.
- Phase 1B.11 adds a production gate requiring YL_LEGACY_COMPANY_ID to match the authenticated Rust company and projects_all=true. Until the frontend migrates to Rust BFF endpoints, project-scoped users are denied legacy API access.

## 5. Residual limitations and explicit boundaries

1. Project-level functionality is not complete in every ERP module. Project-scoped users are intentionally denied access to the company-wide modules listed above. This is a safe restriction, not project-aware implementation.
2. Prisma remains a compatibility store. It must remain until legacy Next.js business routes have been migrated or retired. Do not remove Prisma as part of this security closure.
3. Cross-store writes are compensating, not distributed-atomic. BFF updates fail closed on detected identity drift; if a process stops between SQLite/Prisma and PostgreSQL writes, an administrator may need to reconcile the records.
4. User deletion is intentionally unsupported. Disable/reactivate preserves historical financial and audit records.
5. Legacy compatibility remains transitional. The legacy JWT is short-lived and protected by HttpOnly cookie plus a live Rust session check; the refresh response retains a compatibility token for the existing client refresh coordinator.
6. Inventory 2.0 is not part of Phase 1B. The construction-focused YakLedger + ERPNext-inspired inventory redesign remains a separate workstream and must not be folded into the auth/security checkpoint.
7. Phase 1C financial/data-integrity findings are not addressed here. Retention idempotency/concurrency, FIFO advance locking, AFN 1,000 contractor adjustment behavior, payroll day-count rules, monetary precision, and broader accounting consistency belong to Phase 1C.

## 6. Deployment prerequisites — not performed

Before production rollout:
1. Back up the configured Prisma database.
2. Apply SQLx migrations 0017 through 0021 using the backend migration runner.
3. Apply Prisma User.status and User.authVersion schema additions using the configured Prisma schema workflow (bun run db:push) only after a verified backup and reviewed deployment window.
4. Run bun prisma/seed-permissions.ts against the configured Prisma compatibility database.
5. Configure a unique high-entropy JWT_SECRET of at least 32 characters.
6. Set YL_COOKIE_SECURE=true and an HTTPS PUBLIC_BASE_URL.
7. Set YL_LEGACY_COMPANY_ID to the exact Rust company UUID whose records still reside in the single-company Prisma compatibility store; otherwise all legacy routes protected by the canonical middleware fail closed in production.
8. Keep YL_SESSION_COOKIE, YL_SESSION_TTL, and YL_REFRESH_TTL consistent between Rust and Next.js; ensure access TTL does not exceed refresh TTL.
9. Explicitly provision/link existing legacy users. Users may need to sign in again after the cookie-path and token changes.

No production database, user record, secret, environment variable, or deployment setting was changed during Phase 1B.

## 7. Repository and branch safety

- All implementation and documentation work remains on phase1b/auth-security-audit.
- main-branch was not modified.
- No pull request merge or deployment was performed.
- No Docker, Docker Compose, container, or Kubernetes configuration was introduced.
- Prisma has not been removed.
- YakAssist was not modified.

## 8. Phase 1C readiness

The phase1c/financial-data-integrity branch was created as a preliminary audit branch, but no Phase 1C implementation should begin until Phase 1B.11 passes and the security closure is reissued. After that, the next planned phase is Phase 1C — Financial and Data Integrity. Its first checkpoint should be a focused audit of:
- Contractor retention idempotency and concurrent settlement.
- FIFO advance allocation and row locking.
- Contractor receivable adjustment rule: below AFN 1,000 (including negative) adjusts to zero; AFN 1,000 or above remains unchanged.
- Payroll attendance day-count basis and rates.
- Company scoping, currency precision, and monetary minor-unit handling.

Inventory 2.0 remains separate and will receive its own design and implementation checkpoints after the financial-integrity audit is established.

**Phase 1B closure decision: CLOSED.** All 11 checkpoints have implementation and CI evidence. This is a security checkpoint closure, not a production-readiness certification; the deployment prerequisites above remain outstanding.



## 9. Final Phase 1B.11 closure evidence

- Production legacy API authentication now requires the configured `YL_LEGACY_COMPANY_ID` to match the authenticated Rust company and requires `projects_all=true`. Project-scoped users are denied the unscoped legacy Prisma API surface.
- The BFF Rust route-prefix list is centralized in `src/lib/bff-routing.ts`; the actual classifier includes `/contracts` and uses slash-boundary matching.
- Regression tests cover the configured-company allow case, cross-company denial, project-scoped denial, missing production configuration, Rust contracts routing, and rejection of lookalike paths.
- Frontend CI [47776747352](https://github.com/alpamish/yakledger/actions/runs/47776747352) passed Prisma generation, application/test typechecks, and the full Vitest suite at implementation head `7247a9ef7222f027d0569e28df99824ed22ed4c7`.
- Rust/PostgreSQL CI [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322) passed SQLx migrations, workspace checks, and the full database-backed Rust test suite.
- No production environment variable or database was changed. The operator must set `YL_LEGACY_COMPANY_ID` during a reviewed deployment.

The separate Phase 1C branch must be advanced from the validated Phase 1B head before implementation begins.
