# Business Process Comparison

| Field | Value |
|---|---|
| Purpose | Compare current YakhshiLedger processes, ERPNext v16.60.0 processes, and the target 2.0 process |
| Date | 2026-11-20 |
| Status | Research baseline |
| Notation | **Current** = verified from YakhshiLedger source · **ERPNext** = verified from v16.60.0 source · **Target** = recommendation |

Each process ends with the gap and the target control. Mermaid diagrams describe the **target** flow unless labelled otherwise.

---

## 1. Company, project, and budget setup

### Current

1. Company details are a singleton row in `AppSettings` (`prisma/schema.prisma:1630`).
2. A project has no master record. Users type a project name into:
   - `ContractorContract.projectName`
   - `MachineryAssignment.projectName`
   - `Warehouse.projectName`
   - `EmployeeProjectAssignment.project`
   - `PayrollLineProjectAllocation.project`
   - `StockTransaction.projectId`
3. No budget exists. “Budget” in contractor reports means contract value.
4. No fiscal year or accounting period exists.
5. No cost center exists.

### ERPNext

1. Company is created with base currency, country, CoA template, and defaults (`erpnext/accounts/doctype/company/company.py`).
2. Cost centers form a tree per company (`erpnext/accounts/doctype/cost_center/cost_center.py`).
3. Project is a first-class document with a company and cost center (`erpnext/projects/doctype/project/project.py`).
4. Budget is defined against Cost Center or Project, with account lines and annual/monthly control actions (`erpnext/accounts/doctype/budget/budget.py`).
5. Fiscal year and accounting periods are separate documents.

### Target

```mermaid
flowchart TD
  C[Company] --> CC[Cost center tree]
  C --> FY[Fiscal year]
  FY --> P[Accounting periods]
  C --> PR[Project]
  PR --> PCM[Project cost center]
  PR --> PB[Project budget version]
  PB --> PBL[Budget lines by account]
  PR --> PM[Project members and roles]
  C --> COA[Chart of accounts]
  COA --> PBL
```

| Control | Rule |
|---|---|
| Company | Created once; all financial rows carry `company_id` |
| Project | Required fields: code, name, client, status, start/end, manager, contract value, currency |
| Project code | Immutable after first posting |
| Cost center | Exactly one default cost center per project; shared cost centers allowed |
| Budget | Versioned; `DRAFT → APPROVED → CLOSED`; only one approved version per period |
| Budget control | `STOP`, `WARN`, `IGNORE` per line and per control point |
| Project status | `PLANNED → ACTIVE → SUSPENDED → COMPLETED → CLOSED` |

### Gap

The entire master-data layer is missing. Project strings must be mapped to real projects before any GL opening balance. Unmapped values go to an explicit `UNASSIGNED` project and a reconciliation queue.

---

## 2. Expense: incur → approve → pay → post

### Current

Verified paths:

- `Expense` stores `amount Float`, `category`, `paymentMethod`, `paidBy`, `paidTo`, `approvalStatus`, optional `walletId`, `employeeId`, `contractorId`, `assetId` (`prisma/schema.prisma:660`).
- Approval via `src/lib/approvals.ts` and `/api/approvals`.
- `applyWalletEffect` may deduct a company wallet on approval (`src/lib/approvals.ts`).
- Expense deletion or bulk delete manually reverses wallet effects (`src/app/api/expenses/[id]/route.ts`, `bulk-delete/route.ts`).
- No journal entry, no payable, no accrual.

```mermaid
flowchart LR
  E[Expense Float] --> A[Approval status]
  A -->|approve| W[Wallet deduction]
  A -->|approve| R[Expense report]
  E -. no ledger .-> X[No GL]
```

### ERPNext

- Expense claim or purchase invoice recognizes expense and payable.
- Payment Entry settles the payable.
- GL Entry records both events.
- Budget check can run at expense/purchase invoice.
- Cost center and project are mandatory dimensions where configured.

### Target

Separate three events:

1. **Incur / accrue** — expense document approved: Dr expense (by category, project, cost center) / Cr expense payable or employee payable.
2. **Pay** — payment document: Dr payable / Cr cash or bank.
3. **Allocate** — payment allocation links cash to one or more open expenses.

```mermaid
sequenceDiagram
  participant U as User
  participant A as Rust API
  participant DB as PostgreSQL
  U->>A: POST /expenses (draft)
  A->>DB: insert expense (status DRAFT)
  U->>A: POST /expenses/{id}/submit
  A->>DB: BEGIN
  A->>DB: validate period, budget, project access
  A->>DB: insert journal (Dr expense / Cr payable)
  A->>DB: update expense status POSTED
  A->>DB: insert audit + outbox
  A->>DB: COMMIT
  U->>A: POST /payments (allocate expense)
  A->>DB: Dr payable / Cr cash
```

| Control | Rule |
|---|---|
| Accrual vs cash | Never collapse into one row |
| Expense categories | Map to account role, not hard-coded account ID |
| Project | Mandatory unless category is explicitly company overhead |
| Budget | Checked at submit, not at draft |
| Reversal | Reversing journal; original remains |
| Wallet | Read model / cash account, not the ledger itself |

### Gap

Current expense is a cash memo. It cannot support payables, accruals, or project P&L. The target must preserve the simple data-entry UX while posting two events.

---

## 3. Contractor progress claim → certification → payment

### Current (strong)

Verified in `src/services/contractor-claim.service.ts`, `contractor-payment.service.ts`, `contractor-ledger.service.ts`:

1. Claim created from contract, schedule item, or manual lines.
2. Status `DRAFT → SUBMITTED → VERIFIED → FINANCE_REVIEW → POSTED`.
3. On approval:
   - retention is calculated and snapshotted,
   - advance recovery is computed FIFO per advance,
   - net payable is computed,
   - `postedAt` guard prevents double posting,
   - `ContractorLedgerEntry` is written.
4. Payment:
   - compliance gate (documents, suspension, blacklist),
   - authorization limit check,
   - idempotency key,
   - `ContractorPayment` + `PaymentAllocation`,
   - cash-out `Expense` row,
   - reversal creates compensating entries.
5. Retention release is a separate document capped at held amount.
6. Outstanding = `netAmount − advanceRecoveryTotal − paidAmount`.

### ERPNext

ERPNext has no progress claim with retention. It has:
- Purchase Invoice for supplier billing,
- Payment Entry with references and advances,
- Journal Entry for manual retention adjustments,
- no first-class retention liability or advance-recovery FIFO.

### Target

Preserve the state machine and financial semantics exactly. Add a GL adapter:

| Event | Debit | Credit |
|---|---|---|
| Claim posted (work done) | Contract cost / project cost | Contractor payable |
| Retention held | Contractor payable | Retention payable |
| Advance recovery | Contractor payable | Contractor advance (asset) |
| Payment | Contractor payable | Cash / bank |
| Retention release | Retention payable | Contractor payable or cash |
| Advance disbursed | Contractor advance (asset) | Cash / bank |

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> SUBMITTED: submit
  SUBMITTED --> VERIFIED: site verification
  VERIFIED --> FINANCE_REVIEW: compliance + budget pass
  FINANCE_REVIEW --> POSTED: post journal
  FINANCE_REVIEW --> REJECTED: reject
  POSTED --> PAID: payments allocated
  POSTED --> REVERSED: reversal journal
  REJECTED --> DRAFT: revise
  REVERSED --> [*]
  PAID --> [*]
```

| Control | Rule |
|---|---|
| Exactly-once posting | `posted_at` + unique journal source + idempotency key |
| Retention cap | Release ≤ held − already released |
| Advance recovery | FIFO, per-advance percentage, capped at outstanding |
| Compliance | Expired mandatory document blocks payment |
| Segregation | Verifier ≠ finance approver ≠ payer where configured |
| Subledger | Contractor ledger balance = GL control account balance |

### Gap

The domain logic exists; the GL mapping does not. This is the highest-value integration because it converts the strongest module into auditable financial data.

---

## 4. Payroll cycle

### Current

`src/services/hr.service.ts` (3,379 lines) implements:

1. Employee master, salary history in minor units, contracts, documents, leave.
2. Attendance with approval and overtime.
3. Payroll generation for a period, unique per employee/period.
4. Line calculation: base, attendance, overtime, allowances, bonuses, deductions, gross, advances, loans, net.
5. Project allocation by percentage or amount, normalized to 100% / gross.
6. Approval: immutable payroll, negative `AccountingEntry` for gross.
7. Payment: partial `PayrollPayment`, `CashTransaction`, `Expense`, `AccountingEntry`.
8. Reversal and re-approval.
9. Adjustments for prior over/underpayment.
10. Advances and loans with allocation to payroll.

### ERPNext

Payroll is in Frappe HR, not ERPNext core. It has salary structures, components, formulas, payroll entry, salary slip, and accrual/payment journals. It is more configurable but not construction-specific. It does not natively model employee project allocation with the same semantics.

### Target

Keep the calculator and its rules. Split the service:

- `payroll_calculator` — pure function over inputs, returns lines and totals in minor units.
- `payroll_posting` — maps totals and project allocations to journals.
- `payroll_payment` — settlement and allocation.

| Event | Debit | Credit |
|---|---|---|
| Payroll accrual | Salary expense by project/cost center | Salary payable |
| Advance offset | Salary payable | Employee advance |
| Loan offset | Salary payable | Employee loan |
| Payment | Salary payable | Cash / bank |
| Reversal | Mirror of accrual | Mirror of accrual |

```mermaid
flowchart TD
  A[Attendance approved] --> B[Generate payroll]
  B --> C[Calculate lines in minor units]
  C --> D[Allocate by project]
  D --> E{Approved?}
  E -->|no| B
  E -->|yes| F[Post accrual journal]
  F --> G[Partial payments]
  G --> H[Post payment journals]
  F --> I[Reversal if correction]
  I --> J[Re-approve new payroll]
```

| Control | Rule |
|---|---|
| Money | Integer minor units throughout; no `Float` |
| Immutability | Approved payroll cannot be edited |
| Allocation | Projects must sum to gross exactly; rounding residual assigned explicitly |
| Advances | One allocation per advance per payroll |
| Payment | Cannot exceed net payable |
| GL | Accrual and payment are separate |

### Gap

Payroll currently posts a single memo amount, not a balanced journal. Project allocation exists but does not reach the ledger.

---

## 5. Procurement: requisition → PO → receipt → invoice → payment

### Current

Absent. There is no `Supplier`, `PurchaseOrder`, `GoodsReceipt`, or `PurchaseInvoice`. Material purchases are recorded as expenses or manual stock receipts. Fuel purchases have a dedicated path (`FuelTransaction` + `purchase-expense.service.ts`).

### ERPNext

Full chain with three-way match, budget checks, stock posting, and AP.

### Target (v1 simplified)

```mermaid
flowchart LR
  PR[Purchase request optional] --> PO[Purchase order]
  PO --> GR[Goods receipt]
  GR --> ST[Stock ledger]
  GR --> PI[Purchase invoice]
  PI --> AP[AP subledger]
  AP --> PAY[Payment]
  PO -. commitment .-> BUD[Budget]
  GR -. Dr inventory .-> GL[GL]
  PI -. Dr inventory/expense, Cr AP .-> GL
  PAY -. Dr AP, Cr cash .-> GL
```

| Control | Rule |
|---|---|
| Supplier | Master record with tax ID, bank account, compliance documents |
| PO | Approval threshold; budget commitment |
| Receipt | Quantity cannot exceed PO beyond tolerance |
| Invoice | Quantity/price match against PO and receipt |
| Three-way match | Configurable tolerance; mismatch blocks or warns |
| Accrual | Receipt can accrue if invoice not received (GR/IR clearing) |
| Payment | Allocation to invoice; advance supported |

### Gap

This is a new module, not a migration. It should follow the financial core, because it depends on AP, inventory, and budgets.

---

## 6. Inventory: receipt → issue → transfer → count

### Current (strong)

`src/services/stock-transaction.service.ts`, `src/lib/stock-*`, `src/app/api/inventory/*`:

- Immutable `StockTransaction` rows.
- Types: RECEIPT, ISSUE, TRANSFER_OUT/IN, RETURN, ADJUSTMENT, CONSUMPTION, REVERSAL.
- Positive quantity + direction.
- Moving average in minor units.
- Negative stock prohibited by conditional update.
- Reversal exactly once per row.
- Idempotency keys.
- Adjustment is two-step: DRAFT then APPROVE.
- Transfer creates linked OUT/IN pair.
- `InventoryBalance` is derived and recomputable.
- Three independent item dimensions: nature, tracking, accounting treatment.

### ERPNext

- Stock Ledger Entry append-only with running quantity and value.
- Perpetual inventory GL postings.
- Reposting for backdated entries.
- Batch/serial.
- Warehouse tree.

### Target

Keep the ledger and classification. Add:

- GL postings for receipt, issue, transfer (if valued), adjustment, reversal.
- `stock_valuation` running table for performance.
- Project dimension on issues.
- Warehouse-to-project link.
- Stock count document.

| Event | Debit | Credit |
|---|---|---|
| Receipt at cost | Inventory | GR/IR clearing or supplier |
| Issue to project | Project material cost | Inventory |
| Issue to machinery | Machinery cost | Inventory |
| Adjustment gain | Inventory | Inventory adjustment gain |
| Adjustment loss | Inventory loss | Inventory |
| Transfer | Destination inventory | Source inventory |

```mermaid
flowchart TD
  R[Receipt] --> SL[(Stock ledger)]
  I[Issue to project] --> SL
  T[Transfer] --> SL
  A[Adjustment approved] --> SL
  X[Reversal] --> SL
  SL --> V[Valuation running balance]
  SL --> G[GL posting]
  G --> TB[Trial balance]
```

### Gap

No GL link. Quantity is `Float`; should be `NUMERIC` for integrity. Project is free text.

---

## 7. Fuel: purchase → tank → issue → settlement

### Current (strong)

- Containers are `Asset` rows with `isMainContainer`, `fuelType`, `fuelCapacity`.
- `FuelTransaction` records PURCHASE and TRANSFER.
- Container balance is replayed from transactions (`src/lib/fuel-stock.ts`).
- Over-draw prevented.
- `FuelUsage` records machine consumption with cost and billing rate.
- Billable fuel can be charged above cost; margin is implicit.
- `SupplySettlement` links a fuel issue to a contractor claim deduction.

### ERPNext

No construction fuel-tanker model. Fuel would be an item with warehouse stock and expense. Billable fuel to a contractor would require a sales invoice or journal.

### Target

Keep the operational model. Treat fuel as inventory with two accounts:

- `fuel_inventory`
- `fuel_expense`

| Event | Debit | Credit |
|---|---|---|
| Purchase | Fuel inventory | Cash / AP |
| Issue to company machine | Fuel expense / project | Fuel inventory |
| Issue billable to contractor | Contractor receivable | Fuel inventory |
| Settlement via claim deduction | Contractor payable | Contractor receivable |
| Physical count loss | Fuel variance expense | Fuel inventory |

```mermaid
flowchart LR
  P[Fuel purchase] --> T[(Tank asset)]
  T --> U[Fuel usage]
  U -->|company| E[Project fuel expense]
  U -->|billable| R[Contractor receivable]
  R --> S[Supply settlement]
  S --> C[Claim deduction]
```

### Gap

Fuel is operationally correct but financially invisible. Purchases create expenses, issues do not relieve inventory in GL, and billable recoveries are not receivables.

---

## 8. Asset: acquire → depreciate → maintain → dispose

### Current

- `Asset` register with purchase price, current value, status, assignment.
- `AssetLog` for daily odometer/engine hours.
- `MaintenanceRecord` service cost and next service.
- No category accounting, no depreciation, no disposal.
- `Machinery` is a separate identity; maintenance links to `Asset`, not `Machinery`.

### ERPNext

- Asset category supplies fixed asset, accumulated depreciation, depreciation expense, and CWIP accounts.
- Depreciation schedule and periodic run create Journal Entries.
- Asset movement, transfer, sale, scrap, and gain/loss posting.
- Maintenance schedules and asset repairs.

### Target

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> ACTIVE: capitalize
  ACTIVE --> UNDER_MAINTENANCE: maintenance
  UNDER_MAINTENANCE --> ACTIVE: return
  ACTIVE --> FULLY_DEPRECIATED: schedule complete
  ACTIVE --> DISPOSED: sale/scrap
  FULLY_DEPRECIATED --> DISPOSED
  DISPOSED --> [*]
```

| Event | Debit | Credit |
|---|---|---|
| Acquisition | Fixed asset | Cash / AP |
| Monthly depreciation | Depreciation expense | Accumulated depreciation |
| Maintenance | Maintenance expense | Cash / AP / inventory |
| Sale | Cash + accumulated depreciation | Fixed asset + gain |
| Scrap | Accumulated depreciation + loss | Fixed asset |

| Control | Rule |
|---|---|
| Category | Mandatory; supplies default accounts and useful life |
| Capitalization threshold | Configurable |
| Depreciation | Monthly, idempotent per asset/period |
| Disposal | Requires approval; no depreciation after disposal |
| Machinery | Explicit `machinery.asset_id` link, not name matching |

### Gap

Assets are an operational register. Depreciation and disposal accounting are absent.

---

## 9. Period close and financial reporting

### Current

- No fiscal year, period, close, or lock.
- Reports aggregate operational tables.
- `src/app/api/project-cost/route.ts` combines expenses, fuel, machinery timesheets, cash, and assets.
- 13 report tabs and 42 PDFs.
- No trial balance, P&L, balance sheet, or GL drill-down.

### ERPNext

- Fiscal year and accounting periods.
- Period close checklist.
- Trial balance, P&L, balance sheet, cash flow.
- GL drill-down to voucher.
- Reports read GL only.

### Target

```mermaid
sequenceDiagram
  participant F as Finance
  participant A as Rust API
  participant DB as PostgreSQL
  F->>A: Request close for period
  A->>DB: check unposted documents, drafts, negative stock, unreconciled payments
  A->>DB: run subledger-to-GL reconciliation
  A->>DB: post accruals, depreciation, FX, closing entries
  A->>DB: lock period
  A->>DB: generate statements snapshot
  A-->>F: close report + exceptions
```

| Control | Rule |
|---|---|
| Period status | `OPEN → CLOSED → LOCKED` |
| Posting guard | No journal in closed period unless authorized reopen |
| Reconciliation | Contractor, payroll, inventory, AP, AR must tie to GL |
| Statements | Generated from GL only |
| Snapshots | Stored at close for audit |
| Reopen | Audited, permissioned, reason required |

### Gap

This is the largest accounting gap. Until it exists, financial statements cannot be trusted.

---

## 10. Process-to-module map

| Process | Current owner | Target module | Migration phase |
|---|---|---|---|
| Company/project setup | `AppSettings` + strings | `company`, `projects` | 2 |
| Expense accrual/payment | `Expense` + wallet | `expenses`, `payments`, `accounting` | 3 |
| Contractor claim/payment | `contractors` | `contractors`, `accounting` | 4 |
| Payroll | `hr.service.ts` | `payroll`, `accounting` | 4 |
| Procurement | absent | `procurement` | 5 |
| Inventory | `inventory` | `inventory`, `accounting` | 5 |
| Fuel | `fuel` | `fuel`, `inventory`, `accounting` | 4–5 |
| Asset lifecycle | `assets` | `assets`, `accounting` | 5 |
| Period close/reporting | reports | `accounting`, `reporting` | 3, 6 |

---

## 11. Invariants that span all processes

1. Every posted journal has total debit = total credit in company currency.
2. Every journal line has a company, account, and either debit or credit, never both.
3. Every financial line has a project or an explicit shared-cost allocation.
4. Every source document posts at most one journal; retries are idempotent.
5. Posted documents are immutable; correction is a reversal plus a new document.
6. Closed periods reject postings.
7. Subledger balances reconcile to GL control accounts.
8. Every state transition is audited with actor, timestamp, reason, and request ID.
9. Budget checks run before commitment, not after.
10. No `Float` touches a financial amount.

---

## 12. Conclusion

YakhshiLedger already has the hard operational processes: claims, retention, advances, payroll allocation, machinery, fuel, and stock. What it lacks is the accounting process that turns those events into balanced, period-bound, project-dimensioned journals.

The target is not to replace these processes with ERPNext’s. It is to wrap them in a correct financial core:

- claims keep their state machine and gain GL postings,
- payroll keeps its calculator and gains accrual/payment journals,
- inventory keeps its ledger and gains valuation postings,
- projects become real entities and accounting dimensions,
- finance gains periods, statements, and reconciliation.

That is the difference between an operations system that reports numbers and an ERP that can prove them.
