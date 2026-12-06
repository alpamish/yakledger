# Phase 0 — Business Workflow Audit (Checkpoint 3)

**Repository:** `alpamish/yakledger`  
**Audited application branch:** `main-branch`  
**Report branch:** `planning/master-development-plan`  
**Review type:** Read-only static source audit  
**Execution status:** No application, database, migrations, or automated tests were run.

## 1. Executive summary

The repository contains substantial business workflow foundations, especially in the Rust accounting backend and the legacy Prisma model. However, the two implementations are not feature-equivalent. The Rust backend has working-shaped workflows for payroll, contractor claims/advances, inventory movements, fixed assets, procurement, payments, and financial reports, while several detailed operational workflows still exist only in the legacy Prisma model or are absent from the audited Rust route surface.

The highest-priority business workflow conclusions are:

1. **Payroll is not yet aligned with the required attendance policy.** The Rust generator uses a single manually supplied/defaulted work-day count, does not calculate from approved attendance records, and accepts only 28- or 30-day month bases. The required policy includes 31-day payroll and differentiated attendance treatment (sick/half day = 50%; holiday/off = 100%).
2. **Contractor claim and advance foundations exist, including FIFO recovery, but financial safeguards need correction.** The project/contract mismatch and retention-release journal identity defects are documented in Checkpoint 2. FIFO recovery currently selects open advances in date order but does not visibly lock those advance rows during allocation.
3. **Machinery supplies are a major migration gap.** The legacy schema models store issue, machinery/contractor association, settlement method, settlement lifecycle, installation, meter reading, and replacement due tracking. The Rust inventory issue DTO does not carry those fields, and the audited Rust route set has no equivalent machinery-supply/installation workflow.
4. **Inventory and fixed-asset foundations are present but are not a complete asset lifecycle.** Rust inventory supports item/warehouse and stock movement operations; Rust fixed assets support acquisition, straight-line depreciation, register, disposal, and reversal. Machinery-specific consumable usage and installation remain separate missing workflow pieces.
5. **Procurement has a meaningful PO → goods receipt → supplier invoice → payment path**, including a three-way received-value check and accounting postings. More testing is needed for partial receipts/invoices, reversals, taxes, and concurrent actions.
6. **Financial reporting and reconciliation endpoints exist**, including trial balance, income statement, balance sheet, project P&L, general ledger, KPIs, and several subledger reconciliations. They are company-scoped in the inspected handlers; project-level report filtering remains an authorization and reporting requirement to resolve alongside Checkpoint 2.

This is a source review, not proof that any endpoint currently builds, runs, or behaves correctly in a deployed environment.

## 2. Workflow status matrix

| Workflow | Rust backend status | Legacy/schema evidence | Main gap / conclusion |
|---|---|---|---|
| Employee payroll | Partial | Rich payroll, attendance, adjustments, allocations, loans | Attendance-based computation and 31-day policy not present in Rust generator |
| Contractor advances | Implemented foundation | Contractor advances and allocations | FIFO recovery exists in claims; concurrency and reconciliation tests needed |
| Contractor claims | Implemented foundation with defects | Claims, deductions, retention, recoveries, releases | Project mismatch and retention release identity defects from Checkpoint 2 |
| Contractor receivable threshold | Not found in audited Rust workflow | No matching implementation confirmed in inspected Rust route files | Confirm intended meaning and implement centrally with tests |
| Machinery fuel/operating records | Partial / split | FuelUsage, FuelTransaction, Machinery, timesheets and daily logs | No complete Rust machinery operations route family identified |
| Machinery consumable supplies | Missing from audited Rust backend | MachinerySupply, SupplySettlement, InstallationRecord | Legacy-only detailed workflow; needs deliberate migration |
| Inventory | Implemented foundation | InventoryItem, StockTransaction, balances and compatibility | Generic stock issue lacks machine/contractor settlement/install context |
| Fixed assets | Implemented foundation | Legacy asset models plus Rust assets schema | Acquisition/depreciation/disposal exist; verify categories, lifecycle and operational asset links |
| Procurement | Implemented foundation | Suppliers, POs, receipts, invoices | Core lifecycle exists; edge cases and full settlement verification required |
| Supplier/contractor/payroll settlement | Partial | Payments and subledger models | Verify every allocation, reversal, and subledger balance path |
| Financial reports | Implemented foundation | Accounting report services | Project-scope filtering and independent reconciliation tests required |

## 3. Payroll and attendance

### 3.1 What the Rust implementation currently does

Inspected file: `backend/crates/api/src/routes/payroll.rs`.

- `generate_payroll_run` accepts period start/end, optional employee IDs, one shared `work_days`, allowances, bonuses, deductions, and `days_per_month`.
- `days_per_month` accepts 28 or 30; default is 30. A value of 31 is rejected.
- If `work_days` is omitted, the handler derives it from the calendar period length and clamps it to the selected month base.
- Salary is prorated as integer arithmetic: `salary_snapshot * work_days / days_per_month`.
- The generator does not query approved `Attendance` rows or apply attendance status weights.
- The Rust `PayrollLine` stores work days, snapshot salary, allowances, bonuses, deductions and calculated amounts.
- Manual payroll-run creation accepts caller-supplied gross amounts and sets salary snapshot/work days to zero.
- Draft lines can be patched, and payroll runs have draft/approve/post/reverse operations.

### 3.2 Legacy model is richer than the Rust route

Inspected file: `prisma/schema.prisma`.

The legacy model includes:
- Attendance records with status, approval information, and a unique employee/date constraint.
- Payroll line fields for attendance days, extra days, overtime, and overtime pay.
- Payroll adjustments, advance allocations, loan allocations, and audit records.
- A comment describing payroll snapshots and extra days.

The presence of these models does not prove the policy is implemented correctly; the current Rust generator does not consume them.

### 3.3 Required acceptance criteria

Before payroll is treated as complete, add tests that establish:
- The payroll base supports the agreed 31-day month rule (and explicitly define whether 28/30 are still selectable).
- Approved attendance is the source of attendance calculations; unapproved records do not silently affect payroll.
- Sick/half-day attendance contributes 0.5 day; holiday/off contributes 1.0 day, according to the agreed policy.
- Duplicate attendance for one employee/date is rejected or handled deterministically.
- Employees hired or terminated mid-period are prorated correctly.
- Extra days, overtime, leave, allowances, deductions, advances, and loans do not double-count.
- Payroll approval freezes the calculation snapshot; later attendance or salary edits do not rewrite an approved run.
- Partial payments, payment reversals, and payroll reversals restore all related balances and allocations.

**Assessment:** Partial. The Rust backend has payroll lifecycle and posting foundations, but it is not yet an attendance-driven payroll implementation matching the stated business rules.

## 4. Contractor contracts, advances, claims, retention and settlement

### 4.1 Implemented foundations

Inspected files:
- `backend/crates/api/src/routes/contractors.rs`
- `backend/crates/api/src/routes/claims.rs`
- `backend/crates/api/src/routes/payments.rs`
- `backend/migrations/0007_contractors.sql`

The Rust backend has:
- Contractor and contract records, contract retention and advance-recovery percentages.
- Compliance documents and blocking checks before claim posting.
- Contractor advance creation with an idempotency key and a journal posting.
- Claim lifecycle states: draft, submitted, verified, finance review, posted, rejected, reversed.
- Claim line and deduction records.
- Retention calculation and advance recovery during claim posting.
- Contractor advance recovery ordered by `advance_date ASC` (FIFO intent).
- Payment allocations and accounting posting/reversal paths.

### 4.2 Gaps and defects

- **Contract/project mismatch:** Claim creation fetches contractor and retention terms from the contract but does not fetch/validate the contract's project against the caller-supplied claim project. See Checkpoint 2 for the source-level finding and required fix.
- **Retention release identity:** Each partial release uses the same `RETENTION_RELEASE` source type and claim ID. Accounting source idempotency can therefore reuse the first journal for a later tranche. See Checkpoint 2; this is a high-priority financial-integrity defect.
- **FIFO concurrency:** Claim posting selects open advances in date order, computes recoveries, and later updates them. The inspected query does not use `FOR UPDATE` on the advance rows. Two claims posted concurrently for the same contractor could calculate from the same outstanding advance balance. This is a concurrency risk inferred from the source; reproduce with a database concurrency test before final severity assignment.
- **Recovery policy scope:** The claim route obtains the advance-recovery percentage from the contract and computes a cap from gross. The DTO also contains an optional `advance_recovery_percent`, but the inspected posting path uses the contract's stored percentage. Clarify whether per-claim overrides are intentionally unsupported.
- **Net validation:** Verify explicitly that retention + recovery + deductions cannot exceed gross and that the handler returns a domain validation error rather than relying on a database constraint.
- **Receivable threshold:** No implementation of the specified contractor receivable adjustment rule (balances below AFN 1,000, including negative balances, adjusted to zero; balances at or above AFN 1,000 unchanged) was identified in the inspected Rust contractor/claim/payment/report route paths. Confirm whether this is a display-only rule or a settlement/accounting rule before implementing it. It must not silently mutate the general ledger if it is only a presentation rule.

### 4.3 Required acceptance criteria

- FIFO recovery across multiple advances, including equal dates and partially recovered advances.
- Two concurrent claims cannot recover the same outstanding amount twice.
- Claim project must match contract project unless a documented cross-project contract feature is approved.
- Multiple retention releases create distinct release records and distinct journals; retries of the same release reuse only that release's journal.
- Reversing a claim restores each advance balance exactly once and correctly handles related retention.
- Partial contractor payments and payment reversals reconcile contractor subledger to GL.
- The AFN 1,000 receivable rule is tested at -1, 0, 999, 1,000 and 1,001 AFN, with the chosen accounting/display semantics documented.

**Assessment:** Partial, with P0 defects already documented in Checkpoint 2 and additional FIFO concurrency coverage required.

## 5. Machinery, fuel and operating costs

### 5.1 Legacy operational model

The legacy Prisma schema contains a broad operational model:
- Machinery and contractor assignments.
- Contract and machinery rates.
- Timesheets and machinery daily logs with opening/closing meter readings.
- Downtime records and chargeability.
- Fuel usage and fuel transactions, including optional machinery and contractor association.
- Machinery consumable compatibility and supply records.

This is materially richer than a simple machinery register.

### 5.2 Rust backend gap

The audited Rust route set did not contain a dedicated machinery operations route module. Rust inventory's `IssueStock` DTO includes item, warehouse, quantity, date, project/cost center, expense account and description, but no:
- machinery ID,
- contractor snapshot/ID,
- contract ID,
- meter reading,
- supply type/purpose,
- settlement method,
- installation event,
- next replacement meter/date.

The generic issue handler therefore cannot by itself reproduce the full legacy machinery supply workflow.

### 5.3 Required acceptance criteria

A complete machinery workflow should cover:
- Machinery ownership/assignment and effective dates.
- Daily meter readings with monotonicity and abnormal-jump review.
- Fuel issue/usage linked to machine, contractor, project and expense.
- Contractual responsibility for fuel and maintenance.
- Oil/filter/spare-part stock issue to a machine.
- Installation/replacement record with meter reading, install date, interval and next due meter/date.
- Free company-supplied material versus deductible contractor supply.
- Deductible supplies materialized once into a contractor claim deduction.
- Claim posting moves settlement to posted; claim reversal restores/reverses the settlement.
- Supply reversal restores stock and reverses associated settlement/installation state safely.

**Assessment:** Legacy model has significant workflow coverage; equivalent Rust backend workflow is not present in the audited route surface. Treat as a planned migration, not as a completed Rust feature.

## 6. Inventory and fixed assets

### 6.1 Inventory

Inspected file: `backend/crates/api/src/routes/inventory.rs`.

The Rust backend has item and warehouse management, stock move listing, on-hand queries, issue and adjustment handlers, movement valuation, and accounting integration. The module comments state that inventory valuation is intended to reconcile to the inventory account.

Important distinction:
- Generic stock issue is present.
- Machinery-specific supply, installation, settlement and replacement lifecycle are not represented in the Rust issue DTO.
- Item-level compatibility/use-area fields exist in the legacy schema, but do not prove the corresponding workflow is migrated to Rust.

Required tests:
- Receipt/issue/adjustment quantities and valuation reconcile by warehouse and item.
- Negative stock is blocked or governed by an explicit policy.
- Weighted-average/FIFO valuation method is explicit and stable across reversals.
- Issue reversal restores both quantity and valuation.
- Concurrent issue requests cannot overdraw stock or duplicate movements.
- Inventory subledger total reconciles to GL at an as-of date.

**Assessment:** Core inventory movement foundation exists; machinery-specific consumable management is incomplete in Rust.

### 6.2 Fixed assets

Inspected file: `backend/crates/api/src/routes/assets.rs`.

The Rust backend includes:
- Asset category and asset creation/acquisition.
- Asset register with net book value.
- Straight-line depreciation runs.
- Depreciation reversal with ordering checks against later runs and disposed assets.
- Asset disposal with proceeds and gain/loss accounting.

This is a credible fixed-asset accounting foundation. It is distinct from inventory consumables: oils, filters and replacement parts should remain stock/consumable items, not be capitalized as durable fixed assets by default.

Required tests:
- Acquisition journal and asset register agree.
- Depreciation respects useful life, salvage value, date range, and period boundaries.
- Repeated depreciation for the same period is blocked/idempotent.
- Reversal restores accumulated depreciation and accounting balances.
- Disposal computes gain/loss correctly and blocks invalid lifecycle transitions.
- Asset project/cost-center dimensions are validated against the company and authorized project.

**Assessment:** Implemented foundation; runtime and accounting reconciliation tests still required.

## 7. Procurement and supplier settlement

Inspected files:
- `backend/crates/api/src/routes/procurement.rs`
- `backend/crates/api/src/routes/payments.rs`

The Rust procurement module supports:
- Supplier management.
- Purchase order creation and approval.
- Goods receipt against a purchase order.
- Stock/inventory posting for received goods.
- Goods receipt reversal and purchase-order quantity rollback.
- Supplier invoice creation, including direct invoices and PO-linked invoices.
- A three-way match rule that prevents invoice subtotal exceeding uninvoiced received value beyond a configurable tolerance.
- Supplier invoice posting to GR/IR clearing (PO invoice) or expense accounts (direct invoice), with supplier payable credit.
- Supplier invoice reversal, blocked when payments remain.

Payment routes include supplier invoice allocations and update paid amounts.

Gaps to verify:
- Partial receipts, multiple receipts against one PO line, partial invoices, and invoice tolerance across several invoices.
- Tax treatment and whether tax is capitalized into inventory or separately posted.
- Supplier payment partial allocations, overpayment prevention, multi-invoice payments, and reversal ordering.
- Goods receipt reversal after partial invoicing/payment.
- Duplicate supplier invoice numbers under concurrent requests (application pre-check should be backed by a database unique constraint).
- Item/project/cost-center dimension validation and supplier statement reconciliation.
- Procurement routes' project authorization, in light of the Checkpoint 2 project-scope finding.

**Assessment:** Core procurement lifecycle is implemented in Rust; acceptance and concurrency testing remain.

## 8. Reports and financial reconciliation

Inspected file: `backend/crates/api/src/routes/reports.rs`.

Available report handlers include:
- Trial balance.
- Income statement.
- Balance sheet.
- Project P&L.
- General ledger.
- Dashboard KPIs.
- Full reconciliation.
- Supplier payable, contractor payable, retention payable, salary payable, advances and wallet reconciliation.

The report handlers inspected require `reports:view` and pass company ID and date filters to report/reconciliation services.

Important limitation:
- The handlers do not visibly pass caller project scope into the report services. This aligns with the Checkpoint 2 finding that project membership is not consistently enforced outside the project routes.
- Company-wide financial totals may be legitimate for finance/admin users, but restricted-project users need an explicit policy and tested filters.
- Reconciliation endpoints existing in code does not prove the subledger calculations are correct for all lifecycle states, reversals, or partial settlements.

Required acceptance criteria:
- Trial balance debits equal credits.
- Balance sheet balances at the requested as-of date.
- Project P&L agrees with project-dimension GL activity.
- Supplier, contractor, retention, payroll, advances, wallets and inventory subledgers reconcile to their control accounts.
- Reversed documents are included/excluded consistently and reversals net to zero.
- Project-scoped users cannot infer or retrieve other projects' financial information unless their role explicitly grants company-wide access.
- Date boundaries, timezone handling, and currency/minor-unit formatting are deterministic.

**Assessment:** Report surface exists; correctness and authorization require database-backed reconciliation tests.

## 9. Prioritized implementation backlog

### P0 — before production financial use

1. Fix retention-release journal identity using a stable unique release-event ID; persist release row and journal atomically.
2. Validate claim project against contract project and validate all related dimensions.
3. Enforce project-level authorization consistently across payroll, claims, inventory, assets, procurement, expenses, payments and reports, with a documented company-wide exception policy.
4. Redesign access/refresh token handling and atomic refresh rotation (Checkpoint 2).
5. Add payroll policy implementation for approved attendance and the agreed 31-day/attendance weighting rules before treating payroll as production-ready.
6. Add concurrency-safe FIFO advance recovery and inventory stock issue posting.

### P1 — workflow completion

1. Migrate machinery/fuel operations to Rust with assignment, daily meter logs, fuel, downtime and timesheets.
2. Migrate machinery consumable issue, installation/replacement and contractor settlement workflows.
3. Complete contractor receivable threshold behavior after deciding whether it is display-only or accounting-affecting.
4. Complete asset/inventory lifecycle edge cases and reversal coverage.
5. Complete procurement partial receipt/invoice/payment scenarios and supplier reconciliation.
6. Add project-aware reporting and subledger reconciliation coverage.

### P2 — quality and usability

1. Formal Dari/Persian/RTL/Vazirmatn workflows and report layouts.
2. Consistent workflow audit trails and reason capture for sensitive edits/reversals.
3. Operational dashboards for machinery maintenance, replacement due, fuel consumption, and contractor balances.
4. Export formats and report filters aligned across modules.

## 10. Verification plan for the next implementation phase

No tests were executed during this checkpoint. The next verification phase should use an isolated PostgreSQL test database and run:
- Rust unit and integration tests with a mandatory test DB (no silent successful skip for critical accounting tests).
- API-level lifecycle tests for each workflow above.
- Multi-session concurrency tests for advance recovery, inventory issue, retention release and supplier invoice uniqueness.
- Cross-module reconciliation tests that compare business subledgers to posted journals.
- Legacy-versus-Rust parity checks for the workflows being migrated.

Do not run migrations or tests against a production or user-data database as part of this audit.

## 11. Files reviewed

- `backend/crates/api/src/routes/payroll.rs`
- `backend/crates/api/src/routes/contractors.rs`
- `backend/crates/api/src/routes/claims.rs`
- `backend/crates/api/src/routes/inventory.rs`
- `backend/crates/api/src/routes/assets.rs`
- `backend/crates/api/src/routes/procurement.rs`
- `backend/crates/api/src/routes/payments.rs`
- `backend/crates/api/src/routes/expenses.rs`
- `backend/crates/api/src/routes/wallets.rs`
- `backend/crates/api/src/routes/reports.rs`
- `backend/migrations/0007_contractors.sql`
- `prisma/schema.prisma`

A requested `backend/crates/api/src/routes/machinery.rs` path was not present on the audited branch; this is recorded as an absence in the inspected route surface, not proof that no machinery-related code exists elsewhere in the repository.

---

**Checkpoint 3 conclusion:** The ERP has meaningful business and accounting foundations, but is not yet ready to declare all construction workflows complete. The largest functional migration gaps are attendance-driven payroll and machinery consumable/fuel operations; the most urgent financial risks remain the Checkpoint 2 claim/retention defects and project-scope authorization gaps.
