# Final YakLedger + NextErp logical ERD and data dictionary

**Status:** Logical target proposal — review required before physical DDL  
**Target datastore:** PostgreSQL  
**Legacy sources:** Earlier SQLite/Prisma YakLedger and current Rust/PostgreSQL implementation  
**Design rule:** The target ERD is requirement-led. It is not a diagram of the old SQLite database and does not claim every proposed entity is implemented today.

## 1. Design boundaries

The final ERP should use one tenant-aware PostgreSQL data model with explicit business domains. Legacy source models are mapped into this target only after source profiling and approved transformation rules.

- UUID identity for target entities; legacy IDs live in migration mapping metadata.
- `company_id` is present on tenant-owned roots and on high-volume tenant-owned facts where it materially supports constraints and query isolation.
- Company/project relationships are validated with composite foreign keys where practical and service authorization on every read/write.
- A project is an explicit relation, never a project-name string key.
- Financial documents and operational records are distinct from immutable accounting postings.
- Stock movements and machinery/fuel usage are operational facts; financial valuation and journal effects are linked but not conflated.
- History is effective-dated; posted records are reversed/adjusted rather than overwritten.
- AFN and any other currency use a single approved fixed-point policy.
- The diagram below is a bounded-context ERD, not an exhaustive column-level physical design.

## 2. Logical ERD

```mermaid
erDiagram
    COMPANY ||--o{ COMPANY_USER : has
    COMPANY_USER ||--o{ USER_ROLE : assigned
    ROLE ||--o{ USER_ROLE : grants
    ROLE ||--o{ ROLE_PERMISSION : grants
    PERMISSION ||--o{ ROLE_PERMISSION : catalogues
    COMPANY_USER ||--o{ USER_PERMISSION_OVERRIDE : overrides
    COMPANY ||--o{ PROJECT : owns
    PROJECT ||--o{ PROJECT_MEMBER : includes
    COMPANY_USER ||--o{ PROJECT_MEMBER : participates
    COMPANY ||--o{ COST_CENTER : owns
    PROJECT ||--o{ PROJECT_BUDGET : budgets
    PROJECT_BUDGET ||--|{ BUDGET_LINE : contains
    COST_CENTER ||--o{ BUDGET_LINE : dimension

    COMPANY ||--o{ ACCOUNT : charts
    COMPANY ||--o{ FISCAL_YEAR : defines
    FISCAL_YEAR ||--|{ ACCOUNTING_PERIOD : contains
    COMPANY ||--o{ JOURNAL_ENTRY : posts
    JOURNAL_ENTRY ||--|{ JOURNAL_LINE : contains
    ACCOUNT ||--o{ JOURNAL_LINE : classifies
    PROJECT ||--o{ JOURNAL_LINE : dimensions
    COST_CENTER ||--o{ JOURNAL_LINE : dimensions

    COMPANY ||--o{ EXPENSE : records
    EXPENSE ||--o| JOURNAL_ENTRY : posts
    COMPANY ||--o{ PAYMENT : makes
    PAYMENT ||--o{ PAYMENT_ALLOCATION : allocates
    COMPANY ||--o{ WALLET : owns
    WALLET ||--o{ WALLET_TRANSACTION : records

    COMPANY ||--o{ SUPPLIER : registers
    SUPPLIER ||--o{ PURCHASE_ORDER : receives
    PURCHASE_ORDER ||--|{ PURCHASE_ORDER_LINE : contains
    PURCHASE_ORDER ||--o{ GOODS_RECEIPT : fulfilled_by
    GOODS_RECEIPT ||--|{ GOODS_RECEIPT_LINE : contains
    SUPPLIER ||--o{ SUPPLIER_INVOICE : bills
    SUPPLIER_INVOICE ||--|{ SUPPLIER_INVOICE_LINE : contains

    COMPANY ||--o{ INVENTORY_ITEM : catalogs
    COMPANY ||--o{ WAREHOUSE : operates
    INVENTORY_ITEM ||--o{ STOCK_MOVEMENT : moves
    WAREHOUSE ||--o{ STOCK_MOVEMENT : stores
    STOCK_MOVEMENT }o--o| GOODS_RECEIPT_LINE : may_originate_from
    STOCK_MOVEMENT }o--o| PROJECT : dimensions

    COMPANY ||--o{ CONTRACTOR : registers
    CONTRACTOR ||--o{ CONTRACT : signs
    PROJECT ||--o{ CONTRACT : hosts
    CONTRACT ||--o{ CONTRACT_VARIATION : changes
    CONTRACT ||--o{ CLAIM : measured_by
    CLAIM ||--|{ CLAIM_LINE : contains
    CLAIM ||--o{ CLAIM_DEDUCTION : deducts
    CLAIM ||--o{ ADVANCE_RECOVERY : recovers
    CLAIM ||--o{ RETENTION_MOVEMENT : retains
    CONTRACTOR ||--o{ CONTRACTOR_ADVANCE : receives

    COMPANY ||--o{ EMPLOYEE : employs
    EMPLOYEE ||--o{ EMPLOYMENT_CONTRACT : contracted
    EMPLOYEE ||--o{ SALARY_HISTORY : paid_under
    EMPLOYEE ||--o{ POSITION_HISTORY : assigned
    EMPLOYEE ||--o{ ATTENDANCE_RECORD : attends
    EMPLOYEE ||--o{ EMPLOYEE_LEAVE : requests
    EMPLOYEE ||--o{ EMPLOYEE_DOCUMENT : documented
    EMPLOYEE ||--o{ EMPLOYEE_ADVANCE : receives
    EMPLOYEE ||--o{ EMPLOYEE_LOAN : borrows
    PAYROLL_RUN ||--|{ PAYROLL_LINE : calculates
    EMPLOYEE ||--o{ PAYROLL_LINE : paid
    PAYROLL_LINE ||--o{ PAYROLL_ALLOCATION : costs
    PAYROLL_RUN ||--o{ PAYROLL_PAYMENT : disburses

    COMPANY ||--o{ MACHINERY : owns_or_controls
    MACHINERY ||--o{ MACHINERY_ASSIGNMENT : assigned
    PROJECT ||--o{ MACHINERY_ASSIGNMENT : deployed
    MACHINERY ||--o{ MACHINERY_DAILY_LOG : logged
    MACHINERY ||--o{ DOWNTIME_RECORD : downtime
    MACHINERY ||--o{ MAINTENANCE_WORK_ORDER : maintained
    MACHINERY ||--o{ FUEL_ISSUE : consumes
    STOCK_MOVEMENT ||--o| MACHINERY_SUPPLY : issues_to_machine
    MACHINERY_SUPPLY ||--o| SUPPLY_SETTLEMENT : settled_by

    COMPANY ||--o{ FIXED_ASSET : capitalizes
    FIXED_ASSET ||--o{ DEPRECIATION_LINE : depreciates
    DEPRECIATION_RUN ||--|{ DEPRECIATION_LINE : contains

    COMPANY ||--o{ DOCUMENT : stores
    DOCUMENT ||--o{ DOCUMENT_VERSION : versions
    COMPANY ||--o{ AUDIT_EVENT : audits
    COMPANY ||--o{ MIGRATION_BATCH : imports
    MIGRATION_BATCH ||--o{ MIGRATION_ROW : stages
```

The diagram is intentionally high-level. It omits junction and technical entities such as idempotency keys, outbox events, permission joins, approval events, document links, FX rates, and posting batches where showing them would obscure business relationships.

## 3. Data dictionary — shared platform

| Entity | Purpose and key attributes | Ownership / integrity |
|---|---|---|
| Company | Legal entity/tenant; code, legal name, tax identity, base currency, country, timezone, status | Root of tenant ownership |
| CompanyUser | Authenticated identity and company membership; email/identity, password credential, status, security version | Unique identity policy must distinguish global login from company membership |
| Role / Permission | Role catalogue and canonical action catalogue | Role grants are company-aware; permission codes are stable |
| UserRole / UserPermissionOverride | Role assignment and explicit GRANT/DENY overrides | Same-company actor and target; every change audited |
| Session | Hashed credentials, family, access/refresh expiry, revocation, device metadata | Bound to user and company |
| Project | Code, name, lifecycle, client, dates, manager, contract value, currency | Unique code within company |
| ProjectMember | User membership, project role, status and effective dates | Same company; drives project visibility |
| CostCenter | Code, name, parent, group/leaf, active/archive status | Company-owned; hierarchy cycle prevention required |
| CompanySettingDomain | Domain JSON, version, updater and timestamps | Company + domain unique; strict domain allowlists |
| AuditEvent | Actor, action, target, before/after, reason, correlation and request metadata | Append-only; company-scoped |
| IdempotencyRecord | Key, request hash, endpoint, response and expiry | Scope key by company and operation |
| OutboxEvent | Aggregate, event, payload, attempts, processed time and error | Written in same transaction as source change |
| Document / DocumentVersion | Storage key, media type, checksum, size, uploader, version and retention metadata | Access inherits tenant and linked-record permissions |

## 4. Data dictionary — finance and project controls

| Entity | Purpose and key attributes | Integrity / lifecycle |
|---|---|---|
| Account | Company chart of accounts; code, parent, root type, account type, normal balance, currency | Company-scoped unique code; no cycles; posting allowed only to active posting accounts |
| CompanyAccountDefault | Account mapping for cash, bank, receivable, payable, payroll, inventory, asset, depreciation and cost roles | Each mapped account must belong to same company and match required account type |
| FiscalYear / AccountingPeriod | Financial year and periods; date range, status, close metadata | No overlapping periods unless explicitly allowed; closed period blocks posting |
| JournalEntry | Posting header; journal number, date, period, source, currency, status, reversal reference, actor | Atomic balanced posting; unique source/idempotency policy |
| JournalLine | Account, debit/credit, currency, FX, project, cost center, party | Sum debit equals credit per currency/base policy; same-company dimensions |
| PostingBatch | Logical posting unit and source snapshot | Exactly-once source posting and audit linkage |
| Expense / ExpenseLine | Expense header and categorized line details, payee, evidence, project and cost center | Draft/submit/approve/post/reverse lifecycle; linked payment distinct from expense |
| Payment / PaymentAllocation | Cash/bank payment and allocations to supplier, contractor, employee or other payable/receivable | Allocation total cannot exceed available payment amount |
| Budget / BudgetLine | Versioned project/period budget and account/cost-center limits | One approved version per project-period; approved contents immutable |
| BudgetReservation / BudgetActual | Concurrent commitments, posted actuals and variance | Transactional reservation; actual derives from posted sources; STOP/WARN/IGNORE policy audited |
| SubledgerEntry | Party-specific receivable/payable/advance/retention movement | Reconciles to control account in general ledger |
| FXRate | Currency pair, effective date, source and rate | Immutable effective-dated rate snapshot on posted transaction |

## 5. Data dictionary — procurement and inventory

| Entity | Purpose and key attributes | Integrity / lifecycle |
|---|---|---|
| Supplier | Supplier code, legal identity, contacts, tax and payment terms | Company-scoped; archive rather than delete when referenced |
| PurchaseOrder / PurchaseOrderLine | Supplier order, project, item/service, quantity, price, tax, approval | Ordered quantities/values tracked; revisions via controlled amendments |
| GoodsReceipt / GoodsReceiptLine | Actual received quantity, condition, warehouse, order line and valuation | Cannot exceed tolerance without approval; reverse with compensating movement |
| SupplierInvoice / SupplierInvoiceLine | Supplier bill, invoice number, due date, tax and line matching | Three-way match policy; posting and payment separate |
| Item | SKU, description, category, base UOM, nature, tracking mode, inventory role, reorder policy | Company-scoped code; consumable vs durable classification |
| ItemCategory | Hierarchical classification and default accounting/stock policy | Prevent hierarchy cycles |
| UnitOfMeasure / UOMConversion | Base and alternate units, conversion ratio and precision | Effective conversion policy; no floating-point quantity drift |
| Warehouse | Code, type, location, project/site, active state | Company-owned; controlled transfers |
| StockMovement | Receipt, issue, transfer, return, count, adjustment, reversal; quantity, cost, source, dimensions | Immutable after posting; lock item/warehouse; negative stock prohibited |
| StockValuationLayer | Cost layer, remaining quantity/value, source receipt and consumption | Valuation method explicit; FIFO if retained as the chosen policy |
| StockBalanceProjection | Rebuildable on-hand quantity/value by item/warehouse/dimensions | Derived from stock movement ledger; never sole source of truth |
| StockCount / StockCountLine | Count session, book quantity, observed quantity, variance and approval | Adjustments post through stock movement |
| MachineryCompatibility | Item/part to machine/model fitment and effective dates | Prevent incompatible issue/installation |

## 6. Data dictionary — contractors and construction delivery

| Entity | Purpose and key attributes | Integrity / lifecycle |
|---|---|---|
| Contractor | Legal/person identity, code, tax, contacts, status and verified bank details | Company-wide master; sensitive fields permission-gated |
| ContractorContact / ContractorDocument | Multiple contacts and versioned compliance/legal documents | Access audit and expiry reminders |
| Contract | Contractor, project, scope, type, dates, currency, value, retention and advance policy | Same company/project/contractor; controlled lifecycle |
| ContractRate | Effective-dated approved rates by work/equipment/unit | Versioned; changes require approval and preserve prior rates |
| ContractVariation | Change scope/value/date and approval evidence | Approved variation changes contract value through controlled revision |
| ContractScheduleItem | Milestone/payment schedule, due date, amount and linked claim | Schedule totals reconcile to contract value |
| MeasurementSheet / Timesheet | Measured work, quantity, unit, rate snapshot, date, machine/labor source, approver | Source evidence for claim lines; approval locks measured facts |
| Claim / ClaimLine | Claim period, measured lines, gross, deductions, retention, recovery, net, approval and posting | Exactly-once posting; line-to-measurement traceability |
| ClaimDeduction | Fuel, material, penalty, tax or other deduction with source | No duplicate deduction; source and approval required |
| ContractorAdvance / AdvanceRecovery | Advance issue, balance and claim/payment recovery allocations | Immutable allocation and reversal; FIFO only if policy approved |
| RetentionMovement | Retention held, released, reversed, due date and journal | Reconciles to retention control account |
| ContractorPaymentAuthorization | Named payee, validity, cap, revocation and approvals | Must be checked before disbursement |
| ContractorSubledgerEntry | Claim liability, payment, advance, retention, deduction and reversal | Reconciles to contractor payable/receivable control accounts |

## 7. Data dictionary — HR, payroll, machinery and assets

| Entity | Purpose and key attributes | Integrity / lifecycle |
|---|---|---|
| Employee | Employee number, personal identity, contact, hire/termination and status | Company-scoped; sensitive personal fields restricted |
| EmploymentContract | Contract type, dates, salary, currency, position and terms | Effective-dated; overlapping active contracts policy-defined |
| SalaryHistory | Salary amount/currency/effective dates/reason | Immutable history; payroll snapshots effective salary |
| PositionHistory | Position, department, supervisor, effective dates and project assignment | No overlapping conflicting assignments |
| EmployeeProjectAssignment | Employee/project/position and assignment dates | Explicit project FK; company/project membership enforced |
| EmployeeDocument | Document type/number/issue/expiry, storage reference and access policy | Central document store; expiry workflow |
| EmployeeLeaveType / EmployeeLeave | Leave policy, entitlement, requested dates, paid flag, approval and evidence | Approval state machine; overlap and balance checks |
| AttendanceRecord | Employee/date/status/time/overtime/approval and policy version | One authoritative daily record per employee/shift; edits audited |
| PayrollPolicy | Days per month, attendance factors, overtime/allowance/deduction rules, version | Version snapshot on each payroll run |
| PayrollRun / PayrollLine | Period, policy version, employee salary snapshot, work/payable units and amounts | Reproducible calculations; approved/posting lock |
| PayrollAllocation | Employee cost split across projects/cost centers | Sum equals line cost; explicit allocation method |
| EmployeeAdvance / EmployeeLoan | Principal, balance, issue/repayment, approval and account links | Separate asset receivable and immutable allocations |
| PayrollPayment / PayrollPaymentAllocation | Payment and allocation to employee payroll lines | Partial payments supported; no overpayment/double payment |
| Machinery | Asset identity, type, registration, ownership/lease, model, fuel and status | Company-owned or controlled with custody history |
| MachineryRate | Effective-dated hourly/daily/monthly rates and approval | Snapshot rate on timesheet/contract claim |
| MachineryAssignment | Machine, project, contractor, operator, dates and transfer evidence | Non-overlapping assignment policy; historical traceability |
| MachineryDailyLog | Date, opening/closing meter, work/overtime/idle/breakdown hours, operator and site | Meter monotonicity and duplicate-day checks |
| DowntimeRecord | Start/end, cause, chargeability and evidence | No overlap unless explicitly allowed |
| MaintenanceWorkOrder | Service type, schedule, parts, labor, cost, vendor and completion | Link inventory issue and fixed asset where applicable |
| FuelReceipt / FuelIssue / FuelUsage | Fuel type, quantity, unit cost, tank/warehouse, machine, meter and billable flag | Quantity custody and meter reconciliation; idempotent issue |
| FixedAsset | Capitalized durable asset, category, acquisition, cost, salvage, depreciation and disposal | Accounting lifecycle and immutable postings |
| DepreciationRun / DepreciationLine | Period batch and per-asset depreciation | One posted run per period under approved policy; reversal before rerun |

## 8. Data dictionary — AI, reporting, migration and audit

| Entity | Purpose and key attributes | Integrity / lifecycle |
|---|---|---|
| AIConversation / AIMessage | User-owned conversation and message history | Same company/user tuple; data access separately authorized |
| AIQueryAudit | User, company, project scope, approved query/tool, result metadata and policy decision | Read-only allowlisted operations; never trust model-generated SQL without validation |
| ReportDefinition / ReportRun | Report code, locale, filters, source snapshot, requester and status | Permission-gated; stable reproducible output |
| DocumentTemplate | Template code/version, locale, RTL/font and output format | Versioned and approved; no hidden business calculations in templates |
| MigrationBatch | Source identity/version/checksum, company, status, counts and actor | Immutable source identity and replay detection |
| MigrationRow | Source table/key, target type/key, status and exception | Unique source row per batch; quarantine unresolved rows |
| LegacyIdMapping | Source system/table/legacy ID to target type/UUID | Unique source identity; explicit review for users and financial parties |
| MigrationDecision | Reviewer, decision, reason, timestamp and evidence | Append-only decision history |
| ReconciliationRun | Source/target control totals by entity, project, period, account and currency | Signed-off before cutover |

## 9. Required database invariants

1. Every tenant-owned record must be provably associated with exactly one company.
2. Any FK between tenant-owned records must prevent cross-company references, preferably with composite `(company_id, id)` keys.
3. Project and cost-center dimensions must belong to the same company; a project-scoped actor cannot create an unassigned record unless policy explicitly permits it.
4. Project names/codes are never used as foreign keys.
5. All money is fixed-point; currency and rounding policy are explicit at each posting boundary.
6. Posted journal, stock, payroll and subledger facts are immutable; corrections are reversals/adjustments.
7. Every financial posting is atomic, balanced, period-validated, and exactly once under concurrency/retry.
8. Budget reservation and approval serialize concurrent requests.
9. Stock issue serializes against item/warehouse balance and cannot make stock negative.
10. Payroll attendance/pay factors are versioned and snapshotted; recalculation cannot mutate a posted payroll run.
11. Machinery/fuel meter values are monotonic except an authorized meter replacement/reset event.
12. Documents inherit record-level authorization; direct storage URLs are not public capabilities.
13. Audit records preserve actor, tenant, target, action, time, reason and correlation.
14. Migration staging is isolated, replay-safe, and never writes to source data.
15. Reporting projections are rebuildable and reconcile to authoritative ledgers.

## 10. Current implementation mapping

The current Rust/PostgreSQL baseline already has partial or foundational equivalents for:
- Company/user/role/permission/session/audit/idempotency/outbox.
- Project, membership, cost center and budget.
- Account, fiscal period, journal and financial reports.
- Expense, payment, wallet, contractor claim/advance/retention.
- Employee, attendance, payroll, advance and loan.
- Supplier, procurement, inventory item/warehouse/stock move.
- Fixed asset and depreciation.
- Company settings and AI chat persistence.

The following target entities are **proposed gaps**, not implemented claims: machinery and its operational records; full fuel lifecycle; employee contract/salary/position/leave/document history; contract rates/schedules/timesheets; contractor authorization/bank/contact/subledger; Inventory 2.0 UOM/batch/serial/count/valuation/compatibility/supply settlement; centralized documents; full report/template catalogue and AI query audit.

## 11. Decisions required before physical schema design

The ERD cannot be frozen until the product owner approves:
- single company vs multi-legal-entity hierarchy, branches and intercompany operations;
- identity model (global person account plus company memberships vs company-local login);
- fiscal calendar, accounting basis, period close/reopen and opening balances;
- AFN precision, other currencies, FX source and rounding;
- stock valuation method, reservations, negative-stock policy and item tracking modes;
- project/site/phase/work-package hierarchy and cost allocation;
- contractor measurement and claim policy, rate schedule, retention and advance recovery;
- machinery ownership/lease, utilization and meter reset rules;
- payroll attendance, overtime, leave and tax/statutory policy;
- document retention, employee privacy, backups and deletion/anonymization;
- numbering sequence scope and document approval delegation;
- migration scope: opening balances only or full transaction history.

## 12. Approval gates

- **Gate 1 — Requirements:** traceability baseline complete and approved.
- **Gate 2 — Logical model:** this ERD reviewed; entities, relationships, ownership and lifecycle agreed.
- **Gate 3 — Integrity/security:** tenant/project FK matrix and route permission matrix complete.
- **Gate 4 — Physical design:** PostgreSQL types, constraints, indexes, partitioning only if justified, and migration order reviewed.
- **Gate 5 — Implementation:** incremental migrations, service parity, isolated tests, backup/restore and browser acceptance.
- **Gate 6 — Migration/cutover:** sanitized source, mapping sign-off, dry-run control totals, exceptions resolved and rollback plan rehearsed.

No production DDL or wholesale Prisma replacement is authorized by this logical proposal.
