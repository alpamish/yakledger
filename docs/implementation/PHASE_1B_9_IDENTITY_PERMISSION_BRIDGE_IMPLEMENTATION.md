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

- Rust provides company user listing and creation.
- User creation hashes the password in Rust, assigns a company role, records an audit event, and optionally assigns project memberships.
- Non-super-admins need `users:create`; the selected role cannot contain permissions the actor does not hold. Their project assignments must be within their own project scope and are limited to VIEWER membership.
- The admin user page now reads and creates users through Rust endpoints and allows project selection.
- SQLite-only self-registration and legacy `POST /api/users` creation are disabled.
- Legacy Prisma-only user update/delete endpoints return HTTP 410. The admin page hides edit/delete actions until equivalent Rust lifecycle endpoints are implemented.
- Per-user override management in the admin page is available only for legacy-linked accounts. Rust-only accounts use their assigned role defaults.

## 5. BFF and cookie boundaries

- BFF Rust-prefix classification now covers all migrated ERP modules and uses exact/slash-boundary matching.
- Rust opaque access/refresh credentials are forwarded only to Rust.
- Legacy JWTs are forwarded only to legacy Next.js endpoints after verification.
- Refresh credentials are forwarded only for refresh/logout operations; separate upstream Set-Cookie headers are preserved.
- Production configuration rejects insecure auth cookies and non-HTTPS public base URLs.

## 6. Validation evidence

<badge color="success">Rust CI passed</badge>

[Run 47761811054](https://github.com/alpamish/yakledger/actions/runs/47761811054)
- Workspace compilation passed.
- Native PostgreSQL setup and isolated test database passed.
- All SQLx migrations passed.
- Full Rust workspace and PostgreSQL integration tests passed, including project-scope, user provisioning, role privilege boundary, identity mapping, and permission override tests.

<badge color="success">Frontend CI passed</badge>

[Run 47761962279](https://github.com/alpamish/yakledger/actions/runs/47761962279)
- Application TypeScript checks passed.
- Test TypeScript checks passed.
- Full Vitest suite passed.

## 7. Deployment requirements

No production environment, database, or user record was changed during this implementation.

Before rollout:
1. Apply the Rust SQLx migrations.
2. Run `bun prisma/seed-permissions.ts` against the configured Prisma database so the legacy compatibility store has the shared permission definitions and role defaults.
3. Configure a unique high-entropy `JWT_SECRET` of at least 32 characters.
4. Set `YL_COOKIE_SECURE=true` and an HTTPS `PUBLIC_BASE_URL` in production.
5. Plan a user re-login because old fallback-signed JWTs no longer validate and old refresh-cookie paths may not be sent to the BFF path.
6. Provision or explicitly link existing legacy users. Their Prisma role must exactly match the Rust role before legacy compatibility tokens are issued.

## 8. Remaining limitations

- A dedicated UI for linking existing Prisma identities is not yet implemented; the super-admin-protected API exists.
- Rust user edit/delete lifecycle endpoints are not yet implemented. Legacy Prisma-only equivalents are disabled rather than allowed to mutate one side of the identity boundary.
- New Rust-only users can use migrated Rust endpoints but cannot use legacy Next.js endpoints until explicitly linked to an existing Prisma identity.
- Rust-only users currently use role defaults; the admin page does not yet expose direct per-user override editing for users without a legacy mapping.
- Several company-wide modules still intentionally deny project-scoped users until their query paths are made project-aware. This is documented in Phase 1B.5.
- Phase 1B as a whole is not closed and production readiness is not certified.

`main-branch` remains untouched. No merge or production deployment was performed.
