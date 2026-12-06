# ERPNext Architecture Analysis

| Field | Value |
|---|---|
| Reference product | ERPNext |
| Version | v16.60.0 |
| Branch | `version-16` |
| Commit | `886ab6ae187244e7f1b852393384ab6019d56264` |
| Framework | Frappe v16.60.0, commit `bf9581a7c1c8c373c2ab514a404e9094609381ee` |
| Local reference checkout | `/tmp/opencode/erp/erpnext` (sparse) |
| License | GPL-3.0 (ERPNext and Frappe) |
| Purpose | Extract accounting and ERP concepts, not source code |

---

## 1. Method and legal position

This analysis is a **clean-room conceptual review**. It reads ERPNext source and documentation to understand accounting behavior, document lifecycles, and control points. No ERPNext or Frappe source code will be copied, translated, or vendored into YakhshiLedger.

ERPNext is GPL-3.0. YakhshiLedger is proprietary. Copying source, Jinja templates, Python modules, JSON DocType definitions, or report scripts would create a licensing obligation. The acceptable output of this review is:

- domain concepts,
- data-model relationships,
- posting rules,
- workflow state names and semantics,
- validation ideas,
- report definitions expressed independently in Rust/SQL.

A legal review is required before any direct reuse of names, icons, templates, or documentation text.

**Verified:** ERPNext is a Frappe application. DocTypes are metadata-driven; the runtime, permissions, workflows, and REST API are provided by Frappe. The accounting engine is Python code in `erpnext/accounts/`.

---

## 2. Why ERPNext is a useful reference

ERPNext has a mature, open, real-world accounting core that covers exactly the areas YakhshiLedger lacks:

- Company → Chart of Accounts → General Ledger.
- Double-entry validation at the ledger boundary.
- Fiscal years and accounting periods.
- Cost centers and accounting dimensions.
- Journal entries with debit/credit rows.
- Payment entries with invoice references and advance allocation.
- Budgets by cost center or project.
- Stock ledger with valuation and accounting entries.
- Asset depreciation.
- Procurement chain from purchase order to purchase invoice.
- Workflow states and role-based transitions.
- Server-side financial statements.

It is **not** a construction-contractor ERP. Its Project model is task- and timesheet-oriented, not contract-claim-oriented. Its payroll is in the separate Frappe HR app, not ERPNext core. Its supplier invoice model does not fit progress claims with retention and advance recovery. Those are precisely YakhshiLedger’s strengths.

---

## 3. Company and Chart of Accounts

### 3.1 Company

`erpnext/accounts/doctype/company/company.py`

ERPNext treats Company as the accounting boundary:

- Base currency and country.
- Chart of Accounts template.
- Default accounts for receivable, payable, income, expense, stock, depreciation, etc.
- Fiscal year.
- Cost centers.
- Warehouse and account defaults.
- Multi-company transactions and inter-company references.

The company is not a settings singleton; it is a first-class entity referenced by every accounting document.

**Lesson for YakhshiLedger:** introduce `company` before the ledger. Every journal line, account, period, project, warehouse, and document must carry `company_id`. Even with one company today, this avoids a painful multi-company migration later.

### 3.2 Account

`erpnext/accounts/doctype/account/account.py`
`erpnext/accounts/doctype/account/account.json`

Account fields include:

- `account_name`, `account_number`
- `parent_account`, `is_group`
- `root_type`: Asset, Liability, Equity, Income, Expense
- `account_type`: Bank, Cash, Receivable, Payable, Stock, Fixed Asset, Accumulated Depreciation, Cost of Goods Sold, etc.
- `account_currency`
- `company`
- `freeze_account`
- `balance_must_be` (Debit/Credit)
- `lft`, `rgt` tree bounds

ERPNext uses a nested-set tree. YakhshiLedger should use a simpler adjacency list with a materialized path or recursive CTE. The concept of `root_type`, `account_type`, and group accounts is valuable. The nested-set implementation is not necessary.

### 3.3 Default accounts on Company

Default accounts are how ERPNext makes posting automatic. A document does not ask the user for every account. It derives accounts from:

- company defaults,
- item defaults,
- customer/supplier defaults,
- warehouse defaults,
- account type,
- tax templates.

**Lesson:** YakhshiLedger needs a `company_account_default` or a typed default column set for:
inventory, fuel inventory, contractor payable, retention payable, employee payable, salary expense, payroll payable, cash, bank, expense categories, FX gain/loss, retained earnings.

Without defaults, every operational module would hard-code account codes. That is unmaintainable.

---

## 4. General Ledger

### 4.1 GL Entry

`erpnext/accounts/doctype/gl_entry/gl_entry.py`
`erpnext/accounts/doctype/gl_entry/gl_entry.json`

GL Entry is the central fact table. Verified fields include:

| Field | Role |
|---|---|
| `posting_date` | Accounting date |
| `account` | Account link |
| `debit`, `credit` | Amount columns in company currency |
| `debit_in_account_currency`, `credit_in_account_currency` | Original currency |
| `account_currency` | Currency |
| `party_type`, `party` | Customer/Supplier/Employee subledger |
| `voucher_type`, `voucher_no` | Source document |
| `against_voucher_type`, `against_voucher` | Open-item reference |
| `cost_center` | Cost center dimension |
| `project` | Project dimension |
| `company` | Company |
| `fiscal_year` | Fiscal year |
| `is_opening` | Opening entry flag |
| `is_cancelled` | Cancellation flag |
| `remarks` | Description |
| `transaction_currency`, `transaction_exchange_rate` | FX |
| `due_date` | Aging |

Accounting dimensions are dynamically added as custom fields.

### 4.2 Double-entry enforcement

`erpnext/accounts/general_ledger.py`

Key functions:

- `make_gl_entries(gl_map, cancel=0, adv_adj=0, update_outstanding="Yes", merge_entries=True, ...)`
- `validate_disabled_accounts(gl_map)`
- `validate_accounting_period(gl_map)`
- `save_entries(gl_map, adv_adj, update_outstanding, from_repost=False)`
- `validate_allowed_dimensions(...)`

`make_gl_entries` merges rows, validates accounts and periods, then saves. The double-entry invariant is enforced through the source document’s debit/credit rows and the GL save path. Each voucher must balance.

Cancellation does not delete GL rows. ERPNext creates reversing entries or marks cancelled depending on the path. Repost exists for correction under controlled conditions.

### 4.3 Accounting period validation

`validate_accounting_period` rejects postings into closed accounting periods unless the user has the right role. This is the control YakhshiLedger lacks entirely.

### 4.4 Immutability

Posted vouchers are not freely editable. ERPNext uses `docstatus`:

- `0` Draft — editable.
- `1` Submitted — posted, immutable except cancel.
- `2` Cancelled — reversed.

This is a lifecycle, not a boolean. It carries permission and reporting semantics.

**Lesson:** adopt `docstatus` semantics, but implement explicitly as `status` enums per document plus a shared `posting_state`. Do not build a generic metadata runtime to emulate Frappe.

---

## 5. Journal Entry

`erpnext/accounts/doctype/journal_entry/journal_entry.py`
`erpnext/accounts/doctype/journal_entry/journal_entry_account.py`

Journal Entry is the manual and multi-purpose accounting document:

- `voucher_type`: Journal Entry, Bank Entry, Cash Entry, Credit Note, Debit Note, Contra Entry, Opening Entry, Depreciation Entry, Exchange Rate Revaluation, etc.
- `accounts` child rows with `account`, `debit`, `credit`, `party`, `cost_center`, `project`.
- Multi-currency rows.
- `title`, `cheque_no`, `cheque_date`, `user_remark`.
- `difference_amount` handling.
- `multi_currency` support.

Posting rules:

- total debit must equal total credit,
- at least two rows,
- each row has debit or credit, not both,
- party required for receivable/payable accounts,
- cost center mandatory per company settings,
- period must be open,
- accounts must belong to the company,
- dimensions must be valid for the account.

**Lesson:** a single `journal_entry` + `journal_line` pair is enough for v1. Add specialized documents (expense, payment, claim) that generate journals through one posting service. Do not let each module write GL rows directly.

---

## 6. Payment Entry

`erpnext/accounts/doctype/payment_entry/payment_entry.py`
`erpnext/accounts/doctype/payment_entry/payment_entry_reference.py`

Payment Entry is a settlement document, not a ledger. It handles:

- Receive / Pay / Internal Transfer.
- Party and party account.
- Paid from / paid to account.
- Paid amount, received amount, unallocated amount.
- Reference rows to invoices, orders, journal entries.
- Advance payments and allocations.
- Write-off.
- Deductions.
- Multi-currency.
- Duplicate payment validation.
- Outstanding amount updates.

Verified functions include:

- `validate_duplicate_entry`
- `validate_payment_type_with_outstanding`
- `validate_allocated_amount`
- `validate_allocated_amount_with_latest_data`
- `validate_reference_documents`
- `validate_paid_invoices`
- `make_gl_entries`

The key design: **payment is separate from the invoice/claim**, and allocation links the cash movement to one or more open items. A payment can be unallocated and later allocated. Partial payments are first-class.

**Lesson for YakhshiLedger:** YakhshiLedger already has `ContractorPayment` + `PaymentAllocation`, which is conceptually close. Generalize it into a `payment` module that can settle contractor claims, expenses, payroll, supplier invoices, and advances. Do not create a new payment table per module. Preserve the existing contractor allocation semantics.

---

## 7. Budgets

`erpnext/accounts/doctype/budget/budget.py`
`erpnext/accounts/doctype/budget/budget_account.py`

Budget fields:

- `budget_against`: Cost Center or Project.
- `company`, `fiscal_year`.
- `budget_start_date`, `budget_end_date`.
- `account` rows with `budget_amount`.
- `action_if_annual_budget_exceeded`: Stop / Warn / Ignore.
- `action_if_accumulated_monthly_budget_exceeded`.
- `action_if_annual_budget_exceeded_on_po`, etc.

Verified functions:

- `validate_expense_against_budget(params, expense_amount=0)`
- `compare_expense_with_budget(...)`
- `validate_budget_records(...)`
- `get_expense_breakup(...)`

Budget checking happens at transaction time, against actual expenses and commitments. It supports tree cost centers via `lft/rgt`.

**Lesson:** a budget is not a report. It is a validation at posting and commitment time. YakhshiLedger should implement `budget` + `budget_line` with `action` (STOP/WARN/IGNORE) and `control_point` (EXPENSE, PURCHASE_ORDER, CLAIM). For construction, control at claim submission and expense approval is more useful than only at GL posting.

Do not copy ERPNext’s month-to-date SQL. Implement budget consumption as an aggregate over posted GL lines plus open commitments, scoped by company, project, cost center, account, and period.

---

## 8. Projects and timesheets

### 8.1 Project

`erpnext/projects/doctype/project/project.py`
`erpnext/projects/doctype/project/project.json`

Project fields include:

- `project_name`, `status`, `project_type`
- `company`
- `cost_center`
- `customer`
- `sales_order`
- `estimated_costing`
- `total_costing_amount`, `total_billed_amount`, `total_purchase_cost`
- `start_date`, `end_date`
- `percent_complete`
- tasks, timesheets, expenses

Verified methods include `validate`, `update_costing`, `create_duplicate_project`, `update_costing_and_billing`.

ERPNext Project is **task-driven**. It is designed for service/project work with tasks and timesheets. It does not model:

- progress claims,
- retention,
- advance recovery,
- contractor contracts,
- site machinery,
- BOQ/schedule items,
- construction-specific compliance.

It does have a `cost_center`, which is the crucial link to accounting.

### 8.2 Timesheet

`erpnext/projects/doctype/timesheet/timesheet.py`

Timesheets capture employee time and billing. They can create sales invoices or salary cost allocations. YakhshiLedger’s `Timesheet` is machinery-oriented and linked to contractor claims, which is different.

**Lesson:** adopt Project as a first-class accounting dimension and cost-center pairing. Do not adopt the task-driven project model as the construction contract model. YakhshiLedger needs a construction project with client, contract value, budget, site, dates, project manager, and claim schedule, plus optional tasks.

---

## 9. Stock ledger and valuation

`erpnext/stock/doctype/stock_ledger_entry/stock_ledger_entry.py`
`erpnext/stock/stock_ledger.py`
`erpnext/stock/doctype/stock_entry/stock_entry.py`
`erpnext/controllers/stock_controller.py`

ERPNext Stock Ledger Entry fields include:

- `item_code`, `warehouse`
- `posting_date`, `posting_time`
- `actual_qty`, `qty_after_transaction`
- `incoming_rate`, `outgoing_rate`, `valuation_rate`
- `stock_value`, `stock_value_difference`
- `voucher_type`, `voucher_no`
- `batch_no`, `serial_no`
- `company`
- `is_cancelled`

Verified behavior:

- Append-only ledger.
- `qty_after_transaction` and `stock_value` are running balances.
- FIFO or moving average valuation.
- Reposting for backdated transactions.
- Stock Entry supports receipt, issue, transfer, manufacture, repack.
- `StockController` creates GL entries for stock movements when perpetual inventory is enabled.
- Negative stock can be blocked by settings.

**Lesson:** YakhshiLedger’s `StockTransaction` + derived `InventoryBalance` is structurally similar and is a genuine strength. The missing piece is the **GL link**. Add:
`stock_ledger` (immutable), `stock_valuation` (running), and `inventory_posting` (GL mapping). Keep moving average in minor units. Do not adopt reposting in v1; use reversal + re-entry.

---

## 10. Assets

`erpnext/assets/doctype/asset/asset.py`
`erpnext/assets/doctype/asset_category/asset_category.py`

ERPNext Asset covers:

- `asset_name`, `asset_category`, `item_code`
- `purchase_date`, `purchase_amount`
- `available_for_use_date`
- `gross_purchase_amount`
- `opening_accumulated_depreciation`
- `depreciation_method`: Straight Line, Double Declining Balance, Written Down Value, Manual
- `useful_life_months`
- `salvage_value`
- `finance_books`
- `depreciation_schedule`
- `status`: Draft, Submitted, Partially Depreciated, Fully Depreciated, Sold, Scrapped
- `disposal_date`, `gain_loss_account`

Asset Category supplies default accounts:
- fixed asset account,
- accumulated depreciation account,
- depreciation expense account,
- CWIP account.

Depreciation is a scheduled run that creates Journal Entries.

**Lesson:** YakhshiLedger’s `Asset` is an operational asset register with no accounting. Add `asset_category` with those four accounts, a depreciation schedule, and a monthly depreciation posting. Do not tie machinery identity solely to `Asset`; add an explicit machine-to-asset relation.

---

## 11. Procurement

Relevant DocTypes:

- `erpnext/buying/doctype/purchase_order/purchase_order.py`
- `erpnext/accounts/doctype/purchase_receipt/purchase_receipt.py`
- `erpnext/accounts/doctype/purchase_invoice/purchase_invoice.py`
- `erpnext/controllers/buying_controller.py`

ERPNext chain:

```mermaid
flowchart LR
  MR[Material Request] --> RFQ[Request for Quotation]
  RFQ --> SQ[Supplier Quotation]
  SQ --> PO[Purchase Order]
  PO --> PR[Purchase Receipt]
  PR --> PI[Purchase Invoice]
  PI --> PE[Payment Entry]
  PO -. commitment .-> B[Budget]
  PR -. stock + GL .-> SL[Stock Ledger]
  PI -. AP + expense .-> GL[General Ledger]
```

Controls:

- Three-way match (PO, receipt, invoice) with tolerance.
- Perpetual inventory postings.
- Landed cost.
- Advance payments.
- Supplier advances and allocations.
- Budget checks on PO and invoice.

**Lesson:** YakhshiLedger has no procurement. Implement v1 without RFQ: `supplier`, `purchase_order`, `goods_receipt`, `purchase_invoice`, `payment`. Enforce receipt-before-invoice and configurable quantity/price tolerance. Do not implement the full ERPNext buying suite.

---

## 12. Workflow, docstatus, and permissions

### 12.1 Workflow

`frappe/workflow/doctype/workflow/workflow.py`
`frappe/workflow/doctype/workflow_state/workflow_state.py`

Frappe Workflow defines:

- document type,
- states,
- transitions,
- allowed roles,
- condition expressions,
- action names,
- `docstatus` mapping.

ERPNext documents combine `docstatus` with workflow states. Example: Purchase Order Draft → Pending Approval → Approved → Submitted → Cancelled.

**Lesson:** YakhshiLedger should use a code-defined workflow registry with database-configured thresholds and role assignments. Conditions should be Rust functions or a constrained expression language, not arbitrary Python or JavaScript. Keep state names stable and audit every transition.

### 12.2 Permissions

`frappe/permissions.py`
`frappe/desk/doctype/role/role.py`

Frappe permissions are role-based with:

- DocType-level read/write/create/delete/submit/cancel/amend.
- Permission levels.
- User permissions restricting link fields (e.g. company, territory).
- Sharing.
- `if_owner`.
- Workflow-based transitions.

**Lesson:** YakhshiLedger’s permission catalog is already role-based and detailed. Add:
- project-scoped user permissions,
- separate `post` and `reverse` permissions,
- approval limits,
- company scoping,
- field-level restrictions for salary and bank data,
- server-side enforcement on every endpoint.

Do not adopt Frappe’s runtime permission metadata. Keep permissions in Rust code and seed data, with a database table for role grants and user overrides.

---

## 13. Financial reports

ERPNext reports are server-side query/report modules. Key reports:

- Trial Balance
- General Ledger
- Profit and Loss Statement
- Balance Sheet
- Cash Flow
- Accounts Receivable / Payable
- AR/AP Aging
- Budget Variance
- Project Profitability
- Stock Balance / Stock Ledger
- Asset Depreciation Ledger

Reports are driven by GL Entry, not by operational tables. They support:

- period filters,
- cost center and project filters,
- multi-currency,
- drill-down to voucher,
- group-by and comparative columns.

**Lesson:** YakhshiLedger’s 42 PDFs are operational documents. Keep them, but add a separate financial reporting layer over GL. Every financial report must reconcile to the trial balance. Project P&L must be a GL query filtered by `project_id`, not a union of operational tables.

---

## 14. Multi-company

ERPNext supports multiple Companies in one site:

- Each company has its own CoA, fiscal year, currency, warehouses, and defaults.
- GL Entry carries `company`.
- Inter-company transactions create paired documents.
- Consolidated reports can combine companies.
- User permissions can restrict companies.

**Lesson:** YakhshiLedger should add `company_id` everywhere from the start, even if the UI exposes one company in v1. The cost of adding it later is high. Inter-company transactions are out of scope for v1; company isolation is not.

---

## 15. What ERPNext does well that YakhshiLedger must adopt

| Concept | Why it matters |
|---|---|
| Company as accounting boundary | Prevents singleton design and enables future SaaS |
| Chart of Accounts with root/account types | Enables statements and automated posting |
| GL Entry with dimensions | Single source of financial truth |
| Debit/credit rows with balance validation | Correctness |
| Fiscal year and accounting period | Close control |
| Payment as separate settlement document | Partial payments, advances, allocations |
| Cost center and project dimensions | Project profitability |
| Budget validation at transaction time | Cost control |
| Docstatus lifecycle | Immutability and audit |
| Stock ledger with valuation and GL | Inventory accuracy |
| Asset category and depreciation | Fixed-asset accounting |
| Procurement chain | Completeness |
| Server-side financial reports | Trust and drill-down |
| Role and user permissions | Security |

---

## 16. What YakhshiLedger must not adopt

| ERPNext pattern | Reason to avoid |
|---|---|
| Frappe DocType metadata runtime | Huge complexity; YakhshiLedger uses Rust structs and SQL |
| Python hooks and server scripts | Wrong stack; security and maintainability |
| Generic `/api/resource/{doctype}` CRUD | Too coarse; bypasses domain invariants |
| GPL source or templates | Licensing |
| Full manufacturing, e-commerce, CRM, POS | Out of scope |
| Nested-set tree for accounts | Recursive CTE is simpler and sufficient |
| Reposting engine in v1 | Complex; reversal is enough initially |
| Serial/batch tracking by default | No confirmed requirement; add when needed |
| Multi-currency FX in v1 | AFN-first; design hooks but defer |
| Frappe workflow metadata | Code-defined workflows are safer |
| Supplier-invoice model for contractor claims | Claims have retention, advances, progress billing |

---

## 17. Architecture lessons distilled

1. **One ledger, many documents.** Every financial event becomes a journal; no module owns its own financial truth.
2. **Company first.** The accounting boundary must exist before accounts and periods.
3. **Accounts are configuration, not code.** Posting rules reference account roles, not hard-coded IDs.
4. **Payment is a settlement, not an expense.** Expense recognition and cash movement must be separable.
5. **Dimensions are mandatory.** Project and cost center cannot be optional on financial lines.
6. **Immutability is a lifecycle.** Posted documents are corrected by reversal, never by update.
7. **Periods are a hard control.** Closed periods reject postings.
8. **Budgets are validations.** They must run where commitments are made.
9. **Subledgers must reconcile.** Contractor, payroll, inventory, and AP balances must tie to GL control accounts.
10. **Reports read the ledger.** Operational reports may read operational tables; financial statements read GL only.

---

## 18. Reference index

| Topic | ERPNext path |
|---|---|
| General ledger engine | `erpnext/accounts/general_ledger.py` |
| GL Entry | `erpnext/accounts/doctype/gl_entry/gl_entry.py` |
| Journal Entry | `erpnext/accounts/doctype/journal_entry/journal_entry.py` |
| Payment Entry | `erpnext/accounts/doctype/payment_entry/payment_entry.py` |
| Company | `erpnext/accounts/doctype/company/company.py` |
| Account | `erpnext/accounts/doctype/account/account.py` |
| Budget | `erpnext/accounts/doctype/budget/budget.py` |
| Cost Center | `erpnext/accounts/doctype/cost_center/cost_center.py` |
| Accounting Dimension | `erpnext/accounts/doctype/accounting_dimension/accounting_dimension.py` |
| Accounts Controller | `erpnext/controllers/accounts_controller.py` |
| Project | `erpnext/projects/doctype/project/project.py` |
| Timesheet | `erpnext/projects/doctype/timesheet/timesheet.py` |
| Stock Ledger Entry | `erpnext/stock/doctype/stock_ledger_entry/stock_ledger_entry.py` |
| Stock Ledger | `erpnext/stock/stock_ledger.py` |
| Stock Entry | `erpnext/stock/doctype/stock_entry/stock_entry.py` |
| Stock Controller | `erpnext/controllers/stock_controller.py` |
| Asset | `erpnext/assets/doctype/asset/asset.py` |
| Purchase Order | `erpnext/buying/doctype/purchase_order/purchase_order.py` |
| Purchase Invoice | `erpnext/accounts/doctype/purchase_invoice/purchase_invoice.py` |
| Workflow | `frappe/workflow/doctype/workflow/workflow.py` |
| Permissions | `frappe/permissions.py` |

---

## 19. Conclusion

ERPNext supplies the accounting grammar YakhshiLedger is missing. It does not supply YakhshiLedger’s construction domain. The correct strategy is to adopt the grammar — company boundary, chart of accounts, double-entry ledger, dimensions, periods, settlements, budgets, valuation, depreciation, workflow — and to keep YakhshiLedger’s construction vocabulary: claims, retention, advances, machinery, fuel, supplies, site inventory.

No ERPNext code will be copied. The implementation will be an independent Rust design described in `06_DATABASE_ARCHITECTURE.md` through `09_ACCOUNTING_ENGINE_DESIGN.md`.
