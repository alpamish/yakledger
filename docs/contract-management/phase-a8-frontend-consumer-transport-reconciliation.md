# Phase A8 — frontend consumer and API transport reconciliation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source inspection only; A8 HOLD / Phase B FROZEN.

## 1. Scope and evidence boundary

This pass inspected the current branch's frontend service-client modules, selected page-level imports, and the repository's test directory inventory. It answers a critical cutover question: a Rust endpoint or BFF route existing does not mean the active frontend consumes it. It is a targeted consumer/transport map, not a complete AST-derived import graph for every component and hook. The listed service files are active consumer boundaries because current page components import them directly.

## 2. Page-to-service consumer evidence

| Frontend page/component | Imported service client(s) | Evidence blob SHA |
|---|---|---|
| `src/components/approvals/approvals-page.tsx` | `@/services/api` (`approvalsApi`, `expensesApi`) | `b551e6e0bb03c824c3497516d146b62436904d8e` |
| `src/components/inventory/inventory-page.tsx` | `@/services/contractor-api` (`machineryApi`, `contractorsApi`); inventory child tabs/dialogs are separate consumers | `dcd7099fbac255191f3226c7cb1f5d37444e24a3` |
| `src/components/wallet/wallets-page.tsx` | `@/services/wallet-api` (wallet); `@/services/api` (employee lookups) | `565c81c2530d6094374af16b56cd12fb95584ac4` |
| `src/components/reports/reports-page.tsx` | `@/services/settings-api`; report tabs are separate consumers | `159e1f47e86c9c2c2e09b73c8e55cec08c8b3946` |
| `src/components/settings/settings-page.tsx` | `@/services/settings`, `@/services/sync-api`, `@/services/backup` | `b1affa66ce0466db527b50c258638c225cebb944` |
| `src/components/employee/employee-page.tsx` | `@/services/employee-api`, `@/services/settings-api` | `d40a4e9c7a5e2ce9cddc91ecfc765a1fc20486e1` |
| `src/components/payroll/payroll-page.tsx` | `@/services/payroll-api`, `@/services/wallet-api` | `fee903bdb8aa5028597e6f9ba5f0867c43cb56a0` |
| `src/components/machinery/machinery-page.tsx` | `@/services/contractor-api` (`contractorsApi`, `machineryApi`); nested tabs include operations and supply clients | `84ceb1feacd4036c45ca3ee446ed182c1d6bbd4c` |
| `src/components/fuel/fuel-page.tsx` | `@/services/asset-api` (`fuelApi`), settings | `221803909eacec95cf4e027fbb2d5f12d865d2dd` |
| `src/components/contractor/contractor-page.tsx` | contractor store and profile components; full profile tabs use separate contractor service clients | `5d7e3d088efea54397735a1a98fad5ab282dcea2` |
| `src/components/expense/expense-page.tsx` | expense store and expense query hooks; not a single direct service client | `75257494dc2bf3e0ce69886066586cdff5dcf4f7` |
| `src/components/cash-advance/cash-advance-page.tsx` | composed wallet/advance/loan child components; nested consumers must be traced individually | `6abb879baa36f5f57e5bc20f89d20a4b54db86cd` |

## 3. Service-client transport inventory

| Service client | Transport and route-family evidence | Blob SHA |
|---|---|---|
| `src/services/api.ts` | `API_BASE = /api`; generic requests use direct legacy `/api/*`. It also contains selected explicit `/api/bff/*` calls for refresh, admin, projects, cost centers and expense upload. | `40448bc3c5750a870e1bc0a53bba7f7553eafce5` |
| `src/services/contract-api.ts` | Direct `/api/contracts*` including contract rates and variations. | `97c8621cbc7377fa21bc855748fe411285f14e25` |
| `src/services/contractor-api.ts` | Direct `/api/*` helper; contractor, machinery, timesheet and fuel-usage methods; direct machinery upload and fuel-analysis PDF. | `3f6589753f19b02b5452ad0f60fa2195cb57491b` |
| `src/services/employee-api.ts` | Direct `/api/employees/*`, salary history, contracts, documents, leave, assignments, payroll, financial summary, statement, alerts, audit and leave types. | `428d1d677f2b8ea21f2188a51241dd0a31689217` |
| `src/services/inventory-api.ts` | Direct `/api/inventory/*` request helper; inventory master, movement and alert DTO/client contract. | `45dfaf60cfe3c79ed918cd2946a69e94420d68f9` |
| `src/services/machinery-ops-api.ts` | Direct `/api/machinery/:id/assignments`, daily logs, downtime and fuel variance. | `222419d858c34bf71fe7c20be6ee2b5fbf323642` |
| `src/services/payroll-api.ts` | Direct `/api/payroll*` and `/api/employees/:id/payroll`, including approval, payment, allocation, export and adjustment operations. | `dc513bcc383a0105f9e013aed656ed537a2425c1` |
| `src/services/wallet-api.ts` | Explicit BFF transport: `API_BASE = /api/bff`; cookie-authenticated Rust wallet endpoints and response adaptation. | `57b532c33c7579159a150fa8c9156d6c54c21873` |
| `src/services/settings-api.ts` | Direct `/api/settings`. | `5ea730e7c95412ca9894d1abdd5eec12216615b4` |
| `src/services/sync-api.ts` | Direct `/api/sync` GET and POST. | `edf99d0e93117972843eb1eb791cad8b89146ab0` |
| `src/services/asset-api.ts` | Direct `/api/*` helper for assets, asset logs, fuel transactions/containers and maintenance; direct asset upload. | `a674a79f80d7388bc141b0593a698487c513a99e` |
| `src/services/contractor-financials-api.ts` | Direct `/api/contractor-claims*`, advances, payments, allocations, reversals, ledger and outstanding. | `afaa1df57eafb0d78cc710a341fd8469d84ff360` |
| `src/services/contractor-reports-api.ts` | Direct `/api/contractors/reports/*` and `/api/contractor-ops-reports/*`. | `e8d5a42af891dd6abd85fd9e3f7c886a3e7c251a` |
| `src/services/contractor-compliance-api.ts` | Direct `/api/contractors/:id/*` compliance, lifecycle, contacts, bank accounts, documents and `/api/payment-authorizations*`. | `7f0c678f793a81a738f3cc6beeec8cdd918ae3b3` |
| `src/services/reimbursement-api.ts` | Direct `/api/employees/:id/reimbursements`. | `dd5d2ac9c6e1867419a1d504e1512b311d5aebf4` |
| `src/services/loans-api.ts` | Direct `/api/loans*`. | `703f3582804f5c51497c77bff5a1862426808983` |
| `src/services/backup.ts` | Direct `/api/backup`. | `aa74f4002273363f335212208206d84fe6d20382` |

## 4. Findings affecting cutover and security

1. **The active frontend is still mixed-transport.** Wallets use the BFF/Rust adapter, while payroll, employees, contracts, contractor financials/compliance, machinery operations, fuel/assets, inventory, settings, sync and backup have direct legacy service clients in the inspected modules.
2. **The BFF catch-all is not a transparent migration for these direct paths.** A direct `/api/contracts` or `/api/payroll` request does not become `/api/bff/contracts` or `/api/bff/payroll`. Any cutover must change the relevant client deliberately and provide a tested adapter.
3. **Service-client presence does not prove every method is consumed by a mounted screen.** The page import evidence above proves several active entry points; the complete nested import graph (tabs, hooks, dialogs, stores, exports and PDFs) remains to be mechanically reconciled before claiming complete frontend coverage.
4. **A Rust route prefix match is insufficient.** For each operation, reconcile HTTP method, path, query/body shape, response envelope, status/error behavior, authentication, authorization, project scope, idempotency and side effects.
5. **Potential stale/direct clients remain a separate review item.** Search for duplicate client helpers, direct `fetch('/api')` calls outside service modules, raw uploads/downloads, export endpoints and browser-only localStorage token use before any cutover.

## 5. Test inventory and evidence gaps

Current test directory inventory contains API tests for approvals, attendance, backup, cash advances, contracts, contractor compliance/financials/reports, employees, expenses, fuel, HR, inventory, loans, machinery, payroll, project cost, reimbursements, stock, timesheets, uploads, visibility and wallets. Service tests include API refresh/auth, company and employee wallets, cost centers/projects, inventory, settings import, machinery supplies, stock and wallet service. Browser acceptance currently has one `tests/e2e/browser-acceptance.spec.ts` file; it is not evidence of comprehensive browser coverage for every legacy screen and operation.

Important consequences:
- Existing domain tests do not establish that the currently mounted UI uses the tested endpoint.
- Existing BFF/Rust tests do not protect direct legacy `/api/*` clients.
- No dedicated tests were identified in the inspected API directory for record-access grant list/revoke, payment-authorizations lifecycle, asset-log lifecycle, or maintenance atomicity.
- The BFF fallback-auth mismatch and refresh-token JSON exposure documented in the legacy security review need dedicated route-level tests; a helper unit test alone is insufficient.
- Browser coverage must include the actual pages and child tabs listed above, not only login/navigation smoke tests.

No tests were executed in this pass. The directory inventory and selected source files were inspected only.

## 6. Required remaining Phase A work

1. Complete a repository-wide import/use graph from every service client to mounted page, child tab, hook, store, modal, PDF/export and upload/download consumer.
2. Enumerate every direct `fetch('/api…')` or axios-style call outside service modules; classify route, method and caller.
3. Build a method-level legacy-to-BFF/Rust contract matrix, explicitly marking no Rust equivalent, partial parity, adapter required, or verified parity.
4. Map every active consumer method to an API/service/browser test, including missing negative scope and zero-side-effect assertions.
5. Reconcile browser acceptance coverage by feature and workflow, with no claims beyond the inspected test source.
6. Update the A3 preserve/replace/defer/unsupported matrix where the consumer evidence changes a disposition.

## 7. Explicit non-actions

No runtime code, tests, migrations, workflows, database, uploaded file, production data or legacy data was changed. No tests or CI were run. This artifact does not authorize cutover or Phase B implementation.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 8. BFF route registry versus active legacy clients

Current `src/lib/bff-routing.ts` blob SHA `4d6b825b580004005e95b28f88ec9f64a7a2a010` registers Rust prefixes for wallets, auth, AI, accounts, assets, claims, company, contracts, cost centers, contractors, expenses, goods receipts, inventory, journals, payments, payroll, projects, purchase orders, reports, supplier invoices and suppliers. The routing unit test checks segment-boundary matching and verifies every registered prefix has an Axum route; it also explicitly asserts that legacy aliases including `/employees`, `/loans`, `/machinery`, `/backup` and `/sync` are not Rust routes.

The client transport inventory above shows that several route families with a Rust BFF registration (notably contracts, contractors, assets, inventory and payroll) are still called directly at `/api/*` by the inspected legacy service clients. This is a migration-adoption gap, not evidence that the BFF route itself is broken. Conversely, employees, machinery, loans, backup, sync, reimbursements, contractor-claims/payments and several legacy-only route families have no matching Rust BFF prefix in the registry and cannot be switched by a path rewrite alone.

## 9. Browser acceptance scope revalidation

Current `tests/e2e/browser-acceptance.spec.ts` blob SHA `41734cf9a28eff42e7edfe90429c8816c8c43464` contains 13 Playwright tests. They cover unauthenticated sign-in, HttpOnly session persistence, project-viewer and tenant isolation, refresh rotation, project expense WARN/STOP/IGNORE, budget/expense permission checks, cost-center hierarchy, logout, project creation/membership revocation and legacy AppSettings import into Rust.

This is meaningful browser evidence for the Rust project/finance/settings migration slice. It is not broad browser acceptance for the still-direct legacy screens: employee/HR, payroll, contractor contracts/claims/payments/compliance, machinery assignments/logs/downtime, fuel containers/usage, inventory movements/valuation, maintenance, approvals, record access, backup/restore, exports/PDFs and private uploads. No claim of complete feature-level browser coverage is made.

Existing `tests/lib/bff-routing.test.ts` blob SHA `fc9d3d0d57025efa34673c0185d985909427bf2f` verifies route-prefix boundary and Axum-registration consistency. `tests/lib/auth-middleware.test.ts` blob SHA `e8fbb2efe30af50887ff9ada13fcec83c666117b` exercises canonical Rust session and legacy identity enforcement. `tests/services/api-refresh.test.ts` was inspected as refresh behavior coverage. These source tests do not replace an integration test of the actual BFF-to-legacy fallback path; the known cookie/header contract mismatch remains a separately documented P0 source-level blocker and was not runtime-reproduced here.


## 10. Nested consumer and direct-fetch spot-check (current source)

A targeted scan of 25 nested UI component files confirms the following additional consumer paths. This is a bounded spot-check, not the complete 172-file non-UI/PDF component-and-hook set.

| Consumer | Observed imports or direct fetch | Blob SHA |
|---|---|---|
| `src/components/ai/ai-chat-widget.tsx` | Direct `/api/bff/ai*` requests; AI uses BFF rather than legacy direct API. | `0e28bd9869af46240c0fbe9ed176af17db28aeff` |
| `src/components/asset-logs/asset-log-form.tsx` | `asset-api` assets/log clients, employee lookup via `api.ts`, asset store. | `77af9a2b24c8cec87fbb791d4e52b4fc845d5223` |
| `src/components/assets/asset-dashboard-widgets.tsx` | `assetsApi`, `fuelApi`, `maintenanceApi` from direct legacy `asset-api.ts`. | `e3688fce7440d69e9b329ce07fadef647063c221` |
| `src/components/assets/asset-detail-page.tsx` | Asset, maintenance, asset-log and fuel clients from `asset-api.ts`. | `133bd73c7a5337887bfd22e89e6914b47ba94be5` |
| `src/components/assets/asset-form.tsx` | Asset API, employee lookup and wallet API (mixed legacy/BFF). | `1d7707663a937834d6759b2d44784d675056d35f` |
| `src/components/attendance/attendance-panel.tsx` | `attendanceApi` and employee lookups from direct legacy `api.ts`. | `8b3ce5033137e485218b17055af0f493cba978ce` |
| `src/components/attendance/attendance-records-tab.tsx`; `bulk-attendance-dialog.tsx` | Both import direct legacy `attendanceApi`. | `b72b53085aab98b8e2b3457d76e49c1ace7d61db`; `ed93c38ac5690cb02b6ac95972a843650b287d92` |
| `src/components/cash-advance/advance-form.tsx` | Legacy cash-advance/employee APIs plus BFF wallet API. | `ec30c942c6a168bb5fcdbad793b58ec2e2f5b174` |
| `src/components/cash-advance/loans-tab.tsx` | Direct legacy `loansApi` and employee lookups. | `b5091b1642595766633f23850aa8e9666759ada6` |
| `src/components/contractor/contractor-contracts-tab.tsx` | `contractsApi` direct `/api/contracts*`. | `2447a6c4ff6a658c1f94ccae90deaae5aeab86fd` |
| `src/components/machinery/machinery-supplies-tab.tsx` | Direct legacy machinery/contractor APIs and contractor-financials API. | `351e9fef82785a06c517944ea54234d8295fa066` |
| `src/components/employee/employee-hr-profile.tsx` | Employee API plus direct raw fetch to `/api/employees/:id/contracts/upload` and `/documents/upload`. | `76a15c4cc6a77868a623107a9021ec206055df54` |
| `src/components/employee/employee-records-tabs.tsx` | Employee API plus the same direct contract/document upload paths. | `b5eb01f37eddf555faf3d8d60d28f6d909e57ff7` |
| `src/components/expense/reimburse-dialog.tsx` | Reimbursement API (legacy direct) plus BFF wallet API. | `666ffb6c7816ad64adbb1758a419bb2c5b6570b9` |
| `src/components/settings/settings-center.tsx` | Direct raw fetch to BFF company-settings domain routes. | `4a33901466200ceac78757ce465a5e595d5a3fa4` |
| `src/components/payroll/payroll-actions.tsx` | Payroll legacy client plus BFF wallet client. | `7c87fc8e8aad9bcfcc5051e7457add8bdcd83e3b` |

The scan surfaced raw direct-fetch call sites that a service-client-only inventory would miss, especially employee contract/document uploads and Settings Center domain routes. It also confirms several screens deliberately compose legacy operational APIs with Rust wallet APIs. Those mixed screens need method-level authorization, error-envelope and side-effect tests on both sides of the boundary.

The remaining work is still to complete the full import/use graph and direct-fetch scan across all components, hooks, stores, PDF/export and upload/download flows; no claim of exhaustive frontend coverage is made. Tests were inspected, not run.


## 11. Hook/store consumer graph evidence

| Store/hook | Service dependency | Blob SHA |
|---|---|---|
| `src/hooks/use-asset-store.ts` | `assetsApi`, `fuelApi`, `maintenanceApi`, `assetLogApi` from legacy `asset-api.ts`. | `9a9d43d7e016cbafe4796b4952b0217b3e5ea913` |
| `src/hooks/use-contractor-store.ts` | `contractorsApi`, `timesheetsApi`, `fuelUsageApi`, `machineryApi` from legacy `contractor-api.ts`. | `cda2f53e5a766d3981beb73847a8fb5307696d24` |
| `src/hooks/use-employee-store.ts` | `employeesApi` from legacy `employee-api.ts`. | `193b8f7a7988cae7a3654037fdd61fae6e9ced83` |
| `src/hooks/use-expense-query.ts` | `expensesApi` from legacy `api.ts` and expense store. | `ee235446394cc9c81c4cda7def137f4d2a90be4a` |
| `src/hooks/use-expense-store.ts` | Legacy `authApi` and `expensesApi`; browser token management. | `95ad526584bceadee1b9a013803c5d1791c7a5d2` |
| `src/hooks/use-machinery-store.ts` | `machineryApi` from legacy `contractor-api.ts`. | `f74116518f059c71f2e1c2019098606373dc6392` |

These store-level dependencies show that page-level imports alone understate the breadth of legacy transport: stores mediate the core asset, contractor, employee, expense and machinery screens. Their consumers must be traced to all calling pages before replacing a store or changing its API adapter.

## 12. Reports, PDF and raw fetch consumer spot-check

| Consumer | Observed transport | Blob SHA |
|---|---|---|
| `src/components/reports/contractor-reports-tab.tsx` | Legacy contractor, timesheet, fuel-usage and machinery clients. | `f0cb9fc52ff4edce596e02b9370b372939c6df5c` |
| `src/components/reports/contractor-finance-reports-tab.tsx` | Legacy contractor client plus `contractor-reports-api.ts`. | `51920a6409b77fe43e6796c1dce1c2e0bf4c4694` |
| `src/components/reports/contractor-ops-reports-tab.tsx` | Legacy contractor report client plus machinery-ops client. | `79272c355a37dc419e5a68774cc5d0e612b8d312` |
| `src/components/reports/employee-reports-tab.tsx` | Legacy employee and cash-advance clients. | `44b25b3795709eae15f6fd45d7847b6750e380fa` |
| `src/components/reports/fuel-reports-tab.tsx` | Legacy asset fuel and contractor fuel-usage clients. | `add4ac420802482fd8c05ea211f36a500e2a2817` |
| `src/components/reports/machinery-reports-tab.tsx` | Legacy contractor and machinery clients. | `31543de88179e7d625642a4cc115b3d7bf3e9ecd` |
| `src/components/reports/project-cost-reports-tab.tsx` | Raw direct `fetch('/api/project-cost/summary')`, outside the shared service-client inventory. | `6c963de11f54500a2cdba8ad601b442964f76870` |
| `src/components/pdf/pdf-download-button.tsx`, `pdf-preview-modal.tsx` | Settings metadata is loaded through legacy settings client; PDF content is generated/rendered client-side by feature-specific components. | `a664a7f7955ae6decb073ec1104a02c5c9e7e3f8`; `30841e57bf04be4d088a649f98499b1957b4392e` |

The project-cost reports tab confirms at least one additional raw legacy fetch outside the service modules. PDF generation is spread across feature-specific documents and preview/download components; the actual data source, permission check and export scope must be traced per PDF rather than assuming the PDF component itself is the authorization boundary.

The combined targeted spot-check now covers 41 selected UI/hook/report/PDF-adjacent files plus the service clients and selected pages listed above. It is not a full 172-file import/use graph and does not exhaustively inspect all dialogs, PDF document components, upload/download handlers or dynamic fetch construction. No tests were executed.
