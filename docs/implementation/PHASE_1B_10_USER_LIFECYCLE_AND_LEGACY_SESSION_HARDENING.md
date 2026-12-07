# Phase 1B.10 — User Lifecycle and Legacy Session Boundary Hardening

**Branch:** `phase1b/auth-security-audit`  
**Status:** Implemented; frontend CI validation pending at the time of this report.  
**Scope:** Canonical Rust user administration, per-user permissions, explicit legacy identity linking, and enforcement of the hybrid identity boundary.

## 1. Canonical user lifecycle

Added Rust API support for updating company users:

- Update full name.
- Change a non-super-admin company role.
- Disable and reactivate accounts.
- Enforce same-company targeting.
- Prevent editing protected super-admin accounts and self-disable.
- Prevent delegated managers from assigning a role whose effective permissions (role grants plus direct GRANT overrides minus DENY overrides) exceed the actor's own permissions.
- Revoke every active Rust session when an account is disabled.
- Record before/after changes in `core.audit_event`.
- Keep account deletion as soft-disable only; historical financial records are not hard-deleted.

The BFF synchronizes mapped legacy profile, role, and status fields to Prisma. It increments `User.authVersion` when role or status changes, invalidating prior legacy JWTs. If the Rust update fails, the BFF attempts to restore the prior Prisma values. Any unresolved drift is rejected and must be explicitly repaired.

## 2. Per-user permission overrides for all Rust users

Added:
- `GET /api/v1/admin/users/{user_id}/permissions`
- `PUT /api/v1/admin/users/{user_id}/permissions`
- `DELETE /api/v1/admin/users/{user_id}/permissions`

Security rules:
- Require `users:managePermissions`.
- Target must belong to the actor's company.
- Super-admin permissions cannot be overridden.
- Permission codes must exist in the canonical catalogue.
- A delegated manager may GRANT only permissions they personally hold.
- Clearing a DENY that would restore a role grant is also checked against the actor's own permissions.
- Every change is audited.
- The admin UI supports both legacy-linked and Rust-only users. Legacy-linked overrides continue through the compatibility dual-write path; Rust-only overrides use the canonical Rust API.

PostgreSQL integration coverage verifies role inheritance, DENY behavior, direct grants, privilege-escalation rejection, company isolation, and audit records.

## 3. Explicit identity-linking interface

The super-admin user interface can link an existing legacy Prisma user to an existing Rust/PostgreSQL user.

- No automatic email-based linking occurs.
- Both accounts must be active and belong to the selected company context.
- Email and role must match exactly; legacy `ADMIN` must correspond to a Rust super administrator.
- Already-linked accounts cannot be linked again.
- The Rust mapping endpoint enforces uniqueness and applies the legacy permission overrides transactionally.
- The BFF checks the Rust super-admin session before reading legacy account candidates.

Rust-only users remain valid canonical users. They do not gain access to legacy Next.js endpoints until an administrator explicitly links an existing legacy identity.

## 4. Legacy route authentication

The legacy compatibility middleware now requires:
1. The HttpOnly legacy `auth_token` cookie.
2. A live Rust access session validated through Rust `/auth/me`.
3. An explicit mapping from the JWT subject to the authenticated Rust user.
4. Matching canonical role and super-admin semantics.
5. Matching email between Rust and Prisma.
6. An active Prisma compatibility account.
7. Matching JWT `tokenVersion` and Prisma `authVersion`.

Thus a revoked/expired Rust session, disabled account, changed role, changed token version, or identity mismatch fails closed for legacy routes. Bearer-only legacy JWTs do not establish a session.

Login, refresh, and `/auth/me` keep Rust authentication usable when the optional Prisma compatibility store is unavailable; in that case legacy compatibility is omitted and its cookie is cleared.

A test-only adapter remains for older unit tests that supply plain request mocks without a NextRequest cookie jar. This adapter is gated by `NODE_ENV === "test"`; production always requires both cookies and canonical Rust session validation.

## 5. Registration and compatibility boundary

- Legacy Prisma-only self-registration is disabled with a clear migration message.
- New users are created through Rust/PostgreSQL company-user provisioning.
- Prisma remains a compatibility store for legacy Next.js routes, not a competing identity authority.
- The Prisma `User.status` and `User.authVersion` fields require the repository's schema-push deployment step after a verified backup.

## 6. Validation

**Rust CI — PASS**

[Run 47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322)

- Rust workspace compilation/checks passed.
- Isolated native PostgreSQL setup passed.
- SQLx migrations applied successfully.
- Full Rust workspace tests passed, including the new user lifecycle and user permission integration tests.

**Frontend CI — pending**

[Run 47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115)

- Prisma client generation and typechecks were running when this report was created.
- The prior frontend run [47766168544](https://github.com/alpamish/yakledger/actions/runs/47766168544) failed because existing API unit tests pass plain request mocks without a NextRequest cookie jar. The test-only compatibility adapter has been added; production authorization remains cookie- and Rust-session-bound. The latest run must complete before frontend validation is marked PASS.

## 7. Residual risks and deployment notes

- Prisma and Rust/PostgreSQL cannot participate in one atomic transaction. The BFF uses compensating writes and fails closed on drift; operational reconciliation may still be required if a process stops between the two stores.
- User deletion is intentionally unsupported; use disable/reactivate.
- The legacy store must be migrated with a verified backup before deploying the new Prisma fields. Do not run `bun run db:push` against production without a reviewed backup and deployment window.
- Company-wide modules that are not yet project-filtered continue to deny project-scoped users, as recorded in Phase 1B.5.
- No production database or environment was changed.
- `main-branch` remains untouched; no merge or deployment was performed.
