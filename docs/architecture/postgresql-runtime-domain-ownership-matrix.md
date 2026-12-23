# PostgreSQL runtime and domain ownership matrix

**Status:** Historical first-pass route/client audit; not a current database-provider or runtime-selection specification. The PostgreSQL-only consolidation supersedes the SQLite-client observations below. This document is not a production migration authorization.  
**Original audit branch:** `phase-b/payroll-lock-followups`  
**Audit basis:** Next.js route handlers, frontend API clients, BFF routing, and Rust SQLx migration history  
**Live database access:** None

## Executive conclusion

YakLedger is in a **partial strangler-fig migration**. It has a Rust SQLx API and a PostgreSQL Prisma client, but much of the browser application still calls legacy Next.js API routes that use Prisma directly.

A route prefix being present in `RUST_ROUTE_PREFIXES` does **not** mean calls to `/api/<prefix>` reach Rust. The catch-all is `/api/bff/*`; only requests explicitly sent to `/api/bff/<prefix>` are examined by `isRustRoute()`. The standard frontend `src/services/api.ts` uses `API_BASE = "/api"` and its `request()` function fetches `/api${endpoint}`. Therefore `/api/expenses`, `/api/payroll`, and `/api/inventory/transactions` reach Next.js route handlers, not the BFF catch-all.

This is a critical distinction. The earlier route-prefix inventory was a list of routes the BFF *could* proxy; it was not evidence that the frontend had migrated those operations.

## Runtime selection and request paths

| Path / module | Observed behavior | Consequence |
|---|---|---|
| `src/lib/db.ts` | Chooses `@prisma/client` when `DATABASE_URL` starts with `file:`; otherwise loads `.prisma/pg-client`. | Application code still supports two generated clients. |
| `src/lib/neon-db.ts` | Always loads `.prisma/pg-client`. | Separate PostgreSQL-only client path exists. |
| `src/services/api.ts` | `API_BASE = "/api"`; generic `request()` fetches `${API_BASE}${endpoint}`. | Default service calls are legacy Next.js API calls. |
| `src/app/api/bff/[...path]/route.ts` | Receives `/api/bff/*`; prefixes in `RUST_ROUTE_PREFIXES` go to Rust, all others fall back to Next.js legacy API. | BFF routing applies only when callers use `/api/bff`. |
| `src/services/wallet-api.ts` | Uses `API_BASE = "/api/bff"`. | Wallet client explicitly uses Rust BFF path. |
| `src/services/equipment-issues-api.ts` | Uses shared request helper with `/bff/inventory/*` endpoints. | These calls resolve to `/api/bff/inventory/*` and route to Rust. |
| `src/services/inventory-api.ts` | Mixes direct `/inventory/*` endpoints with selected `/bff/inventory/*` calls via canonical request. | Inventory is split by operation; do not classify the whole domain as migrated. |
| `src/app/api/auth/login/route.ts` | Calls Rust login directly; imports Prisma `db` for transition-era identity/token behavior. | Authentication is Rust-backed but retains legacy Prisma coupling. |
| `src/app/api/bff/admin/identity-mappings/route.ts` | Authenticates against Rust, then reads legacy Prisma identity records. | Explicit cross-system bridge; requires a retirement plan, not blind deletion. |

## Domain-by-domain first-pass matrix

“Rust-backed” below means the specific inspected client path targets `/api/bff` or a route explicitly proxies to Rust. It does not mean every endpoint in the domain has migrated.

| Domain / operations sampled | Browser/client path observed | Next.js / Prisma evidence | Rust SQLx counterpart | First-pass ownership conclusion |
|---|---|---|---|---|
| Authentication | `/api/auth/login`, `/api/bff/auth/refresh`, BFF auth endpoints | Login route imports `db`; legacy JWT/identity bridge remains. | `core.app_user`, `core.session`, identity mapping and auth routes. | Rust owns canonical session/authentication; legacy identity compatibility remains. |
| Wallets | `/api/bff/wallets*` in `wallet-api.ts` | Wallet legacy services and Next.js routes still exist; do not assume unused. | `wallets.wallet`, `wallets.wallet_transaction`, transfer/accounting links. | Explicitly Rust-backed client path; verify no remaining browser caller uses legacy endpoints before retiring them. |
| Expenses | Generic `/api/expenses*` via `api.ts` | `src/app/api/expenses/route.ts` imports `db`; calls `db.expense`, employee, contractor and wallet services. | `expenses.expense`, accounting/payment links. | Inspected standard client remains on legacy Next.js/Prisma path; Rust route prefix does not redirect it. |
| Contractors | `/api/contractors*` via `contractor-api.ts` | `src/app/api/contractors/route.ts` imports `db`; queries `db.contractor`. Related claim/payment services also use Prisma. | `contractors.contractor`, `contractors.contract`, claims, advances, deductions and business partner. | Mixed domain. The sampled contractor client is legacy; Rust equivalents exist and require endpoint-by-endpoint client migration. |
| Contractor claims | Existing client/service callers must be traced individually; route prefix is `/claims`, not `/contractor-claims`. | `src/app/api/contractor-claims/route.ts` imports `db` and queries `db.contractorClaim`. | `contractors.claim`, `claim_line`, `claim_deduction`, recovery and retention tables. | Legacy Next.js path remains. Do not infer it is covered by the Rust `/claims` prefix without explicit frontend endpoint evidence. |
| Contracts | `/api/contracts*` via `contract-api.ts` | `src/app/api/contracts/*` legacy route handlers exist; full call graph still needs inspection. | `contractors.contract`, `contract_variation` and related contract structures. | BFF route is available, but inspected client uses legacy path. |
| Payroll | `/api/payroll*` via `payroll-api.ts` | `src/app/api/payroll/route.ts` imports `db` and directly queries payroll, payroll line and employee models; generation/approval calls `hr.service.ts`. | `payroll.employee`, `payroll.payroll_run`, payroll lines, payments, advances, loans and allocations. | Inspected client remains legacy Next.js/Prisma. Payroll is financially critical; migrate only with lifecycle and journal-parity tests. |
| Inventory master data and legacy transactions | `/api/inventory/items`, `/categories`, `/warehouses`, `/transactions` through legacy inventory client methods. | `src/app/api/inventory/transactions/route.ts` imports `db`; uses Prisma stock transaction service. | `inventory.item`, `warehouse`, `stock_move`, goods receipts and equipment issues. | Split ownership. Legacy stock transaction path remains; specific newer operations use Rust. |
| Inventory stock moves / equipment issues | `/api/bff/inventory/moves`, `/equipment-issues*` via equipment-issues client. | Separate legacy inventory handlers still exist. | `inventory.stock_move`, `inventory.equipment_issue`; source-aware compensating reversal. | Explicit Rust-backed path for these operations; preserve source workflow and immutable movement invariants. |
| Assets | `/api/assets*` via `asset-api.ts` | `src/app/api/assets/route.ts` imports `db` and queries `db.asset`. | `assets.fixed_asset`, depreciation tables and equipment issue relations. | Inspected client remains legacy despite `/assets` being a Rust BFF prefix. |
| Employees / HR | `/api/employees*` via `employee-api.ts` | `src/app/api/employees/route.ts` imports `db` and queries `db.employee`; HR services also use Prisma. | `payroll.employee`, attendance, loans and payroll-related tables. | Legacy path remains; employee/person identity needs a canonical mapping decision. |
| Fuel / machinery / timesheets | `/api/fuel-transactions`, `/api/machinery`, `/api/timesheets`, `/api/fuel-usage` via contractor/asset clients. | Inspected handlers import `db`; fuel route queries `db.fuelTransaction`; machinery route queries `db.machinery`. | Inventory fuel stock plus assets, payroll/timesheet or contractor-related Rust tables/routes; not all legacy entities have direct one-to-one equivalents. | Predominantly legacy in sampled clients; requires explicit domain mapping, especially accounting and asset/stock boundaries. |
| Project cost and reporting | `/api/project-cost*` legacy endpoint | `src/app/api/project-cost/route.ts` aggregates expenses, fuel transactions, assets, cash transactions, transfers, timesheets, employees and attendance using Prisma. | Rust report routes and SQLx domain tables. | Legacy cross-domain report; migration must reconcile source tables and preserve report semantics. |
| Settings | `/api/settings` via `settings-api.ts` | `src/app/api/settings/route.ts` imports Prisma `db`. | `core.company_setting`, company profile and settings domain. | Legacy path remains; assess company-level data ownership. |
| Admin users / identity mapping | `/api/bff/admin/users`, `/api/bff/admin/identity-mappings` | User provisioning goes to Rust; identity mapping bridge also reads legacy Prisma. | `core.app_user`, `core.legacy_identity_map`, roles and permissions. | Rust is canonical for new identities; legacy records remain in controlled bridge. |


## Rust route-contract coverage: prefixes are broader than endpoint parity

The Rust Axum router in `backend/crates/api/src/routes/mod.rs` was inspected against the legacy frontend client paths. Even when a client is moved to `/api/bff`, a matching prefix only selects the Rust upstream; it does not guarantee the exact legacy endpoint exists or has the same request/response contract.

| Legacy frontend path examples | Rust route examples observed | Migration gap |
|---|---|---|
| `/expenses`, `/expenses/{id}` | `/expenses`, `/expenses/{id}`, `/expenses/{id}/reverse` | Collection/detail overlap exists; compare filters, pagination, body fields, wrappers, and permissions before switching client. |
| `/contractors`, `/contracts`, contractor subroutes | `/contractors`, `/contractors/{id}`, `/contracts`, `/contracts/{id}`, contractor compliance and advances | Some core resources overlap; many legacy contacts, documents, bank accounts, lifecycle, reports, machinery/timesheet endpoints are not in this Rust router. |
| `/contractor-claims` | `/claims`, `/claims/{id}` and lifecycle actions | Path mismatch: the legacy client route does not match Rust's canonical path. A deliberate adapter or client migration is required. |
| `/payroll`, `/payroll/{id}`, `/employees` | `/payroll/runs`, `/payroll/runs/{id}`, `/payroll/employees`, `/payroll/attendance`, advances, loans and payments | Resource path and response contract differ. Legacy payroll period expenses, bulk approval, adjustment and employee subroutes need individual coverage decisions. |
| `/inventory/items`, `/categories`, `/warehouses`, `/units`, `/transactions` | `/inventory/items`, `/inventory/warehouses`, `/inventory/moves`, equipment issues, opening balances, issues, adjustments and on-hand | Items and warehouses overlap; legacy categories, units and transaction model are not shown as equivalent Rust routes. Stock transaction semantics differ from immutable Rust stock moves. |
| `/assets`, `/fuel-transactions`, `/maintenance`, `/asset-logs` | `/assets`, categories, register, depreciation and disposal | Fixed-asset operations overlap; fuel transactions, maintenance and asset logs have no matching routes in the inspected Rust router. |
| `/machinery`, `/timesheets`, `/fuel-usage` | No corresponding machinery/timesheet/fuel-usage resource routes in the inspected Rust router | These remain legacy unless another API surface is explicitly identified. |
| `/wallets`, `/wallets/{id}`, transfers and transactions | Wallet CRUD, funding, adjustments, transfers, transaction list and reversal | Strong route overlap; verify payload/response and authorization parity. |
| `/settings` | `/company`, `/company/settings`, setting domains and legacy settings import | Different route/resource contract; retain adapter or migrate caller explicitly. |

The canonical Rust route set is valuable and substantial, but it is not a drop-in replacement for all legacy Next.js endpoints. In particular, never switch a whole domain to `/api/bff` merely because its prefix is listed. Build and test endpoint adapters or update each caller to the canonical Rust path and DTO.

### High-risk endpoint migration examples

- Payroll: old `/api/payroll` is not the same path as Rust `/api/v1/payroll/runs`. The Rust router explicitly documents new payroll attendance while leaving legacy Prisma records untouched. Do not conflate employee, payroll run, attendance, payment and adjustment records.
- Inventory: old Prisma `StockTransaction` lifecycle (receipt/issue/return/consumption/transfer and statuses) is not automatically equivalent to Rust immutable `inventory.stock_move`. Use Rust's source-specific posting and compensating-reversal workflows; do not map arbitrary legacy edits to direct stock-move updates.
- Claims: old `/contractor-claims` and canonical `/claims` have different routes and potentially different lifecycle semantics. Map claim status transitions, deductions, advance recovery, retention and journal posting before moving clients.
- Assets/fuel: legacy fuel transaction and machinery usage features have separate accounting, stock and operational concerns. The Rust fixed-asset router does not by itself replace them.

## Evidence-based migration order

1. Keep the current Rust-owned canonical operations stable: wallets, accounting, expenses, claims, contractor core, procurement, inventory stock moves/equipment issues, fixed assets/depreciation, payroll core and reports.
2. For each legacy endpoint, classify as (a) already Rust-backed with equivalent contract, (b) Rust-backed but requires a client/DTO adapter, (c) no Rust implementation, or (d) legacy-only reporting/utility.
3. Move one endpoint at a time, not one prefix at a time. For writes, compare authorization, idempotency, transaction boundaries, tenant scope, journal posting/reversal and error contracts.
4. Keep legacy Next.js handlers available until browser acceptance proves all callers use the Rust path. Add telemetry or explicit tests to prove the legacy path is no longer invoked before deletion.
5. The SQLite provider and generated client have since been removed. The canonical Prisma client is PostgreSQL-only; the remaining transition is between Prisma-backed Next.js routes and Rust/SQLx-owned domain workflows, not between database engines.

## Implications for PostgreSQL-only consolidation

1. Removing SQLite does not mean the Next.js Prisma application can be deleted. Many browser paths still depend on the Prisma model contract and service behavior.
2. The PostgreSQL Prisma schema is currently the generated-client path for the same legacy Next.js API handlers when `DATABASE_URL` is PostgreSQL. It is not automatically the schema backing the Rust SQLx tables.
3. Do not point Prisma at the Rust SQLx database and assume the public/default schema contains the model tables. SQLx uses schema-qualified domain tables and its own migration history.
4. Do not remove the legacy Next.js routes or services merely because a Rust BFF prefix exists. First migrate the frontend client path, verify response-shape compatibility, and prove the old route has no remaining callers.
5. The safest eventual target may be a hybrid runtime: Rust SQLx owns migrated business domains; PostgreSQL Prisma temporarily supports remaining legacy Next.js domains. The long-term retirement of Prisma is a separate decision requiring completion of the route/client migration.
6. A single PostgreSQL engine is compatible with this transitional hybrid. Two database engines are not required.

## Required completion work before database client consolidation

### A. Full endpoint/caller census

For every frontend API method, record:
- actual URL after the shared request helper;
- HTTP method and caller components/pages;
- whether it reaches `/api/*`, `/api/bff/*`, or a direct upstream;
- whether the Next.js route imports Prisma or proxies to Rust;
- whether it mutates financial, stock, payroll, identity, or reporting state.

The census must include dynamic endpoints and less common reports, uploads, exports, bulk actions, and lifecycle subroutes—not just collection routes.

### B. Data ownership matrix

For every domain object, record:
- Prisma model and physical table/schema;
- SQLx table(s) and migration(s);
- authoritative create/update/post/reverse path;
- canonical ID mapping, company/tenant scope, project/cost-centre dimensions;
- accounting journal and subledger effects;
- old route and service retirement criteria;
- regression tests and reconciliation checks.

### C. Client and schema strategy

After A and B:
- choose one PostgreSQL Prisma schema for remaining Prisma-backed application code;
- validate enum values, defaults, nullability, indexes, relations and query semantics;
- keep Rust SQLx migrations authoritative for Rust-owned schemas;
- standardize environment variables and fail-closed test database guards;
- convert all tests to isolated disposable PostgreSQL;
- remove SQLite artifacts only after repository-wide references and CI prove they are unused.

## Safety / scope

This document records source-level evidence only. No database was queried or modified. No schema, generated client, runtime route, or production deployment was changed. It does not authorize a merge or a production migration.
