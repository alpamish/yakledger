# Phase 1C.1 — Financial and Data Integrity Audit

**Branch:** `phase1c/financial-data-integrity`  
**Status:** Audit complete; implementation checkpoints defined  
**Base:** Phase 1B closed and validated on `phase1b/auth-security-audit`  
**Scope:** Rust/PostgreSQL financial paths plus the still-active legacy payroll/contractor compatibility paths. This is an audit and implementation plan; no production data was changed.

## 1. Executive result

Phase 1C is required before the ERP can safely treat Rust/PostgreSQL as the sole financial authority. The current Rust foundation uses integer AFN minor units and SQL transactions, but several business invariants are incomplete. Legacy Prisma payroll still contains business behavior not yet ported to Rust, and the two payroll models must not be switched or deleted until parity is established.

Highest-risk findings:

1. Contractor claim posting reads FIFO advances without locking them. Concurrent claims can calculate recovery from the same stale outstanding balance; the database check constraint prevents some over-recovery by aborting a transaction, but does not provide correct FIFO allocation under concurrency.
2. Partial retention releases reuse the same journal source key `(company_id, source_type, source_id)` for every release of a claim. The accounting journal schema makes this key unique, so a second release for the same claim conflicts.
3. Reversing a claim does not reverse its retention-release journals or reconcile the corresponding retention-release rows. A claim with released retention can therefore leave an unreconciled financial trail.
4. Claim amount aggregation uses unchecked integer `sum()`; percentage calculations use `unwrap_or(0)`, silently converting calculation errors into zero. Claim net arithmetic is unchecked.
5. The requested contractor receivable adjustment rule is not present in the inspected Rust contractor reports or legacy contractor-ledger service: balances below AFN 1,000, including negative balances, must become zero; balances at or above AFN 1,000 must remain unchanged.
6. Rust payroll only accepts a 28- or 30-day month base. The legacy payroll service also normalizes to 28/30. The required 31-day basis is not implemented.
7. Attendance supports PRESENT, ABSENT, HALF_DAY, LEAVE, and HOLIDAY. Payroll aggregation currently counts PRESENT as 1 and HALF_DAY as 0.5; LEAVE and HOLIDAY are not credited. The required rules are sick/half-day = 50%, holiday/off = 100%.
8. Legacy employee-advance allocation sorts by largest outstanding balance before creation date, so it is not FIFO. It also reads allocations without serializing competing payroll approvals.
9. Rust payroll does not yet port the legacy attendance, salary-history, overtime, employee-advance/loan, adjustment, and employee-expense calculations. The existing payroll design explicitly deferred these areas; the payroll UI must remain on the legacy path until Rust parity is tested.
10. Payroll posting groups the salary-payable credit and advance/loan offsets using the first payroll line's project/cost-center dimensions. Multi-project payroll batches can therefore misattribute the liability/offset dimensions.

## 2. Evidence and detailed findings

### 2.1 Contractor claims, advance recovery, and retention

**A. FIFO recovery is not concurrency-safe**

- `backend/crates/api/src/routes/claims.rs`: `open_advances_for_claim` selects OPEN/PARTIALLY_RECOVERED advances ordered by `advance_date, id`, but does not lock the selected advance rows.
- `post_claim` locks the claim row, not the shared advance rows. Two different claims for the same contractor/project can read the same outstanding amount.
- Recovery updates use `recovered_minor = recovered_minor + amount`, but do not condition the update on the latest outstanding amount or re-read the row after acquiring a lock.
- `contractors.contractor_advance` has a database check `0 <= recovered_minor <= amount_minor`; this is a useful last-line constraint, not a replacement for row-locked FIFO allocation.
- Required fix: lock eligible advances in deterministic FIFO order inside the posting transaction, calculate outstanding only after locks are acquired, and verify every update affects exactly one row. Add concurrent two-claim PostgreSQL tests.

**B. Partial retention release cannot safely create multiple journals**

- `release_retention` locks the claim and correctly checks that the requested amount does not exceed the unreleased balance.
- Each release currently posts `source_type='RETENTION_RELEASE'` and `source_id=claim.id`.
- `accounting.journal_entry` has `UNIQUE(company_id, source_type, source_id)`. Therefore, a second partial release for the same claim collides with the first journal.
- Required fix: give each release its own stable ID and use that ID as the journal source ID; persist the same ID in `contractors.retention_release`. Preserve claim-level locking and a unique/idempotent request key.

**C. Claim reversal omits released retention**

- `reverse_claim` reverses the original claim journal and restores advance recoveries.
- It does not inspect or reverse `contractors.retention_release` journals and does not mark release rows as reversed.
- Required fix: define the allowed reversal policy. Safest implementation is to reverse every unreversed retention-release journal in the same transaction before reversing the original claim journal, mark each release reversed, and restore the claim's released-retention aggregate. Tests must cover no releases, one release, multiple partial releases, and repeated reversal.

**D. Arithmetic error handling**

- Claim creation calls `gross_from_lines()` using unchecked `sum()` and calls `percent_of_minor(...).unwrap_or(0)`.
- Claim posting repeats unchecked gross/deduction sums, calls `percent_of_minor(...).unwrap_or(0)`, and subtracts retention, recovery, and deductions without checked arithmetic.
- The persisted claim lines are loaded and dimension-validated twice in `post_claim`; remove the duplicate read/validation while preserving the in-transaction validation.
- Required fix: checked aggregation and checked net calculation; propagate `MoneyError` as a validation/overflow error; reject retention or deductions exceeding the available gross/payable rather than silently creating a zero percentage result or relying on a later database constraint.

### 2.2 Contractor receivable adjustment

- Legacy `src/services/contractor-ledger.service.ts` derives outstanding as `netAmount - advanceRecoveryTotal - paidAmount` and sums it without the requested AFN 1,000 adjustment.
- The inspected Rust contractor claim/report paths likewise do not implement the threshold.
- Required rule in integer AFN minor units: if receivable is strictly less than AFN 1,000 (including any negative value), adjusted receivable is AFN 0; if it is AFN 1,000 or greater, preserve the original amount. AFN 1,000 equals 100,000 minor units.
- Implement this once in a shared domain function and use it consistently in contractor statement, outstanding, aging, summary, and reconciliation outputs. Do not alter the underlying ledger or journal balance; this is a receivable presentation/settlement adjustment rule and must be clearly identified in reports.

### 2.3 Payroll and attendance parity

- Rust migration `0016_payroll_common_fields.sql` constrains `days_per_month` to 28 or 30; Rust create/generate/patch handlers also accept only 28 or 30.
- Legacy `src/services/hr.service.ts` normalizes all non-28 bases to 30 and prorates monthly salary over that base.
- Attendance route statuses are PRESENT, ABSENT, HALF_DAY, LEAVE, HOLIDAY. Legacy payroll counts PRESENT as 1 and HALF_DAY as 0.5; other statuses are not credited as paid days.
- The requested policy requires a 31-day denominator, sick leave and half-day paid at 50%, and holiday/off days paid at 100%.
- Required fix: introduce an explicit, versioned attendance-pay factor mapping and a 31-day payroll basis in Rust. Distinguish sick leave from generic leave and add an explicit OFF_DAY status rather than overloading LEAVE. Keep the existing Prisma payroll operational until Rust has the attendance and salary-history support needed for a safe UI cutover. Backfill/migration behavior for existing LEAVE/HOLIDAY records must be documented before changing their interpretation.

### 2.4 Employee advances and payroll accounting

- Legacy `allocateAdvances` sorts by descending outstanding amount, then oldest date; this is not FIFO.
- It calculates outstanding allocations before taking any serialization lock. Two payroll approvals can race to allocate the same cash advances.
- Rust payroll currently sets advance/loan offsets to zero in generation and does not expose the full legacy employee-advance/loan workflow.
- Rust `post_payroll_run` credits salary payable and posts advance/loan offsets using the first line's dimensions, even when a run contains employees from different projects/cost centers.
- Required fix: FIFO by advance date then stable ID; serialize allocation against employee advances; add a database-backed allocation ledger/constraint that prevents total allocations exceeding each advance; post payroll liability and offsets with correct per-employee/project dimensions. Preserve the legacy model until full feature parity.

### 2.5 Money and database integrity

- Rust `MoneyMinor` uses integer minor units and `rust_decimal::Decimal` for percentage calculations, which is the desired foundation.
- Continue using `i64` minor units for AFN; avoid converting through floating point in new financial code.
- Every aggregation, multiplication, percentage, and net calculation must use checked arithmetic or Decimal conversion with explicit overflow errors.
- Add database constraints for non-negative balances, recovered/allocated amounts not exceeding source amounts, and source uniqueness/idempotency where appropriate.
- Add PostgreSQL integration tests for concurrency and transaction rollback. Unit tests alone are insufficient for row-locking and uniqueness behavior.

## 3. Implementation checkpoints

| Checkpoint | Scope | Required completion evidence |
|---|---|---|
| 1C.1 | This audit and agreed financial rules | Audit committed; no production writes |
| 1C.2 | Claim arithmetic, retention-release identity/idempotency, reversal lifecycle | Unit + PostgreSQL tests for partial/multiple releases, reversal, overflow, replay |
| 1C.3 | Contractor advance FIFO concurrency | PostgreSQL concurrent-claim tests proving no over-recovery and deterministic FIFO |
| 1C.4 | AFN 1,000 receivable adjustment | Boundary tests for negative, 0, 999.99, 1,000.00, and above |
| 1C.5 | Payroll 31-day and attendance policy | Tests for present, sick, half-day, holiday, off-day, absent, period boundaries, rounding |
| 1C.6 | Employee advance FIFO and payroll dimension accuracy | PostgreSQL concurrency tests and multi-project journal assertions |
| 1C.7 | Money overflow, constraints, reconciliations | Property/boundary tests and database-backed reconciliation |
| 1C.8 | Integrated validation and closure | Rust/PostgreSQL CI + frontend CI; documented legacy/Rust ownership boundary |

## 4. Implementation progress (2026-12-07)

- **1C.2 claim arithmetic and retention lifecycle:** implemented. Claim totals/net calculations now use checked arithmetic; percentage calculation errors fail closed; partial retention releases have unique source IDs and required idempotency keys; reversal posts reversals for every unreversed retention release and preserves recovery/release audit rows. Migration `0022_claim_retention_release_integrity.sql` adds release idempotency and reversal metadata. Unit and PostgreSQL schema/idempotency tests are included. Rust/PostgreSQL CI [47778141651](https://github.com/alpamish/yakledger/actions/runs/47778141651) passed workspace checks, migration application, and all tests at commit `239ebcc1b3daa88bb6f310a3542c75a9a96f22cd`.
- **1C.3 contractor advance FIFO concurrency:** implemented row locking in deterministic FIFO order and conditional updates; a PostgreSQL two-transaction regression test verifies that a second claim reads the first claim's committed outstanding balance. Rust/PostgreSQL CI [47778874937](https://github.com/alpamish/yakledger/actions/runs/47778874937) passed, including the concurrent recovery regression.
- **1C.4 contractor receivable threshold:** implemented a shared minor-unit helper and applied it to the machinery contractor financial report. Unit and report-level boundary tests cover negative, sub-AFN-1,000, exactly AFN 1,000, and above-threshold values. Frontend CI [47779257493](https://github.com/alpamish/yakledger/actions/runs/47779257493) passed the full frontend suite.
**1C.5 payroll attendance policy: implemented and verified.** Rust payroll uses versioned paid-day factors (PRESENT/HOLIDAY/OFF_DAY = 100%; SICK/HALF_DAY = 50%; ABSENT/LEAVE = 0%), attendance records with approval/rejection/revision flow, a pending-approval guard, half-day-unit salary proration, and a fixed 31-day basis for new runs. Historical 28/30-day runs remain readable; new runs require 31. A regression test also verifies rejected-only attendance uses the explicit work-days fallback, while an approved all-absent period correctly yields zero paid days. Rust/PostgreSQL CI [47857606464](https://github.com/alpamish/yakledger/actions/runs/47857606464) and frontend CI [47857606394](https://github.com/alpamish/yakledger/actions/runs/47857606394) both passed at commit `9060c57ec1ca5579fb6737deb1b441b336fece8b`.

**1C.6 employee advance FIFO and payroll dimensions: implemented and verified.** Payroll approval locks each employee's eligible advances in deterministic FIFO order (advance date, creation time, stable ID), allocates only against that employee line's available net pay, and writes immutable payroll-to-advance allocation rows. PostgreSQL concurrency coverage verifies two simultaneous payroll approvals cannot recover more than the advance principal; reversal restores only the reversed run's allocation while preserving later active allocations, and rollback leaves balances/allocations unchanged. Accrual and payment journal builders retain each employee line's project/cost-center dimensions and employee party; database-backed journal assertions cover multiple projects for both accrual and payment. The same Rust/PostgreSQL CI run [47857606464](https://github.com/alpamish/yakledger/actions/runs/47857606464) passed at commit `9060c57ec1ca5579fb6737deb1b441b336fece8b`.

**1C.7 money overflow, database bounds, and reconciliation: implemented and verified.** Financial conversion now accepts `Decimal` rather than binary floating-point input; scaling, percentage arithmetic, absolute values, and allocation helpers reject overflow. Financial report totals, reconciliation sign/difference calculations, payroll approval/reversal aggregates, payment allocation arithmetic, wallet reversals, and asset disposal calculations use checked operations. Migration `0029_financial_amount_bounds.sql` adds NOT VALID guards against overpaid contractor claims, supplier invoices, payroll runs/lines, and over-depreciated fixed assets. The constraints enforce new/updated rows while preserving historical data for review; existing rows must be audited before validating these constraints. Full reconciliation is explicitly a current-state snapshot: historical `as_of` requests are rejected until subledger event history supports genuine historical reconstruction. Regression tests cover arithmetic overflow, constraint presence, and historical-date rejection. Rust/PostgreSQL CI [47861909556](https://github.com/alpamish/yakledger/actions/runs/47861909556) and frontend CI [47861924837](https://github.com/alpamish/yakledger/actions/runs/47861924837) passed at commit `4b9b22cbdeac4c56c14a92d64624d3b87a443908`.

**1C.8 integrated validation and closure: passed.** The complete Phase 1C source branch has passed Rust workspace compilation, isolated PostgreSQL migration application, the full Rust workspace test suite, frontend application/test typechecks, and the full Vitest suite. The legacy Prisma payroll remains operational; Rust payroll is not treated as a UI cutover until full feature parity is separately approved.

## 4. Safety and migration boundaries

- Keep work on `phase1c/financial-data-integrity`; do not merge to `main-branch`.
- No Docker or container tooling.
- Keep Prisma while any legacy payroll/contractor route, UI, report, or service still depends on it.
- Do not switch payroll UI to Rust until employee identity mapping, attendance, salary history, advances/loans, adjustments, expenses, reports, and exports have verified parity.
- Preserve one authoritative write owner per financial operation. Do not dual-post legacy and Rust journals.
- Use isolated PostgreSQL CI for all database tests. Never run destructive tests against production or the user's runtime database.
- Inventory 2.0 remains a separate construction-focused workstream; it is not part of Phase 1C.
- Phase 1D backup/recovery/deployment is sequenced after financial-integrity closure.
- YakAssist is a separate codebase and is not part of this work.

## 5. Audit decision

**Phase 1C.1–1C.8 are complete at source and CI level.** All financial-integrity checkpoints are implemented and validated on `phase1c/financial-data-integrity`. The outstanding operational follow-up is to inspect historical rows covered by the NOT VALID amount-bound constraints and validate them only after any legacy violations are remediated. Historical reconciliation snapshots remain explicitly unsupported; the endpoint reports current subledger state only. No production database writes were performed.
