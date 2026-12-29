# Attendance Authorization: Next.js vs Rust Divergence and Safe Integration Plan

Status: audit complete on branch `phase-b/attendance-employee-scope-auth`.
Scope: attendance roster authorization, employee ownership/grants, payroll
attendance-derived privacy, and the integration path to a single canonical
implementation. This document is descriptive; it does not authorize a merge or
a change to any other branch.

## 1. Shared authorization semantics

Both the Next.js (Prisma) and Rust (sqlx/PostgreSQL) attendance surfaces
implement the same policy:

- **Four permission codes** (from `shared/permission-catalog.json`):
  - `employees:attendance:view` — base read capability
  - `employees:attendance:manage` — base manage capability
  - `employees:attendance:view:company` — explicit company-wide roster read
  - `employees:attendance:manage:company` — explicit company-wide roster manage
- **Admin bypass**: administrators (`ADMIN` in Next.js / super admin or `*`
  permission in Rust) always pass.
- **Permission separation**:
  - Base management does not widen reading.
  - Company-wide management does not imply company-wide reading.
  - Only an explicit company-wide permission (or admin) grants company-wide
    roster visibility.
- **Scope resolution**: a non-company user may access employees they own or
  employees shared through an explicit `view`/`edit` grant:
  - Read scope = owned employees + `view` or `edit` grants.
  - Manage scope = owned employees + `edit` grants only.
  - An empty non-company scope denies access; it never means "all employees".
- **No existence leak**: out-of-scope and nonexistent employee/attendance IDs
  receive the same denied response (403 or 404 depending on route).
- **Write serialization**: grant/revoke and attendance writes for one employee
  use the transaction-scoped PostgreSQL advisory lock
  `pg_advisory_xact_lock(hashtext('yakledger-attendance-employee'),
  hashtext(employee_id::text))`. Bulk writes lock employee IDs in sorted order
  to avoid deadlocks.
- **Employee project assignments are informational only** in both
  implementations. They never grant attendance access and never grant
  company-wide visibility.

## 2. Implementation A — Next.js / Prisma (legacy compatibility surface)

Primary files:

- `src/lib/attendance-access.ts`
  - `requireAttendancePermission`, `resolveAttendanceAccess`,
    `employeeInAttendanceScope`, `attendanceEmployeeWhere`,
    `attendanceReadableEmployeeIds`, `redactPayrollLineAttendance`,
    `lockEmployeeAccess`, `lockEmployeesAccess`.
  - `AttendanceScopeError` (HTTP 403) for service-level denial.
- `src/app/api/attendance/route.ts`, `[id]/route.ts`, `day/route.ts`,
  `summary/route.ts`, `bulk/route.ts`
- `src/app/api/approvals/route.ts`, `approvals/bulk/route.ts`,
  `approvals/[entity]/[id]/route.ts`
- `src/app/api/employees/[id]/route.ts`,
  `employees/[id]/financial-summary/route.ts`,
  `employees/financial-summary/route.ts`
- `src/app/api/project-cost/route.ts`
- `src/app/api/payroll/route.ts`, `payroll/export/route.ts`,
  `payroll/[id]/route.ts`
- `src/services/hr.service.ts` (`updatePayrollLine` defense-in-depth)
- `src/lib/access-control.ts` (`buildAccessScope`, `withScope`)

Data model in `prisma/schema.prisma`:

- **Ownership**: `Employee.createdBy` → `User.id`. Single-company model; there
  is no `companyId` on `Employee`, `Attendance`, or `RecordAccess`.
- **Grants**: generic `RecordAccess` table with
  `(entity, entityId, userId, accessType, grantedBy, createdAt)` and a unique
  key on `(entity, entityId, userId)`. Attendance reads
  `RecordAccess(entity = "employee")`; `accessType` is `view` or `edit`.
- **No grant expiry/revocation columns**: grants are deleted to revoke.
- **Assignments**: `EmployeeProjectAssignment` exists and is used only by the
  employee assignments endpoints/UI; attendance authorization does not read it.
- **Attendance uniqueness**: `@@unique([employeeId, date])`.

Route enforcement pattern:

- Every attendance route uses `requireAttendancePermission` or resolves the
  four permissions through `resolveAttendanceAccess`.
- Write routes open an interactive transaction, call `lockEmployeeAccess(tx,
  employeeId)`, re-resolve attendance access inside the transaction, and check
  `employeeInAttendanceScope` (or `companyManage`) before writing.
- Payroll views redact attendance-derived line fields
  (`attendanceDays`, `extraDays`, `extraDaysPayMinor`, `overtimeHours`,
  `overtimePayMinor`) when the caller cannot read that employee's attendance.
- Payroll line edits touching `overtimeHours` or `extraDaysPayMinor` require
  attendance manage scope for the persisted line's employee.

## 3. Implementation B — Rust / PostgreSQL (`sqlx`, multi-tenant)

Primary files:

- `backend/crates/api/src/auth_ext.rs`
  - `resolve_attendance_employee_scope`, `employee_is_readable`,
    `employee_is_manageable`, `lock_employee_access`,
    `lock_employees_access`, and the four permission constants.
- `backend/crates/api/src/routes/payroll.rs`
  - Attendance record create/list/revise/approve handlers.
- `backend/migrations/0069_employee_ownership_and_grants.sql`
- `backend/crates/api/tests/attendance_authorization_employee_scope.rs` (19
  PostgreSQL integration tests)

Database schema in `backend/migrations/0069_employee_ownership_and_grants.sql`:

- **Ownership**: `payroll.employee.owner_user_id` with a tenant-scoped
  composite foreign key `(company_id, owner_user_id)` →
  `core.app_user(company_id, id)`. Legacy rows with unknown owners remain
  `NULL` and are reachable only through explicit grants (or admin/company-wide
  permission).
- **Grants**: dedicated `payroll.employee_grant` table with:
  - `company_id` tenant column and `entity_type = 'employee'` check,
  - `access_type` in `view`/`edit`,
  - `granted_by`, `granted_at`,
  - `expires_at` (expired grants ignored),
  - `revoked_at` (revocation is immediate),
  - unique `(company_id, entity_type, entity_id, user_id)` and partial indexes
    for active/revoked grants.
- **Assignments**: `payroll.employee_project_assignment` is tenant scoped and
  explicitly informational (never an authorization principal).
- **Attendance rows**: `payroll.attendance_record` is scoped by `company_id`;
  employee and grant lookups always filter by the caller's `company_id`.
- **IDs**: UUIDs (`uuid::Uuid`) rather than Prisma CUID strings.

Route enforcement pattern:

- `require_any` checks the base or company-wide permission.
- Create/revise/approve: begin transaction → `lock_employee_access` →
  `resolve_attendance_employee_scope` → `employee_is_manageable`.
- List: resolve scope in a transaction, derive accessible IDs (all company
  employees for company-wide read; granted/owned IDs otherwise), lock them in
  sorted order, filter every query by `company_id` and accessible IDs.
- Denial on unauthorized record lookups returns not-found in some handlers and
  forbidden in others, matching the per-handler test expectations.

## 4. Divergence matrix

| Concern | Next.js (Prisma) | Rust (sqlx) | Integration impact |
|---|---|---|---|
| Runtime role | Legacy compatibility API, backed by a canonical Rust session (`auth-middleware.ts`) | Canonical multi-tenant backend | Next.js should proxy or be retired for attendance writes; do not run two authoritative writers |
| Tenancy | Single-company tables; no `companyId` on Employee/Attendance/RecordAccess | Every row scoped by `company_id`, composite FKs | Any shared database view must introduce/filter `company_id`; records cannot be mapped without a company context |
| Primary keys | CUID strings | UUIDs | Integration needs an ID mapping or one-time data migration; API payload IDs differ |
| Ownership column | `Employee.createdBy` (FK to `User.id`) | `payroll.employee.owner_user_id` (FK to tenant-scoped `core.app_user`) | Map `createdBy` → `owner_user_id` during migration; preserve `NULL` when owner undeterminable |
| Grant store | Generic `RecordAccess(entity='employee', entityId, userId, accessType)` | Dedicated `payroll.employee_grant` rows with `view`/`edit` | Backfill from `RecordAccess` where `entity='employee'`; dedupe on `(company, employee, user)` |
| Revocation / expiry | Delete `RecordAccess` row; no expiry | `revoked_at` + `expires_at`; lazy filtering on read | Baseline grants have no expiry; backfill with `expires_at = NULL`, `revoked_at = NULL` |
| Project assignments | `EmployeeProjectAssignment` (no attendance use) | `payroll.employee_project_assignment` (no attendance use) | No authorization migration needed; keep both informational |
| Attendance uniqueness | `(employeeId, date)` | tenant-scoped `(company_id, employee_id, date)` (attendance_record) | Ensure the canonical tenant key is present before importing rows |
| Permission resolution | `checkUserPermission` (role defaults + per-user DB overrides) | `PermissionSet` from Rust session; admin = super admin or `*` | Both agree on the four codes and base/company split; verify overrides and wildcard semantics during cutover |
| Lock primitive | `pg_advisory_xact_lock(hashtext('yakledger-attendance-employee'), hashtext(employee_id))` | Same PRNG/hashtext seed and employee key | Compatible across backends while both share PostgreSQL; lock ordering on bulk is sorted in both |
| Error semantics | Mix of 403/404 to avoid existence leaks; route-specific | `AppError::Forbidden` / `NotFound`, handler-specific | Contract tests must pin status codes per route before exposing one API |
| Payroll attendance privacy | JSON and CSV exports both redact via `attendanceReadableEmployeeIds` + `redactPayrollLineAttendance`; line edit requires attendance manage scope and explicit auth context under lock | Rust attendance-backed payroll routes not yet at parity for all export/line-edit edges | Add equivalent redaction/line-edit tests on the canonical backend before switching traffic |

## 5. Defects found and fixed in this phase (Next.js)

1. **JSON payroll export leaked attendance-derived fields.**
   - `GET /api/payroll/export?format=json` serialized raw payroll lines, while
     the CSV path applied attendance redaction.
   - Fixed in `src/app/api/payroll/export/route.ts`: both formats now compute
     `readableEmployeeIds = attendanceReadableEmployeeIds(...)` and apply
     `redactPayrollLineAttendance` through a shared `redactPayload` helper
     before serialization/streaming.
2. **Payroll line attendance edits lacked locked re-authorization and service
   defense-in-depth.**
   - `PATCH /api/payroll/[id]` now passes an explicit authorization context
     `{ actor: result.user }` to `updatePayrollLine`.
   - `updatePayrollLine` (`src/services/hr.service.ts`) now:
     - requires an explicit actor whenever `overtimeHours` or
       `extraDaysPayMinor` are modified (direct service callers cannot bypass);
     - reads the employee ID from the persisted payroll line inside the
       transaction (never request input);
     - acquires `lockEmployeeAccess(tx, employeeId)` and re-resolves
       `resolveAttendanceAccess(actor, tx)` inside the same transaction before
       any write;
     - rejects with `AttendanceScopeError` (mapped to HTTP 403 by the route)
       and rolls back with zero partial updates.
   - The route remains single-line; no batch update endpoint was introduced.
3. **Regression tests added**:
   - `tests/pg/attendance-payroll-redaction.pg.ts` (14 tests): JSON redaction
     without attendance read permission, JSON values kept with attendance read,
     CSV/JSON parity (shown and redacted states), company-wide read exposure,
     mixed-scope line updates, unauthorized no-op, and service-level
     defense-in-depth (missing context, removed permission, out-of-scope
     employee, authorized edit, non-attendance edit unaffected).
   - Removed an unused invalid `ADMIN_ROLES` import in
     `tests/pg/attendance-authorization.pg.ts` so `bun run test:types` passes.
4. **Access grant revoke ownership check restored (found by the full suite).**
   - `DELETE /api/access/[id]` only re-verified record ownership inside the
     employee branch, so a non-owner with `expenses:edit` could revoke grants
     on non-employee records.
   - Fixed by restoring `canManageAccessForRecord` ownership verification for
     non-employee entities before the transaction; employee grants keep the
     locked in-transaction re-verification. The full `tests/api/access.test.ts`
     suite passes.

## 6. Safe integration plan

Constraints: do not merge, overwrite, or modify
`phase-b/postgresql-only-migration` (or any other branch) from this work. No
force-pushes, no SQLite, no Docker, no production database changes.

### Phase 0 — Freeze and inventory (current)

- Keep `phase-b/attendance-employee-scope-auth` as the attendance workstream
  branch and `phase-b/postgresql-only-migration` untouched.
- Treat this document and the PostgreSQL/Vitest suites as the compatibility
  specification.
- Do not expose Next.js attendance routes as a second authoritative writer in
  production; `auth-middleware.ts` already states legacy Next.js routes are
  compatibility-only and depend on a canonical Rust session.

### Phase 1 — Contract tests first

1. Extract the attendance authorization matrix into a backend-neutral contract
   table (four permissions, ownership, view/edit grants, company variants,
   empty-scope denial, no-existence-leak, lock ordering).
2. Keep the Rust 19-test suite green.
3. Extend the Rust side with equivalent tests for payroll export JSON/CSV
   attendance redaction and payroll-line attendance manage scope, mirroring
   `tests/pg/attendance-payroll-redaction.pg.ts`.
4. Pin HTTP status/error text per route for both stacks before routing traffic.

**Implemented in this stage (Next.js side of the contract):**

- `tests/pg/attendance-authorization-contract.pg.ts` — 14 tests pinning the
  shared matrix decisions and route status codes, independent of any Rust
  runtime:
  - ownership grants manage/read (200), admin bypasses scope (200);
  - explicit `edit` grant authorizes manage (200), `view`-only grant does not
    (403 with the pinned message `You do not have permission to manage
    attendance for this employee`);
  - base manage permission alone never widens record access (403, zero rows
    written);
  - denied manage blocks write even for an owned employee (403, zero rows);
  - `view:company` alone does not authorize creation (403);
    `manage:company` authorizes write for any employee (200);
  - empty non-company scope denies (403, never "all employees");
  - nonexistent and out-of-scope employee IDs return an identical 403 body
    (no existence leak), and a denied write leaves the persisted row unchanged;
  - an `EmployeeProjectAssignment` alone never grants attendance access (403);
  - the list endpoint returns only rows inside the caller's read scope;
  - bulk writes over two in-scope employees succeed (sorted lock order, no
    deadlock rejections).

### Phase 1b — Read-only reconciliation & explicit mismatch report

- `tests/pg/attendance-authorization-reconciliation.pg.ts` — walks the full
  matrix above against live route handlers, comparing each observed decision
  with the expected contract decision, and accumulates an explicit
  `{ scenario, expected, actual, risk }` mismatch list. It also verifies the
  `resolveAttendanceAccess` company flags and list-scope filtering.
- The suite fails if any mismatch is recorded and prints the report body to
  stdout so an operator can attach it to the cutover checklist. Current
  result: **zero mismatches**.

### Measurable parity, rollback, and cutover criteria

Parity gates (all must hold before flipping traffic to the Rust handlers):

1. Every Phase 1 contract row passes on both stacks; the Next.js contract suite
   (`attendance-authorization-contract.pg.ts`) and the Rust
   `attendance_authorization_employee_scope` suite agree row-for-row.
2. The reconciliation/mismatch report exits with zero mismatches.
3. Payroll attendance redaction parity: JSON and CSV exports redact the same
   fields for the same employees on both stacks
   (`attendance-payroll-redaction.pg.ts` on Next.js; Rust equivalent before
   cutover).
4. Lock compatibility: both stacks issue
   `pg_advisory_xact_lock(hashtext('yakledger-attendance-employee'),
   hashtext(employee_id))` and sort employee IDs on bulk writes, so mixed
   traffic serializes.
5. Status-code parity per route is pinned (403 vs 404 documented in §4) and
   identical across stacks.

Rollback criteria:

- Any parity gate failing after a flag flip is an immediate rollback trigger.
- Rollback restores the previous route flag only; it never rewrites migrations,
  never mutates `phase-b/postgresql-only-migration`, and never force-pushes.
- Because both stacks share the advisory-lock contract and write the same
  PostgreSQL rows, a rollback needs no data repair as long as the failing gate
  is a routing/decision divergence, not a data-shape change.

Cutover criteria:

- Read traffic (list/day/summary) may move first once gates 1–2 and 5 hold.
- Write traffic moves only after gates 1–4 hold and shadow reads match on a
  sample of live-equivalent data.
- Retirement of the Next.js authorization implementation (Phase 4 below)
  requires every gate plus a verified production migration window; it is out of
  scope for this branch.

### Phase 2 — Data reconciliation plan (read-only rehearsal)

1. Produce a dry-run mapping from Prisma to Rust schema using a disposable
   PostgreSQL database:
   - `Employee.id` (CUID) → UUID mapping table;
   - `Employee.createdBy` → `payroll.employee.owner_user_id` (tenant resolved
     from the user/session company context);
   - `RecordAccess(entity='employee')` → `payroll.employee_grant` with
     `expires_at = NULL`, `revoked_at = NULL`, preserving `accessType`;
   - `EmployeeProjectAssignment` → `payroll.employee_project_assignment`
     (informational only).
2. Assert no owner is invented: rows without a determinable owner stay `NULL`.
3. Verify no grant grants company-wide scope and no duplicate
   `(company, employee, user)` rows remain.
4. Run invariant checks: count of employees, grants per user, ownership parity,
   and attendance row uniqueness after mapping.

### Phase 3 — Route cutover behind flags

1. Keep Next.js attendance routes read-only or proxy-only first; route writes
   to the Rust handlers.
2. Use the same advisory-lock seed/key contract so mixed traffic during
   cutover serializes correctly.
3. With each flag flip, enable shadow comparison for list/day/summary responses
   and payroll redaction outputs between Next.js and Rust.
4. Roll back by restoring the previous route flag; never mutate the protected
   branch or rewrite migrations.

### Phase 4 — Retire duplicate model

- Once Rust parity tests (including payroll redaction and line-edit defense)
  pass and shadow reads match, retire the Next.js attendance authorization
  implementation or reduce it to a thin proxy.
- Remove temporary mapping tables only after a verified production migration
  (out of scope here).

## 7. Verification evidence

Commands used (PostgreSQL-only disposable test database):

- `bunx tsc -p tsconfig.json --noEmit` — pass
- `bun run test:types` — pass
- `bun run test` — full Vitest PostgreSQL suite: 147 test files passed,
  1307 tests passed, 1 skipped (1308 total), exit code 0, 621.14s
- `TEST_PG_DATABASE_URL=... npx vitest run -c vitest.pg.config.ts tests/pg/attendance-payroll-redaction.pg.ts` — 14/14 pass
- `TEST_PG_DATABASE_URL=... npx vitest run -c vitest.pg.config.ts tests/pg/attendance-authorization.pg.ts` — 18/18 pass
- `TEST_PG_DATABASE_URL=... npx vitest run -c vitest.pg.config.ts tests/api/access.test.ts` — 4/4 pass
- Rust: `cargo test -p yl-api --test attendance_authorization_employee_scope` — 19/19 pass (prior verified run)

## 8. Remaining risks / open items

- Next.js legacy schema is single-company; mapping into the tenant-scoped Rust
  tables requires a reliable company context for every legacy row.
- Grant expiry/revocation semantics differ; baseline migration should not
  invent expiry dates.
- Rust parity for payroll export redaction and payroll-line attendance manage
  scope is not yet covered by Rust integration tests in this branch.
- Cross-stack CUID/UUID identifier mapping is not implemented here; it must be
  designed and rehearsed in a disposable PostgreSQL database before any
  cutover.
- Error status codes are not uniform across handlers; pin them with contract
  tests before client changes.
