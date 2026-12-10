# Phase 1B.7 — Permission Vocabulary and Provisioning Audit

**Branch:** `phase1b/auth-security-audit`  
**Status:** Audit and remediation implemented; Rust/PostgreSQL and frontend CI passed.  
**Scope:** YakLedger Next.js/Rust authorization consistency. No production data or environment was changed.

## Executive finding

The legacy Next.js permission system and the Rust API permission system are not yet operating from one synchronized permission catalogue. The Rust route guards currently request **38 distinct permission codes**. Only **6** match an exact permission name in the existing Next.js catalogue; **32** do not.

This is an authorization integration blocker for non-super-admin users on migrated Rust routes. It must not be “fixed” by granting broad aliases without reviewing the intended operation-level privilege.

## Evidence

### 1. Permission code mismatch

The existing catalogue is `src/lib/permission-catalog.ts` (98 permission names at this audit point). Its comment identifies it as the single source of truth for the Next.js runtime, Prisma seed script, and client role/permission UI.

Rust route guards in `backend/crates/api/src/routes/*.rs` request the following distinct codes:

- `accounting:manage`, `accounting:post`, `accounting:reverse`, `accounting:view`
- `assets.depreciate`, `assets.dispose`, `assets:manage`, `assets:view`
- `company:view`
- `contractors.claim.create`, `contractors.claim.finance_review`, `contractors.claim.post`, `contractors.claim.reverse`, `contractors.claim.submit`, `contractors.claim.verify`, `contractors.claim.view`
- `contractors:manage`, `contractors:view`
- `expenses:manage`, `expenses:view`
- `inventory:manage`, `inventory:view`
- `payments:manage`, `payments:view`
- `payroll.payment.post`, `payroll.run.approve`, `payroll:manage`, `payroll:view`
- `procurement.approve`, `procurement:manage`, `procurement:view`
- `projects:approve`, `projects:manage`, `projects:view`
- `reports:view`
- `suppliers:manage`, `suppliers:view`
- `wallets:manage`, `wallets:view`

The exact catalogue matches are limited to:
- `assets:view`
- `contractors:view`
- `expenses:view`
- `inventory:view`
- `reports:view`
- `wallets:view`

Examples of non-equivalent naming and granularity:
- Catalogue: `expenses:create`, `expenses:edit`, `expenses:delete`, `expenses:approve`; Rust: `expenses:manage`.
- Catalogue: `contractors:claims:view/create/edit/approve`; Rust: `contractors.claim.view/create/submit/verify/finance_review/post/reverse`.
- Catalogue: `inventory:create/edit/receive/issue/transfer/adjust/approve`; Rust: `inventory:manage`.
- Catalogue: `assets:create/edit/delete/approve`; Rust: `assets:manage`, `assets.depreciate`, `assets.dispose`.

A broad alias such as `expenses:manage -> expenses:create + expenses:edit + expenses:delete + expenses:approve` would silently overgrant. A view-only or create-only user must not gain approval, posting, reversal, or deletion rights through compatibility mapping.

### 2. Separate permission stores and role models

Next.js:
- User role is a string on Prisma `User`.
- `src/lib/permission-catalog.ts` defines the role defaults in code.
- Per-user grants/denials are read from Prisma `UserPermission`.
- `prisma/seed-permissions.ts` seeds Prisma `Permission` and `RolePermission` only.

Rust:
- `core.role` is company-scoped and identified by UUID.
- `core.user_role` joins users to roles.
- `core.role_permission` and `core.user_permission_override` store the Rust effective permission set.
- `yl_core::session::validate_session` reads these tables on authentication and applies direct DENY overrides after role grants.
- The migrations define these tables, but the reviewed migration sequence does not provide a Rust-side seed/bridge from the Next.js catalogue and Prisma role assignments.

The two models therefore do not automatically stay synchronized. A user’s Next.js role assignment does not, by itself, prove that the corresponding Rust `core.user_role` and `core.role_permission` rows exist.

### 3. Administrator semantics differ

Next.js treats role `ADMIN` as an administrator in its permission checks. Rust grants all permissions only when `core.app_user.is_super_admin` is true or the effective permission set contains `*`.

There is no verified synchronization in the reviewed code that makes a Next.js `ADMIN` role equivalent to the Rust super-admin flag. Do not infer this equivalence during a migration.

### 4. Scope of the Rust authorization implementation

The Rust route registry exposes accounting, projects, expenses, journals, payments, wallets, contractors/claims, payroll, procurement, inventory, assets, and reports. The reviewed registry does not expose Rust user/role administration routes. Company profile is read-only. Permission provisioning for Rust users therefore needs an explicit, controlled setup/migration path.

## Recommended resolution

1. Keep the existing Next.js permission catalogue as the initial canonical vocabulary because it is already documented and used by the live Next.js permission UI/runtime/seed.
2. Add a reviewed Rust route-to-canonical permission matrix. Do not use broad aliases for `manage` permissions; split Rust route guards by action so view/create/edit/approve/post/reverse/dispose/depreciate remain distinct.
3. Generate or seed Rust `core.permission` rows from the canonical catalogue and add explicit company-scoped role provisioning. The Rust seed must be repeatable and safe to run more than once.
4. Define an explicit administrator provisioning rule. Never assume a Prisma `ADMIN` string means Rust `is_super_admin = true` without a verified migration rule and audit trail.
5. Add PostgreSQL integration tests proving:
   - view-only users cannot create, edit, approve, post, reverse, or dispose;
   - create/edit permissions do not imply approval or reversal;
   - explicit DENY overrides role grants;
   - company-scoped role grants do not cross companies;
   - seeded role permissions match the canonical catalogue;
   - an administrator receives the intended privileges only through the explicit provisioning rule.
6. Keep legacy Next.js and Rust authorization stores separate until a tested identity/permission migration is approved. Do not silently couple SQLite Prisma records to PostgreSQL identities.

## Checkpoint boundary

This is an audit finding, not a completed fix. The permission model is a security policy boundary, so implementation must preserve least privilege and must not invent broad permission equivalences. Phase 1B remains open. Phase 1B.5 project-scope enforcement and Phase 1B.6 refresh rotation have separate closure evidence.



## Implementation update — 2026-12-07

The original mismatch is now addressed in the Phase 1B branch.

### Shared canonical source

- Added `shared/permission-catalog.json` with **139 permission definitions**, role defaults, labels, and transitive dependencies.
- `src/lib/permission-catalog.ts` now imports that shared file.
- Rust bootstrap reads the same JSON using `include_str!`.
- PostgreSQL migration `0021_canonical_permission_catalog.sql` seeds the canonical permission rows and company-scoped role defaults. Existing custom role grants are preserved; the migration adds missing defaults and does not delete existing grants.
- The Prisma permission seed script consumes the same shared catalogue.

### Rust route guard reconciliation

- Replaced broad Rust `*:manage` checks with action-specific canonical permissions across accounting, assets, claims, contractors, expenses, inventory, payments, payroll, procurement, projects, suppliers, and wallets.
- The Rust unit test enumerates the **65 distinct permission codes** currently used by route guards and verifies every code exists in the shared catalogue.
- Least-privilege tests verify that the default USER role does not receive claim creation/approval/reversal, expense reversal, or wallet reversal; manager privileges are explicitly granted by the shared role definition.

### Per-user overrides

- Explicit legacy identity linking now requires the Rust role to match the Prisma role exactly and requires matching super-admin semantics.
- During identity linking, existing Prisma per-user GRANT/DENY overrides are copied to `core.user_permission_override` in the same PostgreSQL transaction as the identity mapping.
- Subsequent Prisma permission changes for mapped users are dual-written to Rust. Rust authorization checks `users:managePermissions`; the Next.js compatibility mirror is compensated if its write fails after a successful Rust update.
- Unmapped legacy users remain in the legacy permission store until they are explicitly linked. Their overrides are copied at link time.

### User provisioning

- Rust/PostgreSQL is now the authority for new company users. SQLite-only registration and legacy user creation are disabled.
- The admin user page now lists and creates users through Rust endpoints and supports assigning project memberships during creation.
- Non-super-admin user creation requires `users:create`; the assigned role cannot contain permissions the actor does not hold. Project assignments must be within the actor's project scope, and non-super-admins can assign only VIEWER project membership.
- User editing/deletion are intentionally disabled in the legacy Prisma routes until equivalent Rust lifecycle endpoints are implemented. The admin page hides those actions rather than mutating only one identity store.

### Validation

- Rust CI: [run 47761811054](https://github.com/alpamish/yakledger/actions/runs/47761811054) — workspace compilation, PostgreSQL migrations, and full Rust workspace/integration tests passed.
- Frontend CI: [run 47761962279](https://github.com/alpamish/yakledger/actions/runs/47761962279) — application and test typechecks plus the full Vitest suite passed.

### Remaining limitations

- The legacy identity mapping operation is available through a super-admin-protected API; a dedicated UI workflow for linking existing accounts is still pending.
- Rust user edit/delete lifecycle endpoints are not yet implemented. Their legacy Prisma-only equivalents return HTTP 410.
- New Rust-only users intentionally receive no legacy JWT. They can use migrated Rust endpoints; legacy Next.js endpoints remain unavailable until a matching existing Prisma identity is explicitly linked.
- Production deployment and existing SQLite permission seeding have not been performed. Before rollout, apply SQLx migrations and run `bun prisma/seed-permissions.ts` against the configured Prisma database.

The permission vocabulary, default role grants, and per-user override APIs are reconciled in code and CI. User lifecycle, route coverage, and identity-boundary work are documented in Phase 1B.5 through 1B.10. Deployment remains a separate, unperformed operation.


## Remediation and verification update

The least-privilege permission policy has now been implemented:

1. `shared/permission-catalog.json` is the shared canonical permission vocabulary used by the Next.js compatibility layer and Rust.
2. The current catalogue contains **139 permission codes**. A fresh source audit found **65 distinct permission codes** used by Rust route guards; all 65 match the canonical catalogue exactly (zero unmatched route permissions).
3. Rust role provisioning and permission evaluation use the canonical codes. The Rust migration/bootstrap path seeds the PostgreSQL permission catalogue.
4. Broad legacy aliases are not used to silently expand privileges. Role assignment checks that the target role's effective permissions do not exceed the actor's permissions.
5. Rust-only users now have per-user GRANT/DENY override endpoints. GRANT and clearing a DENY are checked against the actor's own privileges; all changes are audited.
6. The user administration UI exposes per-user permissions for both mapped legacy users and Rust-only users.

**PostgreSQL verification:** [Rust CI run 47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322) passed the workspace and database-backed tests, including `user_permissions` and `user_lifecycle`.

The original findings above are retained as the audit record; the implementation update supersedes the original "not started" status. No production data was modified.
