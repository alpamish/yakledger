# Phase 1B.9 — Canonical Identity and Permission Bridge

**Branch:** `phase1b/auth-security-audit`  
**Status:** IMPLEMENTED WITH DOCUMENTED LIFECYCLE LIMITATIONS  
**Date:** 2026-12-07  
**Scope:** Move identity authority to Rust/PostgreSQL while keeping the existing Next.js permission vocabulary as the shared canonical catalogue.

## 1. Architecture now in place

- Rust/PostgreSQL is the authority for authentication, sessions, company users, roles, project memberships, and effective permissions on migrated endpoints.
- `shared/permission-catalog.json` is the shared source for permission names, labels, role defaults, and dependencies. Next.js imports it through `src/lib/permission-catalog.ts`; Rust bootstrap parses the same file.
- SQLx migration `0021_canonical_permission_catalog.sql` seeds canonical permissions and company-scoped system role defaults. Existing custom grants are not deleted.
- Prisma/SQLite remains a compatibility store for legacy Next.js user records and legacy API authorization while those routes are being migrated. It is not the authority for new users or Rust sessions.

## 2. Identity and login

- Migration `0020_legacy_identity_mapping.sql` creates a company-scoped one-to-one mapping between Prisma user IDs and Rust user UUIDs.
- Identity linking is explicit and super-admin protected. No email-based auto-linking exists.
- The BFF verifies that the legacy Prisma user exists and derives its role from the database.
- Rust verifies that the target Rust account belongs to the same company, has exactly one matching canonical role, and has matching super-admin semantics.
- Existing direct Prisma GRANT/DENY overrides are copied to `core.user_permission_override` in the same transaction as the identity mapping.
- Rust login accepts an optional company code. If an email matches more than one company and no company code is supplied, login fails closed.
- The BFF issues a transition-era legacy JWT only if an explicit identity mapping exists and the Prisma role still matches the Rust role. Legacy JWT expiry is 15 minutes.
- `/auth/me` reports canonical Rust role and super-admin state; super-admin permissions are represented as wildcard access.

## 3. Permission synchronization

- All 65 distinct permission codes used by Rust route guards are present in the shared catalogue.
- Broad Rust `manage` checks were replaced with action-specific permission checks.
- Rust route guards and role defaults are covered by unit tests for read/write/approval separation.
- Existing Prisma user overrides are copied when identities are linked.
- Subsequent Prisma permission changes for mapped users are dual-written to Rust through authenticated Rust endpoints. The Next.js compatibility write is compensated if the Rust update succeeded but the Prisma mirror fails.
- Unmapped legacy users continue using their legacy override records until explicitly linked; their override snapshot is copied during linking.

## 4. User provisioning and administration

- Rust provides company user listing, creation, and lifecycle updates.
- User creation hashes passwords in Rust, assigns a company role, records an audit event, and optionally assigns project memberships.
- Non-super-admins need `users:create`; the selected role cannot contain permissions the actor does not hold. Their project assignments must be within their own project scope and are limited to VIEWER membership.
- The admin page now lists and creates users through Rust, supports project selection, edits names/roles, and disables or reactivates accounts.
- Account deletion is intentionally soft-disable only. The Rust lifecycle endpoint does not hard-delete users with historical business records.
- Disabling an account revokes active Rust sessions. The BFF synchronizes mapped Prisma account status/role/name and increments `authVersion` when role or status changes; if the Rust update fails, it compensates the Prisma write. Drift is rejected or requires explicit repair.
- Legacy Prisma-only self-registration and user creation/update/delete endpoints are disabled. New users are provisioned in Rust/PostgreSQL.
- Super-admins have an explicit identity-linking UI. Candidates must be active, in the current company, and match by email and role; linking is a deliberate administrator action, never automatic.
- Per-user permission overrides are available for both legacy-linked and Rust-only users. Rust-only overrides use the canonical Rust endpoints; mapped legacy overrides are dual-written to Rust.

## 5. BFF and cookie boundaries

- BFF Rust-prefix classification covers migrated ERP modules and uses exact/slash-boundary matching.
- Rust opaque access/refresh credentials are forwarded only to Rust. Separate upstream Set-Cookie headers are preserved.
- The legacy JWT is issued only for a valid explicit mapping with matching active account, email, role, and super-admin semantics. It is stored in an HttpOnly cookie, not returned by login as JSON.
- The refresh response retains a short-lived compatibility token for the existing client refresh coordinator, but legacy route authorization reads the HttpOnly cookie and also validates the live Rust access session.
- Every legacy Next.js route using the compatibility middleware checks the Rust session, identity mapping, role, email, Prisma account status, and token version. A revoked/expired Rust session, disabled user, stale role, or stale token version fails closed.
- Login, refresh, and `/auth/me` preserve canonical Rust authentication when the Prisma compatibility store is unavailable; in that case legacy compatibility is disabled and the stale legacy cookie is cleared.
- Rust and legacy role claims must agree. An `ADMIN` legacy claim is accepted only for a Rust super administrator.
- Production configuration rejects insecure auth cookies and non-HTTPS public base URLs.

## 6. Validation evidence

**Rust CI: PASS**

[Run 47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322)
- Rust workspace checks and compilation passed.
- Native PostgreSQL setup and isolated test database passed.
- All SQLx migrations applied successfully.
- Full Rust workspace and PostgreSQL integration tests passed, including project-scope, identity mapping, role privilege boundaries, user lifecycle, and per-user permission overrides.
- The `user_lifecycle` test passed, including account disable/session revocation and company-boundary checks.
- The `user_permissions` test passed, including explicit DENY, privilege-escalation rejection, and audit coverage.

**Frontend CI: latest run in progress**

[Run 47766168544](https://github.com/alpamish/yakledger/actions/runs/47766168544)
- Prisma client generation passed.
- Application TypeScript check passed.
- Test TypeScript check passed.
- Full Vitest suite is still running; this run is not yet counted as a frontend PASS.

Earlier frontend baseline: [run 47761962279](https://github.com/alpamish/yakledger/actions/runs/47761962279) passed the full Vitest suite before the final HttpOnly-cookie and lifecycle hardening additions.

## 7. Deployment requirements

No production environment, database, or user record was changed during this implementation.

Before rollout:
1. Back up the configured Prisma database.
2. Apply the Rust SQLx migrations, including `0020_legacy_identity_mapping.sql` and `0021_canonical_permission_catalog.sql`.
3. Apply the Prisma schema additions for `User.status` and `User.authVersion` with the repository's configured schema workflow (SQLite compatibility store: `bun run db:push`). Do this only after a verified backup; do not run it against production without a reviewed deployment window.
4. Run `bun prisma/seed-permissions.ts` against the configured Prisma compatibility database so the legacy permission tables match the shared catalogue.
5. Configure a unique high-entropy `JWT_SECRET` of at least 32 characters.
6. Set `YL_COOKIE_SECURE=true` and an HTTPS `PUBLIC_BASE_URL` in production.
7. Plan a user re-login because old fallback-signed JWTs no longer validate and previous refresh-cookie paths may not be sent to the BFF path.
8. Provision existing users in Rust/PostgreSQL and explicitly link legacy accounts. Candidate accounts must be active and match the Rust email and role; no automatic email linking occurs.

## 8. Remaining limitations

- Prisma/SQLite remains a compatibility store until all legacy Next.js business routes are migrated. It must not become an independent identity authority again.
- The legacy JWT remains short-lived (15 minutes) and is protected by an HttpOnly cookie plus a live Rust session check. The refresh response still includes a compatibility token for the existing client refresh coordinator; bearer-only legacy access is not accepted by the canonical middleware.
- User deletion is not supported; accounts are disabled/reactivated so financial and audit history remains intact.
- New Rust-only users can use migrated Rust endpoints and Rust-only permission overrides. They cannot use legacy Next.js endpoints until an administrator explicitly links an existing Prisma identity.
- Several company-wide modules still intentionally deny project-scoped users until their query paths are made project-aware. This is documented in Phase 1B.5.
- The Prisma schema change requires a backed-up schema push during deployment; CI generated the Prisma clients but did not mutate a production database.
- Phase 1B as a whole is not closed and production readiness is not certified until the latest frontend Vitest run completes and the remaining security closure audit is recorded.

`main-branch` remains untouched. No merge or production deployment was performed.
