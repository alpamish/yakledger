# Loan Authorization and Audit Atomicity

Branch: `phase-b/attendance-employee-scope-auth`
Scope: next security audit phase after attendance/payroll remediation — manual
loans and loan repayments (Phase A8 finding "Loans and cash advances").

## Defects confirmed

1. **Unscoped loan creation.** `POST /api/loans` required `cashAdvance:create`
   and delegated to `loanService.create`, which checked only that the employee
   ID existed. A non-admin with the permission could issue a loan for an
   employee outside their employee access scope.
2. **Unscoped loan edits.** `PATCH /api/loans/[id]` loaded and updated the loan
   by ID alone; it neither resolved the loan through employee scope nor
   re-checked scope under the same employee lock used by payroll/repayment.
3. **Unscoped repayments.** `POST /api/loans/[id]/repayment` loaded the loan by
   ID only in the service and could create a repayment for a foreign employee.
4. **Broken loan list scope.** `GET /api/loans` passed `buildListScope(user,
   "loan")`, which emits a `createdBy` predicate for an approval entity. The
   `Loan` model uses `createdById`, so non-admin requests could fail or rely on
   a field that does not exist on the loan record.
5. **Approval-route leakage.** The generic approvals list, single approval and
   bulk approval routes loaded loans by ID without employee scope, so a user
   with `cashAdvance:approve` could see or approve a loan they could not access
   through the loans API.
6. **Split audit writes.** Loan creation recorded its audit row after the
   approval transaction committed (and pending loan creation recorded none);
   manual repayment recorded no audit event; loan PATCH recorded no audit.
7. **Repayment/employee mismatch.** `applyRepaymentApproval` checked only
   `loanId` and amount against the loan, not that the pending `LOAN_REPAYMENT`
   cash transaction belonged to the loan's employee.

## Remediation

- Added `src/lib/loan-access.ts` with:
  - `LoanAccessError` (mapped to HTTP 404, using one non-disclosing message for
    missing and out-of-scope loans);
  - `buildLoanScopeWhere` — employee-scope relation predicate;
  - `findScopedLoan` — scoped loan lookup;
  - `findScopedLoanEmployee` — scoped employee lookup.
- `loanService.create` now acquires the per-employee lock, re-resolves employee
  scope inside the transaction, creates the loan, and writes the `CREATE`
  audit row inside that same transaction for both pending and approved loans.
- `loanService.recordRepayment` acquires the same employee lock, re-resolves
  loan scope inside the transaction, creates the cash transaction, updates the
  loan/balance when approved, and writes the `REPAYMENT` audit row in the same
  transaction.
- `applyRepaymentApproval` now rejects a pending repayment whose `employeeId`
  does not match the loan's employee.
- `PATCH /api/loans/[id]` resolves the loan under employee scope, then locks
  the employee, re-resolves scope under the lock, updates the schedule fields,
  and writes the `UPDATE` audit row atomically. Missing/out-of-scope loans
  return 404; paid/cancelled loans remain 400.
- `GET /api/loans` applies the employee scope relation directly.
- Approvals list/single/bulk now scope loans through employee scope on preflight
  and re-check scope inside the approval transaction under the employee lock.
- `POST /api/loans` and `POST /api/loans/[id]/repayment` map `LoanAccessError`
  to 404.

## Fixtures updated (not production authorization)

- `tests/api/loans.test.ts` explicitly grants the manager record access to the
  shared fixture employee so manager-scoped loan creation/repayment tests have
  a real in-scope employee.
- `tests/hr/loans.test.ts` creates its fixture employee owned by the manager so
  manager-created loans/repayments are legitimately in scope; admin tests are
  unaffected by the ownership change.

## New regression suite

`tests/api/loans-scope.test.ts` (10 tests):

- manager cannot create a loan for an out-of-scope employee;
- manager can create for an in-scope employee and the `CREATE` audit row is
  written;
- manager list returns only in-scope loans;
- manager cannot edit an out-of-scope loan (no mutation);
- manager edit updates the loan and records the `UPDATE` audit row;
- manager cannot repay an out-of-scope loan (no cash transaction, balance
  unchanged);
- manager repayment succeeds and records the `REPAYMENT` audit row;
- direct service callers cannot bypass scope in `loanService.create` or
  `loanService.recordRepayment`;
- repayment approval rejects an employee-mismatched pending repayment;
- approvals route rejects a manager approving an out-of-scope loan.

## Verification

- `bunx tsc -p tsconfig.json --noEmit` — pass
- `bun run test:types` — pass
- Targeted PostgreSQL suite: `tests/api/loans-scope.test.ts` (10),
  `tests/api/loans.test.ts` (12), `tests/hr/loans.test.ts` (20),
  `tests/api/approvals-list.test.ts` (4), `tests/api/approvals-bulk.test.ts`
  (6), `tests/pg/reconciliation.pg.ts` (4 tests, 1 skipped) — 55 passed,
  1 skipped.
- Full PostgreSQL Vitest suite: 148 test files passed, 1317 tests passed,
  1 skipped (1318 total), exit code 0, 669.01s.

## Remaining risks / next candidates

- Payroll carry-forward repricing still runs after the payroll payment
  transaction releases the employee lock (known open concurrency issue from the
  prior checkpoint).
- Generic approvals list for cash transactions and transfers remains unscoped
  by employee/cash-transaction record scope (loans are now scoped).
- `Loan` rows have no direct owner field in `RecordAccess`; loan visibility is
  intentionally derived from employee scope, matching payroll.
