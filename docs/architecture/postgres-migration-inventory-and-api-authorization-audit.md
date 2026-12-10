# PostgreSQL migration inventory and API authorization audit

**Repository:** `alpamish/yakledger`  
**Branch audited:** `phase1c/financial-data-integrity`  
**Audited source head:** `9902156cd632a6b7f25f00a5ba34f5f1bba6a695`  
**Scope:** SQLx migration files, Rust API route registry/handlers, auth scope helpers, and Prisma model inventory.  
**Important:** This is an audit of the current Rust/PostgreSQL implementation. It is not the final YakLedger + NextErp schema specification and does not treat the legacy SQLite schema as the target.

## 1. Executive inventory

- **37 ordered SQLx migrations**, from `0001_core.sql` through `0037_company_setting_domains.sql`.
- **71 PostgreSQL tables** are created by those migrations (including tables added after initial domain migrations).
- **16 feature route modules** are registered under `/api/v1` (accounts, AI, assets, claims, company, contractors, expenses, health, inventory, journals, payments, payroll, procurement, projects, reports, wallets).
- **75 Prisma models** are declared in the legacy schema.
- The current Rust/PostgreSQL API has substantive finance, project, contractor-claim, payroll, procurement, inventory, fixed-asset, wallet, settings, and AI-chat foundations.
- The PostgreSQL model is materially different from the legacy SQLite model; there is no one-to-one model/table parity and no justification for copying the legacy schema wholesale.

The 71-table count is a static count of `CREATE TABLE` statements across the 37 migration files, not a runtime `information_schema` count from a live database.

## 2. Complete migration ledger

| Migration | Main scope / effect |
|---|---|
| 0001 | Core tenant, identity, authorization, session, audit, idempotency, outbox, sequence, and company settings foundations |
| 0002 | Projects, project membership, cost centers, project budgets and budget lines |
| 0003 | Chart of accounts, account defaults, fiscal years/periods, journal headers/lines, account-balance view |
| 0004 | Bank accounts, payments, payment allocations |
| 0005 | Expenses |
| 0006 | Wallets and wallet transactions; payment-wallet linkage |
| 0007 | Contractors, contracts, variations, compliance, advances, claims, claim lines/deductions/recoveries, retention release |
| 0008 | Employees, employee advances, payroll runs/lines/payments |
| 0009 | Warehouses, inventory items, stock movements |
| 0010 | Suppliers, purchase orders, goods receipts, supplier invoices |
| 0011 | Fixed-asset categories/register, depreciation runs/lines |
| 0012 | Allows a corrected depreciation run after a prior run is reversed; partial unique index for one POSTED run per company/period |
| 0013 | Financial-reporting and outbox/session performance indexes |
| 0014 | Rebuilds account-balance view so POSTED and REVERSED journals both remain in GL history and net correctly |
| 0015 | Adds mirrored wallet transfer transaction types |
| 0016 | Adds payroll run type, 28/30-day legacy policy support, wallet reference and line-level salary/pay components |
| 0017 | Adds and backfills bounded access-token expiry on sessions |
| 0018 | Separates access-token hash from refresh-token hash |
| 0019 | Enforces access credential expiry not exceeding refresh lifetime |
| 0020 | Explicit legacy-Prisma-user to Rust-user identity mapping; no email auto-linking |
| 0021 | Synchronizes canonical permission catalogue |
| 0022 | Adds retention-release idempotency and reversal metadata/indexes |
| 0023 | Adds versioned attendance pay factors and attendance records; establishes 31-day payroll basis |
| 0024 | Adds immutable payroll-to-employee-advance recovery allocations |
| 0025 | Corrects the payroll days-per-month constraint to allow 28, 30, and 31 |
| 0026 | Adds payroll payment allocations and reversal metadata |
| 0027 | Adds employee loans, loan allocations, and loan repayments |
| 0028 | Adds employee-loan receivable account mapping and wallet transaction types |
| 0029 | Adds NOT VALID upper-bound constraints for claim, supplier invoice, payroll and asset depreciation balances |
| 0030 | Adds project-membership administration permission and default role grants |
| 0031 | Enforces one approved budget version per project and period |
| 0032 | Adds explicit company-profile edit permission |
| 0033 | Adds idempotent legacy AppSettings import receipts |
| 0034 | Adds cost-center edit/archive permissions |
| 0035 | Adds database triggers protecting approved project budgets and their lines |
| 0036 | Adds tenant/user-scoped AI conversations and messages, plus opt-in `ai:chat` permission |
| 0037 | Adds versioned company settings by domain and fine-grained view/edit permission catalogue |

No migration was found after 0037 at the audited branch head.

## 3. Table inventory and principal relationships

The table list below is the complete set created by the migration files at the audited head. “Company key” means the table carries a tenant company identifier directly; child tables may instead inherit tenant ownership through a parent. Review the actual DDL before changing any FK or delete policy.

### 3.1 Core — 16 tables

| Table | Principal data / relationships |
|---|---|
| `core.company` | Tenant identity, legal name, tax ID, base currency, country, timezone, status |
| `core.app_user` | User identity and credentials; belongs to company |
| `core.role` | Company roles |
| `core.permission` | Canonical permission catalogue |
| `core.role_permission` | Role-to-permission grants |
| `core.user_role` | User-to-role assignments |
| `core.user_permission_override` | Per-user GRANT/DENY override |
| `core.session` | Hashed access/refresh credentials, expiry and revocation |
| `core.audit_event` | Actor, entity, before/after, reason, request metadata |
| `core.idempotency_key` | Request key/hash and cached response |
| `core.outbox_event` | Transactional integration events and retry state |
| `core.sequence` | Company-scoped numbering sequences |
| `core.company_setting` | Legacy/general JSON settings |
| `core.legacy_identity_map` | Explicit legacy identity bridge to Rust user/company |
| `core.legacy_import_receipt` | Source hash and idempotent AppSettings import receipt |
| `core.company_setting_domain` | Versioned JSON settings per company/domain |


### 3.2 Projects — 5 tables

| Table | Principal data / relationships |
|---|---|
| `projects.project` | Company-owned project code, lifecycle, dates, manager, contract value, default cost center |
| `projects.project_member` | Project-to-user membership and project role |
| `projects.cost_center` | Company-owned hierarchical cost-center catalogue |
| `projects.project_budget` | Project budget version, period, approval lifecycle |
| `projects.budget_line` | Budget/account/cost-center amounts and control action |

### 3.3 Accounting — 6 tables plus one view

| Table/view | Principal data / relationships |
|---|---|
| `accounting.account` | Company chart of accounts, parent hierarchy, type and normal balance |
| `accounting.company_account_default` | Company mapping of cash, bank, receivable/payable, inventory, asset, payroll and cost accounts |
| `accounting.fiscal_year` | Company fiscal year |
| `accounting.accounting_period` | Period within fiscal year; open/closed state |
| `accounting.journal_entry` | Journal header, source reference, posting, reversal and totals |
| `accounting.journal_line` | Debit/credit lines with account, project, cost center, party and currency dimensions |
| `accounting.account_balance` (view) | Monthly account balances derived from posted and reversed journal history |

### 3.4 Payments, expenses and wallets — 6 tables

| Table | Principal data / relationships |
|---|---|
| `payments.bank_account` | Company bank account and linked GL account |
| `payments.payment` | Direction, party, payment method, cash account, total, status, journal and idempotency |
| `payments.payment_allocation` | Payment-to-target allocations |
| `expenses.expense` | Expense, account, amount, currency, project/cost center, payee, posting |
| `wallets.wallet` | Company wallet, holder, linked GL account and currency |
| `wallets.wallet_transaction` | Wallet movements, source reference, journal, dimensions and idempotency |

### 3.5 Contractors — 10 tables

| Table | Principal data / relationships |
|---|---|
| `contractors.contractor` | Company-wide contractor master |
| `contractors.contract` | Contractor contract tied to a project |
| `contractors.contract_variation` | Contract value variation and approval |
| `contractors.compliance_document` | Contractor compliance/expiry/blocking records |
| `contractors.contractor_advance` | Project/contract advance and recovery balance |
| `contractors.claim` | Project claim lifecycle, gross, retention, recovery, deductions, net, paid and journal |
| `contractors.claim_line` | Claim expense/account lines |
| `contractors.claim_deduction` | Claim deductions |
| `contractors.claim_advance_recovery` | Claim-to-advance recovery allocation and reversal |
| `contractors.retention_release` | Retention release, journal, idempotency and reversal |

### 3.6 Payroll — 12 tables

| Table | Principal data / relationships |
|---|---|
| `payroll.employee` | Employee master and current salary/project/cost-center dimensions |
| `payroll.employee_advance` | Employee advance and recovery balance |
| `payroll.payroll_run` | Payroll period, status, gross/offset/net/paid totals and posting |
| `payroll.payroll_line` | Employee payroll snapshot, project/cost center and payable amounts |
| `payroll.payroll_payment` | Payroll disbursement, wallet/cash account, journal and idempotency |
| `payroll.attendance_pay_factor` | Versioned status-to-paid-half-days policy |
| `payroll.attendance_record` | Employee attendance fact and approval state |
| `payroll.employee_advance_allocation` | Payroll-run recovery from employee advances |
| `payroll.payroll_payment_allocation` | Payment-to-payroll-line allocation and reversal |
| `payroll.employee_loan` | Employee loan principal/balance, approval, funding and reversal |
| `payroll.employee_loan_allocation` | Payroll-run loan recovery |
| `payroll.employee_loan_repayment` | Separate loan repayment, journal, approval and reversal |

### 3.7 Inventory and procurement — 10 tables

| Table | Principal data / relationships |
|---|---|
| `inventory.warehouse` | Company warehouse with optional project/cost-center dimensions |
| `inventory.item` | Company item, unit, category, inventory role and reorder level |
| `inventory.stock_move` | Immutable movement, quantity/value, warehouse, source, journal and idempotency |
| `procurement.supplier` | Company supplier master |
| `procurement.purchase_order` | Supplier order with project/cost center, approval and totals |
| `procurement.purchase_order_line` | Ordered item/description/quantity/price and received quantity |
| `procurement.goods_receipt` | Receipt against supplier/PO/warehouse |
| `procurement.goods_receipt_line` | Received quantity, cost, project/cost-center dimensions |
| `procurement.supplier_invoice` | Supplier invoice, due date, totals, paid amount, journal and status |
| `procurement.supplier_invoice_line` | Invoice line item/expense account, quantity and amount |

### 3.8 Fixed assets — 4 tables

| Table | Principal data / relationships |
|---|---|
| `assets.asset_category` | Useful life, salvage and depreciation policy |
| `assets.fixed_asset` | Durable asset register, acquisition, dimensions, accumulated depreciation, disposal |
| `assets.depreciation_run` | Periodic depreciation batch and journal |
| `assets.depreciation_line` | Per-asset depreciation amount and accumulated total |

### 3.9 AI — 2 tables

| Table | Principal data / relationships |
|---|---|
| `ai.conversation` | Conversation owned by company and authenticated user |
| `ai.message` | Message linked to the same company/user/conversation tuple |

**Total verified by migration parsing: 71 tables** (16 core + 5 projects + 6 accounting + 3 payments + 1 expenses + 2 wallets + 10 contractors + 12 payroll + 3 inventory + 7 procurement + 4 assets + 2 AI = 71).

## 4. Constraint, index, and relationship patterns

### 4.1 Constraints observed

- UUID primary keys, company-scoped unique codes/document numbers, and composite unique keys.
- CHECK constraints for lifecycle enums, positive/nonnegative amounts, date/period policy, percentage bounds, and JSON object type.
- Foreign keys for core ownership and most domain parent-child relationships.
- Unique idempotency keys for selected financial and stock operations.
- Partial unique index for one approved project budget per project/accounting period.
- Partial unique index for one posted depreciation run per company/period.
- Budget immutability enforced by PostgreSQL trigger functions for budget header and lines.
- NOT VALID financial upper-bound checks in migration 0029: they protect new/updated rows but historical rows are not proven clean until validated.
- Session checks enforce access token expiry not exceeding refresh expiry.
- AI message FK includes conversation, company, and user, preventing cross-owner message association.

### 4.2 Key relationship graph

- Company → users, roles, sessions, projects, accounts, periods, documents/operational records.
- User ↔ role ↔ permission; per-user overrides are a separate grant/deny layer.
- Project → members, budgets, project financial dimensions; cost center can be hierarchical and is referenced by project/financial records.
- Journal entry → journal lines → account; lines can carry project/cost-center/party dimensions.
- Expense/payment/wallet/contractor claim/payroll/inventory receipt/asset depreciation → journal entry through source/posting references.
- Contractor → contracts → claims → claim lines/deductions/advance recoveries/retention releases.
- Employee → advances/loans → payroll runs/lines → allocations and payment allocations.
- Supplier → purchase orders → goods receipts and supplier invoices.
- Item + warehouse → stock movements; movement can reference source document, journal, project and cost center.
- Fixed asset → depreciation lines/runs and acquisition/disposal journals.

### 4.3 Important integrity caveat

Not every cross-domain tenant relationship is enforced by a composite same-company foreign key at the database boundary. Several handlers explicitly validate company ownership in the transaction (for example, project/cost-center dimensions, employee advances, asset supplier/account references). The final target design should systematically classify each relationship as:
1. composite FK-enforced same-company relation;
2. service-validated same-company relation with a database-enforceable alternative available; or
3. intentionally cross-tenant/system relation.

Do not assume that the presence of `company_id` on both tables alone proves the FK cannot cross tenants. A follow-up schema hardening pass should close gaps with composite unique keys/FKs where practical.

## 5. API route and authorization map

All business routes are mounted under `/api/v1`. The global `AuthLayer` resolves the session and attaches the authenticated user; each handler then applies its permission gate and tenant/project query constraints. The following list is extracted from the route handler source at the audited branch. Scope helper requirements are summarized after the permission catalogue.

| Route family | Handler-level permission gates |
|---|---|
| `/auth/*`, `/admin/users/*` | `users:view` (list users), `users:create`, `users:edit`, `users:managePermissions`; login/logout/me/refresh and explicit legacy identity mapping use authenticated/session/company checks rather than a normal business permission |
| `/company` | `company:view`, `company:edit` |
| `/company/settings` | `settings:view`, `settings:edit` |
| `/company/settings/domains/{domain}` | Dynamic `settings:{domain}:view` and `settings:{domain}:edit` (domain is validated against the allowlist) |
| `/company/settings/import` | `company:edit` and `settings:edit` |
| `/projects/*` | `projects:view/create/edit`; project member mutation: `projects:members:manage` |
| `/cost-centers/*` | `projects:view`, `projects:costCenters:create/edit/archive` |
| `/projects/{id}/budgets/*` | `projects:view`, `projects:budgets:create`, `projects:approve` |
| `/accounts`, `/account-roles`, `/fiscal-years`, `/periods` | `accounting:view`, `accounting:accounts:create`, `accounting:periods:manage` |
| `/journals/*` | `accounting:view`, `accounting:post`, `accounting:reverse` |
| `/expenses/*` | `expenses:view/create/reverse` |
| `/payments/*` | `payments:view/create/reverse` |
| `/wallets/*` | `wallets:view/create/edit/fund/reimburse/reverse/adjust/transfer` |
| `/contractors/*` | `contractors:view/create/edit/authorize`; advance operations use `contractors:advances:create` and `contractors:view` |
| `/contracts/*` | `contracts:create`, `contractors:view` |
| `/claims/*` | `contractors:claims:create/view/approve/reverse`; submit, verify, finance review, post and retention release use approve capability |
| `/payroll/employees/*` | `employees:view/create` |
| `/payroll/attendance/*` | `employees:payroll:view`, `employees:payroll:manage` |
| `/payroll/advances/*`, `/payroll/loans/*` | `cashAdvance:view/create/approve` |
| `/payroll/runs/*`, `/payroll/payments/*` | `employees:payroll:view/manage/approve/post/reverse/payment:create` |
| `/suppliers/*` | `suppliers:view/create/edit` |
| `/purchase-orders/*` | `procurement:view`, `procurement:purchaseOrders:create`, `procurement:approve` |
| `/goods-receipts/*` | `procurement:view`, `procurement:goodsReceipts:create/reverse` |
| `/supplier-invoices/*` | `procurement:view`, `procurement:invoices:create/post/reverse` |
| `/inventory/*` | `inventory:view/create/edit/issue/adjust` |
| `/assets/*` | `assets:view/create/depreciate/dispose` |
| `/reports/*` | `reports:view` |
| `/ai/conversations/*` | `ai:chat`; project data tools additionally require `expenses:view`, `projects:view`, `contractors:view`, and/or `contractors:claims:view` according to the tool |
| `/health/*` | Operational health endpoints; no business permission |

### 5.1 Project scope helper behavior

The audited `auth_ext.rs` helpers implement:
- `require_project_scope`: allow only a project in the authenticated user's project snapshot; return NotFound for inaccessible IDs to avoid probing.
- `require_optional_project_scope`: unassigned records are visible only to company-wide project-scope users.
- `require_company_wide_project_scope`: blocks company-wide aggregate/catalogue operations for project-scoped users.
- `require_project_in_company`: checks project belongs to current company before checking membership.
- `validate_project_dimensions_in_company`: checks project and cost center belong to company.
- `require_project_dimensions`: combines tenant ownership and user scope for project/cost-center dimensions.

Observed scope behavior by module:
- Projects: project list is filtered by membership; create and company-wide cost-center administration require company-wide scope; individual project operations check membership.
- Expenses and claims: list queries filter project IDs; detail/mutation paths validate the target project and cost center.
- Contractor master, supplier, inventory catalogue, assets, payroll, wallets, payments, accounting catalogues and aggregate financial reports currently require company-wide project scope.
- Contract and contractor-advance operations check the associated project; AI data tools require the relevant project membership and underlying module permissions.
- Company-wide scope means all projects in the user's company, never cross-company access.



The audited `auth_ext.rs` helpers implement:
- `require_project_scope`: allow only a project in the authenticated user's project snapshot; return NotFound for inaccessible IDs to avoid probing.
- `require_optional_project_scope`: unassigned records are visible only to company-wide project-scope users.
- `require_company_wide_project_scope`: blocks company-wide aggregate/catalogue operations for project-scoped users.
- `require_project_in_company`: checks project belongs to current company before checking membership.
- `validate_project_dimensions_in_company`: checks project and cost center belong to company.
- `require_project_dimensions`: combines tenant ownership and user scope for project/cost-center dimensions.

The helpers provide a clear authorization foundation, but the route matrix still needs systematic route-by-route automated extraction and tests for every new module.

## 6. Index inventory and tuning notes

### 6.1 Named indexes created by migrations

The following names were extracted from the SQL migration source. The owning table is indicated by the migration's index definition and naming convention; consult the SQL statement for the exact indexed columns and any partial predicate.

| Domain / migration group | Index names |
|---|---|
| Core sessions | `idx_session_user`, `idx_session_token_hash`, `idx_session_expires`, `idx_session_token_expires`, `idx_session_access_expires`, `uq_session_access_token_hash` |
| Core audit/outbox | `idx_audit_entity`, `idx_audit_actor`, `idx_audit_occurred`, `idx_outbox_pending`, `idx_outbox_company`, `idx_outbox_company_pending` |
| Projects / cost centers / budgets | `idx_cost_center_parent`, `idx_project_status`, `idx_project_manager`, `idx_budget_project`, `uq_project_budget_one_approved_period` |
| Accounting | `idx_account_parent`, `idx_account_root`, `idx_account_company_root_type`, `idx_period_date`, `idx_journal_company_date`, `idx_journal_source`, `idx_journal_reversal`, `idx_journal_line_account`, `idx_journal_line_project`, `idx_journal_line_cost_center`, `idx_journal_line_party`, `idx_journal_line_journal`, `idx_journal_entry_company_status_date` |
| Payments / expenses / wallets | `idx_payment_party`, `idx_payment_date`, `idx_payment_allocation_target`, `idx_payment_wallet`, `idx_expense_date`, `idx_expense_project`, `idx_expense_cost_center`, `idx_expense_status`, `idx_wallet_holder`, `idx_wallet_account`, `idx_wallet_tx_wallet`, `idx_wallet_tx_source`, `idx_wallet_tx_journal` |
| Contractors / claims | `idx_contractor_status`, `idx_contract_contractor`, `idx_contract_project`, `idx_contract_variation`, `idx_compliance_contractor`, `idx_advance_contractor`, `idx_advance_project`, `idx_claim_contractor`, `idx_claim_status`, `idx_claim_contract`, `idx_claim_line_claim`, `idx_claim_deduction_claim`, `idx_claim_recovery_advance`, `idx_retention_release_claim`, `uq_retention_release_idempotency`, `idx_retention_release_unreversed` |
| Payroll / employees / loans | `idx_employee_status`, `idx_employee_advance`, `idx_payroll_run_status`, `idx_payroll_line_run`, `idx_payroll_payment_run`, `idx_payroll_attendance_period`, `idx_employee_advance_allocation_run`, `idx_employee_advance_allocation_advance`, `idx_employee_advance_fifo`, `idx_payroll_payment_allocation_payment`, `idx_payroll_payment_allocation_line`, `idx_payroll_payment_allocation_run`, `idx_employee_loan_employee_status`, `idx_employee_loan_allocation_loan`, `idx_employee_loan_allocation_run`, `idx_employee_loan_repayment_loan` |
| Inventory / procurement | `idx_warehouse_company`, `idx_item_company`, `idx_stock_move_item`, `idx_stock_move_source`, `idx_stock_move_idempotency`, `idx_supplier_company`, `idx_po_company`, `idx_po_supplier`, `idx_po_line_po`, `idx_grn_po`, `idx_grn_supplier`, `idx_grn_line_grn`, `idx_supplier_invoice_supplier`, `idx_supplier_invoice_line_invoice` |
| Assets | `idx_fixed_asset_company`, `idx_fixed_asset_category`, `idx_depreciation_run_period`, `idx_depreciation_run_unique_period`, `idx_depreciation_run_posted_period`, `idx_depreciation_line_asset` |
| Legacy migration / AI / settings | `idx_legacy_identity_company`, `idx_legacy_import_receipt_imported_at`, `uq_core_app_user_company_id_id`, `idx_ai_conversation_owner_recent`, `idx_ai_message_conversation_order`, `idx_ai_message_owner`, `idx_company_setting_domain_updated` |

### 6.2 Important named constraints and database guards

- `chk_session_access_before_refresh`: access credential cannot outlive refresh credential.
- `ck_claim_paid_not_over_net`, `ck_supplier_invoice_paid_not_over_total`, `ck_payroll_run_paid_not_over_net`, `ck_payroll_line_paid_not_over_net_payable`, `ck_fixed_asset_depreciation_not_over_depreciable`: financial upper bounds added as `NOT VALID` in migration 0029.
- `uq_project_budget_one_approved_period`: one approved budget for a company/project/period.
- `trg_project_budget_immutable` and the budget-line guard trigger/function: protect approved budget identity and prevent line mutation outside DRAFT.
- `uq_retention_release_idempotency`: idempotent retention release per company/claim/key.
- `uq_session_access_token_hash` and `uq_core_app_user_company_id_id`: access token and tenant/user identity uniqueness.
- AI message composite FK ties message to the exact conversation/company/user tuple.

### 6.3 Performance review

Indexes support:
- session and audit lookup;
- outbox polling;
- project, budget, cost-center and account lookup;
- journal-to-line joins and report date filters;
- payment, wallet, expense, contractor and payroll lookup;
- inventory and procurement document traversal;
- depreciation, AI chat and migration receipt access.

The migration index inventory is not a substitute for workload profiling. Before launch, run EXPLAIN/ANALYZE on realistic tenant/project sizes and verify indexes against actual query plans. Do not add speculative indexes without measured query evidence.

## 7. Audit findings and follow-up actions

1. **71-table current baseline is substantial but not the final ERP.** Machinery lifecycle and advanced HR records present in Prisma are not represented as first-class Rust/PostgreSQL tables/routes.
2. **Cross-tenant composite FK coverage is not uniform.** Create a relation-level tenant integrity matrix and close gaps.
3. **Project-scoped access is intentionally restricted for some catalogues/reports.** The product must decide whether filtered project-scoped access should be introduced for read-only inventory, assets, payroll, and reports; do not weaken current checks without explicit policy and tests.
4. **Payroll policy evolved through corrective migrations.** Preserve 31-day default and versioned attendance factors; test existing historical rows and policy version behavior.
5. **Migration 0029 constraints are NOT VALID.** Profile historical rows and validate constraints only after proving existing data satisfies them.
6. **AI schema is persistence only.** The migration explicitly does not invoke a model/provider. Query planning, SQL safety, read-only enforcement, prompt-injection resistance, audit, and permission-aware tool execution remain separate implementation gates.
7. **The legacy AppSettings importer is not a general ERP migration engine.** It only handles a constrained settings mapping and should not be used to imply all historical modules have migration parity.

## 8. Evidence and limits

Inspected:
- all 37 SQLx migration files at the audited branch;
- `backend/crates/api/src/routes/mod.rs`;
- all feature route handler modules;
- `backend/crates/api/src/auth_ext.rs`;
- per-user permission override handler;
- Prisma `schema.prisma` model declarations.

Not performed in this static audit:
- querying a live PostgreSQL `information_schema`;
- EXPLAIN/ANALYZE against production-like data;
- automated static extraction of every route's effective permission;
- full function-level review of all service/domain crates;
- browser verification of every listed endpoint;
- proof that every old Prisma model has no equivalent hidden in a different implementation path.

Those items remain explicit validation tasks rather than implied successes.
