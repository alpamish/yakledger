# Phase A8 — record access grants and user administration security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/access/route.ts` | `926b70c2b766fdb5770cedcdc1f7188af3a04606` |
| `src/app/api/access/[id]/route.ts` | `3d6122aeb4bc0c8bcc696abac0b4a4f202a35c88` |
| `src/lib/access-control.ts` | `7f9c6289e5350243093377bf5351b86b6960e4ae` |
| `src/app/api/users/route.ts` | `a1732a4e479421d28a45abfd35ac8efc207f44e9` |
| `src/app/api/users/[userId]/route.ts` | `1e83a0f104cb356c378c28725ddc05ea9de4cc29` |
| `src/app/api/users/[userId]/permissions/route.ts` | `f900ce0802a97bc10f2140ee71fe0e815ca9ed10` |

## 2. Positive controls to preserve

- Legacy user create/update/delete endpoints are explicitly disabled (410) so identity mutation goes through canonical Rust/PostgreSQL admin endpoints.
- User permission override changes require `users:managePermissions` and synchronize to the canonical Rust identity when a mapping exists.
- Permission override writes attempt compensating rollback in Rust if the legacy Prisma write fails; preserve the dual-store consistency intent and improve observability/recovery.
- Record-access grant creation validates entity against the supported registry, rejects self-grants and calls `canManageRecord`.
- Record access helper allows admin, record owner or user with an existing edit grant; this is broader than the POST comment's "owner or admin only" description and must be made an explicit policy decision.

## 3. Record access residual findings

### Grant listing

- GET requires only `expenses:view`, then returns grants for any supplied entity/entityId without resolving that record under caller scope or checking caller ownership/access. It includes grantee name, email and role. This can disclose access-control relationships for records the caller cannot view.
- The endpoint should resolve the entity row under its entity-specific access scope and require a clear view/manage grant policy before returning grant metadata.

### Grant creation

- POST loads the target entity by ID using an unscoped dynamic model lookup. It then checks owner/admin/edit-grant ability, but does not verify the grantee user is in the same company/tenant or otherwise eligible to access the record.
- The helper's edit-grant branch permits a user who already has edit access to reshare. Confirm whether delegated re-sharing is intended; otherwise restrict to owner/admin.
- The grant upsert and audit log are separate writes, so grant creation may succeed without an audit event. Make grant and audit atomic.
- For entity types with project/company relationships, sharing should not bypass tenant/project boundaries; validate target user and record relationship before creating a grant.

### Grant revocation

- DELETE requires `expenses:edit`, loads any grant by ID and deletes it without checking whether caller owns/manages the underlying record or has permission to revoke that grant.
- It writes the audit event after deletion in a separate operation. A failure can leave revocation without an audit event.
- Resolve grant plus underlying entity under caller scope, apply the same owner/delegated-share policy as creation, and delete plus audit transactionally.

## 4. User listing and permission override endpoints

- GET /api/users requires users:view and returns all users with role and user permission overrides. Confirm this is an admin/global capability and ensure the permission cannot be granted to a project-limited user if user directory visibility should be tenant-scoped.
- User profile/role/password mutation endpoints are disabled as intended.
- Permission override GET/PUT/DELETE require users:managePermissions and read/write legacy userPermission plus canonical Rust override. The endpoint does not visibly validate that target user exists before catalog queries/upsert (FK failure is caught as 500 rather than 404).
- Rust synchronization occurs before the Prisma write; compensating rollback is attempted if Prisma fails. A rollback failure is logged but no durable reconciliation record is created. Add durable sync status/repair reporting and tests for Rust success/Prisma failure and compensation failure.
- User permission override mutation does not visibly create an audit event in the inspected route. Confirm audit requirements and add durable actor/target/permission before/after records.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check record before listing grants; enforce entity-specific view/manage permission.
2. Validate grantee user eligibility and company/project relationship; define delegated re-sharing policy.
3. Require owner/admin or explicit policy for revocation; do not let any expenses:edit user revoke arbitrary grants.
4. Make grant/revoke and audit one transaction.
5. Restrict users:view to intended global/admin roles or apply company/user visibility scope.
6. Add audit for permission overrides and durable Rust/Prisma reconciliation status.
7. Add adversarial tests for arbitrary entity IDs, foreign grantee IDs, non-owner revoke, delegated re-share, cross-company sharing and dual-store partial failure.

## 6. Evidence boundary

- Source files were fetched and inspected. No dedicated record-access API test file was identified in the inspected `tests/api` listing.
- No tests were executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 6. Record-access route and authorization-helper current-source revalidation

Current source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/access/route.ts` | `926b70c2b766fdb5770cedcdc1f7188af3a04606` |
| `src/app/api/access/[id]/route.ts` | `3d6122aeb4bc0c8bcc696abac0b4a4f202a35c88` |
| `src/lib/access-control.ts` | `7f9c6289e5350243093377bf5351b86b6960e4ae` |

Confirmed details:
- GET requires only expenses:view for every record entity and queries grants by arbitrary entity/entityId; no entity-specific record scope or owner/manage authority is applied.
- POST loads target record by ID only; `canManageRecord` returns true for admin, record creator or existing edit grant, but does not establish company/project scope. The target user is not checked for membership in the record's company/project.
- POST upserts grant then writes audit separately; grant can commit without audit.
- DELETE requires expenses:edit, loads grant by ID only and deletes it without verifying grant owner, grantor, entity scope or admin authority; audit is separate.
- No dedicated access-grant API test file was found in the inspected `tests/api` directory.

The earlier matrix finding is confirmed and remains P0. Tests were not executed.
