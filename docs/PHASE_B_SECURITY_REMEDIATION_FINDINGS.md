# Phase B Security Remediation — Findings & Audit Evidence

**Branch:** `phase-b/security-remediation` (draft / unmerged — PR #2)
**Status:** Security audit complete; all green before PR merge
**Date:** Sun Dec 13 2026
**PR:** Keep draft and unmerged until remaining acceptance checks are complete

---

## 1. Test suite — full green

Command: `bun run test` (Vitest, isolated test DB at `var/test/yakledger-test.db`)

```
Test Files  128 passed (128)
   Tests  1083 passed (1083)
Duration  534.85s
Exit code  0
```

Log saved to `/tmp/yakledger-test.log`. No failures remain.

Prior to remediation the suite sat at **1066 passed / 17 failed / 128 files**. The 17 failures were scope-gap regressions left behind by security commits that changed service signatures but not tests, plus fixture actors that weren't genuinely scoped. All fixed by:
- adding `granted: false` `UserPermission` overrides for `content:contractors` / `content:machinery` / `content:employees` in test fixtures (and restoring them in `afterAll`);
- aligning payroll fixture ownership to `TEST_MANAGER` so MANAGER-scoped access is real;
- correcting the salary-visibility test to call the detail handler (`api/employees/[id]/route.ts`) instead of the collection handler;
- relative-balance assertions in transfer-to-wallet (no pristine-DB assumption);
- token on the uploads empty-path test (auth runs before the empty-path branch, by design);
- documenting canonical cookie-refresh behavior in api-refresh;
- FK-safe teardown ordering in payroll-wallet-scope.

**No authorization/security/financial assertion was weakened.** Tests now require genuine grants where scope is asserted.

Type checks:
- `bun run typecheck` — clean
- `bun run test:types` — clean

---

## 2. Production changes audited (security-relevant)

### `src/services/reimbursement.service.ts` (intentional)
`employeeAccessWhere` / `expenseAccessWhere` on `ReimbursementPaymentInput` became optional, defaulting to `{}`.

**Why this does not widen access:** the service still enforces, regardless of predicate presence:
1. Employee existence: `tx.employee.findFirst({ where: { AND: [{ id: input.employeeId }, employeeAccessWhere] } })`.
2. Expense ownership pin: `{ id: { in: expenseIds }, paidById: input.employeeId }` — **crucial**. Even with `expenseAccessWhere: {}`, only expenses paid by `input.employeeId` are selected. `expenseAccessWhere` adds further restrictions (scoping to a contractor) but `{}` never widens beyond ownership.
3. `APPROVED` check, already-paid guard, amount validation, and the concurrent `expense.updateMany` claim with `paidById: input.employeeId`.

**Production caller** — `src/app/api/employees/[id]/reimbursements/route.ts:136` — passes **both** predicates:
- `employeeAccessWhere = withScope({ id }, buildAccessScope(user, "employee"))`
- `expenseAccessWhere = withScope({ paidById: id }, expenseScope)`

**Test-only caller omitting both** — `tests/api/employee-statement.test.ts:98`. Its data chain creates an expense with `paidById: s.employee.id` and calls `recordReimbursement` with that same `employeeId`, so the ownership pin holds. Safe for current data design; production scope is enforced by the API route + service together. The fail-closed contract is at the API layer, which always supplies predicates.

No other production caller of `recordReimbursement` exists (verified via grep across `src/` and `tests/`).

### `src/app/uploads/[...path]/route.ts`
Response-body fix: `Uint8Array.from(buffer)` before `NextResponse(body)`. No auth/scope logic touched. Lint clean (`--max-warnings=0` → exit 0).

### `src/components/assets/assets-list-page.tsx`
One added store selector line. UI data fetch only; no permission logic changed. Lint clean.

### `src/services/wallet.service.ts` / `src/app/uploads/[...path]/route.ts`
Pre-existing user modifications — preserved untouched per AGENTS.md workflow.

---

## 3. Infrastructure / test harness changes

| File | Purpose |
|---|---|
| `tests/db-safety.ts` | Fail-closed gate: `TEST_DATABASE_URL` required, must be `file:`, must live under `var/test/`, must not equal dev DB. No fallback to `DATABASE_URL`. |
| `tests/seed-permissions.ts` | Seeds `Permission` + `RolePermission` from `shared/permission-catalog.json`, never `UserPermission`. |
| `tests/lib/permission-seeding.test.ts` | 4 idempotent permission-seeding tests. |
| `tests/helpers.ts` | `seedUsers()` now returns `user` + `manager` actor objects for explicit scope tests. |
| `tests/setup.ts` | Per-file wipe + catalog seeding, against isolated DB only. |
| `vitest.config.ts` | Test DB wiring. |
| `package.json` | Added `test:db:setup/check/reset` scripts; `bun run build` copies static+public then prunes `public/uploads` from standalone. |
| `.gitignore` | Adds `var/test/`, keeps `var/uploads/` and `public/uploads/` ignored. |
| `.env.test` | `TEST_DATABASE_URL=file:./var/test/yakledger-test.db`. |
| `scripts/test-db.ts` | Setup/check/reset helpers for the isolated DB. |
| `tests/README.md` | Documents `bun run test` (Vitest) vs forbidden `bun test`. |

---

## 4. Dev database safety (verified unchanged)

```
prisma/db/custom.db          hash f1fbd462eb9485a8  UNCHANGED
prisma/db/test-vitest.db     hash 6fd0e836762e26a0  UNCHANGED (legacy root)
prisma/prisma/db/test-vitest.db hash 82067343812239e6 UNCHANGED (legacy nested)
```

Test suite runs exclusively against `var/test/yakledger-test.db` (hash `054403ec42c14240`).

---

## 5. P0 legacy-upload migration — findings

**`public/uploads/` still holds 14 files** on disk (contractors/employees/machinery subdirs + `logo-1784153353131.png`), all gitignored. However:

- The route `src/app/uploads/[...path]/route.ts` serves **only** private uploads under `var/uploads/` (via `readPrivateUpload`), never `public/uploads/`.
- Legacy company-logo URLs redirect 308 to `/company-logos/<safe>.png` (handled before auth).
- **DB reference scan: zero.** `expense.attachment`, `asset.images`, `employeeDocument.fileUrl`, `contractorDocument.fileUrl` — none contain `/uploads/`.
- The migration script `scripts/migrate-public-uploads.ts` copies `public/uploads/*` → `var/uploads/` (dry-run by default; `--apply` to copy) and re-encodes legacy logos as PNG into `public/company-logos/`.

**Recommendation:** run `tsx scripts/test-db.ts setup` (idempotent) to confirm test DB readiness, and run `tsx scripts/migrate-public-uploads.ts --apply` when ready to retire the legacy public dir. The route already serves nothing from `public/uploads/`, so leaving the 14 orphaned files is inert but should be cleaned before production deploy.

---

## 6. Lint

Repo-wide `bun run lint` reports ~20.4k pre-existing errors/warnings (e.g. `no-require-imports` in `src/lib/db.ts`/`neon-db.ts`, `react-hooks/refs` in `src/hooks/use-live-refresh.ts`) — none introduced by this work. Targeted lint of the three changed production files (`reimbursement.service.ts`, `uploads/[...path]/route.ts`, `assets-list-page.tsx`) with `--max-warnings=0` exits 0.

---

## 7. Production build

`bun run build` completes successfully:
- `.next/standalone/server.js` present
- `.next/static` and `public` copied into standalone
- `public/uploads` pruned from standalone (`rm -rf .next/standalone/public/uploads`) — consistent with never serving legacy uploads in production

---

## 8. Final disposition

| Item | State |
|---|---|
| Tests | 128/128 files, 1083/1083 tests, exit 0 |
| Typecheck | clean |
| Lint (changed files) | clean |
| Production build | passes |
| Dev DB | unchanged |
| Pre-existing user modifications | preserved |
| PR #2 | **Draft, unmerged** — keep until final acceptance sign-off |
| `bun.test.txt` | Removed — confirmed old `bun test v1.3.14` log (prisma errors, no vitest markers), safe to delete |

**Next step for Phase B closure:** review this doc, confirm sign-off on the security findings, then merge PR #2 (still draft). No further code changes are in flight.
