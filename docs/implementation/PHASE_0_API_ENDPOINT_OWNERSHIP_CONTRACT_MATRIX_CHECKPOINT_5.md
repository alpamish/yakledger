# Phase 0 — API Endpoint Ownership and Contract Matrix (Checkpoint 5)

**Repository:** `alpamish/yakledger`  
**Application source ref reviewed:** `main-branch`  
**Planning branch:** `planning/master-development-plan`  
**Audit type:** Static source inspection; no application files changed.

## 1. Executive finding

The frontend currently has **two distinct API paths**:

1. Most feature services use `API_BASE = "/api"` and call legacy Next.js route handlers directly. These requests do not traverse `/api/bff/[...path]`.
2. `src/services/wallet-api.ts` explicitly uses `/api/bff` and calls the Rust-facing BFF.

This is a material architectural split. The existence of a Rust route does not mean the corresponding screen uses Rust. A migration that changes only BFF routing will not move clients that still call `/api/<feature>`.

The Rust route registry is a separate API surface under `/api/v1`. It is not a drop-in replacement for the legacy Next.js API: path shapes, verbs, request fields, response envelopes, permissions, and business workflows differ.

## 2. Evidence and scope

Inspected on `main-branch`:
- Frontend service clients: `api.ts`, `asset-api.ts`, `contract-api.ts`, `contractor-api.ts`, contractor advance/claim/compliance/financial/report services, `employee-api.ts`, `inventory-api.ts`, `loans-api.ts`, `machinery-ops-api.ts`, `payroll-api.ts`, `reimbursement-api.ts`, `settings-api.ts`, `sync-api.ts`, and `wallet-api.ts`.
- BFF catch-all: `src/app/api/bff/[...path]/route.ts`.
- Representative legacy handlers: auth login/me, expenses, payroll, inventory items, wallets, contractor claims, machinery.
- Rust route registry: `backend/crates/api/src/routes/mod.rs`.
- Rust OpenAPI document: `backend/crates/api/src/openapi.rs`.

The recursive tree contains 197 Next.js API route files. This checkpoint records module-level ownership and concrete endpoint examples from inspected clients/handlers. It is not a claim that every one of those 197 handlers has been individually contract-tested. Request/response parity must be verified endpoint-by-endpoint before switching production traffic.

## 3. Ownership model as currently implemented

| Client / path | Current owner | Evidence / implication |
|---|---|---|
| `/api/*` used by most services | Legacy Next.js handlers | Services construct requests from `API_BASE = "/api"`; they bypass the BFF catch-all. |
| `/api/bff/*` | Next.js BFF, then Rust or legacy upstream | Only clients explicitly using this prefix are routed through the BFF. |
| `/api/bff/wallets/*` | Rust, due to BFF prefix | Wallet client is the clearly inspected feature client using the BFF. |
| `/api/auth/login`, `/api/auth/me` | Next.js adapter to Rust | Static Next.js handlers call Rust auth endpoints and translate response shapes. |
| Other legacy `/api/<module>` handlers | Legacy Next.js | Remain active independently of the BFF's routing table. |
| Rust `/api/v1/*` | Rust Axum API | Routes are mounted in `backend/crates/api/src/routes/mod.rs`. |

**Important:** The BFF catch-all only handles `/api/bff/[...path]`. A direct browser request to `/api/expenses` does not get re-routed by the catch-all.

## 4. Frontend service-to-backend matrix

Legend:
- **Legacy-direct:** client calls `/api/*`; Next.js route is the current owner.
- **Rust-partial:** Rust has a related domain endpoint, but the legacy client contract is not equivalent.
- **Rust-BFF:** client explicitly calls the BFF.
- **No Rust parity found:** no corresponding Rust route family in the inspected route registry.
- **Not verified:** there may be related routes, but exact behavioral parity has not been established.

| Module / frontend service | Frontend URL family and methods observed | Rust route family | Current owner / status | Main contract gap |
|---|---|---|---|---|
| Auth (`api.ts`) | `/api/auth/register` POST; `/login` POST; `/me` GET; `/logout` POST | `/auth/login`, `/auth/logout`, `/auth/me`, `/auth/refresh` | Login/me/logout are Next.js adapters to Rust; register has no Rust route in registry | Login adapter creates a legacy JWT and returns `data.token`; Rust returns cookie session data. User name/role mapping is lossy. Registration has no Rust counterpart. |
| Expenses (`api.ts`) | `/expenses` GET/POST; `/{id}` GET/PUT/DELETE; bulk delete/create and dashboard/upload | `/expenses` GET/POST; `/{id}` GET; `/{id}/reverse` POST | Legacy-direct | Rust does not expose legacy PUT/DELETE, bulk, dashboard, or upload routes in registry. Rust reversal is a distinct accounting action, not DELETE. |
| Payroll (`payroll-api.ts`) | `/payroll` GET/POST; `/{id}` PATCH/DELETE; `/{id}/payments` GET/POST; `/summary`; `/period-expenses`; `/bulk-approve`; `/reconcile-payments`; adjustments; employee payroll action | `/payroll/runs`, `/runs/generate`, `/runs/{id}`, `/runs/{id}/lines/{line_id}`, approve/post/reverse, `/payroll/pay`, `/payroll/payments`, summary | Legacy-direct; Rust-partial | Different resource path and workflow: legacy payroll aggregate vs Rust payroll run; line patch path differs; payment endpoint/body differs; Rust lacks the inspected legacy adjustment, employee action, period-expense, bulk-approve and reconcile routes. |
| Employees / HR (`employee-api.ts`, `api.ts`) | `/employees` CRUD, list/dashboard/bulk, salary history, contracts, documents, leave, assignments, financial summaries, reimbursements; attendance endpoints | `/payroll/employees`, `/payroll/employees/{id}` | Legacy-direct; Rust-partial | Rust employee endpoints are nested under payroll and do not represent the full HR aggregate. Attendance, leave, documents, contracts, assignments, salary history, reimbursements are not in Rust route registry. |
| Attendance | `/attendance`, `/attendance/day`, `/attendance/summary`, `/attendance/bulk`, `/attendance/{id}` | No attendance route | Legacy-direct; no Rust parity found | Payroll migration must not proceed as if attendance-driven salary calculation is supported by Rust. |
| Contractors (`contractor-api.ts`) | `/contractors` CRUD/list/dashboard/bulk/report; compliance service contacts/bank accounts/documents/lifecycle | `/contractors`, `/contractors/{id}`, compliance docs/status | Legacy-direct; Rust-partial | Rust has a narrower contractor model. Contacts, bank accounts, documents, lifecycle, bulk actions and dashboard/report contracts are not equivalent or absent. |
| Contracts (`contract-api.ts`) | `/contracts` CRUD; nested rates and variations | `/contracts`, `/contracts/{id}` | Legacy-direct; Rust-partial | Rust registry shows only list/create/get contract; no update, rates, variations, schedule or approval subroutes. |
| Contractor claims (`contractor-financials-api.ts`) | `/contractor-claims` GET/POST; `/{id}` GET/PUT/DELETE/POST; deductions; supply settlements | `/claims`, `/claims/{id}`, submit/verify/finance-review/post/retention-release/reverse | Legacy-direct; Rust-partial | Path differs (`contractor-claims` vs `claims`); legacy combines actions on POST/DELETE and supports deductions/supply settlements; Rust uses named workflow endpoints. Requires adapter and lifecycle parity. |
| Contractor advances | `/contractor-advances` CRUD and `/{id}/write-off` | `/contractors/advances`, `/contractors/advances/{id}` | Legacy-direct; Rust-partial | Path differs; Rust registry has no write-off route; DTO and status model need mapping. |
| Contractor payments | `/contractor-payments`, allocations, reverse | Generic `/payments` plus contractor claim/accounting routes | Legacy-direct; not verified | Rust generic payments are not proven equivalent to legacy contractor-payment + claim-allocation workflow. |
| Contractor reports / ledger | `/contractors/{id}/ledger`, outstanding, financial-report and `/contractors/reports/*` | `/reports/*` and reconciliation endpoints | Legacy-direct; Rust-partial | Rust provides GL and subledger reconciliation reports, not necessarily the operational contractor statements, aging, deductions, utilization and project cost response contracts. |
| Machinery | `/machinery` CRUD, assignments, daily logs, downtime, rates, summaries, fuel reports | No machinery route family | Legacy-direct; no Rust parity found | Core construction machinery workflow has no Rust route module in registry. |
| Timesheets | `/timesheets` CRUD, approve, bulk, monthly summary | No timesheet route | Legacy-direct; no Rust parity found | Claims built from approved timesheets cannot migrate until timesheet ownership/data flow is designed. |
| Fuel usage / stock | `/fuel-usage`, `/fuel-transactions`, `/fuel-containers` | No fuel route family | Legacy-direct; no Rust parity found | Machinery fuel stock/consumption/variance workflows remain legacy. |
| Machinery supplies | `/machinery-supplies`, installations, settlements, reports | Inventory items/issues/adjustments only | Legacy-direct; Rust-partial at domain level | Inventory issue is not equivalent to machinery supply installation, meter tracking, contractor settlement or lifecycle. |
| Inventory (`inventory-api.ts`) | `/inventory/items`, categories, units, warehouses, stock, transactions, adjustments, valuation, alerts | `/inventory/items`, `/items/{id}`, warehouses, moves, issues, adjustments, on-hand | Legacy-direct; Rust-partial | Rust lacks the inspected category/unit/alerts/valuation/transaction action endpoints; item update is PATCH vs legacy client/handler conventions. Nature/tracking/accounting fields and stock semantics need DTO reconciliation. |
| Assets / fuel / maintenance (`asset-api.ts`) | `/assets` CRUD/dashboard/upload; asset logs; fuel transactions/containers; maintenance | `/assets`, categories, register, depreciation runs, disposal | Legacy-direct; Rust-partial | Rust fixed-asset lifecycle is not equivalent to asset logs, upload, maintenance, fuel stock and machinery operations. |
| Wallets (`wallet-api.ts`) | **BFF:** `/wallets` GET/POST; `/{id}` GET/PATCH/DELETE; `/transactions` GET; `/{id}/fund`, `/{id}/adjust`, `/transfer` POST | `/wallets`, `/{id}`, `/{id}/transactions`, `/{id}/fund`, `/{id}/adjust`, `/transfer`, `/{id}/reimburse` | Rust-BFF | Concrete path mismatch: frontend lists transactions at `/wallets/transactions?walletId=...`; Rust registry exposes `/wallets/{id}/transactions`. Frontend body fields are adapted for fund/adjust/transfer, but list/detail response adapters and endpoint mapping need verification. |
| Loans | `/loans` CRUD; `/{id}/repayment` | No loans route | Legacy-direct; no Rust parity found | Employee loan lifecycle and payroll allocation remain legacy. |
| Reimbursements | `/employees/{id}/reimbursements` GET/POST | No reimbursement route | Legacy-direct; no Rust parity found | Rust wallet reimburse route is not the same employee expense reimbursement workflow. |
| Cash transactions / employee wallet | `/cash-transactions`, `/employee-wallet` and transfers | Wallets/payments | Legacy-direct; not verified | Do not infer parity from generic wallets/payments; employee cash account and cash-transaction semantics need separate mapping. |
| Approvals | `/approvals`, `/approvals/{entity}/{id}`, bulk | No general approvals route | Legacy-direct; no Rust parity found | Rust named posting/approval actions are not a generic approval queue. |
| Settings / users / access | `/settings`, users CRUD/permissions, access grants | Company, auth/me, account roles | Legacy-direct; partial only | No direct settings, user administration, access grants or permission-management routes in Rust registry. |
| Backup / sync | `/backup`, `/sync` | No matching route | Legacy-direct; no Rust parity found | Keep local/remote sync and backup outside Rust routing until explicitly designed. |
| Project cost / reports | `/project-cost`, summaries, legacy operational reports | `/projects/{id}/budgets`, `/reports/project-pnl`, GL and reconciliation | Legacy-direct; Rust-partial | Accounting P&L is not automatically equivalent to the legacy project-cost operational report. |

## 5. Concrete high-risk contract mismatches

### 5.1 Wallet transactions path mismatch

The inspected wallet client calls:
- `GET /api/bff/wallets/transactions?walletId=...`

The BFF classifies `/wallets` as Rust, so this becomes a Rust request for:
- `GET /api/v1/wallets/transactions?walletId=...`

The Rust route registry instead declares:
- `GET /api/v1/wallets/{id}/transactions`

There is no `/wallets/transactions` route in the inspected registry. This is a concrete BFF-routed endpoint mismatch, not merely a future migration concern. The client must either call the per-wallet route or the BFF must adapt the legacy query-style route to the Rust path.

### 5.2 Payroll path and workflow mismatch

Legacy UI calls `/payroll` for list/generation and `/payroll/{id}/payments` for payroll-specific payment history/actions. Rust exposes `/payroll/runs`, `/payroll/runs/generate`, `/payroll/payments`, and `/payroll/pay`. Rust also uses named run lifecycle endpoints (approve/post/reverse). A prefix-only BFF route would forward legacy paths to Rust without translating them.

### 5.3 Contractor claim and advance path mismatch

Legacy clients call `/contractor-claims` and `/contractor-advances`; Rust exposes `/claims` and `/contractors/advances`. The legacy claim endpoint combines action dispatch and DELETE/PUT operations; Rust has separate named actions. A simple prefix proxy cannot reconcile these contracts.

### 5.4 Expense mutation semantics mismatch

Legacy client exposes `PUT /expenses/{id}` and `DELETE /expenses/{id}`; Rust registry exposes GET only for `/expenses/{id}`, plus POST `/expenses/{id}/reverse`. Switching the existing client to BFF without a compatibility adapter will break update/delete behavior and may undermine accounting-safe reversal semantics.

### 5.5 Inventory endpoint coverage mismatch

The UI has master data and operational endpoints for categories, units, transaction history/actions, alerts and valuation. Rust currently exposes item/warehouse list-create, item get-patch, moves, issue, adjustment and on-hand. These are overlapping but not equivalent surfaces.

## 6. BFF routing design findings

The catch-all's `RUST_PREFIXES` currently includes:
`/wallets, /auth, /me, /expenses, /payroll, /inventory, /assets, /reports, /contractors, /employees, /loans, /reimbursement, /machinery, /settings, /backup, /sync`.

The matcher uses:
`pathSegments.startsWith(prefix)`.

Consequences:
1. It is not segment-aware; a path such as `/expenses-archive` also matches `/expenses`.
2. Several prefixes have no corresponding Rust root route family in the route registry: `/me`, `/employees`, `/loans`, `/reimbursement`, `/machinery`, `/settings`, `/backup`, `/sync`.
3. Some prefixes exist but only partially match the legacy API (`/payroll`, `/inventory`, `/assets`, `/contractors`, `/expenses`).
4. Rust domains absent from the BFF prefix list include `/projects`, `/company`, `/cost-centers`, `/accounts`, `/journals`, `/payments`, `/suppliers`, `/purchase-orders`, `/goods-receipts`, and `/supplier-invoices`. This may be intentional if there are no UI clients yet, but must be explicit.
5. Prefix ownership is currently inferred from a broad list rather than a route-by-route contract registry.

**Required correction:** use segment-aware matching at minimum (`path === prefix || path.startsWith(prefix + "/")`), but do not treat that alone as migration safety. The routing table must be based on exact endpoint ownership and explicit adapter coverage.

## 7. Authentication and response-envelope implications

- Most legacy clients read `auth_token` from localStorage and attach `Authorization: Bearer ...`.
- Rust's documented/current auth flow uses HttpOnly `yl_at` and `yl_rt` cookies.
- `/api/auth/login` calls Rust login but also mints a legacy JWT, returns it as `data.token`, and sets a legacy cookie for compatibility.
- `/api/auth/me` translates Rust `user_id/email/company_id/is_super_admin/permissions/projects_all/project_ids` into a legacy `{ success, data: { user, permissions } }` envelope. The adapter maps the display name to email and role to only `super_admin` or `user`.
- Wallet client documents a deliberate Rust-to-legacy adapter: AFN major units to integer minor units, `note` to `description`, camelCase IDs to snake_case, and a `{success,data}` wrapper.
- Other services use inconsistent response expectations: some return the complete JSON envelope, some unwrap `data.data`, and some expect nested `data` inside `data`. This must be normalized per endpoint before client migration.

## 8. Migration readiness by vertical slice

| Vertical slice | Readiness | Required work before routing to Rust |
|---|---|---|
| Wallets | **Adapter defect identified** | Fix transaction list path; verify every endpoint, body unit conversion, response shape, permission behavior and wallet visibility. Add BFF integration tests. |
| Expenses | Low | Design update/delete-to-reversal policy; map fields and filters; implement attachments/bulk/dashboard or retain them explicitly in legacy; reconcile expense, payment, wallet and journal side effects. |
| Inventory | Low–medium | Decide ownership for category/UOM, alerts, valuation and transaction history; map item fields/units; implement stock transaction semantics and reversal. |
| Assets | Low–medium | Separate fixed-asset register/depreciation/disposal from operational asset logs, maintenance, fuel and uploads; define legacy/Rust split. |
| Contractors / claims | Low | Explicit path and DTO adapters; map claim lifecycle, deductions, allocations, retention, advances, payment and compliance; reconcile balances. |
| Payroll / employees | Low | Keep employee master/attendance/leave/loans/reimbursements in legacy until Rust parity exists; map payroll run/line/payment lifecycle; incorporate attendance policy before migration. |
| Machinery / fuel / timesheets | Not ready | Rust routes/services and data model coverage required before migration; avoid routing these prefixes to Rust. |
| Reports | Low–medium | Define accounting reports vs operational reports; map filters, dimensions, permissions and output formats; reconcile totals. |
| Settings/users/approvals/backup/sync | Not ready | No direct Rust parity; keep legacy ownership explicit. |

## 9. Required endpoint registry format

Before any feature client is switched, create a machine-reviewable endpoint registry with one row per operation:

- Stable operation ID
- Business module and frontend service method
- Frontend HTTP method + URL + query parameters
- Frontend request DTO and response type/envelope
- Current Next.js handler and method
- Permission name and record/project scope
- Rust method + exact path (or explicit `NONE`)
- Rust request/response DTO
- Required adapter transformations (units, names, enums, pagination, errors)
- Side effects and transaction boundary
- Idempotency/retry behavior
- Ownership: `LEGACY`, `RUST_DIRECT`, `RUST_VIA_ADAPTER`, or `SHARED_TRANSITION`
- Migration status and acceptance-test IDs

A module-level mapping is not sufficient for production cutover.

## 10. Prioritized actions

### P0 — prevent accidental breakage
1. Fix or explicitly disable the wallet transactions route mismatch.
2. Replace prefix-only BFF matching with segment-aware matching.
3. Remove unsupported Rust prefixes from the BFF until a route adapter exists; do not send employee, machinery, loans, reimbursement, settings, backup or sync paths to Rust merely because their prefix is listed.
4. Document that direct `/api/*` clients remain legacy and are not covered by BFF migration.

### P1 — build explicit compatibility
5. Create endpoint-level ownership registry for every frontend service method.
6. Add adapters for payroll, claims, advances, expenses, inventory and assets only after request/response and permission parity are proven.
7. Normalize response envelopes and error contracts.
8. Align authentication and authorization; do not rely on a legacy JWT role/permission approximation for Rust routes.
9. Verify project-scope enforcement for every migrated operation.

### P2 — controlled vertical migration
10. Migrate one small read-only endpoint first, with contract tests and browser tests.
11. Migrate one write operation only after side-effect, idempotency, reversal and reconciliation tests pass.
12. Keep legacy fallback/ownership explicit until parity and reconciliation sign-off; then retire legacy handlers individually.

## 11. Acceptance criteria for closing Checkpoint 5

- [ ] Every method in every active `src/services/*.ts` client has a registry row.
- [ ] Every active `src/app/api/**/route.ts` handler is classified as legacy, adapter, Rust proxy, or unused.
- [ ] Every Rust route is classified as frontend-used, internal-only, or not yet integrated.
- [ ] No BFF prefix points to a missing Rust route without an explicit adapter.
- [ ] Every mapped operation has request/response, permission, scope, and side-effect parity documented.
- [ ] Wallet transaction list mismatch is fixed and covered by integration test.
- [ ] Direct legacy clients are not described as migrated merely because Rust routes exist.
- [ ] Browser-level tests prove auth, list, create, update/reverse, errors and project scoping for each migrated slice.

## 12. Audit limitations

This is a static GitHub source audit. No local checkout, live API calls, database inspection, browser execution, test suite, or runtime traffic trace was performed. Findings describe the source paths and route registrations inspected on `main-branch`; they do not establish deployed runtime configuration or production behavior. Some service files and handlers were inspected as representative evidence; the endpoint registry required by section 9 remains a follow-on implementation artifact, not completed by this module-level checkpoint.
