# Phase A8 — legacy user directory and permission override revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/users/route.ts` | `a1732a4e479421d28a45abfd35ac8efc207f44e9` |
| `src/app/api/users/[userId]/route.ts` | `1e83a0f104cb356c378c28725ddc05ea9de4cc29` |
| `src/app/api/users/[userId]/permissions/route.ts` | `f900ce0802a97bc10f2140ee71fe0e815ca9ed10` |
| `src/app/api/leave-types/route.ts` | `820dffe9cee13b3e28d27a33c6d7b3ac833201cc` |

## 2. Positive controls to preserve

- Legacy user POST returns 410 and directs provisioning to the canonical Rust/PostgreSQL admin endpoint.
- Legacy user PUT/DELETE return 410 to prevent identity-store divergence.
- Permission override changes require users:managePermissions and attempt to synchronize mapped users to Rust before Prisma mutation.
- If Prisma mutation fails after Rust sync, the route attempts compensating Rust sync.
- Leave-type GET/POST require employees:leave:view/manage respectively; leave types are global reference definitions rather than employee-specific records.

## 3. Residual findings

### User directory lacks explicit tenant/company scope

- `GET /api/users` requires users:view but returns every Prisma user with role, avatar and permission override details. No company/tenant scope or target-admin boundary is visible.
- If users are company-scoped in the final ERP, this endpoint can disclose identities and permission assignments across companies. Either define users as intentionally global platform identities with a platform-admin-only permission or scope the query by company membership.
- Legacy user mutation routes are correctly disabled; preserve this boundary.

### Permission override target and audit controls

- GET/PUT/DELETE `/api/users/[userId]/permissions` check users:managePermissions but do not visibly validate that the target user belongs to the caller's authorized company/tenant or that the caller may administer that target.
- PUT/DELETE synchronize to Rust and then mutate Prisma. Compensation is best-effort; rollback failure is logged but no durable reconciliation state is created.
- Permission override changes do not visibly create audit-log records in the inspected route. Permission grants/revocations are security-sensitive and need an immutable audit record with actor, target, permission, old/new value, canonical mapping and outcome.
- The permission route does not visibly protect privileged permission codes from self-escalation or from assignment by an admin lacking a higher-level delegation policy. Define explicit permission-delegation rules.
- No user/permission-specific API test file was found in the inspected `tests/api` directory listing. Tests were not executed.

### Leave-type reference policy

- Leave-type catalog is global and permission-gated. This is acceptable only if leave definitions are intended to be shared across all companies; otherwise add company ownership and tenant-scoped CRUD. No tenant policy was visible in this route.

## 4. Required Phase B remediation and verification (not authorized)

1. Decide whether user identities and leave-type catalogs are platform-global or company-scoped.
2. If company-scoped, apply company membership/administration scope to user list and permission override target.
3. Add immutable audit events for every permission grant/revoke, including Rust sync and compensation outcomes.
4. Add durable reconciliation state for partial Rust/Prisma permission sync failures.
5. Define delegated permission ceilings and prohibit unauthorized self-escalation.
6. Add cross-company admin-target, permission delegation, sync failure and audit failure tests.

## 5. Evidence boundary

- Source files were fetched and inspected; no dedicated user/permission API test file was found in the inspected API test directory listing; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
