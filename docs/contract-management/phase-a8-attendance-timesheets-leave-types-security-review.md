# Phase A8 — attendance, timesheets and leave-type security revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/timesheets/route.ts` | `74aa16ad34ad2896ef292e2ed0c3718bc110f85c` |
| `src/app/api/timesheets/[id]/route.ts` | `6689d627eae5da4652104e8a89d36ea33b1cf8e4` |
| `src/app/api/timesheets/[id]/approve/route.ts` | `f4d421465997f5a86c920e460dc2db0c85b3ea0c` |
| `src/app/api/timesheets/bulk/route.ts` | `5a27ed4e1c6405a25b890b44049b645d5fed346b` |
| `src/app/api/timesheets/monthly-summary/route.ts` | `dc14bd14f8f9098d50cfde992b7b219d11c7040e` |
| `src/app/api/attendance/route.ts` | `cd3923b75bd315df4e86efbd3b444498c37eb5b1` |
| `src/app/api/attendance/[id]/route.ts` | `3a68bd62b71f28b9241e373eda1051d353935dc2` |
| `src/app/api/attendance/bulk/route.ts` | `47d3ba5d6811ada7908a3b36ef1d67b397cd073f` |
| `src/app/api/attendance/day/route.ts` | `2be53d1c59a703da2cc3b1037807ef754ba29115` |
| `src/app/api/attendance/summary/route.ts` | `7162fa465df19b158c642efb4a0a74cd4061766d` |
| `src/app/api/leave-types/route.ts` | `820dffe9cee13b3e28d27a33c6d7b3ac833201cc` |

## 2. Positive controls to preserve

- Timesheet list and monthly summary use list scope; timesheet edit/delete resolve existing timesheet under access scope.
- Timesheet edit blocks non-admin changes to approved rows and resets approval after non-admin edits; preserve approval-state policy.
- Attendance list uses list scope; attendance detail edit/delete uses access scope; summary uses aggregate scope.
- Attendance bulk checks existing rows under attendance scope and refuses to overwrite an existing row outside the caller's scope. Existing test explicitly covers this.
- Attendance day uses access scope for attendance records so pending rows are visible to actors allowed to act on them.
- Attendance creation/update and bulk update recalculate affected payrolls after the attendance write; recalculation failures are logged and must not fail the attendance write. Preserve this retry/reconciliation contract.
- Attendance date parsing and hours calculations use dedicated helpers; retain date-only and timezone semantics.
- Timesheet single and bulk creation calculate hours and snapshot contract/machinery rates. Bulk timesheet creation is transaction-wrapped; preserve rate snapshots and calculation rules.

## 3. Residual findings

### Timesheet create, update and approval

- Single timesheet POST requires timesheets:create but resolves active contractor contract by contractorId and machinery by machineryId without visible caller scope. The contractorId, machineryId, optional machineryRateId and contractId are not all validated as belonging to one authorized company/project before rate resolution and create.
- Bulk timesheet POST requires timesheets:create but preloads machinery and contractor contracts by IDs without caller scope, then creates every row in a transaction. It has no company/project validation for contractor/machinery/contract/rate references.
- Timesheet PUT scopes the existing timesheet, but replacement contractor/machinery/contract/rate references are not visibly scope-checked. The timesheet update and audit log are separate writes.
- Timesheet DELETE scopes existing row and protects approved rows, but audit and delete are separate writes.
- Timesheet approve route requires timesheets:approve but loads/updates by ID without timesheet scope. It also writes approval and audit separately. A user with broad approve permission can target a foreign timesheet ID.
- Timesheet list/monthly-summary scopes are positive controls; they do not authorize ID-based mutation routes.

### Attendance create, bulk and day roster

- Attendance POST loads an existing employee/date record by unique key without scope; it then scopes an existing attendance record before updating. However, if no attendance row exists, it creates attendance for the request employeeId without first resolving the employee under caller scope. It also calls computeAttendanceHours before that employee-scope check.
- Attendance bulk preloads every employee by ID without employee scope. Existing attendance rows are scope-filtered, but the create branch can create attendance for foreign employees with no existing row. It also queries duplicate rows outside scope to report that the employee/date already exists; this reveals existence of a foreign attendance row for a guessed ID/date.
- Attendance day roster loads all active employees globally with no employee scope, then pairs them with attendance rows filtered by attendance scope. This can expose employee names/department/job title outside the caller's project/company and can make roster totals inconsistent with the visible attendance subset.
- Attendance summary uses aggregate attendance scope, but should validate the requested employeeId against employee scope as a defense-in-depth check and to avoid inconsistent not-found behavior.
- Leave type GET/POST uses only leave permissions and global employeeLeaveType queries; no company/project scope. Decide explicitly whether leave types are global shared reference data or company-specific settings. If company-specific, add company scope and prevent cross-company mutation.

### Transaction and audit boundaries

- Timesheet create writes record and audit in one transaction. Bulk timesheet create commits rows then writes one audit event separately; failure can leave created rows without the batch audit.
- Attendance single create/update writes attendance, then payroll recalculation separately by design. Keep the documented best-effort recalc behavior, but add a durable retry/reconciliation signal rather than silently relying only on logs.
- Attendance bulk writes rows in a transaction and recalculates after commit. Preserve atomic batch writes and make failed recalculation observable/retryable.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/attendance-bulk.test.ts` | `7826c2ae304d871563d41e27d12aa297b539dc0e` | Date/status/overtime validation, upsert/dedup, DATA_ENTRY permission, and refusal to overwrite record outside scope. |
| `tests/api/attendance-day.test.ts` | `e8b7738300d0037ef8f416323f94626b5310078b` | Date validation, active/inactive roster, pending row visibility and authentication. |
| `tests/api/attendance-payroll-recalc.test.ts` | `e9e61773e0edd4a9e76217a8a92eda67b5c9fd2b` | Payroll draft recalculation on approved create/approve/delete and NEEDS_RECALCULATION flag. |
| `tests/api/attendance-update.test.ts` | `2f3f4df9ff56bb78371dadc2a720884bd7dca597` | Time/overtime field preservation and recomputation. |
| `tests/api/timesheets-hours.test.ts` | `b082ff452e59588a7fba40f1711ef59168ffa2c4` | Single/bulk hours and overtime calculation. |
| `tests/api/timesheets-monthly-summary.test.ts` | `931405803c59c0e46c40b99ce5b7c869d2126c68` | Daily/contractor/machinery aggregation, filters, empty month and list-scope parity. |

No dedicated timesheet CRUD/approval cross-company scope test or leave-type scope test was identified in the inspected `tests/api` listing. Attendance bulk has a positive scope-negative update test, but not foreign employee create tests. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check employees before attendance create/single/bulk and day-roster queries; constrain roster employee rows to the same employee scope as attendance.
2. Validate contractor, machinery, contract and rate IDs under one company/project for single/bulk timesheets and timesheet updates.
3. Add timesheet scope to approve route; bind child references to parent and actor scope.
4. Validate attendance summary employee ID under employee scope and avoid leaking existence of foreign attendance duplicates.
5. Define leave-type global vs company-specific policy and enforce it consistently.
6. Preserve hours calculations, rate snapshots, approval transitions, payroll recalculation semantics and existing scope-negative tests.
7. Add cross-company/project create/update/approve tests, bulk mixed-scope payload tests, day-roster privacy tests and failure/retry tests for payroll recalculation/audit.

## 6. Evidence boundary

- Listed source and test files were fetched and inspected; tests were not executed.
- This is a targeted route review; service/helper call sites and complete timesheet/attendance test inventory remain open.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 8. Timesheet route-tree and service-reference revalidation

Current route tree contains list/create, detail update/delete, per-ID approve, bulk create and monthly summary. Exact files:

| Path | Blob SHA |
|---|---|
| `src/app/api/timesheets/route.ts` | `74aa16ad34ad2896ef292e2ed0c3718bc110f85c` |
| `src/app/api/timesheets/[id]/route.ts` | `6689d627eae5da4652104e8a89d36ea33b1cf8e4` |
| `src/app/api/timesheets/[id]/approve/route.ts` | `f4d421465997f5a86c920e460dc2db0c85b3ea0c` |
| `src/app/api/timesheets/bulk/route.ts` | `5a27ed4e1c6405a25b890b44049b645d5fed346b` |
| `src/app/api/timesheets/monthly-summary/route.ts` | `dc14bd14f8f9098d50cfde992b7b219d11c7040e` |
| `tests/api/timesheets-hours.test.ts` | `b082ff452e59588a7fba40f1711ef59168ffa2c4` |
| `tests/api/timesheets-monthly-summary.test.ts` | `931405803c59c0e46c40b99ce5b7c869d2126c68` |

### Positive controls

- Timesheet list and monthly summary apply timesheet list scope; monthly-summary test explicitly verifies scope behavior.
- Timesheet update/delete resolve existing timesheet under timesheet scope and enforce admin-only edits/deletes for approved records.
- Single create and bulk create write their timesheet rows transactionally; single create includes audit in the transaction.
- Rate snapshots use effective contract rate at work date and are recalculated on billing-relevant edit; history remains immutable after later rate changes.
- Existing tests cover time calculations, default work hours, rate snapshots, monthly aggregation and permission gates.

### Confirmed residual findings

- Single POST requires timesheets:create but does not resolve contractorId, machineryId or supplied contractId under caller scope. Active contract auto-discovery is by contractorId only; machinery is loaded by ID only. Rate resolution is based on those IDs, not actor scope.
- Bulk POST prefetches machinery and active contracts globally by submitted IDs and creates all rows in a transaction without contractor/machinery/contract scope validation. The audit event is written after the transaction and can fail after all timesheets commit.
- Per-ID approve route loads timesheet by ID only, changes approval status, then writes audit separately. It does not apply timesheet scope; a user with timesheets:approve can approve a foreign timesheet.
- PUT validates current timesheet scope, but accepts replacement contractorId/machineryId/contractId without scoped relationship checks. The machinery and contract lookups are ID-only. Mutation and audit are separate writes.
- DELETE writes audit before deleting, in separate operations; if delete fails, audit can claim a deletion that did not occur. It should be one transaction with scoped row revalidation.
- Monthly summary is a positive control and should not be conflated with the unscoped create/approve handlers.

Tests were inspected, not executed. The inspected tests do not cover foreign contractor/machinery/contract IDs on single/bulk create or update, cross-tenant direct approve, and audit-failure rollback.


## 9. Attendance route-tree and employee scope revalidation

Current route tree contains list/upsert, per-ID edit/delete, bulk upsert, day roster and summary. Exact files:

| Path | Blob SHA |
|---|---|
| `src/app/api/attendance/route.ts` | `cd3923b75bd315df4e86efbd3b444498c37eb5b1` |
| `src/app/api/attendance/[id]/route.ts` | `3a68bd62b71f28b9241e373eda1051d353935dc2` |
| `src/app/api/attendance/bulk/route.ts` | `47d3ba5d6811ada7908a3b36ef1d67b397cd073f` |
| `src/app/api/attendance/day/route.ts` | `2be53d1c59a703da2cc3b1037807ef754ba29115` |
| `src/app/api/attendance/summary/route.ts` | `7162fa465df19b158c642efb4a0a74cd4061766d` |
| `tests/api/attendance-bulk.test.ts` | `7826c2ae304d871563d41e27d12aa297b539dc0e` |
| `tests/api/attendance-day.test.ts` | `e8b7738300d0037ef8f416323f94626b5310078b` |
| `tests/api/attendance-payroll-recalc.test.ts` | `e9e61773e0edd4a9e76217a8a92eda67b5c9fd2b` |
| `tests/api/attendance-update.test.ts` | `2f3f4df9ff56bb78371dadc2a720884bd7dca597` |

### Positive controls

- Attendance list uses attendance list scope; per-ID update/delete resolve row under attendance scope.
- Bulk upsert scopes existing attendance rows and rejects overwrite of an existing row outside caller scope.
- Day roster intentionally uses attendance access scope (so pending records are visible to approvers); attendance summary uses aggregate scope.
- Approved attendance changes trigger best-effort payroll recalculation; the attendance write is not falsely reported as failed if recalculation fails.
- Existing tests cover bulk overwrite denial for an existing out-of-scope row, date/time math, attendance payroll recalculation and pending-record visibility.

### Confirmed residual findings

- Single POST upsert looks up employeeId/date globally, but only checks attendance scope when an existing attendance row is found. For a new row, it creates attendance without resolving employeeId under employee scope. A caller with attendance manage/create permission can create attendance for a foreign employee.
- Bulk POST preloads all referenced employees using an unscoped employee.findMany. It scopes existing attendance rows and rejects out-of-scope existing rows, but does not scope-check the employee IDs for new rows. A foreign employee with no attendance on that date can be assigned attendance by the caller.
- Day roster `GET /api/attendance/day` loads active employees globally with no employee scope, then combines them with scoped attendance records. It returns employee names, job titles, departments and work schedules for every company/project, and counts foreign employees as unmarked. This is a confirmed global roster disclosure.
- Bulk payroll recalculation occurs after the attendance transaction and is best-effort. Preserve that operational policy, but expose/retry failures observably; do not silently lose recalculation work.
- Per-ID attendance update/delete are scoped, but attendance mutation and payroll recalculation are separate operations by design. No attendance audit event is visible in the inspected create/bulk/update/delete routes; confirm the required audit policy for HR changes.

### Existing tests inspected (not run)

- `attendance-bulk.test.ts` covers overwrite denial when an existing row is outside scope, but not creating a new row for a foreign employee with no existing attendance.
- `attendance-day.test.ts` covers roster content and pending visibility but not company/project roster isolation.
- `attendance-payroll-recalc.test.ts` covers approved/pending payroll recalculation behavior.
- `attendance-update.test.ts` covers preserving clock/overtime values, not scope.

Tests were inspected, not executed.
