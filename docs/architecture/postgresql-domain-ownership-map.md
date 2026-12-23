# PostgreSQL Domain Ownership and Cutover Map

**Status:** architecture inventory and migration plan; not an authorization to merge, deploy, or migrate production data.

## 1. One PostgreSQL database, two existing data models

YakLedger is PostgreSQL-only. The current repository nevertheless contains two distinct application data models in the same PostgreSQL instance:

- **Prisma / Next.js legacy model:** 75 application Prisma models in the default `public` schema, plus one ignored operational mirror for SQLx's `_sqlx_migrations` table. The mirror is only present so Prisma `db push` preserves SQLx migration history; it is stripped from the candidate Prisma baseline SQL and is not an application model.
- **Rust / SQLx model:** 62 ordered SQLx migrations creating domain schemas including `core`, `projects`, `accounting`, `payments`, `expenses`, `wallets`, `contractors`, `payroll`, `inventory`, `procurement`, `assets`, and `ai`.

These are not schema-parity copies. Similar names and business concepts do not prove identical keys, constraints, lifecycle semantics, money representation, or tenant scope. In particular, do not assume that `public.Contractor` is interchangeable with `contractors.contractor`, `public.Payroll` with `payroll.payroll_run`, or `public.StockTransaction` with `inventory.stock_move`.

## 2. SQLx schema inventory

The initial SQLx migrations establish these domain tables:

| Schema | Initial tables / responsibility |
|---|---|
| `core` | `company`, `app_user`, `role`, `permission`, `role_permission`, `user_role`, `user_permission_override`, `session`, `audit_event`, `idempotency_key`, `outbox_event`, `sequence`, `company_setting`; later migrations add legacy identity/import mapping, setting domains, and business-partner foundation tables. |
| `projects` | `cost_center`, `project`, `project_member`, `project_budget`, `budget_line`. |
| `accounting` | `account`, `company_account_default`, `fiscal_year`, `accounting_period`, `journal_entry`, `journal_line`. |
| `payments` | `bank_account`, `payment`, `payment_allocation`. |
| `expenses` | `expense`. |
| `wallets` | `wallet`, `wallet_transaction`. |
| `contractors` | `contractor`, `contract`, `contract_variation`, `compliance_document`, `contractor_advance`, `claim`, `claim_line`, `claim_deduction`, `claim_advance_recovery`, `retention_release`. |
| `payroll` | `employee`, `employee_advance`, `payroll_run`, `payroll_line`, `payroll_payment`; later migrations add attendance policy/records, advance and payment allocations, and employee loan/repayment tables. |
| `inventory` | `warehouse`, `item`, `stock_move`; later migrations add equipment issue and its reversible settlement/journal protections. |
| `procurement` | `supplier`, `purchase_order`, `purchase_order_line`, `goods_receipt`, `goods_receipt_line`, `supplier_invoice`, `supplier_invoice_line`. |
| `assets` | `asset_category`, `fixed_asset`, `depreciation_run`, `depreciation_line`. |
| `ai` | `conversation`, `message`. |

Later SQLx migrations primarily add integrity constraints, tenant/company ownership, idempotency fingerprints, reversals, audit protection, and financial invariants. The migration history is meaningful and must remain the authoritative upgrade path for these SQLx-owned schemas.

## 3. Prisma public-model overlap

The 75 Prisma models currently cover these legacy Next.js domains:

| Domain | Prisma public models (representative) | SQLx domain overlap |
|---|---|---|
| Identity and access | `User`, `Permission`, `RolePermission`, `UserPermission`, `RecordAccess`, `AuditLog`, `Sequence` | `core` |
| Projects and cost centres | `EmployeeProjectAssignment` (Prisma has no matching full project aggregate) | `projects` |
| Accounting | `AccountingEntry` | `accounting` |
| Expenses and payments | `Expense`, `PaymentAllocation`, `ContractorPayment` | `expenses`, `payments` |
| Wallets and cash | `Wallet`, `WalletEmployee`, `WalletUser`, `WalletTransaction`, `CashTransaction`, `EmployeeCashAccount`, `Transfer` | `wallets`, `payments`, `accounting` |
| Contractors | `Contractor`, `ContractorContract`, `ContractRate`, `ContractVariation`, `ContractScheduleItem`, `ContractorClaim`, `ContractorClaimLine`, `ContractorDeduction`, `RetentionRelease`, `ContractorAdvance`, `AdvanceRecovery`, `ContractorPayment`, `ContractorContact`, `ContractorBankAccount`, `ContractorDocument`, `PaymentAuthorization`, `ContractorLedgerEntry` | `contractors`, `payments`, `accounting` |
| HR and payroll | `Employee`, `SalaryHistory`, `EmployeeContract`, `EmployeePositionHistory`, `EmployeeDocument`, `EmployeeLeaveType`, `EmployeeLeave`, `EmployeeProjectAssignment`, `Payroll`, `PayrollLine`, `PayrollPayment`, `PayrollAdjustment`, `PayrollAdvanceAllocation`, `PayrollLoanAllocation`, `Loan`, `Attendance`, `PayrollAuditLog`, `EmployeeAuditEvent` | `payroll`, `core`, `accounting` |
| Inventory and procurement | `UnitOfMeasure`, `InventoryCategory`, `Warehouse`, `InventoryItem`, `StockTransaction`, `InventoryBalance`, `MachineryCompatibility`, `MachinerySupply`, `SupplySettlement`, `InstallationRecord` | `inventory`, `procurement` |
| Assets, machinery, fuel | `Asset`, `AssetLog`, `FuelTransaction`, `MaintenanceRecord`, `Machinery`, `MachineryRate`, `MachineryAssignment`, `MachineryDailyLog`, `DowntimeRecord`, `FuelUsage` | `assets`, `inventory`, `contractors`, `accounting` |
| Settings | `AppSettings` | `core` |
| AI | No equivalent legacy Prisma aggregate | `ai` |

This table is a discovery aid, not a field-by-field mapping. Some Prisma models have no direct SQLx equivalent; some SQLx aggregates span several Prisma models; some concepts have different lifecycle and accounting rules.

## 4. Current API ownership is transitional

The Next.js BFF forwards only selected API prefixes to Rust. Other paths still fall back to legacy Next.js route handlers that use Prisma. Current clients are mixed: wallet and equipment-issue clients use BFF routes, inventory has mixed paths, and several expenses, contractor, payroll, employee, asset, fuel, machinery, timesheet, and settings workflows still use legacy Next.js endpoints.

Consequently, sharing one PostgreSQL server does **not** mean there is one authoritative write path today. Avoid dual writes. For every migrated workflow, select one authoritative owner, switch the client, verify the result, and retire the old write path. A compatibility read or identity mapping is not permission to continue two independent writes.

## 5. Required endpoint-by-endpoint cutover record

Before changing a domain, record all of the following:

1. Frontend service/client and exact endpoint paths.
2. Next.js route handlers and Rust route handlers that can serve the same workflow.
3. Request/response DTOs, pagination, sorting, filtering, validation, and error contracts.
4. Authentication, permission checks, company/tenant scope, and record-level access.
5. Idempotency keys, concurrency locks, approval/confirmation state, and audit events.
6. Accounting effects: journal entries, wallet/cash movements, stock moves, claims, payroll allocations, reversals, and financial invariants.
7. Source-to-target field mapping, key mapping, enum conversion, nullability, and historical-data treatment.
8. Reconciliation queries and regression tests proving totals and lifecycle states match.
9. The point at which legacy writes are disabled and the old Prisma model/route can be retired.

No production backfill or dual-write should begin until the mapping and rollback plan for that domain have been reviewed.

## 6. Migration sequence

1. **Identity and tenant boundary:** finish the canonical Rust identity/permission path and explicit legacy identity mapping. Preserve strict company scope.
2. **Projects and cost centres:** establish the project/member/budget API contract and map employee assignments.
3. **Accounting foundation:** define journal ownership and immutable/reversal semantics before moving financial workflows.
4. **Payments, expenses, and wallets:** migrate each payment/expense/cash/wallet workflow as one accounting-consistent vertical slice.
5. **Contractors and claims:** map contract hierarchy, advances, claims, retention, deductions, settlements, and contractor payable balances.
6. **Employees and payroll:** map employee identity, salary history, attendance, approvals, advances, loans, payroll payments, and reversals.
7. **Inventory and procurement:** map items, units, warehouses, stock moves, purchase orders, receipts, supplier invoices, and equipment issue/return flows.
8. **Assets, machinery, fuel, and maintenance:** map fixed assets separately from machinery operations and consumption settlement.
9. **Settings and AI:** migrate remaining settings and assistant workflows once tenant and permission ownership is stable.
10. **Retirement:** remove legacy Next.js write routes and Prisma models only after all callers, scheduled jobs, reports, exports, PDFs, and reconciliation checks have moved.

The sequence can be adjusted when dependencies require it, but accounting, tenant isolation, and inventory/payroll integrity must not be weakened for speed.

## 7. Migration-history and release safeguards

- Rust SQLx has a checked-in 62-file migration history and uses SQLx migration tracking.
- Prisma now has a committed PostgreSQL initial-migration candidate at `prisma/migrations/00000000000000_init/migration.sql` (75 tables, 44 enums, 288 indexes). CI has applied it to an empty disposable PostgreSQL database, verified schema equivalence, and rehearsed baseline resolution on a separate SQLx-populated disposable database. This remains a candidate, not a production baseline.
- The PostgreSQL-only test harness may use `db push` only against its fail-closed disposable loopback test database.
- Do not run Prisma `migrate deploy`, create a production baseline, or apply destructive schema changes until the current production schema/data has been inventoried and a reviewed baseline/upgrade plan exists.
- The PostgreSQL backup/restore scripts are operations-owned and have passed the disposable backup/restore drill in CI, including schema, enum, constraint, index, trigger, extension, table-row-count, SQLx migration-history, and financial-invariant comparisons. The restore helper creates only a scratch database and never overwrites the source. Real-target backup/restore and schema-equivalence rehearsal remain production release gates.

**Current conclusion:** PostgreSQL is the sole database engine, but the application is not yet a single-schema or single-owner architecture. The next architecture deliverable is a reviewed endpoint/DTO/data mapping per domain, not a blind copy of one schema over the other.


## 8. Current BFF routing and client migration snapshot

The BFF's Rust-known prefixes are currently:

`/wallets`, `/auth`, `/ai`, `/accounts`, `/assets`, `/claims`, `/company`, `/contracts`, `/cost-centers`, `/contractors`, `/expenses`, `/goods-receipts`, `/inventory`, `/journals`, `/payments`, `/payroll`, `/projects`, `/purchase-orders`, `/reports`, `/supplier-invoices`, and `/suppliers`.

These prefixes are routing capability, not proof that every screen uses Rust. The catch-all falls back to Next.js routes for paths not matched by Rust. The current client split includes:

| Client | Current routing evidence | Migration implication |
|---|---|---|
| `src/services/api.ts` | Uses `/api/bff` for Rust admin, identity mappings, cost centres, projects, accounts, and selected expense/report calls. | Continue adding endpoint-level DTO and permission parity tests. |
| `src/services/wallet-api.ts` | Uses `/api/bff` and cookie-based Rust auth. | Rust wallet path is already a canonical-client candidate; keep legacy wallet routes read-only/retired only after all callers are migrated. |
| `src/services/equipment-issues-api.ts` | Uses BFF assets, inventory moves, contractors, and equipment-issue endpoints. | Equipment issue vertical slice is Rust-backed; reconcile asset/contractor lookups and financial/stock effects. |
| `src/services/inventory-api.ts` | Mixes canonical BFF calls with legacy `/api/inventory/*` calls. | Do not mark inventory migrated until every exported method and caller has been classified. |
| `src/services/contractor-api.ts` | `API_BASE = "/api"`; requests go to legacy Next.js handlers. | Contractor UI is not migrated merely because `/contractors` is a Rust-known BFF prefix. |
| `src/services/payroll-api.ts` | `API_BASE = "/api"`; requests go to legacy Next.js handlers. | Payroll UI is not migrated merely because `/payroll` is a Rust-known BFF prefix. |

This is a source-level snapshot. Before a domain cutover, enumerate every exported client method and its call sites, including reports, uploads, PDFs, background jobs, and admin tools. A prefix being present in `RUST_ROUTE_PREFIXES` does not establish payload, permission, or workflow equivalence.
