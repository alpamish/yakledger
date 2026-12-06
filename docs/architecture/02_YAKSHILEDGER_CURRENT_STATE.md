# YakhshiLedger — Current State Audit

| Field | Value |
|---|---|
| Repository | `/home/yakhshi/Desktop/workspace/yakledger` |
| Branch / HEAD | `master` / `c6b20b9` |
| Audit date | 2026-11-20 |
| Method | Read-only inspection of schema, routes, services, components, tests, configuration |
| Coverage | All 75 Prisma models; inventory of all 195 routes, 46 services, 246 components; targeted review of financial, payroll, contractor, inventory, fuel, auth, permissions, reporting, and deployment paths |

This document separates **verified facts** (with file paths) from **recommendations**. It does not modify source code.

---

## 1. Application shape

YakhshiLedger is a single-page ERP application built as a Next.js App Router project. All functional “pages” are client components under `src/components/<module>/` and are switched by `SectionContent` in `src/app/page.tsx`. Navigation is declared in `src/components/layout/sidebar-nav.tsx`.

```mermaid
flowchart TB
  subgraph Browser
    P[src/app/page.tsx]
    S[SectionContent]
    C[Module components]
    Z[Zustand stores]
  end
  subgraph NextServer[Next.js server]
    R[src/app/api/**/route.ts]
    SV[src/services/*.ts]
    L[src/lib/*]
  end
  DB[(SQLite dev / PostgreSQL prod)]
  P --> S --> C
  C --> Z
  Z -->|fetch + Bearer JWT| R
  R --> SV --> L --> DB
```

### Verified stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16.1.1 App Router |
| UI | React 19, Tailwind CSS 4, shadcn/Radix |
| State | Zustand stores; TanStack Query installed but almost unused |
| Forms | React Hook Form + Zod |
| ORM | Prisma 6.11 |
| Dev DB | SQLite (`prisma/db/custom.db`) |
| Prod DB | PostgreSQL/Neon (`prisma/schema.pg.prisma`) |
| Auth | `jsonwebtoken`, bcryptjs |
| PDF | `@react-pdf/renderer` (client-side) |
| Excel/CSV | `xlsx` (client-side) |
| Deployment | Docker multi-stage, Caddy reverse proxy, Next standalone |

### Verified module registry

`src/components/layout/sidebar-nav.tsx` declares 18 modules:

Dashboard, Expenses, Cash & Advances, Wallets, Project Cost, Reports, Employees, Payroll, Contractors, Timesheets, Fuel Usage, Fuel Stock, Machinery, Assets, Inventory, Approvals, Settings, Users.

---

## 2. Data model overview

`prisma/schema.prisma` contains 75 models. Grouped by domain:

| Domain | Models |
|---|---|
| Identity & access | `User`, `Permission`, `RolePermission`, `UserPermission`, `RecordAccess`, `AuditLog` |
| HR & payroll | `Employee`, `SalaryHistory`, `EmployeeContract`, `EmployeePositionHistory`, `EmployeeDocument`, `EmployeeLeaveType`, `EmployeeLeave`, `EmployeeProjectAssignment`, `Payroll`, `PayrollLine`, `PayrollLineProjectAllocation`, `PayrollPayment`, `PayrollAdjustment`, `PayrollAdvanceAllocation`, `PayrollLoanAllocation`, `Loan`, `PayrollAuditLog`, `EmployeeAuditEvent`, `Attendance`, `EmployeeCashAccount`, `CashTransaction`, `Transfer`, `Wallet`, `WalletEmployee`, `WalletUser`, `WalletTransaction` |
| Expenses & memo accounting | `Expense`, `AccountingEntry` |
| Contractors | `Contractor`, `ContractorContract`, `ContractRate`, `ContractVariation`, `ContractScheduleItem`, `ContractorClaim`, `ContractorClaimLine`, `ContractorDeduction`, `RetentionRelease`, `ContractorAdvance`, `AdvanceRecovery`, `ContractorPayment`, `PaymentAllocation`, `ContractorContact`, `ContractorBankAccount`, `ContractorDocument`, `PaymentAuthorization`, `ContractorLedgerEntry`, `Timesheet` |
| Machinery | `Machinery`, `MachineryRate`, `MachineryAssignment`, `MachineryDailyLog`, `DowntimeRecord`, `MaintenanceRecord` |
| Fuel | `FuelUsage`, `FuelTransaction`, `SupplySettlement` |
| Assets & inventory | `Asset`, `AssetLog`, `UnitOfMeasure`, `InventoryCategory`, `Warehouse`, `InventoryItem`, `MachineryCompatibility`, `StockTransaction`, `InventoryBalance`, `MachinerySupply`, `SupplySettlement`, `InstallationRecord` |
| System | `AppSettings`, `Sequence` |

### Critical structural absence

There is **no** `Company`, `Project`, `Account`, `JournalEntry`, `JournalLine`, `CostCenter`, `Budget`, `Supplier`, `PurchaseOrder`, `GoodsReceipt`, `PurchaseInvoice`, `FiscalYear`, `AccountingPeriod`, `AssetCategory`, or `DepreciationSchedule` model.

Project is represented by free-text strings:

- `EmployeeContract.project` (`:231`)
- `EmployeePositionHistory.project` (`:252`)
- `EmployeeProjectAssignment.project` (`:331`)
- `PayrollLineProjectAllocation.project` (`:396`)
- `ContractorContract.projectName` (`:794`)
- `MachineryAssignment.projectName` (`:1384`)
- `Warehouse.projectName` (`:1861`)
- `StockTransaction.projectId` (`:1972`, comment says “free-form project reference”)
- `MachinerySupply.projectId` (`:2058`)
- `AssetLog.project` (`:1777`)

There is no foreign key, no referential integrity, no canonical project list, and no project-specific permission.

---

## 3. Module A — Company and projects

### 3.1 Existing implementation

| Concern | Current state |
|---|---|
| Company | Singleton `AppSettings` (`id = "default"`) with company name, logo, address, phone, email, website, tax ID, `allowSignup`, `lastSyncTimestamp` (`prisma/schema.prisma:1630`) |
| Multiple projects | No project entity; free-text references throughout |
| Project budgets | None; “budget” in contractor reports means contract value |
| Cost centers | None |
| Project expenses | `Expense` has no `projectId`; project cost is inferred from contractor/machinery/fuel links |
| Project profitability | `/api/project-cost` aggregates expenses, fuel, machinery timesheets, cash, assets by date; project segmentation is not first-class |
| Project permissions | None; only record-level grants and content permissions |
| Shared resources | `EmployeeProjectAssignment` supports multiple historical project strings; machinery assignment has `projectName`; no allocation engine |

### 3.2 API endpoints

| Endpoint | Purpose |
|---|---|
| `GET/PUT /api/settings` | Company settings |
| `GET /api/project-cost` | Aggregate project cost view |
| `GET /api/project-cost/summary` | Cost summary |
| `GET /api/employees/[id]/assignments` | Employee project assignments |
| `GET /api/payroll/[id]/allocations` | Payroll project split |

`src/app/api/project-cost/route.ts` computes project cost from:

- approved expenses (`approvedOnly()`),
- fuel purchases (`FuelTransaction.type = "PURCHASE"`),
- approved machinery timesheets using `computeTimesheetRevenue`,
- cash transactions,
- assets and attendance for scope.

It is a **reporting aggregation**, not a project ledger.

### 3.3 Business rules

- Projects are identified by string equality; typos create new “projects”.
- Payroll project allocation requires percentages/amounts to sum to 100% / gross pay (`PayrollLineProjectAllocation`, `src/services/hr.service.ts:3248+`).
- Contractor contracts and machinery assignments carry project names but no validation against a master list.
- Warehouse has a `projectName` but no project FK.

### 3.4 Technical weaknesses

- No canonical project identity.
- No project budget, commitment, or budget-vs-actual.
- No project-specific data isolation.
- No consolidated project reporting from a ledger.
- Renaming a project does not update historical strings.
- Shared-resource allocation is manual and only partially modelled.

### 3.5 Missing capabilities

- Project master, status, client, contract value, dates, manager.
- Project budget versions and lines.
- Cost centers and project dimension on all financial facts.
- Project access control.
- Project P&L, balance, cash flow.
- Project-specific warehouses and inventory valuation.
- Resource allocation percentages with effective dates.

### 3.6 Recommendation

Introduce `projects.project`, `projects.project_budget`, `projects.budget_line`, `projects.project_member`, `projects.resource_assignment`, and a mandatory `project_id` on every financial journal line. Preserve existing free-text values through a mapping table and an `UNASSIGNED` project. Do not attempt to infer project identity from descriptions.

---

## 4. Module B — Accounting and finance

### 4.1 Existing implementation

| Concern | Current state |
|---|---|
| Expense management | `Expense` with category, amount `Float`, payment method, paidTo/paidBy, approval status, wallet/employee/contractor links (`prisma/schema.prisma:660`) |
| Company wallets | `Wallet` with `Float` balance, `WalletTransaction` signed amounts (`:1537`, `:1584`) |
| Cash accounts | Employee cash account (`EmployeeCashAccount`, `Float`) and cash transactions (`:1483`, `:1492`) |
| Bank accounts | No bank account model; payment method strings only |
| Wallet transfers | `Transfer` between employees; `companyWalletService` supports wallet transactions; no bank-to-bank |
| Employee advances | `CashTransaction` types `ADVANCE`, `RETURN`, `ADJUSTMENT`, `DEBIT`, `LOAN`, `LOAN_REPAYMENT`, `SALARY_PAYMENT`, `REIMBURSEMENT` |
| Contractor payments | `ContractorPayment` with allocations, status, idempotency, authorization snapshot |
| Supplier payments | No supplier entity; expenses can name a payee string |
| Receivables/payables | Contractor ledger only; no AR/AP subledger, no aging from GL |
| Partial payments | Contractor `PaymentAllocation`; payroll `PayrollPayment` rows; expense has no allocation |
| Financial reports | Operational expense/machinery/fuel/contractor reports; no statements |
| Reconciliation | Scripts (`reconcile-payroll-expenses.ts`, `recompute-wallets.ts`, `reconcile-inventory.ts`); no bank reconciliation |

### 4.2 The memo ledger

`AccountingEntry` (`prisma/schema.prisma:464`) is written by:

- `src/services/hr.service.ts:994` — payroll approval, `amountMinor = -grossPayMinor`
- `src/services/hr.service.ts:1276` — payroll payment, `amountMinor = -shareMinor`
- `src/services/hr.service.ts:1518`, `:1712` — payroll reversal/payment paths
- `src/services/hr.service.ts:3199` — payroll-related posting
- `src/services/wallet.service.ts:187` — advance payment
- `src/services/reimbursement.service.ts:215` — reimbursement

It has no account, no debit/credit, no period, and no dimension. It cannot answer “what is the balance of account X” or “what did project Y spend”.

### 4.3 Wallet and employee balance mechanics

**Company wallet** (`src/services/company-wallet.service.ts`):

- `Wallet.balance` is derived from the sum of `WalletTransaction.amount`.
- `apply()` inserts a transaction and recomputes the balance in the same transaction.
- Positive amount increases the wallet; negative decreases it.
- `deductForExpense`, `deductForAdvance`, `reverseExpenseDeduction` are the controlled paths.

**Employee cash account** (`src/services/wallet.service.ts`):

`recalculateBalance` sums:

- advances + loans + salary payments + adjustments − returns − deductions − earned gross + transfers in − transfers out − expenses paid by employee + reimbursements.

Positive means the employee owes the company. The balance is `Float` and derived by replaying multiple tables.

**Fuel stock** (`src/lib/fuel-stock.ts`): container balance is replayed from `FuelTransaction` rows; no stored balance.

**Inventory** (`src/services/stock-transaction.service.ts`): `InventoryBalance` is derived from `StockTransaction`, moving average in minor units, negative stock prohibited, reversals one-per-row, idempotency keys.

### 4.4 Financial implications

- Expense approval can deduct a company wallet (`src/lib/approvals.ts:applyWalletEffect`).
- Contractor payment creates an `Expense` row for the cash-out (`contractor-payment.service.ts`).
- Payroll approval creates a negative `AccountingEntry`, and each payment creates another.
- There is no accrual vs payment distinction in the ledger.
- `Float` arithmetic is used for expenses, wallets, contractor amounts, machinery rates, fuel, and assets. `round2` is the common helper (`src/lib/money.ts:17`).

### 4.5 Technical weaknesses

- No double-entry; no account balances.
- No AR/AP control accounts or subledgers.
- Mixed money conventions: `Float` major units vs `Int` minor units.
- Derived balances are recomputed by replaying large tables; performance and drift risk.
- Expense deletion/credit-back logic in `src/app/api/expenses/[id]/route.ts` and `bulk-delete/route.ts` must manually reverse wallet effects.
- No fiscal period or close.
- No bank reconciliation.
- Financial reports cannot be audited against a ledger.

### 4.6 Missing capabilities

- Chart of Accounts, journal entries, GL, trial balance, balance sheet, income statement.
- Cash/bank account register backed by GL.
- AR/AP subledgers and aging.
- Payment allocation across expenses, invoices, claims, payroll.
- Fiscal periods, closing entries, retained earnings.
- Bank statement import and reconciliation.
- Currency/FX policy beyond AFN.

### 4.7 Recommendation

Build `accounting` as the sole financial truth. Treat `Expense` as an operational accrual document, `Payment` as a settlement document, and `journal_line` as the accounting expense. Preserve wallet UX as a read model over cash/bank accounts. Do not migrate the memo `AccountingEntry` semantics; migrate the underlying business events and construct opening balances.

---

## 5. Module C — Workforce and payroll

### 5.1 Existing implementation

`src/services/hr.service.ts` is 3,379 lines and owns:

- Employee CRUD, salary history, contracts, position history, documents, leave.
- Attendance with approval, overtime, worked hours.
- Payroll generation, approval, payment, reversal, adjustment, audit.
- Advances, loans, repayments, allocations.
- Employee financial statement and project allocation.

### 5.2 Models

| Model | Purpose |
|---|---|
| `Employee` | Identity, job, department, salary (legacy `Float` + canonical `baseSalaryMinor`), work hours, status |
| `SalaryHistory` | Immutable salary records in minor units |
| `EmployeeContract` | Multiple contracts per employee |
| `EmployeePositionHistory` | Position/department/project history |
| `EmployeeDocument` | ID/contract documents with expiry |
| `EmployeeLeaveType`, `EmployeeLeave` | Configurable leave and approval |
| `EmployeeProjectAssignment` | Historical project strings |
| `Payroll` | Period, status, type, daysPerMonth, totals, approval/reversal |
| `PayrollLine` | Base, attendance, overtime, allowances, bonuses, deductions, gross, advances, loans, net |
| `PayrollLineProjectAllocation` | Project split by percent or amount |
| `PayrollPayment` | Partial salary payments |
| `PayrollAdjustment` | Previous over/underpayment, other |
| `PayrollAdvanceAllocation` | Advance → payroll allocation |
| `PayrollLoanAllocation` | Loan → payroll allocation |
| `Loan` | Principal, balance, installment, auto-deduct, approval |
| `PayrollAuditLog`, `EmployeeAuditEvent` | Audit trails |
| `Attendance` | Daily status, overtime, worked hours, approval |
| `EmployeeCashAccount`, `CashTransaction`, `Transfer` | Employee money movements |

### 5.3 API endpoints

- `/api/employees`, `/api/employees/[id]`, `/dashboard`, `/financial-summary`, `/statement`, `/payroll`, `/salary-history`, `/contracts`, `/documents`, `/leave`, `/assignments`, `/audit`
- `/api/payroll`, `/api/payroll/[id]`, `/approve` via `/api/approvals`, `/payments`, `/allocations`, `/adjustments`, `/reconcile-payments`, `/bulk-approve`, `/export`
- `/api/attendance`, `/day`, `/bulk`, `/summary`
- `/api/loans`, `/api/loans/[id]/repayment`
- `/api/cash-transactions`, `/api/employee-wallet`, `/api/employee-wallet/transfer`, `/transfer-to-wallet`

### 5.4 Business rules (verified)

- Payroll is immutable once approved; editing creates a reversal and re-approval (`src/services/hr.service.ts` approval/revert paths).
- Attendance is unique per employee per day (`@@unique([employeeId, date])`).
- Payroll is unique per employee per period (`@@unique([employeeId, periodStart, periodEnd])`).
- Salary is canonically `baseSalaryMinor` + `SalaryHistory`; `Employee.salary` is legacy (`prisma/schema.prisma:134-139`).
- Advances are allocated to payroll so the same received amount is not deducted twice (`PayrollAdvanceAllocation` unique `(payrollId, cashTransactionId)`).
- Loans have `monthlyInstallmentMinor`, `autoDeduct`, `balanceMinor`.
- Payroll supports `STANDARD` and `FINAL_SETTLEMENT`.
- `daysPerMonth` supports 28 or 30; extra days are paid separately.
- Project allocation must normalize to 100% / gross pay.

### 5.5 Approval and permissions

| Permission | Scope |
|---|---|
| `employees:view/create/edit/delete` | Employee master |
| `employees:approve` | Attendance |
| `employees:salary:view/manage` | Salary |
| `employees:payroll:view/manage` | Payroll |
| `employees:attendance:view/manage` | Attendance |
| `cashAdvance:*` | Cash transactions, loans |
| `wallets:view/manage` | Wallets |

Approval is via `src/lib/approvals.ts` `ENTITY_CONFIG.attendance` and `loan`, plus payroll-specific routes.

### 5.6 Financial implications

- Payroll approval posts `AccountingEntry` with negative gross.
- Salary payment creates `CashTransaction` + `Expense` + `AccountingEntry`.
- Advances and loans affect employee balance and payroll deductions.
- No GL accrual, no salary payable account, no project cost split posting.

### 5.7 Technical weaknesses

- 3,379-line service with mixed concerns.
- Money mixed: `Employee.salary` Float, `baseSalaryMinor` Int, `PayrollPayment.amountMinor` Int, `Expense.amount` Float.
- Payroll approval and salary payment create `Expense` rows, which can double-count in expense reports if not filtered (`src/services/hr.service.ts` has guards, but the model invites duplication).
- No statutory tax, social insurance, or end-of-service benefits.
- No GL integration.
- SQLite tests do not exercise Postgres row locks.

### 5.8 Missing capabilities

- Payroll cost posting by project/cost center to GL.
- Salary payable subledger and aging.
- Statutory deductions and tax rules.
- Proration policies beyond days-per-month.
- Multi-currency payroll.
- Bank file generation.

### 5.9 Recommendation

Preserve the payroll domain and its tests. Port it to a `payroll` crate with a clear `PayrollCalculator` and `PayrollPosting` separation. Keep minor units. Add GL accrual (Dr salary expense by project / Cr salary payable), payment (Dr salary payable / Cr cash), and advance/loan subledger postings.

---

## 6. Module D — Contractors

### 6.1 Existing implementation

This is the strongest module in the system.

| Concern | Current state |
|---|---|
| Registration | `Contractor` with number, name, father name, company, phone, national ID, type, status, lifecycle fields |
| Agreements | `ContractorContract` with number, projectName, type, value, dates, payment terms/cycle, retention, advance allowed, work hours/days, overtime, penalties, responsibility matrix |
| Machinery contractor relationships | `Machinery.assignedContractorId`, `MachineryAssignment`, `Timesheet` |
| Rates | `ContractRate` with label, type, unit, amount, effective dates, default, approval |
| Payable amounts | `ContractorClaim.netAmount`, ledger entries, `paidAmount` |
| Deductions | `ContractorDeduction` types FUEL, PENALTY, MATERIALS, ACCOMMODATION, FOOD, TRANSPORT, TAX, OTHER; supply settlement link |
| Partial settlements | `ContractorPayment` + `PaymentAllocation`, multiple payments per claim |
| Approval workflows | Claim status DRAFT → SUBMITTED → VERIFIED → FINANCE_REVIEW → POSTED; `postedAt` guard |
| Compliance | `ContractorDocument`, `PaymentAuthorization`, `contractor-compliance.service.ts` |
| Reports | Statement, payable aging, retention, advance recovery, deductions, claims-payments, contract summary |
| Variations | `ContractVariation` with approval and contract value update |
| Schedule | `ContractScheduleItem` for monthly/annual billing, fulfilled through claims |

### 6.2 API endpoints

- `/api/contractors` CRUD, `/dashboard`, `/list`, `/bulk-action`, `/reports`, `/upload`
- `/api/contractors/[id]` profile, `/bank-accounts`, `/compliance`, `/contacts`, `/documents`, `/ledger`, `/lifecycle`, `/outstanding`
- `/api/contracts`, `/api/contracts/[id]`, `/rates`, `/variations`
- `/api/contractor-claims`, `/[id]`, `/deductions`, `/supply-settlements`
- `/api/contractor-advances`, `/[id]`, `/write-off`
- `/api/contractor-payments`, `/[id]`, `/allocations`, `/reverse`
- `/api/payment-authorizations`, `/[id]`, `/revoke`
- `/api/timesheets`, `/[id]/approve`, `/monthly-summary`
- `/api/contractors/reports/*` (statement, payable-aging, retention, advance-recovery, deductions, claims-payments, contract-summary)
- `/api/contractor-ops-reports/*` (utilization, downtime, project-cost)

### 6.3 Business rules (verified)

- Claim approval posts the ledger **exactly once** via `postedAt` guard and unique posting; concurrent double-approve returns 409 (`src/services/contractor-claim.service.ts:688+`).
- Ledger sign: positive increases what the company owes the contractor.
- `RETENTION_HELD` positive; `RETENTION_RELEASED` negative; `ADVANCE_DISBURSED` negative; `ADVANCE_RECOVERY` amount 0 (recovery only redirects cash via `claim.advanceRecoveryTotal`).
- Claim outstanding = `netAmount − advanceRecoveryTotal − paidAmount`.
- Retention is snapshotted on the claim and released in tranches, capped at held amount.
- Advance recovery is FIFO at approval, per advance `recoveryPercent`, capped at outstanding.
- Contract numbers `CON-#####` and contractor numbers come from `Sequence`, never reused (`src/lib/contract-number.ts`).
- Approved variations increment contract value.
- Compliance blocks payment when suspended/blacklisted/archived or when NATIONAL_ID/BUSINESS_LICENSE is expired; expiring within 30 days warns.
- Payments support idempotency keys, receiver/limit authorization, and reversal with compensating entries.

### 6.4 Financial implications

- Claim posting creates a liability to the contractor plus retention liability.
- Payment reduces liability and creates an `Expense` cash-out row.
- Advance disbursement reduces the liability and creates a receivable-like advance.
- Recovery offsets the claim cash payable.
- No GL accounts; the contractor ledger is a subledger without a control account.

### 6.5 Technical weaknesses

- `contractor-claim.service.ts` is 1,026 lines; `contractor-payment.service.ts` 429; reports 758.
- `ContractorContract.projectName` is free text.
- `ContractRate.amount`, claim amounts, payments, and ledger amounts are `Float`.
- No GL control account, so contractor payable cannot be tied to the balance sheet.
- Retention release and write-off paths need property tests for cap and reversal.
- Claim and payment use separate `Expense` rows, so expense reports must carefully exclude contractor payments to avoid double-counting.

### 6.6 Missing capabilities

- AP control account and GL posting.
- Supplier-style invoice documents and three-way match (not applicable to claims, but useful for material supply).
- Contract obligations and milestones beyond schedule items.
- Lien/waiver tracking.
- Multi-currency contracts.

### 6.7 Recommendation

Preserve this module almost intact as a domain differentiator. Port it to Rust with the same state machine, `postedAt` guard, retention cap, FIFO recovery, compliance gate, and idempotency. Add a GL posting adapter that maps claim/payment/advance events to journal entries. Do not replace it with ERPNext’s supplier invoice model.

---

## 7. Module E — Machinery

### 7.1 Existing implementation

| Concern | Current state |
|---|---|
| Registration | `Machinery` with name, type, plate, model, driver, status, contractor, fuel type, consumption, rates |
| Ownership | `ownershipType` COMPANY / CONTRACTOR_OWNED / RENTED / LEASED, rental rate/type/dates |
| Contracts | `MachineryAssignment` with contract, projectName, dates, transferredBy |
| Daily hours | `MachineryDailyLog` with opening/closing meter, normal/overtime/idle/breakdown hours, weather, delay, operator, flags |
| Timesheets | `Timesheet` with machinery, rate, contract/rate snapshot, hours, overtime, approval |
| Rates | `MachineryRate` tiers (monthly/daily/hourly) and `ContractRate` |
| Payments | Through contractor claims/payments, or maintenance expenses |
| Maintenance | `MaintenanceRecord` linked to `Asset`, not `Machinery` |
| Utilization | `/api/machinery/work-hours-summary`, `/summary`, `/fuel-summary`, `/fuel-variance`, `/contractor-summary` |

### 7.2 Business rules

- One daily log per machine per day (`@@unique([machineryId, date])`).
- Closing meter must exceed opening meter; meter jump above `meterJumpThreshold` flags the row.
- Assignment history is append-oriented; `Machinery.assignedContractorId` is a denormalized active pointer maintained in the same transaction (`machinery-assignment.service.ts`).
- Timesheet rates are snapshotted at approval so later rate changes do not rewrite billing.
- Downtime can be chargeable or not.
- Maintenance is asset-based, so machinery-to-asset linkage is implicit by name/plate, not a FK.

### 7.3 Technical weaknesses

- `Machinery` is separate from `Asset`; a machine is not an asset record, so depreciation and capitalization do not apply.
- `MaintenanceRecord.assetId` cannot directly target a machine unless a parallel Asset exists.
- Rates and hours are `Float`.
- Project is free text.
- No meter-based preventive maintenance scheduling linked to inventory parts.
- No utilization cost allocation to GL.

### 7.4 Missing capabilities

- Unified machine/asset identity.
- Depreciation and ownership cost.
- Preventive maintenance schedules with parts consumption.
- Project cost posting for machine hours.
- Rental payable and lease accounting.

### 7.5 Recommendation

Keep machinery operations. Introduce an explicit link `machine.asset_id` or make `Asset` the durable identity with a `machine_profile`. Post machine-hour cost to project P&L through timesheets/claims. Add maintenance parts consumption through inventory. Do not fold machinery into ERPNext Asset; construction machinery has operational fields ERPNext does not model.

---

## 8. Module F — Fuel

### 8.1 Existing implementation

| Concern | Current state |
|---|---|
| Fuel tanker management | `Asset` with `isMainContainer`, `fuelType`, `fuelCapacity`, `fuelLocation` |
| Fuel purchases | `FuelTransaction` type PURCHASE, supplier, quantity, unit price, total cost |
| Fuel distribution | `FuelTransaction` type TRANSFER between containers, ISSUE to asset/machinery/contractor |
| Machine-wise consumption | `FuelUsage` with machinery, quantity, unit price, total, billable, linked expense/transaction |
| Usage records | `FuelUsage` approval status, fuel station, receipt |
| Cost allocation | `FuelUsage.totalCost`, `billingUnitPrice`, `billingTotal`; `SupplySettlement` for contractor deduction |
| Reconciliation | `/api/fuel-usage/monthly-analysis`, `/summary`, `/fuel-variance`, `/fuel-transactions/stock`, `/financial-summary` |

### 8.2 Business rules

- Container balance is replayed from transactions; no stored balance (`src/lib/fuel-stock.ts`).
- Over-draw is prevented by `ensureSufficientStock` with a small epsilon.
- Fuel type must match the container’s configured type.
- Billable fuel can be charged to a contractor above cost; the difference is margin.
- `SupplySettlement` links a fuel issue to a claim deduction (source type FUEL).
- Approval is required for `FuelUsage`; fuel transactions are operational.

### 8.3 Technical weaknesses

- Fuel is split across `FuelTransaction`, `FuelUsage`, and `SupplySettlement`, with overlapping responsibilities.
- `Float` quantities and costs.
- No GL inventory account or cost of fuel consumed.
- No dip/stock count reconciliation against physical tanks.
- No supplier entity; supplier is a string.
- Fuel purchases create expenses via `purchase-expense.service.ts`, which can double-count if reports include both.

### 8.4 Missing capabilities

- Fuel inventory valuation and GL postings.
- Physical stock counts and variance approval.
- Supplier invoices and AP.
- Fuel tax/levy.
- Machine fuel efficiency norms and alerts (partial via variance report).

### 8.5 Recommendation

Preserve the operational model and variance reports. Consolidate around a fuel inventory ledger with GL postings: purchase → fuel inventory; issue → project/machine expense; billable issue → contractor receivable/recovery. Keep the existing `SupplySettlement` semantics.

---

## 9. Module G — Assets and inventory

### 9.1 Existing implementation

**Assets**

- `Asset`: name, category string, purchase date/price, current value, quantity, serial/plate, assigned employee, status, images, fuel fields, `isMainContainer`.
- `AssetLog`: daily odometer/engine hours, fuel consumed, project string, status, approval.
- `MaintenanceRecord`: service date/type, cost, vendor, next service.
- `Expense.assetId`, `FuelTransaction.assetId/containerId`.

**Inventory**

- `UnitOfMeasure`, `InventoryCategory` (tree with defaults), `Warehouse` (MAIN/SITE/KITCHEN/ACCOMMODATION/FUEL, projectName), `InventoryItem`.
- Three independent dimensions: `nature` (CONSUMABLE, SPARE_PART, REUSABLE_TOOL, DURABLE_ASSET, ISSUED_ITEM), `trackingMethod` (QUANTITY, BATCH, SERIALIZED, INDIVIDUAL, METER_BASED), `accountingTreatment` (INVENTORY, EXPENSE_ON_PURCHASE, FIXED_ASSET, POLICY_CONTROLLED).
- `StockTransaction` append-only: RECEIPT, ISSUE, TRANSFER_OUT/IN, RETURN, ADJUSTMENT, CONSUMPTION, REVERSAL; positive quantity + direction; minor-unit cost; idempotency; reversal link; transfer group.
- `InventoryBalance` derived: quantity, moving average unit cost in minor units, last movement.
- `MachineryCompatibility` for item-machine/model fitment.
- `MachinerySupply`: issue to machine, contractor snapshot, cost and billing snapshots, settlement method DEDUCT_FROM_CONTRACTOR or FREE_COMPANY_SUPPLIED, status.
- `SupplySettlement`: one per supply or fuel issue, PENDING → APPLIED → POSTED → REVERSED.
- `InstallationRecord`: installation meter, interval, next due meter/date.

### 9.2 Business rules (verified)

- Stock rows are immutable once POSTED; reversal is one-per-row.
- `InventoryBalance` is derived and recomputable (`scripts/reconcile-inventory.ts`).
- Negative stock is prohibited via conditional decrement.
- Moving weighted average in integer minor units.
- Adjustments are two-step: DRAFT by `inventory:adjust`, applied by `inventory:approve`.
- Transfers create linked OUT/IN pair.
- Idempotency keys replay the original.
- Machinery supplies: DEDUCT_FROM_CONTRACTOR creates one settlement; FREE_COMPANY_SUPPLIED never reduces contractor payable but keeps company cost.
- Oil/filter issue is distinct from installation.

### 9.3 Technical weaknesses

- No GL postings for stock value or consumption.
- `InventoryBalance.quantity` is `Float`; money is minor units, quantity is float.
- Asset has no category accounting, depreciation, movement, or disposal.
- Asset and Machinery are duplicate identities.
- `Warehouse.projectName` free text.
- No procurement; receipts are manual.
- No batch/serial implementation despite tracking methods.
- No reorder automation beyond alerts.

### 9.4 Missing capabilities

- Asset categories with GL accounts.
- Depreciation schedules and runs.
- Asset movement and disposal.
- Inventory GL accounts and valuation postings.
- Procurement chain.
- Batch/serial tracking.
- Cycle counting and stock take approval.

### 9.5 Recommendation

Preserve the three-dimension item model and stock ledger. Add `assets.asset_category`, depreciation, movement, disposal. Add procurement. Post stock receipts/issues/transfers to GL. Keep quantity as `NUMERIC`, money as minor units. Do not collapse durable assets and consumables into one item type; the current separation is correct.

---

## 10. Module H — Contracts

### 10.1 Existing implementation

`ContractorContract` is the only contract model, but its `contractType` already covers:

`BUILDING`, `ROAD_CONSTRUCTION`, `CIVIL_ENGINEERING`, `GROUND`, `CONCRETE_WORKS`, `STEEL_FIXING`, `SPECIALIZED_WORKS`, `OFFICE_LEASE`, `HOUSE_LEASE`, `LAND_LEASE`, `CAR_LEASE`, `VEHICLE_LEASE`, `MACHINERY_HIRE`, `VEHICLE_HIRE`, `TRANSPORTATION`, `LABOR`, `MATERIAL_SUPPLY`, `SERVICES`, `MIXED`.

Supporting models:

- `ContractRate` — rate schedule with effective dates and approval.
- `ContractVariation` — value/rate change with approval.
- `ContractScheduleItem` — recurring monthly/annual billing, fulfilled only through claims.
- `ContractorAdvance` — advance and recovery.
- `ContractorClaim` — billing.

### 10.2 Business rules

- Contract status DRAFT → ACTIVE → SUSPENDED/COMPLETED/TERMINATED.
- Payment cycle ONE_TIME / MONTHLY / ANNUAL; schedule items generated on activation; one item per period.
- Billed items keep their amount snapshot even if `cycleAmount` changes.
- Variations approved increment contract value.
- Rates snapshotted on timesheets/claims.
- Retention percent snapshotted on claims.

### 10.3 Weaknesses

- Generic leases and service contracts are forced through a ContractorContract, even when no contractor exists (e.g. office lease from a landlord).
- `projectName` free text.
- No obligations, milestones, deliverables, penalties, renewal, or termination accounting.
- No contract document repository beyond contractor documents.
- No lessor/lessee accounting.

### 10.4 Recommendation

Keep contractor agreements in `contractors`. Add a `contracts` module for non-contractor leases, service, supply, and rental contracts, sharing `contract_schedule` and `contract_obligation`. Link contracts to projects and GL. Do not force every contract through the contractor model.

---

## 11. Module I — Reporting and exports

### 11.1 Existing implementation

- 13 report tabs in `src/components/reports/reports-page.tsx`: expenses, contractors, contractor finance, contractor ops, employees, machinery, fuel, project cost.
- Server aggregation routes: `/api/expenses/dashboard`, `/api/project-cost`, `/api/machinery/*`, `/api/fuel-*`, `/api/contractors/reports/*`, `/api/contractor-ops-reports/*`, `/api/payroll/summary`, `/api/attendance/summary`.
- 42 PDF documents in `src/components/pdf/`, rendered client-side with `@react-pdf/renderer`.
- Excel/CSV export in the browser with `xlsx`.
- Bilingual/Dari PDFs, Shamsi date helpers (`src/lib/shamsi.ts`).
- `settingsApi` supplies company name/logo for PDFs.

### 11.2 Strengths

- Broad operational coverage.
- Server-side aggregation for most money figures (some recent reports explicitly avoid UI money math).
- Access scoping applied to report queries (`buildAccessScope`).
- Approval-aware aggregates (`buildAggregateScope` uses APPROVED only).
- PDFs are polished and bilingual.

### 11.3 Weaknesses

- No financial statements, no trial balance, no GL drill-down.
- Project cost is an aggregation, not a ledger; it can disagree with accounting.
- Client-side PDF/Excel means large exports consume browser memory and cannot be scheduled/emailed.
- Report definitions are code, not configurable.
- Some report tabs still compute totals in React.
- No saved report runs, no export audit.
- `xlsx` is a client dependency with known supply-chain/security considerations.

### 11.4 Recommendation

Move report execution to the Rust `reporting` module. Keep PDF rendering server-side or in the worker with a shared template contract. Generate Excel/CSV in the worker. Every report should be a SQL query over GL or a read model, with explicit drill-down to source documents. Preserve the existing report catalog and Dari/RTL layouts as the design specification.

---

## 12. Cross-cutting: authentication, authorization, audit

### 12.1 Authentication

Verified:

- JWT signed with `process.env.JWT_SECRET || "yakhshi-ledger-secret-key-2024"` (`src/lib/auth.ts:4`).
- 7-day expiry (`:22`).
- Token read from `Authorization: Bearer` (`:41-49`).
- Token stored in `localStorage` (`src/hooks/use-expense-store.ts:87`; `src/services/settings.ts` and others read `auth_token`).
- Login returns user + token in JSON (`src/app/api/auth/login/route.ts`).
- No refresh token, rotation, revocation list, or session table.
- No rate limiting, CSRF, or security headers.
- `allowSignup` in settings controls registration.

### 12.2 Authorization

- Permission catalog: `src/lib/permission-catalog.ts`, 7 roles (`ADMIN`, `MANAGER`, `USER`, `WATCHER`, `TIMESHEET_USER`, `EXPENSE_USER`, `DATA_ENTRY`), ~80 permissions.
- `requirePermission` / `requireAnyPermission` guard routes (`src/lib/permissions.ts`).
- Per-user overrides via `UserPermission`.
- Record-level grants via `RecordAccess`.
- Scopes: `buildViewScope`, `buildListScope`, `buildAggregateScope`, `buildAccessScope` (`src/lib/access-control.ts`).
- Approvals: `APPROVAL_ENTITIES` and `ENTITY_CONFIG` (`src/lib/approvals.ts`), plus per-entity `approvalStatus`.

Gaps:

- Admin bypass is broad.
- No project-scoped permission.
- No separation between approve and post.
- Approval thresholds are not configurable.
- Some routes use inline permission checks rather than the standard guard; 15 route files have no `requirePermission`/`requireAnyPermission` and rely on inline/public logic (login, register, me, backup, etc.). This is mostly intentional but should be standardized.

### 12.3 Audit

- `AuditLog` (`prisma/schema.prisma:1644`) with action, entity, entityId, details string, userId.
- 87 `auditLog.create*` call sites.
- `PayrollAuditLog`, `EmployeeAuditEvent`, `ContractorLedgerEntry` provide domain-specific trails.
- No before/after JSON standard, no request ID, no IP/user agent, no immutable guarantee, no central query UI beyond module tabs.

Recommendation: central append-only audit event with before/after JSONB, actor, request ID, IP, entity, action, and correlation ID; write in the same transaction as the mutation; expose an admin audit search.

---

## 13. Cross-cutting: database, migrations, deployment, testing

### 13.1 Database

- Two schemas: `prisma/schema.prisma` (SQLite, plain strings) and `prisma/schema.pg.prisma` (Postgres, enums).
- `tests/lib/schema-parity.test.ts` enforces lockstep.
- No `prisma/migrations/`.
- `bun run db:push` applies schema; `db:push:pg` for Neon.
- SQLite is the active dev DB; Postgres is available but secondary.
- No partitioning, no RLS, no deferred constraints, no triggers.

### 13.2 Deployment

- `Dockerfile`: Bun base, deps, builder, runner; Next standalone.
- `Caddyfile`: reverse proxy on port 81 to Next on 3000.
- No health checks, no migration step in container start, no worker, no backup sidecar.
- Environment: `DATABASE_URL`, `JWT_SECRET`, `PG_DATABASE_URL`, `PG_DIRECT_URL`, backup settings.
- No `.github/` CI.

### 13.3 Testing

- Vitest, 884 cases, 100 test files.
- `tests/setup.ts` runs `prisma db push` and wipes all rows; each file isolated; single fork.
- Route tests call handlers directly with `new Request`.
- Service tests use real Prisma against SQLite.
- Good coverage of payroll, contractor claims, stock, fuel, permissions, reports.
- No GL invariants (because no GL), no Postgres concurrency tests, no load tests, no contract tests, no E2E browser tests.

### 13.4 Build integrity

- `next.config.ts` sets `typescript.ignoreBuildErrors: true`.
- ESLint rules mostly disabled (`AGENTS.md`).
- Typecheck is a separate manual command.
- This allows type errors to reach production.

---

## 14. Prioritized remediation

| Priority | Action | Why |
|---|---|---|
| P0 | Build double-entry GL and CoA | Financial correctness |
| P0 | Introduce Company and Project entities | Multi-project reporting and isolation |
| P0 | Replace `Float` money in financial paths | Rounding and audit correctness |
| P0 | Add SQLx migrations and Postgres constraints | Data integrity |
| P0 | Central audit with before/after | Accountability |
| P1 | Port expenses/payments/claims/payroll to Rust | Single posting authority |
| P1 | Add cost centers, budgets, periods | Management control |
| P1 | Replace localStorage JWT with HttpOnly sessions | Security |
| P1 | Server-side financial reports | Trust and reconciliation |
| P2 | Procurement, asset depreciation, generic contracts | ERP completeness |
| P2 | TanStack Query for server state | Frontend correctness/performance |
| P3 | Bank reconciliation, multi-currency FX | Maturity |

---

## 15. Conclusion

YakhshiLedger is a capable construction operations system with a missing financial core. Its domain logic is worth preserving; its structural layers are not. The correct path is an incremental strangler migration that adds a Rust accounting backbone, makes project and company first-class, and gradually moves operational modules while keeping the Next.js UI.

See `04_FEATURE_COMPARISON_MATRIX.md` for the feature-by-feature decision and `12_MIGRATION_ROADMAP.md` for the execution plan.
