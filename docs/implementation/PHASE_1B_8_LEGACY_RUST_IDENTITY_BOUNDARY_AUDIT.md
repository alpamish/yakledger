# Phase 1B.8 — Legacy/Rust Identity Boundary Audit

**Branch:** `phase1b/auth-security-audit`  
**Status:** Audit complete; identity migration is a blocking architecture decision and no user records were changed.  
**Scope:** YakLedger authentication and the hybrid Next.js/Rust boundary.

## Executive finding

The current login, registration, and legacy API paths use two different identity stores and identifier formats. The BFF login authenticates a Rust/PostgreSQL user, but the legacy Next.js authorization middleware resolves the JWT subject against Prisma/SQLite. The registration route still creates only a Prisma/SQLite user, while the login route authenticates only against Rust/PostgreSQL.

No verified identity bridge was found in the reviewed code. As a result, the hybrid authentication path is not proven coherent for users who need both migrated Rust endpoints and remaining legacy Next.js endpoints.

## Evidence

### 1. Login issues a Rust identity to legacy routes

- `src/app/api/auth/login/route.ts` sends credentials to Rust `POST /api/v1/auth/login`.
- Rust `backend/crates/api/src/auth/mod.rs` reads `core.app_user` from PostgreSQL and returns its UUID `user_id`.
- The Next.js BFF then signs a legacy JWT using that Rust UUID as `userId`.
- `src/lib/auth-middleware.ts` verifies that JWT and queries Prisma `db.user.findUnique({ where: { id: payload.userId } })`.
- Prisma `User.id` is a CUID string in the SQLite datasource, while Rust `core.app_user.id` is a UUID in PostgreSQL. No verified mapping is used by the middleware.

A Rust UUID is not automatically the identifier of a Prisma CUID user. Legacy routes can therefore fail to resolve a user authenticated successfully by Rust.

### 2. Registration still creates only a legacy user

- `src/app/api/auth/register/route.ts` creates a record using Prisma `db.user.create`.
- The Prisma datasource in `prisma/schema.prisma` is SQLite.
- Registration signs a legacy JWT and returns it in the JSON response.
- Rust login queries only PostgreSQL `core.app_user`; the registration handler does not create or provision a Rust user, company, role, or session.

This leaves a split path: registration creates a SQLite identity, but subsequent login authenticates against PostgreSQL.

### 3. Legacy JWT remains exposed during transition

- `src/services/api.ts` stores `data.token` in browser `localStorage` and attaches it as a Bearer token to legacy API requests.
- The BFF login response includes the legacy JWT in `data.token`, even though it also sets an HttpOnly `auth_token` cookie.
- `src/lib/auth.ts` currently signs legacy JWTs with a seven-day expiry.
- `src/lib/bff-auth.ts` gives the legacy cookie a 15-minute Max-Age.

The browser-visible JWT can remain valid for seven days after the cookie expires if copied or stolen. Removing the JSON token immediately would break the existing legacy API client, so the correct remediation depends on completing or bridging the remaining legacy routes.

### 4. Frontend user role shape differs

- Rust `/auth/me` returns `is_super_admin` and the effective Rust permission codes.
- `src/app/api/auth/me/route.ts` maps the role to only `super_admin` or `user`.
- Legacy Prisma authorization expects roles such as `ADMIN`, `MANAGER`, `USER`, and other catalogue roles.

The returned role is not a verified mapping of the user's legacy Prisma role. This compounds the permission-store mismatch documented in Phase 1B.7.

## Required architecture decision

Before implementing an identity bridge, choose the authority model:

**Recommended default: PostgreSQL/Rust becomes the canonical identity authority.**

1. Add Rust-backed user invitation/registration and controlled company/user/role provisioning.
2. Create an explicit, audited mapping from existing Prisma users to Rust user UUIDs; do not join by email alone because the Rust schema permits the same email in different companies.
3. Migrate or map existing legacy user records before switching legacy routes to the canonical identity.
4. Until all legacy routes are migrated, the BFF must use a verified mapping to resolve the canonical Rust actor to the corresponding legacy principal. Never trust a client-supplied user ID or role.
5. Replace browser-visible legacy JWTs with server-only HttpOnly session handling once the legacy route transition is complete.
6. Add integration tests for registration → login → Rust endpoint → legacy endpoint → logout, including users with different companies and roles.

A temporary dual-store bridge is possible, but it requires a stable mapping key, collision handling, synchronization rules, revocation behavior, and a documented end date. Email-only matching is not safe enough.

## Current checkpoint status

- The issue is documented, not fixed.
- No SQLite or PostgreSQL user records were modified.
- No registration behavior was changed.
- Phase 1B remains open pending a coherent identity and permission provisioning path.
- `main-branch` remains untouched.



## Implementation update — 2026-12-07

The identity boundary has been moved toward the approved Rust/PostgreSQL authority model.

### Implemented

1. **Explicit identity mapping**
   - Migration `0020_legacy_identity_mapping.sql` adds a company-scoped one-to-one mapping between a legacy Prisma user ID and a Rust user UUID.
   - Mapping is explicit and super-admin protected. No email-based automatic account linking is used.
   - The BFF verifies that the legacy Prisma user exists before forwarding the mapping request.
   - Rust verifies the target belongs to the authenticated company, has exactly one matching canonical role, and has matching super-admin semantics.
   - Existing direct Prisma GRANT/DENY overrides are copied into Rust in the same transaction as the identity mapping.

2. **Canonical login**
   - Login authenticates against Rust/PostgreSQL only.
   - Optional company code resolves duplicate email addresses across companies. If an email is ambiguous and no company code is supplied, login fails closed.
   - Rust login and `/auth/me` return the canonical role code and super-admin state.
   - The BFF issues a legacy JWT only when an explicit mapping exists and the Prisma role still matches the Rust role. A role mismatch does not block Rust login, but it blocks legacy compatibility.
   - Transition-era legacy JWTs now expire after 15 minutes, matching the legacy cookie lifetime.

3. **Canonical user provisioning**
   - Rust endpoints list and create company users, assign a company role, hash passwords in Rust, record audit events, and optionally assign project memberships.
   - Non-super-admin creation is permission-checked and cannot assign a role with permissions beyond the caller's effective permission set.
   - SQLite-only registration and legacy Prisma-only user creation/update/delete routes are disabled. The admin page now uses Rust list/create endpoints; edit/delete remain unavailable until Rust lifecycle endpoints exist.

4. **Permission continuity**
   - The shared permission catalogue and PostgreSQL role seeding are described in the Phase 1B.7 implementation update.
   - Mapped-user permission changes are synchronized to Rust; unmapped legacy overrides are copied during identity linking.
   - The BFF exposes all migrated Rust module prefixes and forwards the Rust session cookie separately from the legacy JWT.

### Validation

- Rust CI: [run 47761811054](https://github.com/alpamish/yakledger/actions/runs/47761811054) passed, including PostgreSQL migrations and integration tests for company scope, role matching, identity mapping, and permission override synchronization.
- Frontend CI: [run 47761962279](https://github.com/alpamish/yakledger/actions/runs/47761962279) passed, including full TypeScript checks and Vitest.

### Residual risks and rollout requirements

- No production database, environment, or user records have been modified.
- Run `bun prisma/seed-permissions.ts` after deployment so the existing Prisma compatibility store has the shared permission definitions and role defaults.
- Configure a unique high-entropy `JWT_SECRET` of at least 32 characters, `YL_COOKIE_SECURE=true`, and an HTTPS `PUBLIC_BASE_URL` in production.
- Historical JWTs signed with the removed hard-coded fallback will no longer validate; users may need to sign in again.
- Existing legacy users must be provisioned in Rust and explicitly mapped with matching roles before they regain access to legacy Next.js endpoints.
- A dedicated account-linking UI and Rust user edit/delete endpoints remain future work. New Rust-only users are intentionally restricted to migrated Rust endpoints until a legacy identity is linked.

This audit is now implemented to the extent described above; it is not a Phase 1B closure certification.


## Implementation update — canonical identity bridge

The recommended Rust/PostgreSQL identity authority has now been implemented:

- Rust user provisioning and lifecycle APIs are the canonical account-management path.
- Existing Prisma users can be linked explicitly by a super-admin through the admin UI. Linking requires active accounts and matching email/role/super-admin semantics; email is a verification constraint, never an automatic linking key.
- New Prisma-only self-registration is disabled. New users are created through Rust.
- Legacy routes require both the HttpOnly legacy cookie and a live Rust access session. The authenticated Rust identity must map to the JWT subject, and role, email, account status, and token version must match.
- Role/status changes synchronize the mapped Prisma compatibility record and increment its token version. Rust account disable revokes active Rust sessions.
- Login, refresh, and `/auth/me` continue to work for Rust-only users or during a Prisma outage; legacy compatibility is simply unavailable and stale legacy cookies are cleared.
- Rust-only users can receive per-user permission overrides without a Prisma identity.

The Rust integration tests passed in [run 47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322). Frontend validation is tracked by [run 47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115); its typechecks passed and Vitest was still running at the time of this update.

The hybrid boundary remains transitional: Prisma stays as a compatibility store until legacy Next.js business routes are migrated. Cross-store updates use compensating writes and fail closed on detected drift; they are not a distributed atomic transaction. No production users or databases were changed.
