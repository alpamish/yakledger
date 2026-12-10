# Phase 1B.11 — Active Legacy API Runtime and Scope Boundary Audit

**Branch:** phase1b/auth-security-audit  
**Status:** COMPLETE — fail-closed production guard, route-classification fix, regression tests, and frontend CI validated.  
**Scope:** Determine whether the API paths used by the current Next.js frontend actually receive the Rust project/company scope protections.

## 1. Finding

The Rust project-scope implementation does not automatically protect the legacy Next.js API routes used by the current frontend.

Evidence:
- next.config.ts contains no rewrite routing /api/* requests to /api/bff/*.
- src/services/api.ts uses the /api base path for legacy services.
- src/services/contractor-financials-api.ts calls /api/contractor-claims, /api/contractor-advances, and /api/contractor-payments.
- src/services/contractor-api.ts calls /api/contractors/*.
- The BFF catch-all is mounted separately at /api/bff/[...path].
- The Rust route prefixes include /contractors, /claims, /payments, /payroll, etc.; the existing clients do not consistently call those BFF paths.
- The Rust contracts route existed but /contracts was missing from the BFF Rust prefix list. That prefix is now added and covered by a segment-boundary regression test.

Therefore the current application has two runtime surfaces:
1. Rust/PostgreSQL routes, which enforce company and project scope.
2. Legacy Next.js/Prisma routes, which are still used by many current UI services.

## 2. Legacy data model limitation

The Prisma compatibility schema is single-company and has no general company/project dimension on the financial models inspected:
- User has no company_id.
- There is no Prisma Company model.
- Expense has no company_id or project_id.
- Contractor, ContractorClaim, ContractorAdvance, ContractorPayment, PaymentAllocation, and ContractorLedgerEntry do not carry Rust company/project foreign keys.
- ContractorContract stores projectName as free text rather than a project foreign key.

Legacy access-control helpers enforce creator/record-grant/admin visibility:
- buildAccessScope/buildViewScope use createdBy, recordAccess grants, ADMIN, and content permissions.
- These are useful creator-level controls, but they are not Rust project membership or company isolation.
- They cannot filter legacy records by Rust project_id because the corresponding columns and relations do not exist.

## 3. Interim production boundary implemented

The shared legacy auth middleware now applies an explicit production-only compatibility gate after validating the live Rust session and identity mapping:

- YL_LEGACY_COMPANY_ID must be configured.
- The authenticated Rust session's company_id must equal YL_LEGACY_COMPANY_ID.
- The authenticated Rust session must have projects_all=true.

If any condition is missing or mismatched, legacy Next.js API authentication fails closed.

Consequences:
- Only the one explicitly designated legacy company can use the global Prisma compatibility dataset.
- Project-scoped Rust users cannot use unscoped legacy Next.js routes.
- Project-scoped users must use the Rust BFF/API routes, which apply project-level filtering.
- If YL_LEGACY_COMPANY_ID is not configured in production, all legacy routes protected by getAuthenticatedUser/requirePermission deny access.
- Development and test environments retain the non-production behavior; the test-only plain-request adapter is still unavailable in production.

This is an interim safety boundary, not a replacement for migrating the UI and retiring the Prisma financial routes.

## 4. BFF routing update

- Added /contracts to the Rust BFF prefix list.
- Added tests proving /contracts and nested paths route to Rust while /contracts-archive does not match.
- Existing /contractor-claims, /contractor-advances, and /contractor-payments client paths do not map directly to Rust route names. They need explicit frontend service migration to /api/bff/claims, /api/bff/contractors/advances, and /api/bff/payments, respectively, after request/response parity is verified.

## 5. Required next steps

1. Keep the production legacy company gate. Do not allow a second Rust company to share the same unscoped Prisma dataset.
2. Migrate each active financial UI client to the Rust BFF only after its Rust operation has passed business-rule and database-integrity tests.
3. Retire or disable corresponding legacy mutation endpoints after a verified cutover; do not leave two active write owners for the same operation.
4. Keep legacy creator/grant access for the designated company during transition, but do not describe it as project-level access.
5. Add company/project foreign keys only if a legacy Prisma operation must remain authoritative; the preferred target is Rust/PostgreSQL.
6. Verify the production deployment sets YL_LEGACY_COMPANY_ID to the exact Rust company UUID whose records still reside in the single-company Prisma store.

## 6. Validation

The new production company/project gate and BFF /contracts prefix are covered by frontend tests. The latest frontend run passed application/test typechecks and the complete Vitest suite. The BFF Rust route classifier is centralized and tests the actual production prefix list, including `/contracts` and rejection of lookalike legacy paths.

Validation evidence:
- Frontend CI run [47776747352](https://github.com/alpamish/yakledger/actions/runs/47776747352) passed Prisma client generation, application TypeScript, test TypeScript, and the complete Vitest suite after the final Phase 1B.11 changes.
- Rust CI run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322) passed workspace checks, PostgreSQL setup, SQLx migrations, and the full Rust integration suite.

Previous integrated validation remains valid for Rust API security:
- Rust/PostgreSQL: run 47763969322.
- Frontend baseline before this new gate: run 47766751115.

## 7. Boundary

- No production environment variable was set or changed.
- No Prisma or PostgreSQL data was migrated.
- No production records were modified.
- main-branch remains untouched.
- Phase 1B remains open until this checkpoint's CI passes and the closure report is corrected.
