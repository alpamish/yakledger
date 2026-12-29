# Payroll Carry-Forward Repricing Concurrency Hardening

Branch: `phase-b/attendance-employee-scope-auth`
Scope: Phase 1 of the post-loan security/transaction-integrity pass — payroll
payment/carry-forward repricing call graph, serialization, retry/rollback and
regression coverage. PostgreSQL is the only supported test/runtime database
for this work. This remains a single-company Prisma schema; no cross-company
tenant isolation is claimed.

## Audit findings (actual code state before this pass)

The historical security checkpoint (`docs/contract-management/phase-b-security-remediation-checkpoint.md`)
stated that `recordPayrollPayment` ran `repriceLaterPayrolls` after releasing
the employee lock. That statement was stale for the current working tree:
`recordPayrollPayment` already held the per-employee row lock (`UPDATE
"Employee" SET "updatedAt" = "updatedAt" WHERE "id" = ...`) and called
`repriceLaterPayrolls(..., tx)` inside the same transaction. The real
remaining gaps were elsewhere in the payroll mutation graph:

1. **Approval computed before the lock.** `approvePayroll` calculated
   attendance/adjustment figures, advance debt, and the fresh loan proposal
   before acquiring the employee lock, then only re-checked status under the
   lock. A concurrent earlier payment/approval could therefore commit between
   the pre-read and the lock, and approval would freeze stale carry-forward
   figures (and could double-post accounting when two approvals raced because
   the stale-state guard allowed an already-APPROVED row through).
2. **Line edits were partially transactional.** `updatePayrollLine` read the
   line and computed all figures/loan proposals outside its transaction, took
   only the attendance advisory lock (not the employee payroll lock) when
   attendance fields changed, did not re-read the line inside the write
   transaction, did not reprice later open payrolls after changing an approved
   line, and recomputed the employee wallet after commit.
3. **Recalculation had no employee lock.** `recalculatePayroll`, and therefore
   the attendance/adjustment hooks, opened transactions without taking the
   employee payroll lock, could race approvals/payments, did not reprice later
   open payrolls, and did not recompute the derived wallet balance in the same
   transaction.
4. **Draft refresh had no transaction boundary.** `refreshPayrollAttendance`
   read/validated and wrote/audited without a lock, so it could overwrite a
   newer state written concurrently.
5. **Generation check-then-create race.** `generatePayroll` checked for an
   existing period payroll and created outside any serialized transaction.
6. **Deletion and adjustment mutations lacked the lock/repricing chain.**
   `deletePayroll`, adjustment create/delete, and advance-edit adjustments
   wrote audit/adjustment rows without the employee lock; `deletePayroll`
   recomputed the wallet after commit and did not reprice later carry-forward
   chains.
7. **Potential duplicate repricing.** `repriceLaterPayrolls` called the public
   `recalculatePayroll` for approved unpaid dependents, mixing transaction
   wrappers and making it possible for a reprice pass to be re-entered.

## Changes implemented

- Added a single `lockPayrollEmployee(tx, employeeId)` helper wrapping the
  atomic no-op employee-row update used consistently by payroll mutations.
- `generatePayroll` is now one locked transaction that re-checks the unique
  period after taking the lock before computing/creating the draft.
- `approvePayroll` now locks first, re-reads the payroll, recomputes
  attendance/adjustment/debt/loan figures under the lock, treats an already
  approved/paying/paid payroll as an idempotent return (no duplicate
  accounting/allocations), and reprices later open payrolls and refreshes the
  wallet in the same transaction.
- `repriceLaterPayrolls` requires the caller's locked transaction, calls the
  internal `_recalculatePayroll` directly for approved unpaid dependents (no
  nested transaction or recursive second reprice pass), and updates partially
  paid dependents/audit in that same transaction.
- `recalculatePayroll` now locks and re-reads under the lock; after an actual
  open-payroll recalculation it reprices later open payrolls and recomputes
  the employee wallet before commit.
- `refreshPayrollAttendance` runs under the employee lock and transaction.
- `updatePayrollLine` is fully transactional under the employee lock:
  re-reads the line/payroll, verifies attendance manage scope (with its
  advisory lock) before writes, computes debt/loan/overtime figures with the
  transaction client, writes accounting corrections/advance and loan
  allocations/audit, reprices later open payrolls, and recomputes the wallet
  inside the transaction. All validation remains unchanged.
- `deletePayroll` locks and re-reads the payroll under the lock, re-validates
  authorization/history inside the transaction, deletes/reverses journal
  entries/restores loans atomically, reprices later open payrolls, and
  refreshes the wallet before commit.
- `createPayrollAdjustment`, `deletePayrollAdjustment`, and
  `applyAdvanceEditToPayrolls` (adjustment creation) now acquire the employee
  lock and keep their adjustment/audit writes in the same transaction;
  subsequent open-payroll refresh still runs through the locked recalc paths.
- `recordPayrollPayment` retains its existing locked allocation revalidation
  and in-transaction carry-forward repricing / wallet recomputation.

## Regression coverage added

Extended `tests/api/payroll-concurrency.test.ts` (5 new tests, 11 total):

1. Concurrent earlier-payment + later-approval always settles June and leaves
   July's approved net at July's own period (no stale carry-forward).
2. Editing an earlier approved payroll reprices later approved payrolls in the
   same transaction.
3. Rollback and recovery: a pending attendance row in a later period makes
   repricing fail; the payment, cash/expense/accounting rows, July figures and
   June status all roll back with zero partial state. After deleting the
   blocker, retrying the same payment succeeds and reprices July.
4. Concurrent duplicate approvals post one `PAYROLL_APPROVAL` entry, one
   employee approval audit, and one dependent `RECALCULATED` reprice audit.
5. Concurrent generation of the same employee/period returns one payroll with
   one `created: true`.

## Verification run

Executed on PostgreSQL test database (`TEST_PG_DATABASE_URL` port 55433):

- `tests/api/payroll-concurrency.test.ts` — 11 passed.
- Targeted payroll/attendance/loan/adjustment PG suite (14 files) — 121 passed:
  `tests/hr/payroll-cross-period-settlement.test.ts`,
  `tests/api/payroll-adjustments.test.ts`,
  `tests/pg/attendance-payroll-redaction.pg.ts`,
  `tests/api/payroll-payment.test.ts`, `tests/hr/loans.test.ts`,
  `tests/api/attendance-payroll-recalc.test.ts`,
  `tests/api/payroll-wallet-scope.test.ts`,
  `tests/hr/payroll-figures.test.ts`,
  `tests/api/payroll-line-audit-atomicity.test.ts`,
  `tests/api/payroll-concurrency.test.ts`, `tests/hr/payroll-adjustments.test.ts`,
  `tests/hr/payroll-edit.test.ts`, `tests/hr/attendance-recalc.test.ts`,
  `tests/hr/payroll-expenses-toggle.test.ts`.
- `bunx tsc -p tsconfig.json --noEmit` — passed.
- `bun run test:types` — passed.

Full applicable PG suite is run in Phase 4 after all three phases land.

## Residual limitations / notes

- The Prisma schema remains single-company; this work does not add or claim
  tenant isolation.
- The lock is an atomic row update on `Employee`, supported by the active
  PostgreSQL schema; there are no schema migrations in this phase.
- `NEEDS_RECALCULATION` payrolls are intentionally outside
  `ALLOCATING_PAYROLL_STATUSES`; recalculation repricing follows that existing
  status contract.
- No production cutover, data migration, or destructive database operation is
  part of this phase.
