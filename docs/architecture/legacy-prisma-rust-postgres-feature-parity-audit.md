# Legacy Prisma to Rust/PostgreSQL feature-parity audit

**Repository:** `alpamish/yakledger`  
**Branch/head audited:** `phase1c/financial-data-integrity` / `d7d13e867e6d3bd8c4cf208ac5bf26b6d3da626e`  
**Purpose:** Distinguish legacy Prisma data concepts from current Rust/PostgreSQL capabilities and identify gaps for the final YakLedger + NextErp product.

## 1. Important interpretation

The legacy Prisma schema declares **75 models**. The current SQLx migration set creates **71 PostgreSQL tables**. These counts are not expected to match:
- Several legacy models collapse into a normalized target workflow.
- Some PostgreSQL tables are infrastructure not represented as legacy models.
- Some legacy models have no Rust/PostgreSQL equivalent yet.
- A similarly named table does not establish workflow, reporting, or data parity.

The repository contains both `prisma/schema.prisma` (SQLite via `DATABASE_URL`) and `prisma/schema.pg.prisma` (PostgreSQL via `PG_DATABASE_URL`/`PG_DIRECT_URL`). The SQLite database is a historical source only; the PostgreSQL Prisma schema is an alternate legacy/application schema, not the Rust SQLx migration target and not automatically the final ERP model. The final ERP model must be based on approved future requirements and the new logical model, not a mechanical conversion of either Prisma schema.

## 2. Parity vocabulary

- **Implemented foundation:** a corresponding PostgreSQL model and Rust API/service workflow are present in the inspected branch.
- **Partial:** some data or workflow is present, but legacy capabilities or final ERP requirements are missing.
- **Not found in audited Rust/PostgreSQL route/migration surface:** no first-class table/route/workflow was found in the inspected files. This is not proof that no helper or experimental code exists elsewhere.
- **Redesigned:** target behavior exists through a different normalized model; verify semantics before migrating any row.

## 3. Domain parity matrix

| Legacy Prisma concepts (75-model schema) | Current Rust/PostgreSQL counterpart | Status | Gaps / required final ERP work |
|---|---|---|---|
| `User`, `Permission`, `RolePermission`, `UserPermission`, `RecordAccess` | `core.app_user`, roles, permissions, role/user joins, overrides, sessions, project members | Partial / redesigned | Generic per-record access model is not evident; finalize global identity vs company membership, invitations, recovery, MFA, audit and delegated access |
| `Employee`, `SalaryHistory`, `EmployeeContract`, `EmployeePositionHistory`, `EmployeeDocument`, `EmployeeLeaveType`, `EmployeeLeave`, `EmployeeProjectAssignment` | `payroll.employee`, project/cost-center dimensions | Partial | No first-class salary history, employment contracts, position history, employee documents, leave types/requests, or effective-dated employee-project assignments in current migration/API set |
| `Payroll`, `PayrollLine`, `PayrollPayment`, `PayrollAdjustment`, `PayrollLineProjectAllocation`, `PayrollAdvanceAllocation`, `PayrollLoanAllocation`, `Loan`, `PayrollAuditLog` | Payroll run/line/payment, advance and loan ledgers/allocations, attendance policy and records, audit events, journal posting | Partial / redesigned | Payroll lines have project/cost-center dimensions but a dedicated multi-project allocation model is not evident; explicit adjustment catalogue and payroll-specific audit timeline require review; compare legacy overtime/extra-day/allowance semantics |
| `AccountingEntry` | `accounting.journal_entry`, `journal_line`, account balance view | Redesigned | Balanced double-entry model is stronger, but map each historical event and sign convention; ensure all operational flows post exactly once and all subledgers reconcile |
| `Expense` | `expenses.expense`, journals, budget controls | Partial / redesigned | Legacy category, payment method, paid-to/by, attachments/tags and approval details require explicit mapping to expense lines, payment and document metadata |
| `Contractor`, `ContractorContract`, `ContractVariation`, `ContractorClaim`, `ContractorClaimLine`, `ContractorDeduction`, `RetentionRelease`, `ContractorAdvance`, `AdvanceRecovery`, `ContractorLedgerEntry` | Contractor, contract, variation, claim/lines/deductions, retention, advance/recovery, accounting journal | Partial / redesigned | No explicit rate card, schedule, timesheet source, contractor payment authorization/bank account, or dedicated contractor subledger table; define a complete claim measurement and settlement model |
| `ContractRate`, `ContractScheduleItem` | No direct first-class counterpart found | Not found | Add contract rate schedules, effective-dated rate approval and milestone/payment schedule if retained in final product |
| `ContractorPayment`, `PaymentAllocation`, `PaymentAuthorization`, `ContractorBankAccount`, `ContractorContact`, `ContractorDocument` | Generic payment/allocation, compliance document, party reference | Partial | Need contractor-specific payment controls, beneficiary authorization, verified bank details, multiple contacts, and document metadata/retention |
| `Timesheet` | No dedicated timesheet route/table found | Not found | Machinery/contractor measurement workflow needs timesheets, approvals, source links and posting lock |
| `FuelUsage`, `FuelTransaction` | Inventory stock movement, expense/payment/journal foundations | Partial / not equivalent | No explicit fuel domain with purchase, issue, consumption, tank/container custody, machine meter readings, billable rate, reconciliation and replay semantics |
| `Machinery`, `MachineryRate`, `MachineryAssignment`, `MachineryDailyLog`, `DowntimeRecord` | No first-class machinery domain in current SQLx migrations/routes | Not found | Add machinery register, ownership/lease, rates, assignments, meter readings, daily logs, downtime, maintenance and utilization |
| `Asset`, `MaintenanceRecord`, `AssetLog` | `assets.fixed_asset`, categories, depreciation runs/lines | Partial / redesigned | Financial fixed-asset accounting exists; operational equipment register, service orders, odometer/engine-hour logs, fuel and operator history are absent |
| `Wallet`, `WalletEmployee`, `WalletUser`, `WalletTransaction`, `CashTransaction`, `EmployeeCashAccount`, `Transfer` | Wallet, wallet transactions, payments, employee advances/loans and journal entries | Partial / redesigned | Explicit wallet-user/employee assignment and employee cash-account concepts need policy mapping; employee-to-employee transfer workflow is not the same as wallet-to-wallet transfer |
| `UnitOfMeasure`, `InventoryCategory`, `Warehouse`, `InventoryItem`, `StockTransaction`, `InventoryBalance` | Inventory item, warehouse, stock_move | Partial / redesigned | No UOM conversion/precision master, hierarchical category, batch/serial/individual tracking, explicit balance projection or cycle-count workflow in current route/migration surface |
| `MachineryCompatibility`, `MachinerySupply`, `SupplySettlement`, `InstallationRecord` | Stock moves and contractor claims can carry costs but no direct tables | Not found | Need compatible parts catalogue, machine fitment history, issue-to-machine usage, supply billing/free-issue settlement and installation records |
| `AppSettings` | General company settings, domain settings, legacy import receipt | Partial / redesigned | Importer maps a deliberately small set; do not treat it as full configuration parity. Final settings catalogue and migration decisions remain requirements-led |
| `AuditLog`, `PayrollAuditLog`, `EmployeeAuditEvent` | `core.audit_event` | Redesigned | Verify action coverage and before/after retention for each business lifecycle; generic audit does not automatically reproduce every specialized historical event |
| `Sequence` | `core.sequence` | Redesigned | Confirm numbering scope (company/module/fiscal year/project), reset and concurrency policy |
| `Transfer` | Wallet transfer support | Partial | Employee-to-employee transfer authorization/approval semantics may need a dedicated workflow |
| Prisma file/document URL fields | Contractor compliance URL; other source references | Partial | Central document service, storage metadata, versioning, access inheritance, virus scanning and retention are not yet evident |

## 4. Legacy schema design issues to avoid copying

1. **Mixed monetary types:** the legacy schema contains both integer minor units and floating-point values. The Rust/PostgreSQL core mostly uses integer `*_minor` amounts, but the final product still needs one explicit currency precision and rounding policy.
2. **Free-text project fields:** several legacy models store project names as strings. Final project dimensions must be foreign keys to company-owned project records.
3. **Global unique identifiers:** legacy `User.email` and some catalogue codes are globally unique. Final identity and code uniqueness must be deliberately scoped (global identity, company membership, company code).
4. **String status/type fields:** define enumerated lifecycle values and transition rules with database constraints and service state machines.
5. **Mutable balances:** legacy wallet/cash/contractor balances and inventory balance projections need authoritative immutable ledgers and rebuildable projections.
6. **Cascade deletion:** historical financial records must not disappear because an employee, contractor, asset or parent document is deleted. Use archive/status, restrictive FK, or explicit anonymization policies.
7. **Embedded file URLs:** replace direct file URL fields with centralized document metadata and authorization-aware storage references.
8. **Denormalized payroll/contractor calculations:** snapshot policy and source inputs, retain allocation details, and make all reversals explicit.

## 5. Confirmed Rust/PostgreSQL capabilities

Inspected migration and route code confirms current foundations for:
- multi-company user/role/permission/session model;
- per-user permission overrides and project membership scope;
- project, cost-center and budget lifecycle, with approved-budget immutability and approval uniqueness;
- chart of accounts, fiscal years/periods, double-entry journal lines and reversals;
- expenses with budget control checks;
- payments, allocations and wallets;
- contractor, contract, variation, compliance, advance, claims, deductions, advance recovery and retention release;
- employees, attendance factors/records, payroll runs/lines/payments, employee advances/loans and allocations/reversals;
- suppliers, purchase orders, goods receipts and supplier invoices;
- inventory item/warehouse/stock movements, with item locking and idempotency on issue;
- fixed assets, depreciation and disposal;
- company settings domains and legacy AppSettings import receipt;
- AI conversation/message persistence and read-only project data endpoints;
- audit, idempotency and transactional outbox foundations.

This is **not** a statement that the entire final ERP is feature-complete. The current API surface is a working foundation with important domain gaps.

## 6. Final ERP capability gaps

The most important missing or incomplete target capabilities are:

### P0 — required before calling the final database model complete

1. **Machinery and equipment operations:** machinery register, assignment history, rates, meter readings, daily logs, downtime, utilization, maintenance, operator/driver records.
2. **Fuel lifecycle:** fuel procurement/receipts, tank/container inventory, issue, machinery consumption, meter-based reconciliation, billable/free issue and contractor settlement.
3. **Employee lifecycle:** employment contracts, salary history, positions, leave, employee documents and effective-dated project assignments.
4. **Contract measurement and settlement:** rate schedules, timesheets/measurement sheets, schedule items, claim source lines, contractor payment authorization and full subledger reconciliation.
5. **Inventory 2.0:** UOM conversions, item category hierarchy, batch/serial/individual tracking, cycle counts, returns, inter-warehouse transfers, reservations, machine compatibility, installation and supply settlement.
6. **Documents:** centralized document metadata, versioning, record links, authorization inheritance, retention and generated PDF tracking.
7. **Tenant/project integrity matrix:** prove every FK and route relation cannot cross companies; identify every company-wide versus project-scoped capability.
8. **Accounting policy:** finalize fiscal calendar, close/reopen, currency/FX, AFN precision, opening balances and subledger control accounts.

### P1 — needed for a complete operational product

- Employee and contractor contact/bank details with verification and controlled access.
- Approval delegation, separation of duties, configurable workflows and escalation.
- Project/site hierarchy, phases, work packages, BOQ/measurement, quantities and progress claims where required.
- Asset maintenance/work orders, warranties, insurance, registration and disposal evidence.
- Procurement receiving tolerances, returns, supplier credits and three-way matching policy.
- Report/template catalogue and 42 Dari/RTL PDF outputs.
- Operational dashboards and background reconciliation jobs.
- AI chat read-only query safety, allowlisted query plans, audit, permission filtering and prompt-injection resistance; current migration only stores conversations/messages.

## 7. Migration mapping rules

- Preserve source table and primary key in migration staging metadata.
- Map legacy IDs through explicit crosswalks; never link users by email alone.
- Map project strings only through an approved project crosswalk; ambiguous/unmatched values remain quarantined.
- Convert floating money using an approved rounding policy and reconcile source totals before applying.
- Keep operational facts (timesheets, attendance, fuel logs, stock movements) distinct from financial postings.
- Map legacy balance fields to ledger opening balances only after a source-to-target reconciliation; do not import a mutable balance as if it were a transaction history.
- Preserve original documents as files/metadata with source references and access rules.
- Keep source records unchanged and make every batch idempotent.

## 8. Audit conclusion

The Rust/PostgreSQL track is already a substantial ERP foundation, but the 71-table schema does **not** yet cover the full breadth of the 75-model legacy schema, much less all agreed YakLedger + NextErp requirements. The largest product gaps are machinery, fuel lifecycle, advanced employee lifecycle, contractor measurement, and Inventory 2.0.

Do not freeze the final physical schema or start a broad legacy migration yet. First approve the requirements baseline, complete the logical domain model in the companion ERD/data dictionary, and close the cross-company/project integrity design.
