# Phase 0 — Frontend and API Integration Audit (Checkpoint 4)

**Repository:** `alpamish/yakledger`  
**Audited application branch:** `main-branch`  
**Report branch:** `planning/master-development-plan`  
**Review type:** Read-only static source and route-wiring audit  
**Execution status:** No application, database, migrations, browser session, or automated tests were run.

## 1. Executive summary

The application has a substantial Next.js frontend and a large set of legacy Next.js API routes, while the Rust/Axum backend is being introduced as a parallel implementation. The frontend is a single-page dashboard shell that dynamically loads feature modules. The key integration finding is that the current feature API clients inspected still call `/api/*` directly, whereas the smart-routing BFF is mounted at `/api/bff/*`. The inspected clients do not call that BFF path.

This means that the presence of a Rust route and a BFF prefix does not establish that the screen is using Rust. For the representative workflows reviewed (expenses, payroll, inventory, contractors/claims, machinery and machinery supplies), the screen services point at the legacy Next.js API route path. Those Next.js route handlers continue to execute their own Prisma/service logic.

The login and identity check are exceptions: `/api/auth/login` and `/api/auth/me` explicitly proxy to Rust. Login also mints a legacy JWT for the existing feature clients. This produces a transitional split-auth architecture: Rust HttpOnly session cookies for auth identity, plus a localStorage legacy bearer token for legacy feature routes.

The most important integration conclusions are:

1. **The BFF smart router is not the path used by the inspected feature API clients.** Current clients use `API_BASE = "/api"`; the BFF catch-all is `/api/bff/[...path]`.
2. **The frontend and Rust route contracts are not equivalent.** Examples include legacy `/api/payroll` versus Rust `/api/v1/payroll/runs`, and legacy `/api/contractor-claims` versus Rust `/api/v1/claims`.
3. **The BFF Rust prefix table includes routes that do not exist at those paths in the Rust router**, and omits several legacy feature paths that have no Rust equivalent.
4. **The frontend exposes many feature surfaces beyond the current Rust API**, including attendance, timesheets, fuel usage, machinery operations, machinery supplies, contractor reports, payroll adjustments/allocations, approvals and employee records.
5. **Authentication is split across cookie and localStorage bearer mechanisms**, making migration and security behavior harder to reason about.
6. **The frontend is a dashboard SPA inside one Next.js page**, not a conventional route-per-feature App Router application. Navigation state and permissions determine which feature component is displayed.

This checkpoint identifies source-level wiring and contract gaps. It does not prove that any specific screen is broken in the running application.

## 2. Repository and frontend structure

A recursive tree review of `main-branch` found:
- 1,095 repository tree entries.
- 197 Next.js API `route.ts` files.
- 247 React/TypeScript component files under `src/components`.
- Only two App Router page/layout entry files under `src/app`: `src/app/page.tsx` and `src/app/layout.tsx`.

### 2.1 Application entry and navigation

Inspected:
- `src/app/page.tsx`
- `src/app/layout.tsx`
- `src/components/layout/app-shell.tsx`
- `src/components/layout/sidebar-nav.tsx`

The home page:
- Runs client-side authentication state through `useExpenseStore`.
- Shows the login page when unauthenticated.
- Loads feature pages with `next/dynamic`.
- Passes the active sidebar section into a `SectionContent` switch.
- Renders the selected feature inside a shared `AppShell`.

The sidebar exposes these major sections:
- Dashboard
- Expenses
- Cash & Advances
- Wallets
- Project Cost
- Reports
- Employees
- Payroll
- Contractors
- Timesheets
- Fuel Usage
- Fuel Stock
- Machinery
- Assets
- Inventory
- Approvals
- Settings
- Users

The shell keeps visited sections mounted and hides inactive sections. This preserves state across tab changes but also means feature state and data-fetch lifecycle need explicit review; hidden components can remain mounted.

### 2.2 Localization and layout

The root layout loads the Vazirmatn font and wraps the app in a locale provider, but the root HTML element is authored with `lang="en"`. The existence of Vazirmatn and a locale provider is positive groundwork; it does not prove every screen, PDF, validation message, date or table is fully localized and RTL-correct.

Required follow-up:
- Confirm the locale provider updates document direction and language.
- Audit all feature pages and PDFs for RTL layout, number/date conventions and Dari/Persian translations.
- Avoid treating font inclusion alone as complete localization.

## 3. Critical API routing finding: feature clients bypass the BFF

### 3.1 What the clients currently call

Representative service files inspected:
- `src/services/api.ts`
- `src/services/payroll-api.ts`
- `src/services/inventory-api.ts`
- `src/services/contractor-api.ts`
- `src/services/contractor-financials-api.ts`
- `src/services/asset-api.ts`

These clients set their API base to:

```ts
const API_BASE = "/api";
```

Examples:
- Payroll service calls `/api/payroll`, `/api/payroll/summary`, `/api/payroll/{id}/allocations`, and employee payroll endpoints.
- Inventory service calls `/api/inventory/items` and other `/api/inventory/*` routes.
- Contractor financial service calls `/api/contractor-claims`.
- Contractor/machinery service calls `/api/machinery`, `/api/fuel-usage`, `/api/timesheets` and related legacy endpoints.
- Machinery supplies UI calls the inventory API's machinery-supply client, whose route family is `/api/machinery-supplies`.

The inspected feature clients therefore target Next.js API route handlers directly.

### 3.2 Where the BFF actually lives

Inspected file: `src/app/api/bff/[...path]/route.ts`.

The catch-all is mounted at `/api/bff/*`, not `/api/*`. Its routing logic selects Rust or legacy upstreams based on a prefix table. The reviewed feature clients do not use `/api/bff`.

No client-side use of `/api/bff` was found in the inspected service modules. A repository-wide build/runtime trace was not performed, so this is a source-review finding rather than proof that no external caller ever uses it.

### 3.3 Practical consequence

The presence of Rust implementations for expenses, payroll, inventory, assets, contractors, reports and wallets does not mean the corresponding current UI screens invoke them. The reviewed screens/services continue to call legacy Next.js endpoints with the same business feature names.

This is the central migration-control problem: there is no reliable single source of truth in the frontend that declares whether a feature request is routed to legacy or Rust. The BFF table exists, but the current clients reviewed bypass it.

**Priority:** P0 architectural migration issue. Before moving more business logic, establish one deliberate API client entry point and an explicit route ownership map.

## 4. Authentication integration

Inspected:
- `src/app/api/auth/login/route.ts`
- `src/app/api/auth/me/route.ts`
- `src/app/api/auth/permissions/route.ts`
- `src/lib/bff-auth.ts`
- `src/services/api.ts`
- `src/hooks/use-expense-store.ts`

### 4.1 Current split

- Login route calls Rust `/api/v1/auth/login`.
- Rust issues HttpOnly `yl_at` and `yl_rt` cookies.
- The Next.js login handler also mints a legacy JWT and returns it as `data.token`, setting the legacy `auth_token` cookie for transition-era compatibility.
- The client API helper stores/reads `auth_token` through browser `localStorage` and attaches it as a Bearer token to feature requests.
- `/api/auth/me` proxies to Rust using the HttpOnly `yl_at` cookie.
- `/api/auth/permissions` is a legacy Next.js handler using legacy authentication and permission services.

### 4.2 Integration risks

- Identity/session truth and feature authorization are split between Rust and legacy Next.js.
- A permission shown in the Rust `/me` response may not be identical to the permission calculation used by a legacy route.
- Browser-readable localStorage bearer tokens have a different exposure profile from HttpOnly cookies.
- Logout and refresh behavior must revoke both auth domains consistently while legacy routes remain active.
- The user object returned by the Rust `/me` adapter uses the email as the display name in the inspected code, which is a UI data-quality limitation until a proper name field is exposed.

This finding complements Checkpoint 2's token lifecycle review. It should be addressed as one coordinated auth migration, not as isolated frontend cleanup.

## 5. BFF route table versus Rust route registry

### 5.1 Prefix table currently configured in BFF

The BFF Rust prefix list contains:
- `/wallets`
- `/auth`
- `/me`
- `/expenses`
- `/payroll`
- `/inventory`
- `/assets`
- `/reports`
- `/contractors`
- `/employees`
- `/loans`
- `/reimbursement`
- `/machinery`
- `/settings`
- `/backup`
- `/sync`

The matcher uses `pathSegments.startsWith(prefix)`, rather than exact path-segment matching. This can classify a path such as `/expenses-archive` as a Rust route merely because it begins with `/expenses`. Use segment-aware matching (exact prefix or prefix followed by `/`) and tests.

### 5.2 Rust route registry reality

Inspected file: `backend/crates/api/src/routes/mod.rs`.

The Rust router mounts these route families:
- Auth and health
- Company, projects, cost centers, budgets
- Accounts, fiscal years, periods, journals
- Expenses and payments
- Wallets
- Contractors, contracts, contractor advances, claims
- Payroll employees, payroll runs, payroll payments
- Suppliers, purchase orders, goods receipts, supplier invoices
- Inventory items, warehouses, moves, issues, adjustments and on-hand
- Fixed assets, depreciation and disposal
- Financial reports and subledger reconciliations

### 5.3 Prefix mismatch examples

| Path/prefix in frontend or BFF | Rust route registry | Finding |
|---|---|---|
| `/expenses` | `/expenses` | Rust endpoint family exists; inspected UI still calls legacy `/api/expenses` |
| `/payroll` | `/payroll/runs`, `/payroll/employees`, `/payroll/payments` | Contract mismatch: legacy UI calls `/api/payroll`; Rust expects `/payroll/runs` for run list/create |
| `/inventory` | `/inventory/items`, `/inventory/warehouses`, `/inventory/moves`, `/inventory/issues` | Partial overlap; route semantics and DTOs differ |
| `/assets` | `/assets`, categories, register, depreciation, disposal | Partial overlap; must compare endpoint-by-endpoint |
| `/contractors` | `/contractors`, `/contracts`, `/contractors/advances` | Partial overlap; claims are `/claims` in Rust, not `/contractor-claims` |
| `/employees` | `/payroll/employees` | No matching root `/employees` route in inspected Rust registry |
| `/machinery` | No machinery route module mounted in inspected Rust registry | Would not resolve to a Rust machinery route |
| `/loans`, `/reimbursement`, `/settings`, `/backup`, `/sync`, `/me` | No matching business route families in inspected registry (auth uses `/auth/me`) | Prefix table points these to Rust without corresponding route paths |
| `/contractor-claims` | `/claims` | Frontend legacy route name differs from Rust route name |
| `/machinery-supplies` | No Rust route family | Legacy-only in audited API surface |
| `/timesheets`, `/fuel-usage`, `/fuel-transactions` | No corresponding Rust route families | Legacy-only in audited Rust router |

Important: these mismatches matter if requests are sent through the BFF. The inspected feature clients currently bypass the BFF and call legacy routes, so they do not necessarily experience the BFF 404 today.

## 6. Feature screen to API ownership matrix

The following matrix is based on inspected page/service/route source. "Legacy Next API" means the UI service calls a direct `/api/*` route whose implementation is in `src/app/api`. "Rust available" means a related Rust route exists; it does not imply the UI uses it.

| UI feature | Frontend evidence | Current API path / owner | Rust equivalent | Status |
|---|---|---|---|---|
| Dashboard | `dashboard-page.tsx` | Mix of feature service calls | Rust summary/report endpoints exist | Mixed/legacy-oriented; exact widget-by-widget mapping needed |
| Expenses | `expense-page.tsx`, main API service | `/api/expenses` Next route | `/expenses` | UI still uses legacy API |
| Employees | `employee-page.tsx`, employee store | `/api/employees` and related routes | `/payroll/employees` only | Broad legacy feature surface; Rust employee contract incomplete |
| Payroll | `payroll-page.tsx`, `payroll-api.ts` | `/api/payroll`, `/api/payroll/summary`, adjustments, allocations, payments | `/payroll/runs`, `/payroll/summary`, `/payroll/payments` | Contract mismatch; current UI uses legacy |
| Contractors | contractor page/store/financial service | `/api/contractors`, `/api/contracts`, `/api/contractor-claims`, `/api/contractor-advances`, `/api/contractor-payments` | `/contractors`, `/contracts`, `/claims`, `/contractors/advances`, generic `/payments` | Partial Rust feature parity; route names and DTOs differ |
| Timesheets | timesheet page / contractor API | `/api/timesheets` | No route family | Legacy only in audited Rust router |
| Fuel usage/stock | fuel pages / contractor and asset APIs | `/api/fuel-usage`, `/api/fuel-transactions`, `/api/fuel-containers` | No corresponding Rust route family | Legacy only in audited Rust router |
| Machinery | machinery page/store | `/api/machinery` and nested assignments/logs/downtime/rates | No route family | Legacy only in audited Rust router |
| Machinery supplies | machinery supplies tab and inventory service | `/api/machinery-supplies`, installations, settlements, reports | No route family | Legacy only in audited Rust router |
| Inventory | inventory page / `inventory-api.ts` | `/api/inventory/*` | `/inventory/items`, warehouses, moves, issues, adjustments | Partial Rust parity; UI currently legacy |
| Assets | assets page / `asset-api.ts` | `/api/assets`, asset logs, maintenance | `/assets`, depreciation and disposal | Partial Rust parity; legacy operational asset-log/maintenance features remain |
| Reports | reports page with specialized tabs | Legacy specialized report endpoints | Rust financial reports/reconciliations | Parallel report surfaces; no verified UI migration |
| Wallets | wallet page | `/api/wallets` | `/wallets` | Rust endpoint family exists; inspect UI service and DTO parity before cutover |
| Approvals | approvals page | `/api/approvals` | No general approvals route family in inspected Rust registry | Legacy only |
| Settings/users | settings and users pages | `/api/settings`, `/api/users` | Company/auth/project foundations only | Legacy-only or partial; no direct route parity established |
| Cash & advances | cash advance page | cash transactions and employee/contractor advances APIs | Generic payments/wallets/contractor advances | Domain-specific workflow parity not established |
| Project Cost | project-cost page | `/api/project-cost` and summary | `/reports/project-pnl`, budgets and dimensions | Related Rust reporting exists; no direct contract parity established |

## 7. Screen-level findings

### 7.1 Payroll

The payroll screen is a substantial UI with list filters, row details, adjustments, allocations, bulk approval, payment reconciliation and export. Its service calls legacy endpoints such as `/payroll`, `/payroll/reconcile-payments`, and employee payroll paths.

The Rust payroll API instead exposes payroll runs under `/payroll/runs`, line patches under `/payroll/runs/{id}/lines/{line_id}`, and separate approve/post/reverse operations. This is not a drop-in route replacement. A typed adapter and explicit UI workflow decision are required.

### 7.2 Inventory and machinery supplies

The inventory screen imports and embeds `MachinerySuppliesTab`. That tab is a developed UI with supply ledger, installation and settlement sub-tabs, plus inventory items, warehouses, machinery, contractors and contractor financial services.

The tab uses `machinery-supplies` service endpoints. The Rust router has generic inventory movements but no machinery-supplies, installation or contractor-settlement route family. Therefore the screen's detailed machinery consumable workflow remains on legacy Next.js services.

### 7.3 Contractor claims

The contractor claims UI uses `/api/contractor-claims`, while the Rust backend calls the equivalent family `/claims`. The UI supports timesheet-based claims and manual/schedule-based claims, according to the legacy route schema. The Rust API DTO and lifecycle must be compared field-by-field before any routing change.

### 7.4 Machinery operations

The machinery screen includes assignments, daily logs, downtime, rates, fuel variance, timesheets and supplies. The audited Rust router does not mount a machinery module. A BFF prefix of `/machinery` cannot substitute for implementing the missing Rust endpoints.

### 7.5 Reports

The UI's reports page is composed of specialized tabs for expenses, contractors, contractor finance, contractor operations, employees, machinery, fuel and project costs. The Rust backend exposes a separate accounting-oriented report set (trial balance, income statement, balance sheet, project P&L, general ledger, KPIs and subledger reconciliation). These are complementary but not equivalent report catalogs. Migration needs a report-by-report mapping, not a broad `/reports` prefix switch.

## 8. Prioritized findings

### P0 — migration and security architecture

1. **One API entry point is not actually in use.** Feature clients call `/api/*`, not the `/api/bff/*` smart router. The route migration policy is therefore disconnected from most feature request paths.
2. **Split authentication model.** Rust cookie sessions coexist with a legacy JWT in localStorage and legacy Next.js permission middleware. Define one supported transition strategy and remove duplicated auth state deliberately.
3. **No verified route-contract parity for major screens.** Payroll, claims, inventory, assets and reports have differing route shapes/DTOs. Do not switch broad prefixes until endpoint parity and integration tests exist.

### P1 — BFF correctness and feature parity

4. Replace `startsWith(prefix)` with segment-aware matching.
5. Remove or correct BFF Rust prefixes that have no matching Rust route paths, including `/employees`, `/machinery`, `/loans`, `/reimbursement`, `/settings`, `/backup`, `/sync`, and `/me` as currently listed.
6. Add deliberate mappings for Rust `/claims` versus legacy `/contractor-claims`, and decide whether machinery supplies, timesheets, fuel and operations are migrated or remain legacy.
7. Compare frontend permission names and payload envelopes against Rust authorization and response DTOs.
8. Create a feature-level endpoint ownership registry with one owner per endpoint: Rust, legacy Next.js, or intentionally shared/read-only.

### P2 — UI and quality

9. Audit SPA keep-alive behavior for stale data and subscriptions when feature components remain mounted while hidden.
10. Verify document language/direction and complete Dari/Persian localization across pages and generated PDFs.
11. Add end-to-end tests that exercise the actual screen-to-route path, not only backend handler tests.

## 9. Recommended integration target

Do not perform a broad rewrite or flip all route prefixes. Establish a controlled API migration boundary first.

Recommended sequence:

1. **Inventory the endpoint contracts:** list every UI service method, HTTP method, URL, request schema, response schema, permissions, and current handler owner.
2. **Choose one frontend API gateway:** migrate feature services to one same-origin API path (either a deliberate BFF URL or stable Next API proxy routes); avoid some services bypassing the gateway.
3. **Create explicit route ownership:** each endpoint must be marked `legacy`, `rust`, or `shared`; do not infer ownership from a broad prefix.
4. **Build adapters for route/DTO differences:** e.g. legacy payroll `/payroll` to Rust `/payroll/runs`; legacy `/contractor-claims` to Rust `/claims`.
5. **Migrate one vertical slice at a time:** choose a bounded workflow, preserve UI behavior, add contract tests, then route that slice to Rust.
6. **Unify authentication and permissions:** avoid simultaneous client-managed bearer tokens and server-managed cookie session semantics once legacy routes are retired.
7. **Add browser-level integration tests:** login, list, create draft, approve/post, reverse, and verify report/subledger state for each migrated workflow.
8. **Retire legacy handlers only after parity and reconciliation evidence** is accepted.

Suggested first vertical slice: **expenses**, because both backends have an expenses route family and the workflow is narrower than payroll or contractor claims. Before cutover, compare create/list/detail/reverse semantics, attachment behavior, wallet/cash effects, approval behavior, permission names, and project scoping.

## 10. Files reviewed

Frontend:
- `src/app/page.tsx`
- `src/app/layout.tsx`
- `src/components/layout/app-shell.tsx`
- `src/components/layout/sidebar-nav.tsx`
- `src/components/dashboard/dashboard-page.tsx`
- `src/components/payroll/payroll-page.tsx`
- `src/components/payroll/payroll-generate-dialog.tsx`
- `src/components/inventory/inventory-page.tsx`
- `src/components/machinery/machinery-page.tsx`
- `src/components/machinery/machinery-supplies-tab.tsx`
- `src/components/contractor/contractor-claims-tab.tsx`
- `src/components/contractor/contractor-supplies-tab.tsx`
- `src/components/reports/reports-page.tsx`
- `src/services/api.ts`
- `src/services/payroll-api.ts`
- `src/services/inventory-api.ts`
- `src/services/contractor-api.ts`
- `src/services/contractor-financials-api.ts`
- `src/services/asset-api.ts`
- `src/hooks/use-expense-store.ts`
- `src/hooks/use-employee-store.ts`
- `src/hooks/use-contractor-store.ts`
- `src/hooks/use-machinery-store.ts`
- `src/lib/bff-auth.ts`

API/auth:
- `src/app/api/bff/[...path]/route.ts`
- `src/app/api/auth/login/route.ts`
- `src/app/api/auth/me/route.ts`
- `src/app/api/auth/permissions/route.ts`
- Representative legacy handlers: expenses, payroll, attendance, inventory transactions, contractor claims, machinery and machinery supplies.

Rust:
- `backend/crates/api/src/routes/mod.rs`

## 11. Verification limitations

- No Next.js build, typecheck, lint, browser test, API call, Rust test or database test was executed.
- Static source evidence is used to classify route wiring.
- The 197 route count is based on the recursive Git tree at the audited branch.
- A route being present does not prove it is used by the UI; a route not present in the inspected Rust router does not prove no related Rust logic exists elsewhere, only that no route was mounted for that feature in the registry reviewed.
- The BFF may have external or uninspected callers; no in-repository use was found in the feature service modules reviewed.
- All conclusions apply to `main-branch` at the time of this audit.

---

**Checkpoint 4 conclusion:** YakLedger has a broad, mature-looking legacy UI/API surface and a growing Rust accounting backend, but the migration boundary is not yet consistently wired. The immediate next engineering task should not be another large feature implementation. It should be a verified endpoint ownership and contract map, followed by a single vertical-slice migration through one API gateway.
