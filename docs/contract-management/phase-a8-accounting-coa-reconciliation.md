# A8 Phase A Evidence — Accounting Policy and Chart-of-Accounts Reconciliation

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Evidence inspected:** accounting role catalogue, chart seed/role-default implementation, accounting schema migration, reconciliation implementation, integration-test source, and A6 audit sections 121–122.  
**Status:** **SOURCE-VERIFIED; FINANCE POLICY SIGN-OFF AND RUNTIME RECONCILIATION STILL PENDING**  
**Authorization:** documentation only. No chart, role mapping, posting code, migration, test or database was changed. Phase B remains frozen.

## 1. Executive result

The source review confirms the A6 issues are present in the current branch source:

1. `ContractorReceivable` and `ContractorAdvance` are distinct roles but both resolve to account **1110** through the same `contractor_receivable` binding.
2. The default `ExpensePayable` role is explicitly mapped to supplier AP account **2002**. This is a real configured alias, but whether it is correct is a finance policy decision.
3. Account **1310 Accumulated depreciation** is seeded as root type ASSET, while the role catalogue classifies `AccumulatedDepreciation` as EXPENSE. Both paths currently produce DEBIT normal balance, which is wrong for accumulated depreciation's contra-asset presentation.
4. `reconcile_advances` suppresses role-resolution errors with `.await.ok()`, so a missing/invalid required mapping can omit a reconciliation line.
5. `full_reconciliation(..., as_of)` returns the supplied date but its GL and subledger queries do not apply that date. The output is not a historical as-of report.
6. Wallet reconciliation includes only ACTIVE wallets. The A6 source audit also records missing reconciliation coverage for inventory, GR/IR, contractor receivable/recoverable supplies, supply settlement, payment allocations, fuel usage and fixed assets.

The current accounting integration suite contains useful double-entry, exact-once source posting, reversal, statement and employee-loan reconciliation tests. It does not prove the full construction posting matrix or all subledger reconciliations.

## 2. Source-verified role and chart findings

### 2.1 Contractor advance versus contractor receivable

The seed chart defines:
- `1110` — Contractor advances.
- `1100` — Accounts receivable.

The seed-role function loads account 1110 once as `contractor_receivable`, then binds that same UUID to both:
- `contractor_receivable_account_id`;
- `contractor_advance_account_id`.

The role enum itself has distinct `ContractorReceivable` and `ContractorAdvance` values and distinct default columns, but the seeded mapping collapses their economic meaning.

**Required policy:** keep contractor cash advances (funds paid ahead and recoverable through claim deductions) separate from contractor receivables (amounts owed to the company for credit/recoverable supplies, fuel or other billable transactions). The receivable may need a dedicated control/subledger and source-level open-item balance. Never net one against the other simply because they belong to the same contractor.

**Recommendation for finance approval:** retain the contractor advance role on the contractor-advance control account; map contractor receivable to a separate receivable control account. Use the general AR account only if the finance owner explicitly approves a shared control-account design and the subledger still distinguishes source type and party.

### 2.2 Expense payable versus supplier AP

The role defaults explicitly bind `ExpensePayable` to the supplier AP account 2002, while supplier AP has its own role column. This can be a valid shared control-account design only if the accounting policy intends both liabilities to be reconciled through the same creditor subledger/control account.

The current reconciliation suite does not establish that policy or reconcile expense payable independently.

**Recommendation for finance approval:** prefer separate control roles where the underlying liabilities have different source documents, settlement allocation rules or reconciliation populations. If the business intends one combined AP control account, document that as an explicit shared-control policy and ensure the combined subledger includes every posting source exactly once. Do not allow two independently reconciled subledgers to each claim the full balance of the same GL control account.

### 2.3 Accumulated depreciation normal balance

The chart seed creates account 1310 with:
- root type `ASSET`;
- account type `ACCUMULATED_DEPRECIATION`.

The generic seed helper derives normal balance from root type: ASSET and EXPENSE → DEBIT. Separately, `AccountRole::AccumulatedDepreciation.root_type()` currently returns EXPENSE, and its `normal_balance()` therefore also returns DEBIT.

Accumulated depreciation is a contra-asset and should carry a CREDIT normal balance while remaining presented as a deduction from fixed-asset cost.

**Required correction design:** classify the role as an asset contra-account with explicit CREDIT normal balance. Do not model it as an expense. Depreciation expense remains a debit-normal expense role. Review chart statements, role validation, account type checks, existing balances and historical journal lines before any migration or reseed.

### 2.4 Missing contractor supply accounting roles

The role catalogue currently includes `BillableFuelIncome`, but does not provide general roles for:
- materials/oils/filters/spares sales revenue;
- cost of goods sold for contractor material sales;
- recoverable contractor supply receivable/clearing;
- supply settlement clearing between issue and claim deduction;
- separate company-owned versus contractor-recoverable fuel costs where accounting policy requires it.

**Required policy:** do not reuse fuel-only income for all material sales. Do not post a recoverable issue as an expense and do not treat a work deduction as a second revenue event. Keep the stock issue, recoverable open item and later settlement as linked but distinct events.

### 2.5 Reconciliation implementation defects

The inspected implementation confirms:

- GL account balance query has no `posting_date <= as_of` predicate.
- Supplier invoice, contractor claim, retention, payroll and advance subledger queries use current rows/balances, not event history cut off at `as_of`.
- `full_reconciliation` passes no date to the subledger functions and returns `as_of` as report metadata only.
- `reconcile_advances` resolves contractor and employee advance roles using `.await.ok()`; errors are silently converted to absent lines.
- `reconcile_wallets` filters `w.status = 'ACTIVE'`, excluding inactive/closed wallets regardless of residual balances.
- Current full reconciliation calls supplier payable, contractor payable, retention payable, salary payable, employee loans, advances and wallets. It does not call inventory, GR/IR, contractor receivable, supply settlement, payment allocation, fuel usage or fixed-asset reconciliation.

**Required correction design:** historical reports must reconstruct both GL and subledger as-of the same cutoff using immutable dated events or snapshots with a proven cutoff. If historical reconstruction is unavailable, label the report current-state only and reject or omit an as-of parameter rather than imply historical accuracy. Required role-resolution errors must fail closed. Optional subledgers must be explicitly configured and visibly reported as not configured. Closed wallets with nonzero balances must remain in reconciliation.

## 3. Proposed posting and subledger policy matrix

This is the recommended target policy for finance review; it is not an approved posting configuration.

| Event | Recommended debit | Recommended credit | Required subledger invariant |
|---|---|---|---|
| Supplier GRN | Inventory | GR/IR clearing | Received-not-invoiced quantity/value equals GR/IR |
| Matched supplier invoice | GR/IR clearing | Supplier AP | Invoice open amount equals supplier AP |
| Unmatched supplier expense invoice | Configured expense/cost | Supplier AP | Invoice open amount equals supplier AP |
| Supplier payment | Supplier AP | Cash/bank/wallet | Payment allocations equal AP reduction and funding reduction |
| Free company stock issue | Project cost/expense | Inventory | Stock movement value equals inventory reduction and project cost |
| Direct cash material sale | Cash/bank | Materials sales revenue; plus COGS / inventory relief | Sale, receipt and stock relief agree |
| Direct credit material sale | Contractor receivable | Materials sales revenue; plus COGS / inventory relief | Open credit sale equals contractor receivable |
| Recoverable material/fuel issue | Recoverable contractor supply receivable/clearing | Inventory | Open issue balance equals recoverable-supply control |
| Work deduction settlement | Contractor AP | Recoverable contractor supply receivable/clearing | Claim deduction closes linked issue exactly once |
| Contractor advance funding | Contractor advance asset | Cash/bank/wallet | Advance principal less recovery equals open advance |
| Contractor advance recovery | Contractor AP | Contractor advance asset | Claim recovery reduces payable and advance balance once |
| Material return | Reverse linked original issue/sale/recoverable treatment at original cost | Corresponding original accounts | Return lineage restores exact quantity/value and open balance |
| Returnable asset handover | Custody register only | No expense/receivable at handover | Custody quantity equals outstanding items |
| Asset loss/damage | Approved loss/repair treatment | Asset/inventory/custody counterpart | Loss is separately approved and posted |
| Contractor claim | Project cost/expense | Contractor AP, retention and advance recovery according to policy | Claim, retention, advance and payable balances reconcile |
| Contractor payment | Contractor AP | Cash/bank/wallet | Allocation sum equals payable reduction |
| Fixed-asset acquisition | Fixed asset | Cash/bank/AP | Asset register cost equals fixed-asset GL |
| Depreciation | Depreciation expense | Accumulated depreciation (credit-normal contra-asset) | Schedule equals accumulated depreciation GL |
| Asset disposal | Clear accumulated depreciation and cost; record proceeds/gain/loss | Cash/receivable and fixed asset | Disposal register and GL agree |

A single journal can contain multiple lines for compound events. The table defines the economic effect, not a required one-journal-per-row implementation.

## 4. Finance-owner decision register

These decisions cannot be truthfully marked complete from source code alone.

| Decision ID | Question requiring approval | Recommended default | Current status |
|---|---|---|---|
| FIN-POL-01 | Separate contractor advance and contractor receivable control accounts? | Yes; separate roles and subledgers | **Pending finance approval** |
| FIN-POL-02 | Share expense payable and supplier AP control account? | Separate unless finance confirms one combined creditor subledger/control | **Pending finance approval** |
| FIN-POL-03 | Account presentation for accumulated depreciation? | Asset contra-account, credit normal balance | **Accounting correction required** |
| FIN-POL-04 | General material/oil/filter/spares sales roles? | Separate sales revenue, COGS and inventory relief roles; do not reuse fuel-only income | **Pending finance approval** |
| FIN-POL-05 | Recoverable contractor supply control and settlement clearing? | Dedicated receivable/clearing roles with issue-level open-item subledger | **Pending finance approval** |
| FIN-POL-06 | Fuel accounting by company machinery vs contractor/subcontractor supply? | Preserve source and ownership attribution; separate cost/receivable policy | **Pending finance approval** |
| FIN-POL-07 | Closed wallet treatment in period close? | Reconcile every wallet with nonzero balance, including closed/inactive | **Policy confirmation required** |
| FIN-POL-08 | Historical as-of reporting support? | Do not claim historical as-of until dated events/snapshots support both GL and subledger | **Implementation gate** |
| FIN-POL-09 | Missing optional account roles? | Required roles fail closed; optional roles explicitly marked not configured | **Implementation gate** |

## 5. Mandatory reconciliation and posting acceptance

The following test groups must run against isolated PostgreSQL after an authorized implementation phase. Each must assert both subledger and GL after initial posting, partial settlement, full settlement, reversal, replay and concurrent duplicate attempts.

| ID | Test group | Minimum assertions |
|---|---|---|
| ACC-001 | Contractor advances | Issue/fund, partial claim recovery, full recovery, reversal and replay; separate from receivables |
| ACC-002 | Contractor receivable / recoverable supplies | Cash sale, credit sale, recoverable issue, claim deduction, return and reversal; no duplicate income or settlement |
| ACC-003 | Supplier AP / expense payable | Shared or separate control policy reconciles each source population exactly once |
| ACC-004 | Accumulated depreciation | Credit-normal contra-asset; depreciation run, reversal and disposal produce correct balance-sheet presentation |
| ACC-005 | Inventory / GRIR | GRN, invoice match, unmatched invoice, issue, return, adjustment and reversal reconcile quantities/value to GL |
| ACC-006 | Contractor claims / retention / payments | Claim post, retention release, partial/full payment, reversal and allocation totals |
| ACC-007 | Wallets | Custodial asset and personal liability sign convention; active and closed wallet balances reconcile |
| ACC-008 | Fixed assets | Acquisition, depreciation, reversal, disposal and residual cost/accumulated depreciation reconciliation |
| ACC-009 | Historical as-of | A report before and after each event returns the correct date-bounded GL and subledger balance |
| ACC-010 | Missing role configuration | Required missing/inactive/wrong-company role returns explicit error; no silently omitted line |
| ACC-011 | Concurrency and idempotency | Two concurrent posts/settlements for one source produce one economic effect and one linked journal |
| ACC-012 | Atomic rollback | Failed posting leaves no partial source status, stock movement, settlement, payment, journal or audit record |

## 6. Evidence and scope limits

Verified by source inspection:
- `backend/crates/accounting/src/accounts.rs`: seed accounts, role-default bindings, generic normal-balance derivation.
- `backend/crates/core/src/account_role.rs`: role catalogue and root/normal balance classification.
- `backend/crates/accounting/src/reconciliation.rs`: current GL/subledger query behavior and reconciliation coverage.
- `backend/migrations/0003_accounting.sql`: account, role-default and journal schema.
- `backend/crates/accounting/tests/integration.rs`: existing integration coverage for balanced journals, exact-once posting, reversal, statement/KPI and employee-loan reconciliation.
- A6 audit sections 121–122: broader source-flow and missing-coverage register.

Not done:
- No tests were run in this documentation-only step.
- No finance owner approval was obtained.
- No COA/account-role code or data was changed.
- No migration or reseed was authored or applied.
- No historical data was inspected or modified.

**Disposition:** the accounting source reconciliation is complete as an evidence artifact. The accounting policy itself is not signed off, and the identified code defects are not fixed. Keep supply posting and any chart migration blocked until finance policy is approved and implementation tests pass.

## 7. Phase boundary

This document does not authorize Phase B or any production accounting operation. Do not modify chart accounts, remap live roles, post supply transactions, run importer workflows, or apply migration 0038 under this evidence task.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN pending explicit owner approval.**
