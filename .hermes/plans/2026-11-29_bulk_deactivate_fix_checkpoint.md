# YakLedger — Bulk Employee Deactivation Fix Checkpoint

Date: 2026-11-29. No commit made (per user instruction).

## Problem

Bulk deactivate (`POST /api/employees/bulk-action` with action "deactivate") set
`status = "INACTIVE"` but did NOT persist `quitingDate`. The single-edit path
(`PUT /api/employees/[id]`) auto-sets `quitingDate` when status changes to
INACTIVE/TERMINATED, preserving existing dates. This inconsistency caused
payroll `generatePayroll` to not detect deactivated employees (it checks
`terminationDate ?? quitingDate` against `periodStart`), resulting in non-zero
gross for employees who should have been excluded.

## Fix

File: `src/app/api/employees/bulk-action/route.ts`

1. **Bulk deactivate**: Fetch current rows first. For employees without an
   existing `quitingDate`, set `quitingDate = now` alongside `status = INACTIVE`.
   For employees with an existing `quitingDate`, only update `status` (preserve
   historical date).

2. **Bulk activate**: Added `quitingDate: null` to the update data, consistent
   with the single-edit path which clears `quitingDate` on ACTIVE.

## Payroll date-boundary logic (verified)

`generatePayroll` in `src/services/hr.service.ts` (line ~355):
```ts
const termination = employee?.terminationDate ?? employee?.quitingDate ?? null;
if (termination && termination < periodStart) {
  workDays = 0; // employment ended before this period
}
```
If `quitingDate` is null (bulk deactivate before fix), termination is null,
so workDays is calculated normally → non-zero gross. After fix, `quitingDate`
is set → termination < periodStart → workDays = 0 → zero gross.

## Verification

- `bun run test:types`: PASS (tsc -p tests/tsconfig.json --noEmit)
- `bunx tsc`: PASS (project-level, no errors)
- Full Vitest suite: not run (no test files exist for this route; project has
  no existing employee bulk-action tests)

## Round-end consistency check

Searched all `INACTIVE`/`BULK_DEACTIVATE` call sites. Only
`bulk-action/route.ts` and `[id]/route.ts` handle deactivation. The single-edit
route already preserves `quitingDate` correctly. No other call sites need changes.

## Diff

```diff
-      case "activate": {
-        const updated = await db.employee.updateMany({
-          where: { id: { in: ids } },
-          data: { status: "ACTIVE" },
-        });
+      case "activate": {
+        const updated = await db.employee.updateMany({
+          where: { id: { in: ids } },
+          data: { status: "ACTIVE", quitingDate: null },
+        });
...
-      case "deactivate": {
-        const updated = await db.employee.updateMany({
-          where: { id: { in: ids } },
-          data: { status: "INACTIVE" },
-        });
-        affected = updated.count;
+      case "deactivate": {
+        const current = await db.employee.findMany({
+          where: { id: { in: ids } },
+          select: { id: true, quitingDate: true },
+        });
+        const now = new Date();
+        const needsDate = current.filter((e) => !e.quitingDate).map((e) => e.id);
+        const hasDate = current.filter((e) => !!e.quitingDate).map((e) => e.id);
+        if (needsDate.length > 0) {
+          await db.employee.updateMany({
+            where: { id: { in: needsDate } },
+            data: { status: "INACTIVE", quitingDate: now },
+          });
+        }
+        if (hasDate.length > 0) {
+          await db.employee.updateMany({
+            where: { id: { in: hasDate } },
+            data: { status: "INACTIVE" },
+          });
+        }
+        affected = current.length;
```

## Scope compliance

- No schema changes.
- No payroll redesign.
- No unrelated modules touched.
- Only `bulk-action/route.ts` modified.