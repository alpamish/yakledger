# Prisma PostgreSQL Migration Baseline Plan

**Status:** candidate generated, committed, and rehearsed on disposable PostgreSQL databases. Production baseline marking remains pending; no production database was inspected or changed. Candidate commit: `e128499159382d7c03fb1db664b82b421883f22e`.

The committed candidate contains 75 tables, 44 enums, and 288 indexes; it contains no `DROP` statements and no `_sqlx_migrations` reference. CI generated it from the canonical schema with the SQLx mirror block removed, applied it to an empty database, and verified no schema drift.

## Why a baseline is required

The canonical Prisma schema is PostgreSQL and the repository now has a candidate initial migration at `prisma/migrations/00000000000000_init/migration.sql`. CI applies it to an empty PostgreSQL database and checks schema equivalence. A separate existing-database baseline rehearsal uses `db push` followed by `migrate resolve --applied` on a disposable SQLx-populated database.

The Rust SQLx migration history is separate and already checked in. Prisma migrations must own only the Prisma-managed `public` schema; SQLx migrations continue to own the named Rust schemas. Do not generate a Prisma migration that attempts to recreate or alter SQLx-owned schemas.

**Important coexistence detail:** the SQLx migration runner stores its history in `public._sqlx_migrations`. That makes a SQLx-initialized database non-empty from Prisma Migrate's perspective, even before Prisma tables exist. On that existing-schema path, rehearse `db push` on a disposable copy, verify exact Prisma schema equivalence and unchanged SQLx history, then use `migrate resolve --applied` to mark the baseline. Use `migrate deploy` to apply the initial migration on a genuinely empty database. Never try to replay the initial migration over the SQLx metadata table.

## Required inputs before production baseline

1. A verified, encrypted, restorable PostgreSQL backup from the target environment, plus a separately protected inventory/export of cluster roles, memberships, tablespaces, object ownership, and grants. The repository dump uses `--no-owner --no-privileges` and does not capture cluster-wide roles/tablespaces.
2. A restore of that backup into an isolated scratch database with the required roles/tablespaces provisioned, followed by explicit ownership/grant reconciliation.
3. The exact deployed application commit and Prisma schema version.
4. A schema inventory of `public`, including tables, columns, types, defaults, indexes, constraints, extensions, and the current `_prisma_migrations` state (if present).
5. Confirmation that SQLx-owned schemas and their `_sqlx_migrations` history are unchanged by Prisma operations.
6. Generate the candidate from a temporary copy of `prisma/schema.prisma` with the marked `SqlxMigration` mirror block removed. Keep that ignored mirror in the canonical runtime schema so `prisma db push` preserves the populated SQLx metadata table; never include the mirror in Prisma's initial baseline SQL.
7. A rollback/recovery plan and an approved maintenance window for any production metadata operation.

Do not use the development database, a legacy SQLite file, or a live production database as a scratch target.

## Historical financial constraint validation

SQLx migration `0029_financial_amount_bounds.sql` intentionally added five financial `CHECK` constraints as `NOT VALID`. PostgreSQL enforces these checks for new or updated rows, but the constraints remain unvalidated for pre-existing rows until explicitly validated. This is a known migration follow-up, not proof that historical data is clean.

The affected invariants are:

- `contractors.claim.paid_minor <= net_minor` (`ck_claim_paid_not_over_net`);
- `procurement.supplier_invoice.paid_minor <= total_minor` (`ck_supplier_invoice_paid_not_over_total`);
- `payroll.payroll_run.paid_minor <= net_minor` (`ck_payroll_run_paid_not_over_net`);
- `payroll.payroll_line.paid_minor <= net_payable_minor` (`ck_payroll_line_paid_not_over_net_payable`); and
- `assets.fixed_asset.accumulated_depreciation_minor <= cost_minor - salvage_minor` (`ck_fixed_asset_depreciation_not_over_depreciable`).

Before any production baseline or release decision, run the following read-only preflight against a restored, isolated copy of the target database and retain the results:

```sql
SELECT 'claim' AS invariant, count(*) AS violations
FROM contractors.claim WHERE paid_minor > net_minor
UNION ALL
SELECT 'supplier_invoice', count(*)
FROM procurement.supplier_invoice WHERE paid_minor > total_minor
UNION ALL
SELECT 'payroll_run', count(*)
FROM payroll.payroll_run WHERE paid_minor > net_minor
UNION ALL
SELECT 'payroll_line', count(*)
FROM payroll.payroll_line WHERE paid_minor > net_payable_minor
UNION ALL
SELECT 'fixed_asset_depreciation', count(*)
FROM assets.fixed_asset
WHERE accumulated_depreciation_minor > cost_minor - salvage_minor;

SELECT n.nspname AS schema_name, r.relname AS table_name,
       c.conname, c.convalidated, pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class r ON r.oid = c.conrelid
JOIN pg_namespace n ON n.oid = r.relnamespace
WHERE c.conname IN (
  'ck_claim_paid_not_over_net',
  'ck_supplier_invoice_paid_not_over_total',
  'ck_payroll_run_paid_not_over_net',
  'ck_payroll_line_paid_not_over_net_payable',
  'ck_fixed_asset_depreciation_not_over_depreciable'
)
ORDER BY n.nspname, r.relname, c.conname;
```

Do not run `VALIDATE CONSTRAINT` until every corresponding violation count is zero and any historical discrepancies have been reconciled through approved, auditable business corrections. Then validate each constraint in a controlled database operation, confirm `pg_constraint.convalidated = true` for all five, and retain the query output as release evidence. Do not silently rewrite historical financial records or mark the constraints validated without checking the actual target data.

The automated backup/restore drill compares the constraint catalog, including each constraint's validation state, and checks financial invariants on both source and restored databases. That proves the restore preserves the source state; it does not by itself prove that a deliberately `NOT VALID` constraint has been validated. The drill also checks the payroll-run paid-versus-net invariant independently.

The drill's table-data comparison is limited to per-table row counts; it does not compute row-by-row or canonical table-content checksums. Equal row counts plus matching aggregate invariants are useful restore smoke checks, but they are not proof that every restored row value matches the source. Treat the drill as structural and selected-accounting verification, and require domain-specific reconciliation on the restored target copy for cutover-sensitive records. Do not describe the current drill as exact data equivalence.

## Domain-level accounting reconciliation findings

A source-level review found that immediate manual loan repayments previously read `Loan.balanceMinor`, created the cash transaction, and updated the loan outside one transaction and without the employee serialization lock used by payroll approval and pending cash-transaction approval. Concurrent repayments could therefore both pass a stale-balance check and overwrite the same reduced balance. This was corrected on the PostgreSQL-only branch: immediate repayment now acquires the employee row lock, re-reads the loan, creates the repayment row, updates the loan, and recomputes the employee cash balance in one transaction. A PostgreSQL regression test submits two repayments that individually fit but jointly exceed the outstanding balance and asserts only one commits.

A follow-up review found a second edge case in the pending-approval path: a manager-created repayment could remain pending while payroll reduced the loan balance. The approval helper previously clamped the loan reduction to the remaining balance but left the full cash transaction amount approved; the employee cash-account calculation counts that full transaction amount. This could leave an unallocated overpayment. The approval helper now fails closed when the loan is no longer active or the pending amount exceeds the current outstanding balance. Because the generic approval route performs the status update and wallet effect in one transaction, the error rolls back the approval; the API maps the condition to HTTP 409 so HR can correct or reject the pending row. A regression test covers a pending repayment that becomes too large after payroll deduction. The immediate-repayment and pending-repayment guards passed the full PostgreSQL CI suite.

A third review found that pending loan approval and immediate loan issuance did not share the employee serialization lock used by payroll and repayment. Two concurrent approvals could both read a pending loan and create duplicate disbursement transactions. Loan creation and approval now acquire the employee row lock before changing loan/cash state; approval re-reads the loan after the lock, and the generic approval route also locks and revalidates before changing approval status. A regression test submits two simultaneous approvals for the same pending loan and asserts exactly one disbursement and one employee cash-balance effect. This additional approval/issuance fix is pending its own CI validation.

The following cross-ledger checks are not currently part of `backend/scripts/db-restore-drill.sh` and remain explicit reconciliation gaps:

- Payroll payment rows: compare each payroll's `totalPaidMinor` with the sum of its `PayrollPayment.amountMinor` rows, and compare the resulting amount with the payroll's net payable and payment status. The restore drill currently checks paid-versus-net bounds, not payment-row aggregation.
- Payroll loan deductions: compare `PayrollLine.loanDeductionMinor` with the payroll's `PayrollLoanAllocation.amountMinor` total; verify allocations refer to approved loans and do not exceed loan principal/outstanding balances. Loan lifecycle tests cover allocation and reversal workflows, but the restore drill does not aggregate these records.
- Contractor advances: compare each advance's `recoveredAmount` with the sum of its `AdvanceRecovery.amount` rows; compare each claim's `advanceRecoveryTotal` with its recovery rows. Current restore checks only that recovery amounts stay within advance amounts.
- Inventory: compare every item/warehouse `InventoryBalance.quantity` with the signed sum of posted and reversal stock-ledger movements; separately reconcile moving-average valuation. The application exposes a ledger-replay reconciliation path and tests its behavior, but this is not currently a restore-drill invariant.
- Contractor claim payment allocations and ledger entries: reconcile posted payment allocations, claim paid counters, and contractor ledger balances against the source claim/payment records. A simple paid-not-over-net check does not prove those relationships.

These are cutover and operational integrity requirements, not claims that current records are corrupt. Build read-only reconciliation queries against the actual target schema, test them against deliberately inconsistent disposable PostgreSQL fixtures, and retain their zero-difference output as release evidence before production baseline approval. Do not automatically rewrite balances or financial history as part of a diagnostic check.

## Migration-integrity audit and restore-drill coverage

A source audit of all 62 ordered files under `backend/migrations/` found exactly five `NOT VALID` clauses: the five financial checks listed above in migration 0029. No `VALIDATE CONSTRAINT`, `DEFERRABLE`, or `INITIALLY DEFERRED` statements were found in that migration set. This is a source-level finding; it does not establish the current validation state of any deployed database. The catalog query above remains the required target-specific evidence.

The current `backend/scripts/db-restore-drill.sh` financial-invariant query checks these source-database conditions and requires every count to be zero before reporting success; it then compares the same results after restore:

- posted journal header debit and credit totals balance;
- posted journal-line debit/credit sums match their journal header totals;
- payroll-run net equals gross less advance and loan offsets;
- payroll-run and payroll-line paid amounts do not exceed their net amounts;
- contractor claim payments do not exceed net claims;
- supplier invoice payments do not exceed invoice totals;
- contractor and employee advance recoveries remain within their original amounts;
- employee loan balances remain between zero and principal; and
- fixed-asset accumulated depreciation does not exceed depreciable cost.

The drill also compares the source and restored constraint catalogs, including `pg_constraint.convalidated`. It intentionally verifies preservation of validation state; it does not require the five historical checks to be validated. A successful drill therefore cannot replace the explicit zero-violation preflight and `convalidated = true` evidence required above.

This query is a focused restore/accounting smoke-check, not a complete domain reconciliation. In particular, it does not independently reconcile payroll payment allocations to payroll-line paid totals, employee-loan repayment/allocation history to loan balances, contractor claim deduction/recovery aggregates to claim balances, inventory stock-movement quantities and values to warehouse/item balances, or all operational subledger records to their posted journals. Those areas require their own domain integration/reconciliation coverage before a production cutover; do not infer that they are proven by the restore drill alone.

## Phase A — generate and review the initial SQL

On a disposable PostgreSQL database and the exact canonical schema commit:

1. Generate a temporary copy of `prisma/schema.prisma` with the marked `SqlxMigration` mirror block removed, then generate the candidate with Prisma 6's schema-diff command:
   `bunx prisma migrate diff --from-empty --to-schema-datamodel "$RUNNER_TEMP/prisma-baseline-schema.prisma" --script`.
   The mirror remains in the runtime schema so `db push` preserves SQLx migration history, but it must not be created or owned by Prisma's initial migration.
2. Review the SQL. It should create only the Prisma-owned public tables, enums, indexes, and constraints. Reject any statement that drops or modifies SQLx-owned schemas.
3. Store the reviewed output as the initial migration under `prisma/migrations/00000000000000_init/migration.sql`.
4. Apply the migration to a completely empty disposable PostgreSQL database with `prisma migrate deploy`.
5. Compare the resulting public schema to `prisma/schema.prisma` using Prisma schema diff and PostgreSQL catalog checks.
6. On a SQLx-populated disposable database, apply the canonical Prisma schema with the guarded `db:push`, verify exact schema equivalence and unchanged `_sqlx_migrations` history, then rehearse `migrate resolve --applied`. Do not run `migrate deploy` over the SQLx-owned `_sqlx_migrations` table before baseline resolution; Prisma treats that database as non-empty.
7. Run the full PostgreSQL application suite and the combined SQLx/Prisma backup/restore drill. This CI rehearsal has passed.

Do not hand-edit generated SQL without recording and reviewing the change. Any required SQL adjustment must be tested on both empty and SQLx-populated disposable databases.

## Phase B — verify an existing database before marking the baseline

On a restored scratch copy of the real target database:

1. Inspect `public._prisma_migrations`. If it exists, reconcile its history; do not overwrite or delete it.
2. Compare the actual `public` schema against the initial migration's expected end state.
3. Run `bunx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$SHADOW_DATABASE_URL" --script` with a disposable shadow database and review all output.
4. Confirm there is no unexpected drift, missing data, enum mismatch, index mismatch, or constraint mismatch.
5. Confirm SQLx migration history and all named schemas are unchanged.
6. Only after exact equivalence is demonstrated may the existing database be marked as having the initial migration applied using `bunx prisma migrate resolve --applied 00000000000000_init --schema=prisma/schema.prisma`.

The `migrate resolve` operation is metadata-only but still changes migration state. It must never be run against production until the scratch rehearsal, backup verification, and approval are complete.

## Phase C — future schema changes

After the baseline is established:

- Use `bunx prisma migrate dev --schema=prisma/schema.prisma` only against disposable/development PostgreSQL databases to create reviewed migrations.
- Use `bunx prisma migrate deploy --schema=prisma/schema.prisma` for controlled deployments.
- Keep `prisma db push` confined to disposable test databases; do not use it as the production upgrade mechanism.
- Do not use `prisma migrate reset` against any shared, staging, or production database.
- Keep SQLx migrations and Prisma migrations independent, with explicit ownership by schema.
- For cross-domain changes, coordinate both migration systems and test them together against the same disposable PostgreSQL instance.

## Release gate

The production migration baseline is not complete until:

- the candidate initial migration is reviewed and committed (completed for the candidate);
- empty-database deployment passes (completed in CI);
- SQLx + Prisma coexistence passes (completed in CI using the existing-schema baseline-resolution path);
- a verified backup of the real target is restored to scratch, schema equivalence is demonstrated, and cutover-sensitive data is reconciled with domain-specific checks;
- the real existing-database scratch rehearsal passes with SQLx history unchanged;
- full PostgreSQL tests and backup/restore drill pass (completed for the current branch checkpoint); and
- production baseline marking is separately approved.

Until then, do not claim that Prisma migrations are production-ready. The current PostgreSQL-only test harness uses a fail-closed disposable database and may continue using `db push` there.


### Critical scope clarification: two operational schema families

The application currently has two distinct PostgreSQL data-model families. They must not be collapsed into one reconciliation query set merely because their business concepts have similar names:

- The Rust/SQLx migration set owns named schemas such as `payroll`, `contractors`, and `inventory`. Examples include `payroll.payroll_run`, `payroll.payroll_payment`, `payroll.employee_loan`, `payroll.employee_loan_repayment`, `contractors.contractor_advance`, `contractors.claim_advance_recovery`, and `inventory.stock_move`. These structures use integer minor-unit amounts and SQLx-specific lifecycle/status columns.
- The Next.js/Prisma application schema owns its Prisma-managed `public` tables. The currently active application services use models such as `Payroll`, `PayrollPayment`, `PayrollLine`, `PayrollLoanAllocation`, `Loan`, `CashTransaction`, `ContractorAdvance`, `AdvanceRecovery`, `ContractorClaim`, `PaymentAllocation`, `StockTransaction`, and `InventoryBalance`. Several monetary fields are Float/decimal AFN values, and lifecycle semantics differ from the SQLx schemas.

These are not interchangeable tables. In particular:

- The immediate repayment concurrency fix and its test operate on Prisma `Loan`, `CashTransaction`, and `Employee`; they do not update SQLx `payroll.employee_loan` or `payroll.employee_loan_repayment`.
- The application payroll-payment reconciliation service reads Prisma `Payroll`, `PayrollPayment`, and approved salary `Expense` rows. It explicitly handles historical expense-only settlements and uses a max-counter strategy to avoid double counting; a simplistic sum-only equality check would incorrectly flag supported historical states.
- The application inventory dry-run replays Prisma `StockTransaction` rows (including `POSTED` and `REVERSED`) in chronological order and recomputes weighted moving-average cost into `InventoryBalance`. The SQLx `inventory.stock_move` ledger is a separate structure with signed quantity and signed value fields; its replay semantics must be verified independently.
- The application contractor workflows use Prisma `ContractorAdvance` / `AdvanceRecovery`, `ContractorClaim` / `PaymentAllocation`, and contractor ledger entries. SQLx uses different contractor tables and different amount/status representations.

Therefore the reconciliation programme must be split into two explicitly named tracks:

1. **Prisma application operational reconciliation:** write read-only checks against the exact Prisma-generated PostgreSQL table/column names and mirror the semantics of the active Next.js services, including legacy/historical exceptions and reversals. Test these against disposable PostgreSQL fixtures with deliberate counter/ledger drift.
2. **SQLx/Rust domain reconciliation:** separately inspect Rust command/query/service paths and migration-defined named schemas; derive invariants from the SQLx service lifecycle and test them against SQLx disposable fixtures. Do not infer Prisma semantics from similarly named SQLx tables.

The current restore drill runs against the database containing both schema families, but its listed financial invariant SQL primarily checks SQLx-owned named schemas. It does not thereby prove the Prisma operational subledgers. Before production cutover, the runbook must identify which service family owns each live workflow and run the corresponding reconciliation track. Where both families contain overlapping business records, a separate migration/cutover mapping and cross-family reconciliation is required; do not sum or compare records across families without a documented identity and ownership mapping.

No SQL reconciliation script should be committed until its table family, lifecycle filters, reversal treatment, historical backfill exceptions, and amount precision are confirmed from the owning service code. Diagnostics must remain read-only and must never repair counters or rewrite posted history automatically.


### Read-only operational subledger diagnostic

The Prisma application now has a separate read-only diagnostic entry point for the operational counters that are not covered by the SQLx restore drill:

```bash
READ_ONLY_DATABASE_URL="postgresql://<select-only-role>@<host>/<database>" bun run db:reconcile:readonly
READ_ONLY_DATABASE_URL="postgresql://<select-only-role>@<host>/<database>" bun run db:reconcile:readonly -- --employee=<employee-id>
READ_ONLY_DATABASE_URL="postgresql://<select-only-role>@<host>/<database>" bun run db:reconcile:readonly -- --contractor=<contractor-id>
```

The diagnostic requires a PostgreSQL URL under `READ_ONLY_DATABASE_URL`, verifies that the connected role has no table/view/foreign-table write privileges, sequence write privileges, schema-create or database-create privileges, elevated role attributes, or `SET ROLE` path to another role, and executes all checks inside a PostgreSQL `READ ONLY` transaction. It does not accept an apply/repair mode. A non-zero exit code means findings need human investigation; it never changes balances, counters, or posted history.

Checks include:
- Loan balance against principal less approved manual repayments and posted payroll loan allocations.
- Payroll paid counter against payment rows and approved salary expenses, retaining the application's `max(payment rows, legacy salary expenses)` rule and explicitly flagging disagreement between both representations.
- Payroll line loan deductions against payroll loan-allocation rows.
- Contractor advance recovered counters against active recovery rows and recovery status; disbursement and write-off source amounts against signed ledger entries.
- Contractor claim paid and advance-recovery counters against active payment/recovery rows; posted liability, reversal, retention held/released and zero-value recovery markers against signed ledger entries.
- Contractor payment allocation bounds and non-completed payment allocations; payment and reversal ledger totals/counts against payment status.
- Contractor ledger ownership and source-reference integrity: required claim/advance/payment pointers, orphan detection, cross-contractor references, and retention-release linkage.

Inventory quantity and moving-average valuation replay remain covered by the existing `scripts/reconcile-inventory.ts` dry-run path and its separate tests. The new diagnostic does not replace that replay.

PostgreSQL regression fixtures prove clean lifecycle states produce no findings and deliberately corrupted loan/advance counters, advance write-off entries and contractor payment ledger entries are detected without the diagnostic repairing them. The CI harness creates a disposable role with SELECT-only grants, verifies a clean CLI result against populated contractor/payroll lifecycle fixtures, then temporarily grants UPDATE and verifies the CLI rejects that role. The temporary role is removed even when later tests fail. Run against a restored disposable copy before any production cutover; no production database was accessed or changed during this work.


### Retention payout reversal guard

The contractor claim lifecycle audit found that `reverseClaim` previously allowed a posted claim to be reversed after a `RetentionRelease` had paid cash, and `releaseRetention` only checked the historical `postedAt` marker, so a voided claim could still release retention. Both paths now fail closed: a claim with any active retention payout cannot be reversed, and a voided claim cannot release additional retention. This intentionally requires a separate, explicit retention-payout correction before a claim with released retention can be reversed; it does not fabricate a reversal or silently erase a cash payment. PostgreSQL regression coverage exercises both rejected transitions and verifies the claim remains posted.


A further lifecycle guard prevents reversing a claim whose advance recovery has already been written off. Reversing that claim would otherwise reduce the advance's recovered counter while leaving the historical WRITE_OFF ledger entry at the old remaining amount. The PostgreSQL regression suite proves the claim and written-off advance remain unchanged when this reversal is rejected.


### Inventory reconciliation read-only boundary

The inventory replay diagnostic now uses the same shared PostgreSQL SELECT-only role validator as the operational subledger diagnostic. All inventory-balance and stock-transaction reads run inside one `REPEATABLE READ, READ ONLY` transaction using `READ_ONLY_DATABASE_URL`; the optional `--apply --actor=...` path performs writes only through the separate `DATABASE_URL` connection after the read-only scan. A zero-quantity stored balance with no stock-ledger rows is also checked for stale non-zero average cost. CI exercises the inventory CLI against a populated stock receipt fixture through the restricted role. The read-only path never repairs data.
