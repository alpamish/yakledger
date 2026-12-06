# Implementation Status

| Field | Value |
|---|---|
| Date | 2026-11-25 |
| Completed | Phase 1 (platform), Phase 2 (company/projects), Phase 3 (financial core v1), Phase 4 (contractor claims, payroll, wallets), Phase 5 (procurement, inventory, assets), Phase 6 reporting (subledger reconciliation + CSV exports on trial balance, income statement, balance sheet, reconciliation, KPIs), Phase 6 worker (outbox + scheduled reconciliation/backup jobs), Phase 6 budget consumption enforcement during posting, refresh-token rotation (`POST /auth/refresh`), OpenAPI schema + Swagger UI (`/api/v1/openapi.json` and `/api/v1/docs`) |
| Next | Wallet migration pilot done (list/get/create/fund/update/adjust/transfer/deactivate via BFF), BFF cookie migration done, frontend pages done; migration 0015 (wallet transfer types) applied; remaining: next service module migration (payroll/inventory/etc.), legacy decommission, performance tuning/observability/SaaS readiness |

## 1. What is implemented

### Phase 1 — Rust platform
- Workspace: `core`, `db`, `domain`, `accounting`, `api`, `worker`.
- Environment config with a built-in `.env` loader; key settings fail fast.
- RFC 9457 `application/problem+json` errors.
- Argon2id password hashing; server-side sessions with BLAKE3 token hashes in
  `BYTEA`; HttpOnly `yl_at` cookie; logout revokes the session.
- Permission catalogue and role/direct overrides; effective permissions computed
  on session validation; super-admin bypass.
- Audit events and idempotency tables; request ID middleware; structured tracing.
- CORS with credentials and explicit origins.

### Phase 2 — Company, projects, dimensions
- `projects.project`, `projects.project_member`, `projects.cost_center`,
  `projects.project_budget`, `projects.budget_line`.
- Project CRUD with project-scope enforcement (out-of-scope IDs return 404).
- Cost-center CRUD; budget versions, lines, and approval.
- Company profile endpoint.

### Phase 3 — Financial core v1
- `accounting.account`, `accounting.company_account_default`,
  `accounting.fiscal_year`, `accounting.accounting_period`,
  `accounting.journal_entry`, `accounting.journal_line`,
  `accounting.account_balance` (view).
- v1 chart of accounts seeded by `bootstrap`.
- Role→account mapping; operational modules reference roles, never hard-coded IDs.
- Monthly fiscal periods; `OPEN` / `CLOSED` / `LOCKED`; posting to a non-open
  period is rejected with 409.
- Posting pipeline: validation, period resolution, account resolution, source
  uniqueness, sequence-based journal numbers, line insertion, audit, outbox.
- Exactly-once posting: `UNIQUE (company_id, source_type, source_id)`.
- Reversal produces an opposite journal and marks the original `REVERSED`;
  reverse twice is rejected.
- Database triggers make posted journals and lines immutable; deletion of a
  non-draft journal is rejected.
- Expenses (`expenses.expense`): `Dr expense account / Cr expense payable`.
- Payments (`payments.bank_account`, `payments.payment`,
  `payments.payment_allocation`): `Dr payable / Cr cash`, with allocations and
  idempotency keys.
- Reports from posted GL lines: trial balance, income statement, balance sheet,
  project P&L, general ledger drill-down.

### Phase 4 — Construction operations, payroll, wallets
- Company wallets (`wallets.wallet`, `wallets.wallet_transaction`) owned by a
  partner or employee. Each wallet has its own GL account under
  `1140-*` (custodial asset) or `2050-*` (personal liability).
- Wallet type `PERSONAL` (holder paid personally; company owes the holder) or
  `CUSTODIAL` (holder holds company cash; company asset). Wallet balances are
  derived from the wallet subledger and reconciled to the GL; custodial wallets
  cannot be overdrawn.
- Wallet funding, reimbursement, transactions, and reversal. `PAY_FROM_WALLET`
  payments settle contractor claims, payroll, or supplier invoices through the
  holder's wallet.
- Contractors, contracts, compliance documents, and advances
  (`contractors.*`). `CUSTODIAL` wallet advances must be covered by wallet cash.
- Claims (`contractors.claim`, `contractors.claim_line`) with
  `DRAFT → SUBMITTED → VERIFIED → FINANCE_REVIEW → POSTED` lifecycle, row locks
  on transitions, gross expense, contractor payable, retention payable, advance
  recovery, and deductions. Retention release and claim reversal are supported.
- Employees and payroll (`payroll.*`): payroll runs, approval, posting
  (salary expense / salary payable), partial payments, wallet-funded payroll,
  and reversal.
- Payments extended with `wallet_id`, `CLAIM`, `PAYROLL`, and `INVOICE`
  allocations; reversal mirrors the wallet subledger and rolls back claim and
  invoice paid amounts.
- Permissions for `wallets:*`, `contractors:*`, `contractors.claim.*`,
  `payroll:*`, `payroll.run.approve`, and `payroll.payment.post`.

### Phase 5 — Procurement, inventory, fixed assets
- Inventory (`inventory.warehouse`, `inventory.item`, `inventory.stock_move`):
  - Stock items (material, fuel, spare part, consumable) map to
    `1200 Inventory — materials` or `1210 Inventory — fuel`.
  - The stock ledger stores signed quantity and signed value; stock on hand and
    valuation are derived (`SUM(quantity)`, `SUM(value_minor)`), never stored.
  - Stock issues use moving-average unit cost and post
    `Dr project cost / Cr inventory`; adjustments post inventory against
    `InventoryAdjustment`.
  - On-hand report per item and warehouse; GL ↔ stock-ledger reconciliation.
- Procurement (`procurement.*`):
  - Supplier master data with payment terms and status.
  - Purchase orders (`DRAFT → APPROVED → PARTIALLY_RECEIVED → RECEIVED`) with
    line-level received quantities; approval is a separate permission.
  - Goods receipts post `Dr inventory / Cr GR/IR clearing`, write stock moves,
    and update PO received quantities. Receipts can be reversed (opposite
    journal, opposite stock moves, PO quantities restored).
  - Supplier invoices are matched against received-but-uninvoiced value with a
    configurable tolerance before posting. PO invoices post
    `Dr GR/IR / Cr AP supplier`; non-PO invoices post the expense line accounts
    directly. Invoices can be reversed only while unpaid.
  - Supplier payments settle posted invoices through
    `Dr AP supplier / Cr cash or bank`; invoice paid amounts are maintained and
    rolled back on payment reversal.
- Fixed assets (`assets.*`):
  - Asset categories with useful life, salvage percent, and straight-line
    depreciation; asset register with cost, accumulated depreciation, and net
    book value.
  - Acquisition posts `Dr fixed assets / Cr cash or AP supplier`.
  - Monthly depreciation runs post
    `Dr depreciation expense / Cr accumulated depreciation`, cap at depreciable
    value, and are unique per period end.
  - Disposal clears cost and accumulated depreciation against proceeds and
    recognises gain or loss.
  - Depreciation runs can be reversed only while all included assets are active
    and no later posted run exists.
- Permissions for `suppliers:*`, `procurement:*`, `procurement.approve`,
  `inventory:*`, `assets:*`, `assets.depreciate`, and `assets.dispose`.

## 2. Verified end-to-end

Run against the system PostgreSQL 16 cluster (`yl` on `localhost:5432`) with
all migrations (through `0011_assets.sql`) and the seed applied:

1. `GET /health` → `status: ok`.
2. Login sets `yl_at`; `/auth/me` returns permissions and project scope.
3. Expense `150,000` minor units posts `Dr 5002 / Cr 2002`.
4. Trial balance totals equal (`150,000 / 150,000`) and marked balanced.
5. Payment `150,000` posts `Dr 2002 / Cr 1001`; trial balance remains balanced
   (`300,000 / 300,000`).
6. Income statement shows expense `150,000`; balance sheet balances with
   current earnings `-150,000`; project P&L shows net `-150,000`.
7. Manual journal posts and reverses (`RV-` number); original becomes `REVERSED`.
8. Closing November rejects a new expense with `409 period-closed`; reopening
   restores posting.
9. Direct SQL `UPDATE`/`DELETE` of a posted journal is rejected by triggers.
10. Phase 4: wallet funding, `PAY_FROM_WALLET` claim and payroll payments,
    wallet reimbursement, and wallet reversal keep the subledger and GL aligned;
    over-reimbursement and double-posted claims return `409`.
11. Phase 4: claim retention release and payroll approval/posting/payment are
    reflected in trial balance and balance sheet; all statements balance.
12. Phase 5: supplier → approved PO → goods receipt posts
    `Dr inventory / Cr GR/IR`; stock on hand and valuation match the stock
    ledger and the GL.
13. Phase 5: three-way-matched supplier invoice posts `Dr GR/IR / Cr AP
    supplier`; a supplier payment clears the invoice and AP; duplicate supplier
    invoice numbers return `409`.
14. Phase 5: stock issue reduces on hand at moving-average cost and posts to
    project cost; over-issuing is rejected.
15. Phase 5: asset acquisition, straight-line depreciation, and disposal post
    correctly; a second depreciation run for the same period returns `409`, and
    reversing a run covering a disposed asset returns `409`.
16. Phase 5: inventory GL equals the stock subledger; `1300`, `1310`, `1400`,
    and `2002` reconcile after disposals and supplier payments; trial balance
    remains balanced.
17. Phase 6: subledger-to-GL reconciliation reports (`/api/v1/reports/reconciliation`
    and per-subledger endpoints) compare supplier payable, contractor payable,
    retention payable, salary payable, advances, and wallet balances against
    their mapped GL role accounts, flagging unreconciled differences.

## 3. Key invariants

- Posted amounts are `i64` minor units; rates/quantities use `Decimal`.
- A journal must have at least two lines, each with debit xor credit, and each
  line must carry a project or cost center.
- Total debits must equal total credits before insertion.
- A source document has at most one non-reversal journal.
- Posted rows are immutable; corrections are reversals.
- Financial statements read only `POSTED` journals.
- A period must be `OPEN` to post.
- Wallet balances and stock on hand/valuation are derived from their subledgers,
  never stored as authoritative values.
- A `CUSTODIAL` wallet cannot be overdrawn; a `PERSONAL` wallet accrues a
  liability to its holder.
- Goods receipts and supplier invoices post exactly once; receipts and invoices
  are corrected by reversal, not edits.
- Supplier invoices are matched to received value within tolerance before they
  can post.
- Depreciation is unique per period; a run cannot be reversed after one of its
  assets is disposed or after a later run is posted.

## 4. Deferred / next

### Phase 6 — Reporting, performance, decommission
- Implemented: server-side subledger-to-GL reconciliation reports
  (`/api/v1/reports/reconciliation` plus per-subledger endpoints for supplier,
  contractor, retention, salary, advances, and wallets), with `?format=csv`
  export on all report endpoints (trial balance, income statement, balance
  sheet, full reconciliation; RFC 4180, `text/csv`).
- Implemented: budget consumption enforcement during posting
  (`check_budget` in `crates/accounting/src/posting.rs`): compares projected
  actuals vs the approved budget for project + cost center + account within the
  posting period, enforcing `STOP` (reject), `WARN` (log only), or `IGNORE`
  per `projects.budget_line.control_action`; no-op when no budgets are
  configured. Verified end-to-end: `STOP` rejects an over-budget expense and
  permits an in-budget expense.
- Implemented: dashboard KPIs from GL
  (`GET /api/v1/reports/kpis`, `reports:view` permission): total income,
  expense, net income for a posting range, and total assets, liabilities,
  equity, and cash balance (accounts `100*`) as of a date, all derived from
  posted journal lines.
- Implemented: background worker with an outbox consumer (claims `FOR UPDATE
  SKIP LOCKED`, dispatches events, retries/poisons after max attempts) and
  scheduled jobs (reconciliation verification at startup + every 5 min; backup
  verification placeholder). Verified end-to-end: drained all pending
  `core.outbox_event` rows.
- Implemented: integration test suite for the accounting engine
  (`crates/accounting/tests/integration.rs`, 7 tests). The `yl` role cannot
  create databases and no superuser/cluster is available, so each test seeds an
  isolated company inside a transaction that rolls back — zero persistence,
  no extra privileges, safe against a shared dev DB. Tests cover balanced
  double-entry posting, exactly-once source semantics, rejection of unbalanced
  journals, reversal netting to zero, budget `STOP` enforcement, KPIs matching
  the statements, and GL↔subledger reconciliation with CSV export.
- Bug fix: reversed journals net to zero in the GL. Previously statements and
  the `accounting.account_balance` view filtered on `status = 'POSTED'`, which
  excluded the `REVERSED` original while counting the opposite reversal lines,
  leaving phantom balances. All GL reads (reports, reconciliation,
  `account_balance` view via migration `0014`, wallet/payroll/contractor
  balance helpers, worker reconciliation verification) now count
  `status IN ('POSTED','REVERSED')`.
- Migration `0015_wallet_transfers.sql`: `wallets.wallet_transaction.transaction_type`
  CHECK constraint extended to accept `TRANSFER_IN` and `TRANSFER_OUT` for
  inter-wallet transfers.
- Remaining: next service module migration (payroll/inventory/etc.), legacy
  decommission; performance tuning/observability/SaaS readiness.

### Cross-cutting
- OpenAPI schema and Swagger UI implemented: hand-authored `openapi.json` served at
  `/api/v1/openapi.json`, with `utoipa-swagger-ui` Swagger UI mounted at
  `/api/v1/docs` (auth + reports paths documented; no `#[utoipa::path]` needed for
  cookie-based handlers). Verified: `cargo build -p yl-api` clean, `/api/v1/openapi.json`
  returns valid OpenAPI 3.0.3, `/api/v1/docs` serves the UI.
- Refresh-token rotation implemented: login issues both `yl_at` (short-lived
  access) and `yl_rt` (long-lived refresh) HttpOnly cookies; `POST
  /auth/refresh` rotates (revoke old session → new session in the same family
  → new cookie pair) and revokes the whole family on token reuse.
- Frontend pages for the new Phase 2–5 endpoints: all 18 sections registered in
  `page.tsx` / `sidebar-nav.tsx`; components exist; `tsc` clean.
- BFF cookie migration: `/api/auth/login|me|logout` proxy to Rust; the catch-all
  `/api/bff/[...path]` smart-routes Rust-known prefixes (`RUST_PREFIXES`) to
  `http://127.0.0.1:8080/api/v1*` with the HttpOnly `yl_at` cookie, and every
  other path to the legacy Next.js `/api/*` with Bearer auth (legacy fallback
  preserved).
- Wallet service migrated to the Rust API via the BFF (`src/services/wallet-api.ts`
  → `/api/bff`): field/unit reconciliation (frontend major units → Rust
  `amount_minor`, `note` → `description`, camelCase ids → snake_case) and
  `{ success, data }` response wrapping. All wallet endpoints verified live:
  list/get/create/fund/update (`PATCH`)/adjust (`POST /adjust`)/transfer
  (`POST /transfer`)/deactivate (`DELETE`, sets `INACTIVE`, audit preserved).
  Transfer posts a balanced journal, writes mirrored `TRANSFER_OUT`/`TRANSFER_IN`
  rows, is idempotent per key, and rejects cross-type (CUSTODIAL↔PERSONAL) moves
  with `409`.
- Integration test suite against an ephemeral PostgreSQL (the smoke test above is
  manual).
