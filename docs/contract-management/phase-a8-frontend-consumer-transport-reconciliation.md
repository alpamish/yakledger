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


## 13. Additional nested workflow consumer evidence (continued Phase A scan)

The follow-on inspection expanded the selected nested consumer set beyond the earlier 41-file sample. It remains a targeted source inspection, not an exhaustive import graph or runtime verification.

### Asset and attendance workflows

| Consumer | Evidence observed | Blob SHA |
|---|---|---|
| `src/components/asset-logs/asset-logs-page.tsx` | Reads and mutates through `useAssetStore`; also imports legacy `assetsApi`, settings metadata, and client-generated PDF export. | `85167a695634bd70a42c611d62195711c86707c5` |
| `src/components/assets/asset-form-page.tsx`, `asset-table.tsx`, `assets-list-page.tsx`, `assets-page.tsx` | Form/list/table/page composition is store-mediated; list exports PDF client-side. | `8b643badc7c04ae7c9f0cc6324fbf93f704620de`; `581873e1bc7f61c007b641e99b7f7356322e1f28`; `3278de2526acedd81ba2cc027ef22e2ce075f39e`; `e02f6b59a76baee1324e396294f698f45ea5be4a` |
| `src/components/attendance/attendance-day-editor.tsx`, `attendance-roster.tsx` | Direct `attendanceApi` from legacy `services/api`; these nested editor/roster paths add to the previously inspected attendance panel/records/dialog consumers. | `ddb6e8d4a4c87319669b96eef5addc94c3916bee`; `ea0547180be68c0c3696dd1d96e7d85baba77a36` |
| `src/components/attendance/attendance-calendar.tsx`, `attendance-status-control.tsx` | Presentational/date/status controls; no service client import observed in these files. | `6ece3ccede3ddfe64cdb4cf671ffd5aa462c48dd`; `68500ea6620853d7b3cad9ed4973968e8d52d2db` |

### Cash advance and employee wallet workflows

| Consumer | Evidence observed | Blob SHA |
|---|---|---|
| `advance-form.tsx` | Mixed legacy cash-advance/employee API and BFF wallet API. | `ec30c942c6a168bb5fcdbad793b58ec2e2f5b174` |
| `advance-edit-dialog.tsx` | Mixed legacy cash-advance and BFF wallet clients. | `fa2ebf96a4144bccb00954187aa7d363631b570e` |
| `employee-wallet-detail.tsx`, `ledger-view.tsx`, `wallet-cards.tsx`, `transactions-list.tsx` | Direct legacy cash-advance reads remain in wallet detail, ledger, cards and transaction views. | `0c841bf6afefa6d2f9beeb168ced8122c069ac3e`; `05f321bd8af97bf8c4e4c048f0c4917270485023`; `bf2c91fb6ae65562543e232cf7aa34df28b192b5`; `7b01ced15e1e4b13ee32deb8ee475d344895d71f` |
| `return-form.tsx`, `transfer-form.tsx` | Direct legacy cash-advance and employee API mutations. | `8d3c035d1b7ba4a81e5ad1135548b309ff2c0a59`; `55e9964e694a6e7533d61c0bc77945894d293866` |
| `transfer-to-wallet-dialog.tsx` | Explicitly mixes legacy cash-advance and BFF wallet clients. | `6d3506161ab8851ca1f5735553effa51b87fb0f4` |
| `cash-advance-page.tsx` | Composes the above nested workflow surfaces; it does not itself establish a transport migration. | `6abb879baa36f5f57e5bc20f89d20a4b54db86cd` |

### Contractor, claims, compliance and document workflows

| Consumer | Evidence observed | Blob SHA |
|---|---|---|
| `contractor-claims-tab.tsx` | Combines contractor-financials, contract, timesheet and inventory/machinery-supplies clients; a single user workflow crosses multiple legacy API modules. | `5620ab2306afaf669fc33689bb6ce979b9758799` |
| `contractor-advances-tab.tsx`, `contractor-ledger-tab.tsx`, `contractor-payments-tab.tsx` | Contractor financial mutations/reads use the legacy contractor-financials client; payments additionally use legacy compliance client. | `bcf11cbcec9b4a45ffddd9505f9f2f6de8504f68`; `771a04bee08ee1482f1827ecda976242dcc864e7`; `55b9f7c58d690d4561612c09a9e193af44c4e669` |
| `contractor-compliance-tab.tsx`, `contractor-profile-view.tsx` | Legacy contractor-compliance client and nested tabs are composed into the profile workflow. | `371ceb832e320ee1dfa161239b74a520a067c04b`; `62019d364624b9e59ddcba18e8ae0b221c5ed09a` |
| `contractor-id-documents-tab.tsx` | Direct raw `fetch('/api/contractors/upload')` for ID image upload, plus browser download links; bypasses a shared service-client abstraction. | `9a58d4b66f5b66feb056b81683bfc1a42ff49577` |
| `contractor-supplies-tab.tsx` | Legacy inventory API client for supplies/settlement operations. | `a17ab5df2785c851e606346af5faf56aba934319` |
| `contractor-financial-tab.tsx`, `contractor-profile.tsx` | Client-side PDF generation is embedded in financial/profile workflows and consumes store-loaded contractor/timesheet/fuel data. | `79e7198dc63fc6ca12ece746e3c8644b50626fd0`; `c2f1c4949638bb68bd769102fa761d2d10350c14` |
| `contractor-dashboard.tsx`, `contractor-form.tsx`, `contractor-ops-tabs.tsx` | Read/write operations are mediated by the legacy-backed contractor store; profile and operations tabs share that store. | `27430ae6f6c3ca9a0106905f5207d593df18d15e`; `4af5c4a7215f35b2dddfbaabd34b9b4b3074200e`; `1c5e60dbe8795f86687a70231e9384076bad2e55` |

### Machinery operations workflows

| Consumer | Evidence observed | Blob SHA |
|---|---|---|
| `assignments-tab.tsx` | Uses legacy machinery-ops, contractor and contract clients. | `79833ab1fd1fe2fbba9e0d020e982b53105a2c18` |
| `daily-logs-tab.tsx`, `downtime-tab.tsx`, `fuel-variance-tab.tsx` | Machinery operations are served by the legacy machinery-ops API client. | `43d115ba19a7c24e7d289f363ced6e5677511d73`; `6f70dd7c0394340523eccafd95cc9a3b73754a2a`; `94effa42206c1a379edf38b4ebb208f9d776870f` |
| `machinery-detail-modal.tsx` | Composes assignments, daily logs, downtime, fuel variance and timesheets nested panels. | `70c8dbddcdb29093ccb7a8d0ee5f3bae91463262` |
| `machinery-financial-report-dialog.tsx` | Imports legacy machinery/settings clients and generates a client-side PDF report. | `f84d486424335586ec433d9107beb7cd1688337c` |
| `machinery-form.tsx` | Uses legacy machinery/contractor APIs and store; uploads driver-ID images through the machinery API. | `214a6f4745bdd9d9f066551905b381b965ab7851` |
| `machinery-summary.tsx` | Reads summary data through the legacy machinery client. | `c7aa44b3a27f407e1ec4b60a788ee5645a445a06` |

### Reconciliation implications

1. Cash advance is not a wallet-only BFF feature: the page composes legacy cash-advance reads and mutations with Rust wallet calls. Any eventual cutover must preserve transaction ordering, idempotency, balance/ledger consistency, approval semantics and failure recovery across both sides.
2. Contractor claims can span contracts, timesheets, supplies/inventory and contractor financials. Compatibility must be tested as a workflow, not as isolated route prefixes.
3. Contractor and machinery ID uploads include direct raw requests or service-specific upload methods. They require explicit authentication, ownership/project scope, MIME/size validation, storage authorization and safe download checks.
4. PDF exports are often generated client-side from data loaded elsewhere. Export authorization and row scoping must be established at the data retrieval boundary and verified in browser tests; hiding a download control is not sufficient.
5. The additional inspection identifies concrete consumers and dependencies, but it still does not exhaust all 172 non-UI/PDF candidates or all PDF document modules. The full graph, dynamic fetch construction, all upload/download endpoints and DTO-level parity remain open evidence tasks. No code changed and no tests were executed.


## 14. PDF document data-source and export workflow reconciliation

The PDF component pass inspected the feature-specific document modules and their report-tab/preview callers. PDF document components generally receive typed report/domain objects as props and render them; they do not independently fetch the records. Consequently, the relevant authorization, tenant/project scoping, filtering and freshness boundary is the caller's data-loading path, not the renderer.

### Report workflow → source API/store → PDF/export

| User-facing export workflow | Data source observed in caller | Output / document modules | Source evidence |
|---|---|---|---|
| Contractor operational report | Legacy `contractorsApi`, `timesheetsApi`, `fuelUsageApi`, `machineryApi` from `contractor-api.ts`; local date filtering before render. | Contractor and machinery PDF documents; preview/download modal. | `contractor-reports-tab.tsx` `f0cb9fc52ff4edce596e02b9370b372939c6df5c`; `contractor-pdf-preview-modal.tsx` `d5564eed71fea075af7905b8aa2b995b1faa5557`; `machinery-pdf-preview-modal.tsx` `aa100b347eabcec4ddebd36a5ffd515a738793cd` |
| Contractor financial reports | Legacy contractor lookup plus `contractor-reports-api.ts` report endpoints; caller builds report objects for preview. | Statement, payable aging, retention, advance recovery, deductions, claims/payments and contract summary PDFs. | `contractor-finance-reports-tab.tsx` `51920a6409b77fe43e6796c1dce1c2e0bf4c4694`; preview `contractor-finance-reports-preview-modal.tsx` `902509e5e9f8d06f8b72bf32c9f5abd0258c50a1` |
| Contractor operations reports | Legacy `contractor-reports-api.ts` and `machinery-ops-api.ts`. | Utilization, downtime, fuel variance and contractor project-cost PDFs. | `contractor-ops-reports-tab.tsx` `79272c355a37dc419e5a68774cc5d0e612b8d312` |
| Employee report and list/summary exports | Legacy `employeesApi` and `cashAdvanceApi`; selected employee expense/ledger data filtered in the caller. XLSX exports are also generated client-side. | Employee, employee expense, employee financial and employee summary PDFs. | `employee-reports-tab.tsx` `44b25b3795709eae15f6fd45d7847b6750e380fa`; `employee-pdf-preview-modal.tsx` `59de7498c37e02637a50e32fbc63fd926cd03ff7` |
| Fuel reports | Legacy `fuelApi` from `asset-api.ts` plus `fuelUsageApi` from `contractor-api.ts`; client-side XLSX and PDF generation. | Fuel transaction, usage, stock, analysis and financial summary PDFs. | `fuel-reports-tab.tsx` `add4ac420802482fd8c05ea211f36a500e2a2817` |
| Machinery reports | Legacy `contractorsApi` and `machineryApi` from `contractor-api.ts`; client-side XLSX/PDF exports. | Machinery summary, contractor summary, fuel-per-machinery and work-hours PDFs. | `machinery-reports-tab.tsx` `31543de88179e7d625642a4cc115b3d7bf3e9ecd` |
| Project cost report | Direct raw `fetch('/api/project-cost/summary')` for load and refresh, outside a shared service client. | Project cost summary PDF. | `project-cost-reports-tab.tsx` `6c963de11f54500a2cdba8ad601b442964f76870` |
| Asset log/list exports | Asset page/store context supplies asset/log rows; the PDF modules are prop-driven. | Asset logs and asset list PDFs. | `asset-logs-page.tsx` `85167a695634bd70a42c611d62195711c86707c5`; PDF modules `asset-logs-pdf-document.tsx` `355dba4681367e9d84314db9ec02ec271b17ad47`, `assets-list-pdf-document.tsx` `119a8ec83173a149f72ff2d0706ac6a9fca60669` |
| Contractor profile financial summary | `useContractorStore` data (including contractor/timesheet/fuel usage) is used to assemble client-side financial PDFs. | Contractor report and English/Farsi financial summary PDFs. | `contractor-financial-tab.tsx` `79e7198dc63fc6ca12ece746e3c8644b50626fd0`; `contractor-profile.tsx` `c2f1c4949638bb68bd769102fa761d2d10350c14` |
| Expense report generic preview/download | Expense props plus settings metadata from legacy `settings` service; permission hook gates download UI. | Expense PDF document, preview and download components. | `pdf-download-button.tsx` `a664a7f7955ae6decb073ec1104a02c5c9e7e3f8`; `pdf-preview-modal.tsx` `30841e57bf04be4d088a649f98499b1957b4392e` |

### PDF renderer inventory (source files inspected)

The following renderer modules were inspected for imports and data-fetch behavior. They are presentation modules with typed props/domain types; no independent service-client or direct-fetch import was observed in the inspected files:

- Contractor: `contractor-pdf-document`, `contractor-financial-report-pdf-document`, `contractor-financial-summary-pdf-document`, `contractor-financial-summary-farsi-pdf-document`, `contractor-statement-pdf-document`, `contractor-contract-summary-pdf-document`, `contractor-project-cost-pdf-document`, `claims-payments-report-pdf-document`, `payable-aging-pdf-document`, `retention-report-pdf-document`, `advance-recovery-report-pdf-document`, `deductions-report-pdf-document`.
- Employee and expense: `employee-pdf-document`, `employee-expense-pdf-document`, `employee-financial-pdf-document`, `employee-list-pdf-document`, `employee-summary-pdf-document`, `expense-pdf-document`, `expense-detail-pdf-document`, `financial-summary-pdf-document`.
- Asset and fuel: `asset-logs-pdf-document`, `assets-list-pdf-document`, `fuel-analysis-pdf-document`, `fuel-financial-pdf-document`, `fuel-stock-pdf-document`, `fuel-summary-pdf-document`, `fuel-transactions-pdf-document`, `fuel-usage-list-pdf-document`, `fuel-variance-pdf-document`.
- Machinery and payroll: `machinery-pdf-document`, `machinery-summary-pdf-document`, `machinery-contractor-summary-pdf-document`, `machinery-downtime-pdf-document`, `machinery-financial-report-pdf-document`, `machinery-fuel-per-machinery-pdf-document`, `machinery-utilization-pdf-document`, `machinery-work-hours-pdf-document`, `payroll-pdf-document`, `payroll-summary-pdf-document`.
- Shared presentation: `finance-report-shared`, `pdf-download-button`, `pdf-preview-modal`.

A source-level renderer inspection does not prove the caller's data is correctly scoped, that download permission is enforced server-side, or that generated documents contain only authorized rows. Payroll and some specialized document callers still need their full page-level export path traced. XLSX generation is a separate client-side export surface and must be included in export-scope acceptance.

### Required A8 adversarial checks for PDF/export paths

- Verify the exact API/store request feeding each export, including company, project and actor scope.
- Verify the export caller cannot widen a report by manipulating IDs, date ranges, filters or pagination.
- Verify server authorization independently of hidden/disabled client download controls.
- Verify report aggregates reconcile with their underlying scoped rows and ledger values.
- Verify PDF and XLSX exports apply the same row scope and field-level restrictions.
- Verify stale, revoked or unauthorized sessions cannot continue using already-open preview/download flows to retrieve fresh protected data.
- Verify upload/download file ownership, MIME/size limits, storage keys and content authorization separately from PDF rendering.

This pass maps the principal report/PDF data sources but does not yet claim exhaustive coverage of every PDF caller, payroll export, all dynamic fetch construction, or every file endpoint. No code changed and no tests were executed.


## 15. Upload, attachment, file-serving and server-generated export route inventory

A targeted handler pass inspected the active file-upload endpoints, employee/contractor document handlers, report-file endpoints and backup route. The findings below are source observations and acceptance risks, not a claim that exploitability has been demonstrated.

### Upload handler inventory

| Route | Method / permission observed | File handling and returned path | Evidence SHA |
|---|---|---|---|
| `/api/contractors/upload` | POST; permission is selected from `contractors:create` for temp uploads or `contractors:edit` when `contractorId` is supplied. | Front/back JPEG/PNG, max-size configuration 10 MB, Sharp resize/convert to JPEG; writes under `public/uploads/contractors/{id or temp}/...`; returns public URL. | `c4f5f68ad4c09c65004b7a7fe742a892d47a7d2c` |
| `/api/employees/upload` | POST; `employees:create` is required regardless of optional `employeeId`. | Front/back JPEG/PNG, max-size configuration 10 MB, Sharp resize/convert; writes under `public/uploads/employees/{id or temp}/...`; returns public URL. | `ebd49e638bcd25f6ecf75bb4fae4a18743d3acb5` |
| `/api/machinery/upload` | POST; `machinery:create` is required regardless of optional `machineryId`. | Front/back JPEG/PNG, max-size configuration 10 MB, Sharp resize/convert; writes under `public/uploads/machinery/{id or temp}/...`; returns public URL. | `deaafab70cbb48fd2e0514e550853b2062b02f65` |
| `/api/employees/:id/contracts/upload` | POST; `employees:contract:manage`. | Uses shared `saveEmployeeUpload`; returns `fileUrl`. | `1d201fdb875a6a3d371dcb2fef04aea25d438f8b` |
| `/api/employees/:id/documents/upload` | POST; `employees:documents:manage`. | Uses shared `saveEmployeeUpload`; returns `fileUrl`. | `f48b19803a608ac0a42c961958f2ae0690413c63` |
| `/api/assets/upload` | POST; `assets:create`. | Uses shared `saveAssetUpload`; returns path, original name and size. | `50d2ddccbd56d3479df21fb3ca654e0ffd6b3841` |
| `/api/expenses/upload` | POST; `expenses:create`. | Max 10 MB; MIME allow-list includes image, PDF, office document and CSV types; writes to top-level `public/uploads`; returns path, original name and size. | `25c1277395b9c93494c3496e5b4a43c8fcd2c5cd` |
| `/api/settings/upload-logo` | POST; `settings:edit`. | Max 5 MB; JPEG/PNG/GIF/WebP/SVG allow-list; writes to top-level `public/uploads`; returns path. | `84c1517f4f1d16dda3e0f99c5c86f0aa577e2bb4` |

Shared `src/lib/uploads.ts` (`4dc6e9bb53887f54bfe47e2f021504672e8ad5cd`) applies a 10 MB limit and MIME allow-list to employee/asset helper uploads, compresses selected image types, and returns public `/uploads/... ` paths. The inspected handlers write files under the Next.js `public` directory; the source review did not find a dedicated authenticated download proxy for those returned static paths.

### Document metadata and download implications

- Employee contract/document upload endpoints use per-domain manage permissions, while corresponding employee contract/document metadata GET handlers use separate view permissions. The metadata handlers and the public file path are distinct authorization surfaces.
- Contractor document metadata is exposed through contractor document collection/item handlers with contractor permission checks. The item DELETE handler deletes the database document record; the source spot-check did not establish a corresponding physical-file deletion or a protected file download handler.
- Contractor ID, employee ID and machinery driver ID upload endpoints return static public paths. The caller's use of those paths and the server's static-file serving policy must be checked separately from the POST authorization.
- Asset/expense/logo helper uploads also return static paths. The source review does not establish per-record file ownership, path-to-record binding, cleanup on record deletion, or access-controlled retrieval.

### Other server-generated exports/download endpoints

| Route | Method / authorization observed | Output | Evidence SHA |
|---|---|---|---|
| `/api/machinery/:id/financial-report` | GET; `machinery:view`. | JSON report data consumed by client-side machinery financial PDF generation. | `627dd786ddebe8261e8c1f2969718f61df63c058` |
| `/api/fuel-usage/monthly-analysis/pdf` | GET; `fuelUsage:view`. | Server-generated HTML response for monthly fuel analysis print/PDF flow. | `9566e8608fe8ff3fa8c3a477c6f4c55eadc8009c` |
| `/api/payroll/export` | GET; `employees:payroll:view`. | CSV response. | `3f9ca6366cb6a0aedf973613a6205a856553f5fe` |
| `/api/backup` | GET/POST; authenticated admin guard; POST includes password re-authentication before destructive restore behavior. | Backup listing/export and restore operations. | `a145d80923e58a75eb4c8398a0caf1eeea3ce2af` |

### High-priority adversarial questions (not yet resolved by this source pass)

1. Do ID upload endpoints bind the supplied employee/contractor/machinery ID to a record the actor is authorized to edit, rather than relying only on a create/edit permission bit?
2. Are `employees:create` and `machinery:create` intentionally the correct permissions when the upload request includes an existing record ID, or should update/edit permissions be required?
3. Are static `/uploads/**` files intended to be publicly readable? If not, a protected download route/object-store policy is required; if yes, sensitive identity documents need an explicit risk decision and non-guessable, revocable access model.
4. Do document metadata endpoints enforce the same employee/contractor/project scope as the parent record and the file itself?
5. Are file bytes validated by content signature in addition to client-supplied MIME, especially for SVG and office document types? Is filename extension normalized safely?
6. Are file writes and database metadata updates atomic or compensatable, and are orphaned files removed after failed record creation, replacement or deletion?
7. Does CSV/HTML/PDF export enforce row/column scope server-side, and do generated outputs avoid formula injection, unsafe HTML and unauthorized data leakage?
8. Does backup GET expose only admin-authorized data and ensure downloads cannot be fetched by an unauthenticated static path?

The above are Phase A evidence gaps and test requirements; no code changes or tests were made. The full dynamic fetch scan and endpoint-to-test/DTO crosswalk remain open.


## 16. Method-level service-client ↔ legacy route DTO/permission crosswalk (initial domains)

This crosswalk compares the inspected frontend client method signatures and HTTP verbs with the matching legacy Next.js route handlers. It is an initial domain slice, not yet a complete endpoint inventory. These clients use `API_BASE = "/api"` and legacy Bearer-token handling; they do not become Rust BFF clients merely because equivalent Rust route prefixes exist.

### Contractor reports (GET-only report DTOs)

| Client method | Route / query | Handler authorization and response | Evidence |
|---|---|---|---|
| `getStatement({contractorId, from, to})` | GET `/contractors/reports/statement`; requires `contractorId`, optional `from/to`. | `reports:view`; route checks contractor visibility through scoped report service; response `{success,data:report}`. | client `e8d5a42af891dd6abd85fd9e3f7c886a3e7c251a`; route `b5c6fb85c41f6f81d42b85aa8a7677a8d2605fd1` |
| `getPayableAging(asOf)` | GET `/contractors/reports/payable-aging`; optional `asOf`. | `reports:view`; response `{success,data:report}`. | client above; route `e061e39ed8e0748cdd2724248ce60e70e533188c` |
| `getRetention/getAdvanceRecovery/getDeductions/getClaimsPayments/getContractSummary({from,to})` | GET corresponding `/contractors/reports/{retention,advance-recovery,deductions,claims-payments,contract-summary}`; optional date window. | Each handler requires `reports:view`; returns `{success,data:report}`; report service is passed contractor access scope. | routes `858672b1cfc059493260dc3fb5262ec11156a1f1`, `e0d716e77bc12703eef33b72e9604e0c580ce680`, `ccb6df85db714a2888731db96fdf5df7d7ff688b`, `96ea3128622d7c23a9d1d4430f040ab073b86074`, `64311effcad07b251b71c807c1653079410b1ba2` |
| `getUtilization/getDowntime/getProjectCost({from,to})` | GET `/contractor-ops-reports/{utilization,downtime,project-cost}`; optional date window. | `reports:view`; response `{success,data:report}`; service handlers apply machinery or contractor scope as appropriate. | routes `81546d1386e815c5798b0dda78b6aad3c276cab5`, `d6776db7ec2de26995c0c3281cfb4669c525f19b`, `b346fc86c83f50b8779d6b8ce4023ec6848e8eaf`; service `e6446be28962bc2236b1585650969d10087183bb` |

The report client unwraps `response.data` and throws `ApiError` on non-2xx responses. Handlers return a `success/data/error` envelope. A complete DTO parity review must still compare each report's field names, nullability, date/time basis, aggregation and numeric precision—not only the envelope.

### Contractor claims, advances, payments and ledger

| Client operation | HTTP route | Handler behavior observed | DTO/side-effect acceptance focus |
|---|---|---|---|
| Claims list/detail | GET `/contractor-claims`, GET `/contractor-claims/:id` | `contractors:claims:view`; list accepts contractor/contract/status/search/page/pageSize filters and returns nested page data; detail returns claim in `data`. | Pagination envelope, filter semantics, out-of-scope IDs, stable status/line DTOs. |
| Create/update/void claim | POST collection; PUT/DELETE `/contractor-claims/:id` | Create uses `contractors:claims:create`; update/void use `contractors:claims:edit`; create validates input and rejects simultaneous `timesheetIds` and `lines`. | Claim draft schema, totals, duplicate source lines, no unintended posting/ledger side effects on validation failure. |
| Claim workflow action | POST `/contractor-claims/:id` with action DTO | Action schema validates workflow action; permission is selected more strongly for approve/reverse/release-retention and reject than ordinary transitions. | Per-action authorization, allowed state transitions, exactly-once posting, reversal and retention invariants. |
| Add/remove deduction | POST `/contractor-claims/:id/deductions`; DELETE same path with `deductionId` query | `contractors:claims:edit`; claim is loaded within contractor scope; POST validates deduction; DELETE requires deductionId. | Deduction type/amount validation, scoped child ownership, totals and ledger effects. |
| Advances list/create | GET/POST `/contractor-advances` | View/create permissions; list response is nested page data; create validates and checks contractor access scope. | Response pagination shape, recovery percent and advance accounting invariants. |
| Advance update/write-off | PUT `/contractor-advances/:id`; POST `/:id/write-off` | Separate update and write-off paths; write-off carries reason and should be treated as a financial side effect. | Recovery percent bounds, immutable posted amounts, write-off authorization and audit. |
| Payments list/create | GET/POST `/contractor-payments` | View/create permissions; list is nested page data; create validates contractor scope and forwards `Idempotency-Key`; duplicate request can return HTTP 200 with original payment. | Idempotency replay, duplicate-key conflict behavior, response status distinction, AFN precision and atomic ledger posting. |
| Allocate/remove allocation | POST/DELETE `/contractor-payments/:id/allocations`; DELETE uses `allocationId` query | Payment scope checked; POST validates allocations; both operations require payment-create permission in inspected handler. | Allocation total cannot exceed payment/claim balances; cross-contractor IDs rejected; reversal/reallocation preserves ledger. |
| Reverse payment | POST `/contractor-payments/:id/reverse` with reason | Dedicated reverse route and financial action. | Reversal is append-only/traceable, no destructive rewrite, no duplicate reversal. |
| Contractor ledger/outstanding | GET `/contractors/:id/ledger`, GET `/contractors/:id/outstanding` | Scoped contractor lookup; ledger uses `contractors:view`; outstanding uses `contractors:claims:view`; responses include statement/outstanding aggregates. | Sign convention, date-window semantics, paging, scope and reconciliation to posted claims/payments/advances. |

Source evidence: `contractor-financials-api.ts` `afaa1df57eafb0d78cc710a341fd8469d84ff360`; handlers: claims collection `ac5645ecb04639c9c3530c8b080256bfcdebb249`, claim item `e7155d511deee033556f448c71b03fb606d7436f`, deductions `50592be30e5f121da23ed0feb7fa3b239cd12818`, advances `24bb8eff599b793a035161b37d8cc79ddb8ab045`, payments `262f9deab4e6c666084169f6422e7a47faf68c19`, allocations `8898897cf00fe8afca8cd534f859156f54f82264`, ledger `3cbfaaa97146191bbab9faf5ef622db5a04b7c5e`, outstanding `1f888b72ef20268f58fd8b94fb9ae89267981340`.

### Machinery operations client ↔ route shape

| Client operation | Route / verb | Request/response contract observed |
|---|---|---|
| List/transfer assignments | GET/POST `/machinery/:id/assignments` | Transfer body includes contractorId, startDate and optional contract/project/operator metadata; response expects assignment plus assignment list. |
| Update assignment | PUT `/machinery/:id/assignments/:assignmentId` | Partial assignment fields; must verify child belongs to the specified machinery and actor scope. |
| List/create/update/delete daily logs | GET/POST `/machinery/:id/daily-logs`, PUT/DELETE `/.../:logId` | Daily log body carries date, contract, opening/closing meter, normal/overtime/idle/breakdown hours and operator metadata; list expects pagination wrapper. |
| List/create/update/delete downtime | GET/POST `/machinery/:id/downtime`, PUT/DELETE `/.../:recordId` | Start/end, reason, chargeable, notes; child record must remain bound to machinery and project. |
| Fuel variance | GET `/machinery/fuel-variance` | Query object returned as rows plus summary. |

Source evidence: client `machinery-ops-api.ts` `222419d858c34bf71fe7c20be6ee2b5fbf323642`. Matching route files exist for assignments, daily logs and downtime under `src/app/api/machinery/:id/*`, and fuel variance under `src/app/api/machinery/fuel-variance`. Full method-by-method handler DTO validation and response comparisons remain pending; this table is route-shape mapping, not parity certification.

### Client wrapper contract caveat

The report, contractor financial and machinery operations wrappers use a shared pattern: legacy Bearer token from `getToken()`, JSON request headers, parse JSON response, throw `ApiError` on non-2xx, and return `data.data`. Some list methods then unwrap an additional nested `data` property. This is an intentional response-shape distinction that must be preserved explicitly; a generic Rust/BFF adapter that flattens all envelopes could silently break pagination consumers.

No runtime/test code changed and no tests were executed. This crosswalk does not yet cover all methods in employee, asset/fuel, payroll, inventory, reimbursement, settings, backup, sync, loans and generic API clients. A8 remains blocked on those domains plus Rust DTO parity and negative/zero-side-effect test evidence.


## 17. Employee, payroll, asset/fuel and inventory method-level route crosswalk

This pass compared the four principal service clients against matching legacy route handlers. It remains a source-level crosswalk; it does not certify Rust DTO parity or runtime behavior.

### Employee client ↔ routes

Client: `src/services/employee-api.ts` (`428d1d677f2b8ea21f2188a51241dd0a31689217`). All methods call direct `/api` and return the legacy `{success,data,...}` envelope without unwrapping.

| Client method(s) | Legacy route / verb | Permission and source behavior |
|---|---|---|
| `getAll`, `getById`, `getList`, `getDashboard`, `getAlerts` | GET `/employees`, `/employees/:id`, `/employees/list`, `/employees/dashboard`, `/employees/alerts` | Employee view permission; collection applies employee access scope, pagination and filter/sort parsing. Confirm that each auxiliary route uses the same project/company scope and response shape. |
| `create`, `update`, `delete` | POST/PUT/DELETE `/employees` and `/employees/:id` | Create/edit/delete permissions; Zod request schemas and scoped record lookup on item operations. |
| `bulkAction(ids, action)` | POST `/employees/bulk-action` | Handler currently requires only `employees:edit`; delete/activate/deactivate then uses `deleteMany/updateMany` with `id IN ids` and no employee access-scope predicate in those mutations. Delete does not request `employees:delete`. This is a high-priority authorization/scope test gap. |
| `financialSummary(ids)` | POST `/employees/financial-summary` | Requires `employees:view`; scopes employee IDs and aggregate expense/cash/attendance queries separately; empty or omitted IDs means all employees visible to the access scope. Response is a derived summary, not a simple employee DTO. |
| Salary history read/write | GET/POST `/employees/:id/salary-history` | `employees:salary:view/manage`; employee lookup uses employee scope. |
| Contracts and documents read/create | GET/POST `/employees/:id/contracts`, `/documents` | Domain-specific view/manage permissions and scoped parent employee lookup; upload routes are separate and covered in §15. |
| Leave list/create/approve | GET/POST `/employees/:id/leave`; PATCH `/employees/:id/leave/:leaveId` | List/create use leave view/manage and scoped employee parent lookup. PATCH currently updates `employeeLeave` by `leaveId` alone, then writes an audit event using the path `id`; it does not visibly verify that leaveId belongs to that employee or that employee is in actor scope. Must test cross-employee child-ID substitution and transaction rollback. |
| Assignments read/create | GET/POST `/employees/:id/assignments` | Employee view/edit permissions; parent employee lookup is scoped. |
| Payroll and statement | GET `/employees/:id/payroll`, `/statement` | Payroll view permission; statement route applies employee scope and optional from/to period. |
| Financial summary, audit, leave types | POST employee financial summary; GET `/employees/:id/financial-summary`, `/audit`, `/leave-types` | Verify per-route scoping and DTOs individually; the client exposes broad `any` types for most HR subresources. |

### Payroll client ↔ routes

Client: `src/services/payroll-api.ts` (`dc513bcc383a0105f9e013aed656ed537a2425c1`). It calls direct `/api`; query construction is centralized in `buildPayrollQuery`.

| Client method | Route / verb | Handler contract / parity notes |
|---|---|---|
| `list` | GET `/payroll` | `employees:payroll:view`; parses status/paymentState/search/employee/date/department/wallet/type/net range/sort/page filters and scopes through employee IDs. |
| `generate` | POST `/payroll` | `employees:payroll:manage`; request includes periodStart/end, employeeIds, allowances/bonuses/deductions, wallet, deductExpenses, fixed `daysPerMonth:31`, and STANDARD/FINAL_SETTLEMENT type. Handler recalculates using scoped non-terminated employees. |
| `periodExpenses` | GET `/payroll/period-expenses` | Requires employeeId and periodStart/end; permission is payroll:view; service returns totalMinor, major-unit total and count. Verify that service enforces employee/project scope before returning the amount. |
| `summary` | GET `/payroll/summary` | Payroll:view; scopes payrolls via employee access scope; returns outstandingSalaryMinor and unpaidPayrolls. |
| `getAllocations/setAllocations` | GET/POST `/payroll/:id/allocations` | Payroll view/manage; delegates to HR service; verify payroll ID scope and allocation percentage/amount reconciliation. |
| `approve/bulkApprove` | POST employee payroll action and POST `/payroll/bulk-approve` | Bulk approval caps at 50 and processes DRAFT only, returning approved/skipped/failed. Handler's initial draft lookup is `id IN ids` without a visible employee access-scope predicate; authorization is permission-only. |
| `pay/payments` | POST/GET `/payroll/:id/payments` | Payroll manage/view; payment service is a financial mutation and must preserve idempotency, amount bounds, wallet/cash/expense/ledger exactly-once semantics. |
| `reconcilePayments` | POST `/payroll/reconcile-payments` | Payroll manage; supports dryRun and optional payrollIds; service recalculates settlement counters from approved SALARY expenses and documents that it does not create payments, cash transactions, expenses or accounting entries. Scope of supplied payrollIds needs adversarial verification. |
| `revert/delete/updateLine` | POST employee payroll action, DELETE `/payroll/:id`, PATCH `/payroll/:id` | Payroll manage; line update accepts lineId and monetary minor-unit fields, but route path payrollId is not visibly checked against the lineId in the handler itself; service-level invariant must be verified. |
| `adjustments/createAdjustment/deleteAdjustment` | GET/POST `/payroll/adjustments`, DELETE `/payroll/adjustments/:id` | Payroll view/manage; adjustment list supports employeeId and employee scope; creation and deletion delegate to HR service. Verify adjustment employee/project scope, posted-period immutability and recalculation of open payrolls. |

### Asset, fuel, maintenance and asset-log client ↔ routes

Client: `src/services/asset-api.ts` (`a674a79f80d7388bc141b0593a698487c513a99e`).

| Client method family | Route / verb | Handler permission/scope and response |
|---|---|---|
| Assets list/detail/create/update/delete/dashboard | `/assets`, `/assets/:id`, `/assets/dashboard` | View/create/edit/delete permissions; collection and item reads/writes use asset access scope. Create can also create linked expense data transactionally; response `{success,data,message}`. |
| Asset document upload | POST `/assets/upload` | `assets:create`; public path return and file-serving caveats in §15. |
| Fuel list/create/detail/update/delete | `/fuel-transactions`, `/fuel-transactions/:id` | `fuelUsage:view/create/edit/delete`; list/detail/update/delete apply fuel-transaction access scope; create may atomically create related expense and fuel transaction. |
| Fuel stock/containers | GET `/fuel-transactions/stock?containerId`, GET `/fuel-containers?includeInactive` | Fuel stock uses scoped fuel transactions and asset scope; container endpoint accepts either assets:view or content:fuel-containers and has distinct scope behavior for content-reference users. |
| Fuel financial summary/average price | GET `/fuel-transactions/financial-summary?dateFrom&dateTo`, GET `/fuel-transactions/avg-unit-price?fuelType` | Fuel view; financial summary joins scoped fuel and machinery data. Verify the average-price endpoint's access scope and fuelType filtering. |
| Maintenance list/create/detail/update/delete | `/maintenance`, `/maintenance/:id` | Uses assets:view/create/edit/delete and maintenance/asset scope; create validates the referenced asset under actor scope. |
| Asset logs list/create/detail/update/approve/delete/stats | `/asset-logs`, `/asset-logs/:id`, `/asset-logs/stats` | Uses assets:view/create/edit/delete; list uses buildListScope; create resolves approval status; PATCH changes approval state with edit permission. Verify stats route scope and approval transition audit/side effects. |

### Inventory and machinery supplies client ↔ routes

Client: `src/services/inventory-api.ts` (`45dfaf60cfe3c79ed918cd2946a69e94420d68f9`). This wrapper builds query parameters generically and returns `{success,data}`; all routes remain direct legacy `/api/inventory/*` and `/api/machinery-supplies/*`.

| Client family | Route / verb | Handler contract / permission |
|---|---|---|
| Items/categories/warehouses/units | GET/POST collection; PUT `:id` | Inventory:view/create/edit; item routes validate schemas; categories/warehouses/units require separate DTO parity checks. |
| Stock transaction list/post | GET/POST `/inventory/transactions` | GET inventory:view with filter schema and pagination; POST selects permission by movement kind and validates receipt/issue/return/consumption/transfer/adjustment DTOs before delegating to stock transaction service. |
| Reverse/approve adjustment | POST `/inventory/transactions/:id/actions` | inventory:approve; supports REVERSE and APPROVE_ADJUSTMENT; must preserve append-only reversal, approval state machine and no negative stock. |
| Adjustment request/list | POST/GET `/inventory/adjustments` | Request creates DRAFT adjustment; pending filter; verify requester scope and separation of request/approval. |
| Stock balances/card/reconcile | GET/POST `/inventory/stock` | GET balances or stock card selected by query parameters; POST invokes ledger reconciliation and requires inventory:approve. Verify stock card/balance scope and reconciliation is read/repair-only without synthetic movements. |
| Valuation/alerts | GET `/inventory/valuation`, `/inventory/alerts` | Cost valuation excludes fuel by design and derives recoverability from machinery supply settlements; alerts expose low/dead stock and pending adjustment counts. Verify warehouse/project scope and aggregation consistency. |
| Machinery supply issue/detail/list | GET/POST `/machinery-supplies`, GET `/:id` | machinerySupplies:view/create; list returns a nested `data` structure with paging/aggregates; issue schema supports exactly one machineryId or contractorId and optional idempotencyKey. |
| Supply action | POST `/machinery-supplies/:id/actions` | REVERSE requires machinerySupplies:approve; INSTALL requires machinerySupplies:create. Verify stock return and settlement reversal atomicity; installation parent ownership. |
| Installations/settlements/consumption | GET `/installations`, `/settlements`, `/reports/consumption` | machinerySupplies:view; contractor filter and machinery/date filters need scope and aggregation parity. |
| Apply/remove settlement to claim | POST/DELETE `/contractor-claims/:claimId/supply-settlements` | Cross-domain contractor claim mutation; verify draft-only claim, contractor match, one settlement per claim, totals and idempotent remove/reapply behavior. |

### High-priority method-level findings requiring tests

- Employee bulk action uses `employees:edit` for delete as well as activate/deactivate and the inspected bulk mutations do not visibly apply employee access scope. Treat as a confirmed source-level authorization/scope gap until proven by lower-level guards.
- Employee leave approval updates by leaveId without visibly binding the leave row to the employee ID in the route; the audit event uses the URL employee ID. Test cross-parent IDs and no audit/data mutation on mismatch.
- Payroll bulk approval and reconciliation accept payroll IDs; verify every ID is restricted to payrolls whose employee is in the actor's scope. The bulk approval route's initial draft lookup is not visibly scoped.
- Payroll line PATCH receives both payroll ID and line ID; verify the HR service ensures the line belongs to that payroll and that posted/paid payroll invariants cannot be bypassed.
- Period-expense preview takes employeeId and date window; verify employee scope and that the amount is identical to the amount later deducted at payroll generation.
- Inventory transfer and movement APIs must guarantee idempotent retries, atomic paired transfer rows, no negative stock, and no mutation on validation/authorization failures.
- Machinery supply issue/reversal and contractor claim settlement apply/remove need atomic stock + contractor ledger behavior, not just DTO matching.
- The generic inventory client has typed query serialization, but all endpoint-specific response nesting and minor-unit monetary semantics must be preserved.

No runtime or test code changed; no tests were executed. Rust/BFF parity remains unverified. A8 is still blocked on the remaining generic API/settings/sync/backup/loans/reimbursements methods, complete route-to-test evidence, and the full consumer graph.


## 18. Reimbursements, loans, settings, sync, backup and shared API route reconciliation

### Reimbursement and loan clients

| Client method | Route / verb | Handler evidence and parity risk |
|---|---|---|
| `reimbursementApi.list(employeeId, filters)` | GET `/employees/:id/reimbursements` | Requires expenses:view; handler first checks employee through employee access scope, then filters reimbursement status/date and returns `{success,data}`. |
| `reimbursementApi.pay(employeeId, id, body)` | POST `/employees/:id/reimbursements` | Requires expenses:approve; schema validates payload. Verify reimbursement child belongs to the path employee, approval/payment cannot be replayed, and expense/wallet/ledger side effects are exactly once. |
| `loansApi.list` | GET `/loans` | cashAdvance:view; buildListScope + withScope; optional employeeId/status filters; returns array under data. |
| `loansApi.create` | POST `/loans` | cashAdvance:create; Zod create schema. Verify employee and wallet/project scope, amount precision and initial debt/ledger effects. |
| `loansApi.update` | PATCH `/loans/:id` | cashAdvance:edit; existing record lookup and update schema; verify scoped lookup and posted/partially repaid immutability. |
| `loansApi.recordRepayment` | POST `/loans/:id/repayment` | cashAdvance:create; repayment schema; verify loan ownership/scope, repayment <= outstanding principal, duplicate submission protection and atomic wallet/expense/loan balance effects. |

Client source: reimbursement `dd5d2ac9c6e1867419a1d504e1512b311d5aebf4`; loans `703f3582804f5c51497c77bff5a1862426808983`. Route evidence: reimbursement `3c24e90b35a02c4604c84339075e4fe22ccf7927`; loans collection `63bc0e8bb11b347dc541336c4158948e616db4b6`, item `ce91ff184bef2152e87065ea3cedfb60a3a31688`, repayment `37e72c9b94dba931b1403070df7723f7ccebb45f`.

### Settings, sync and backup

| Client | Route / verb | Authorization and behavior |
|---|---|---|
| `settingsApi.get` | GET `/settings` | Settings read path; route must be reviewed alongside company settings BFF path and Settings Center raw BFF calls to determine authoritative source, data ownership and mixed transport behavior. |
| `settingsApi.update` (via route caller) | PUT `/settings` | settings:edit; Zod update schema and update handler. Verify sensitive settings are not exposed by GET and that secrets are write-only/masked. |
| `syncApi.getStatus` | GET `/sync` | settings:edit permission; returns sync state. Read-only status currently requires edit-level permission; confirm whether this is intentional. |
| `syncApi.triggerSync` | POST `/sync?force=...` | settings:edit; force flag controls sync behavior; verify force is restricted to intended admin roles and repeated requests are safe. |
| `backupApi.list/create/restore` | GET/POST `/backup` | Authenticated admin guard; POST distinguishes backup creation and restore actions and re-authenticates password for restore. Verify export response is not exposed through public static path, restore is CSRF/replay protected, backup files are isolated, and audit/rollback behavior is clear. |

Client source: settings `5ea730e7c95412ca9894d1abdd5eec12216615b4`; sync `edf99d0e93117972843eb1eb791cad8b89146ab0`; backup `aa74f4002273363f335212208206d84fe6d20382`. Handler source: settings `acfac2bd4e7326043e85d2e93db3de7ac224e11a`; sync `e520c99481efee27a35e39f2384af3c299431d7f`; backup `a145d80923e58a75eb4c8398a0caf1eeea3ce2af`.

### Generic API client transport split

The large `src/services/api.ts` wrapper (`40448bc3c5750a870e1bc0a53bba7f7553eafce5`) is not one transport. It contains:
- Legacy direct `/api/*` calls for expenses, cash transactions, attendance, approvals and related older domains.
- Explicit Rust BFF calls for auth refresh/logout, admin identity mappings/users/permissions, projects, cost centers and selected project expenses.
- A generic request path with cache behavior, retry/refresh handling, and a separate `mutate` path that invalidates selected caches.
- Expense attachment upload has a dedicated FormData path and a retry after token refresh; this path needs explicit content-type, CSRF/session and response parity checks.

This split must be preserved in the route matrix at method granularity. A service-level name such as `employeesApi` or `expensesApi` is not enough to identify its backend; exact endpoint path and request helper are required.

### Expenses, cash transactions, attendance and approvals

| Client domain | Routes | Handler scope/permission evidence and acceptance focus |
|---|---|---|
| Expenses list/create/detail/update/delete/bulk | `/expenses`, `/expenses/:id`, `/expenses/bulk`, `/expenses/bulk-delete`, `/expenses/dashboard`, `/expenses/upload` | List/detail use expense access scopes; create/edit/delete permissions; create and update may create/reverse linked financial records; bulk delete applies scoped IDs and reverses linked transactions inside transaction; bulk create validates referenced employees/contractors under scopes. Dashboard uses aggregate scope. Preserve sign convention, approval, linked accounting and no-side-effect-on-invalid-input. |
| Cash transactions | `/cash-transactions`, `/cash-transactions/:id` | cashAdvance view/create/edit/delete; list/detail/update/delete use cash-transaction scope; create delegates to wallet service for advance/return/adjustment; deletion recomputes wallet and records audit. Verify legacy wallet + BFF wallet consistency and failure recovery. |
| Attendance | `/attendance`, `/attendance/:id`, plus day/bulk/summary routes | Uses any-of permission groups for view/write/edit/delete; list applies attendance list scope; create supports idempotent/upsert-like date+employee behavior; update/delete scope the record. Preserve half-day/overtime/holiday semantics and payroll recomputation. |
| Approvals | `/approvals`, `/approvals/:entity/:id`, `/approvals/bulk` | List requires any approval permission group; action route resolves entity-specific permission and performs transactional state change; bulk route resolves permission per entity config and updates multiple records transactionally. Verify mixed-entity authorization, duplicate actions, stale status, exactly-once posting and audit atomicity. |

Route evidence: expenses collection `4ceddfb96cf523e7d9e749b0c53c9078958d34dd`, item `540e0bb2470e88f40a6da8cb9fa963f5941a28e2`, bulk delete `9b895e84ec37c6d1fb7f9f11814dd6f2e9f607b1`, bulk create `f394ebc3dfcbb3d3d4c995bbf66534855188ee94`, dashboard `3f596f40bfb666c3301b3e7615f40ca99a4e6cfe`; cash transactions `290a8c35c0abddb34d6f947d6f8f7e08c30e0757` and `2cf9bc77a26b55ddd2ead510b73dba9a8b7a0744`; attendance `cd3923b75bd315df4e86efbd3b444498c37eb5b1` and `3a68bd62b71f28b9241e373eda1051d353935dc2`; approvals `b4931c37827b772b82c559a8b318b678d1de5847`, `4c57b2cef901f840f632c64d063b99501c3ca217`, `ac182bcf262e08977d540bde8a3c2194fea5f8b5`.

### Additional source-level test requirements

- Reimbursement POST must bind the target reimbursement and employee path together; test cross-employee IDs and duplicate payment attempts.
- Loan repayment must reject overpayment, cross-scope IDs and replay; verify no duplicate cash/expense/ledger effects.
- Sync status should have a deliberate read permission; force-sync should have stronger explicit authorization and idempotent concurrency behavior.
- Backup restore must require recent re-authentication, strict admin authorization, CSRF protection, safe archive validation and atomic restore/rollback. Backup export must be access-controlled as a file.
- Settings GET must not disclose secret values; updates must not silently clear omitted secrets or expose credentials in error logs.
- Expense bulk-create/delete, cash transaction mutation, attendance upsert and approval bulk action require zero-side-effect assertions for invalid, unauthorized, duplicate and stale-state requests.
- Every generic `api.ts` operation must be tagged legacy or BFF in the endpoint matrix, including its exact auth/session mechanism and cache invalidation behavior.

No runtime/test code changed and no tests were executed. Remaining gaps: complete method extraction from the generic API wrapper, dynamic fetch/upload/download call graph, full Rust/BFF DTO parity and test crosswalk, and final A8 evidence reconciliation.


## 19. Shared API method map, wallet/access routes and BFF proxy behavior

### Shared `api.ts` method-to-route map

Client source: `src/services/api.ts` SHA `40448bc3c5750a870e1bc0a53bba7f7553eafce5`.

| Client group / methods | Exact request route(s) | Transport and behavior |
|---|---|---|
| `usersApi.getAll/create/update` | `/bff/admin/users` GET/POST; `/bff/admin/users/:id` PATCH | Dedicated BFF handlers proxy to Rust `/api/v1/admin/users`; POST/PATCH validate origin and DTO. |
| `usersApi.getLegacyCandidates/linkLegacyIdentity` | `/bff/admin/identity-mappings` GET/POST | Rust BFF admin identity mapping endpoints. |
| `usersApi.getPermissions/setPermission/clearPermission` | Either legacy `/users/:legacyUserId/permissions` GET/PUT/DELETE or Rust `/bff/admin/users/:rustUserId/permissions` | Conditional transport chosen by optional legacyUserId. Legacy route syncs mapped overrides to Rust before Prisma write and compensates on local failure; unmapped identities remain legacy-only until mapping. Rust-specific handler validates UUID, request origin on writes and payload. |
| `costCentersApi.list/create/update/archive` | `/bff/cost-centers` GET/POST; `/:id` PUT; `/:id/archive` POST | Rust BFF. Optimistic expected_version on update/archive; cache invalidation by cost-center prefix. |
| `projectsApi.list/create/update/listMembers/upsertMember/removeMember` | `/bff/projects` GET/POST; `/:id` PATCH; `/:id/members` GET/PUT; `/:id/members/:userId` DELETE | Rust BFF; project/member DTOs and UUID/path encoding. Member operations invalidate member-specific cache key; verify project-scope and role restrictions in Rust. |
| `projectExpensesApi.listAccounts/listCostCenters/create/budgetVariance` | `/bff/accounts`, `/bff/cost-centers`, `/bff/expenses` POST, `/bff/projects/:id/budget-variance` | Rust BFF; expense amount is minor units and currency explicit. |
| `authApi.register/login/me/refresh/logout` | `/auth/register`, `/auth/login`, `/auth/me`, `/bff/auth/refresh`, `/bff/auth/logout` | Login/me/register legacy-shaped endpoints proxy Rust in route implementation; canonical refresh/logout use explicit Rust BFF cookie session. Login/register return legacy-compatible token envelope where applicable. |
| `expensesApi.getAll/getById/create/update/delete/bulkDelete/bulkCreate/getDashboard/uploadAttachment` | `/expenses`, `/expenses/:id`, `/expenses/bulk-delete`, `/expenses/bulk`, `/expenses/dashboard`, `/expenses/upload` | Legacy direct calls. Upload uses FormData and a bespoke 401 refresh/retry path; ordinary request helper JSON-encodes by default. |
| `employeesApi.list` | `/employees/list` GET | Legacy direct call; status/lite query. |
| `cashAdvanceApi.createTransaction/getTransactions/deleteTransaction/updateTransaction` | `/cash-transactions`, `/cash-transactions/:id` | Legacy direct calls; JSON and centralized cache invalidation. |
| `cashAdvanceApi.createTransfer/getTransfers` | `/employee-wallet/transfer` POST/GET | Legacy direct; createTransfer DTO fromEmployeeId/toEmployeeId/amount/note. |
| `cashAdvanceApi.transferToWallet` | `/employee-wallet/transfer-to-wallet` POST | Legacy direct; employeeId/walletId/amount/note/force. |
| `cashAdvanceApi.getEmployeeWallets/getEmployeeWallet/getEmployeeLedger` | `/employee-wallet` GET (optional employeeId/date/page); `/employee-wallet/ledger/:employeeId` GET | Legacy direct; wallet detail response includes account and ledger, paginated form adds total/page/pageSize. |
| `attendanceApi.getAll/create/getDay/update/delete/getSummary/bulkCreate` | `/attendance` GET/POST; `/attendance/day` GET; `/attendance/:id` PUT/DELETE; `/attendance/summary` GET; `/attendance/bulk` POST | Legacy direct; bulk request wraps `{records}`; date/employee filters; responses preserve nested `data` and summary envelopes. |
| `approvalsApi.getAll/approve/approveMany/reject` | `/approvals` GET; `/approvals/:entity/:id` POST; `/approvals/bulk` POST | Legacy direct; action POST body `{action,note}`; bulk body `{items:[{entity,id}]}`. |
| `accessApi.getGrants/grant/revoke` | `/access?entity&entityId` GET; `/access` POST; `/access/:id` DELETE | Legacy direct; record-access grant DTO entity/entityId/userId/accessType. |

### Wallet routes: permission and scope evidence

- `GET /employee-wallet`: cashAdvance:view; if employeeId is supplied, validates that employee under employee access scope; without employeeId, iterates wallets and checks each employee against scope. Optional date and pagination filters affect ledger response.
- `GET /employee-wallet/ledger/:employeeId`: cashAdvance:view; validates employee under access scope before returning ledger.
- `GET /employee-wallet/transfer`: cashAdvance:view; transfer access scope.
- `POST /employee-wallet/transfer`: cashAdvance:create; validates positive amount and distinct source/destination employee IDs, then delegates to `walletService.createTransfer`. Route itself does not visibly check both employee IDs against actor scope; service-level checks must be inspected/tested.
- `POST /employee-wallet/transfer-to-wallet`: requires both cashAdvance:create and wallets:manage; validates positive amount and delegates employeeId/walletId/force to wallet service. Route itself does not visibly check employee or wallet scope; service-level checks and force privilege separation need proof.

### Record-access routes: high-priority authorization concern

- `GET /access`: requires expenses:view and validates entity against RECORD_ENTITIES, but the inspected query filters by entity/entityId without visibly calling `canManageRecord` or checking that the caller may view/manage the target record. Test known-ID grant enumeration by a user with broad expenses:view but no target record access.
- `POST /access`: requires expenses:edit; validates entity and calls `canManageRecord` for the target owner before upserting a grant. The record lookup is by raw entity ID; verify tenant/company scope in `canManageRecord` and validate the recipient user belongs to the same company/tenant.
- `DELETE /access/:id`: requires expenses:edit and deletes by grant ID; inspected handler does not visibly verify the caller owns/canManage the underlying record or is the grantor/admin. Test revocation of another user's grant and cross-company grant IDs.
- Grant upsert and audit log creation are separate database operations, not visibly one transaction. Verify audit failure cannot leave an untracked grant/revoke.

### BFF proxy/session contract

The catch-all `/api/bff/[...path]` supports GET/POST/PUT/PATCH/DELETE. It classifies paths through `isRustRoute`:
- Rust-known prefixes are proxied to `/api/v1*` with the HttpOnly access cookie; refresh cookie is forwarded only to Rust auth refresh/logout.
- Non-Rust paths are proxied to legacy Next.js `/api*` with a verified legacy JWT from the separate legacy-token cookie.
- It strips hop-by-hop/cookie/host/content-length headers, preserves separate Set-Cookie values, forwards request bodies as bytes and returns upstream status/body.
- Therefore, callers using `/api/bff/... ` are not equivalent to callers using direct `/api/...`; the BFF catch-all does not automatically intercept direct legacy routes.

Dedicated BFF handlers for admin users/permissions and auth are not all routed through the catch-all. They make explicit Rust requests and must be included separately in DTO, origin/CSRF, session and compensation tests.

### New adversarial acceptance cases

- Access grants: cross-tenant record IDs, recipient user from another company, unauthorized grant enumeration, unauthorized revocation, and grant/audit atomicity.
- Wallet transfers: source and destination both scoped, employee-to-company-wallet recipient/wallet scoped, force flag privileged, concurrent transfer cannot overdraw, retry cannot double debit/credit.
- Session proxy: forged legacy JWT never reaches Rust; Rust opaque access cookie never reaches legacy; refresh cookie only reaches refresh/logout; Set-Cookie headers remain separate; upstream timeout maps to 502 without leaking secrets.
- Cache: user/company switch cannot reuse prior user's cached GET response; cache invalidation must cover all dependent list/detail/dashboard/ledger keys after mutation; stale GET cannot cross auth-generation boundary.
- Admin permission sync: Rust-first/legacy-second write and compensating rollback failure must be observable and reconcilable; test unmapped identity and stale mapping cases.
- Expense upload: same-origin/CSRF behavior, file type/size limits, safe retry after refresh, duplicate upload handling, and authorization before file persistence.

This completes the method inventory of the shared `api.ts` wrapper. It does not complete the repository-wide raw fetch/import graph: the GitHub code-search index returned no results for broad fetch/URLSearchParams queries, so targeted tree/path inspection is still required. No runtime or test code changed; no tests were executed.


## 20. Follow-on UI upload/download and payroll export consumer evidence

### Identity-document UI upload consumers

The employee and contractor identity-document tabs perform direct browser `fetch` to upload endpoints, then separately update the parent record with the returned public path:
- Employee ID scans: `employee-id-documents-tab.tsx` SHA `4a5047c7f70347d2bd0412b58ae15e6cb93103ae` posts multipart `front|back` plus `employeeId` to `/api/employees/upload`, then calls `employeesApi.update` to persist the path.
- Contractor ID scans: `contractor-id-documents-tab.tsx` SHA `9a58d4b66f5b66feb056b81683bfc1a42ff49577` posts multipart `front|back` plus `contractorId` to `/api/contractors/upload`, then calls `useContractorStore.updateContractor` to persist the path.
- Employee HR profile: `employee-hr-profile.tsx` SHA `76a15c4cc6a77868a623107a9021ec206055df54` directly posts contract/document multipart files to `/api/employees/:id/contracts/upload` and `/documents/upload`; returned fileUrl is linked in the profile.
- These are separate network writes: file persistence can succeed while the subsequent parent-record update fails, leaving an orphan. Add compensating cleanup or staged upload/commit behavior and test partial failure.
- Both identity tabs read localStorage auth_token and set a Bearer header manually; no coordinated refresh/retry helper is used. A 401 during upload does not follow the shared request helper's refresh path.

### Runtime upload serving route — critical data classification gate

`src/app/uploads/[...path]/route.ts` SHA `3dec8a4f2468b1133cbaca8519a6d431dcd1ec0c` serves any file under `public/uploads` through a GET route. The handler checks only that the resolved path remains under the uploads root; it does not call authentication, permission checks, record-level access, tenant scope or ownership checks. Responses use `Cache-Control: public, max-age=31536000, immutable`. This confirms that files stored there are publicly retrievable by path, not protected downloads. This is a security design blocker if the directory contains identity scans, employee contracts/documents, expense attachments or other confidential records. Do not infer that path traversal is possible: the route includes a resolved-path containment check. The required decision is data classification: move confidential documents to private storage with authenticated, scoped download URLs/proxy; keep only explicitly public assets in public uploads. Test direct unauthenticated GET, guessed/known paths, cross-tenant access and cache invalidation/revocation.

### Payroll export and project-cost report consumers

- `payroll-export-dropdown.tsx` SHA `047d55439e24f5e17732e6e04892e43beb6265a1` calls `GET /api/payroll/export?format=json` for client-side Excel/PDF and `GET /api/payroll/export` for CSV. The route requires employees:payroll:view and applies employee access scope before shaping rows. Excel and PDF are generated client-side from the JSON response; CSV is server-generated. Confirm identical employee scope and period filters across all three formats, CSV formula-injection protection, and that no sensitive payroll fields are included beyond role permissions.
- `project-cost-reports-tab.tsx` SHA `6c963de11f54500a2cdba8ad601b442964f76870` directly calls `GET /api/project-cost/summary` twice (initial screen and fresh PDF generation) using the legacy bearer token. The handler requires projectCost:view and constructs separate scopes for expenses, fuel transactions, machinery, machinery rates and timesheets; it aggregates approved expenses and operational costs. Test that every contributing domain uses the same project/company scope and that the displayed summary and downloaded PDF use identical calculation rules.
- `settings-center.tsx` SHA `4a33901466200ceac78757ce465a5e595d5a3fa4` directly calls Rust BFF company settings domain endpoints for load/save; keep separate from the legacy `settingsApi.get()` used by payroll export for company name until migration parity and source-of-truth are explicit.
- `legacy-settings-import-panel.tsx` SHA `58412732f34900e9a9f068a99e8a21343b2a1140` calls the dedicated preview/apply importer service, which has a read-only preview and explicit apply operation; this remains a migration workflow, not an ordinary settings CRUD API.

### Additional upload and export route distinctions

- `/api/payroll/export`: employees:payroll:view and employee access scope; CSV and JSON formats.
- `/api/project-cost/summary`: projectCost:view and separate expense/fuel/machinery/rate/timesheet scopes.
- `/api/contractors/upload`: permission chosen based on temporary upload vs contractorId update; image size/type checks and image resize; writes public upload paths.
- `/api/employees/upload`: always employees:create even when employeeId is provided; image size/type checks and image resize; writes public upload paths.
- `/api/employees/:id/contracts/upload` and `/documents/upload`: separate domain permissions; verify parent employee path scope and private file handling.
- `/api/expenses/upload`: expenses:create, 10 MB limit and MIME allow-list; writes public upload path.
- `/api/assets/upload`: assets:create; inspect size/type/content validation and storage behavior separately.
- `/api/settings/upload-logo`: settings:edit, 5 MB limit and MIME allow-list; logo is likely intended public, but verify content signature and safe image decoding.

### New acceptance tests and remediation decisions

1. Public upload GET must be classified as either deliberately public or confidential. Identity scans and HR documents should not remain publicly cacheable.
2. Verify content bytes/signature, extension, filename, image decoder limits, decompression bombs, and MIME spoofing on every upload handler. MIME allow-list alone is not proof of file content.
3. Verify employeeId/contractorId supplied to upload endpoints is bound to actor scope and that update permission, not create-only permission, governs existing-record updates.
4. Verify direct upload callers have refresh behavior consistent with session design and that upload plus metadata update has cleanup/compensation on second-step failure.
5. Payroll CSV must neutralize formula-leading cells; JSON export must not expose hidden fields; PDF/XLSX totals and employee scope must reconcile to source payroll.
6. Project-cost PDF must be reconciled to each scoped source query and test cross-project isolation across all contributing domains.

No runtime or test code changed; no tests were executed. The public upload route finding is a source-confirmed unauthenticated file-serving behavior; whether that is an exploitable confidentiality defect depends on which classes of documents are stored there, but the inspected UI explicitly stores identity documents in this upload tree.


## 19. Shared `src/services/api.ts`: complete exported-method transport and route map

This pass enumerated the exported API groups in `src/services/api.ts` and followed their exact endpoint construction into the legacy route tree or BFF proxy. The wrapper is a mixed transport facade, not a unified Rust client.

### Transport/session layer

- `request<T>` attaches a localStorage legacy JWT as Bearer when present, uses JSON content type by default, retries a 401 through `/api/bff/auth/refresh` when a legacy token or canonical cookie session is present, then clears the legacy token and may redirect to `/` after a failed refresh.
- The refresh flow coordinates tabs with Web Locks when available, rotates the canonical Rust HttpOnly session and refreshes the short-lived legacy JWT. The wrapper tracks an in-tab generation to avoid a stale 401 rotating a newer session.
- `mutate` calls `request` and invalidates in-memory GET cache keys whose endpoint includes a supplied module prefix. GET TTL is 15 seconds for dashboard/summary/stats, 30 seconds for list/types/stock, otherwise 10 seconds; cache key is method + exact endpoint.
- `expensesApi.uploadAttachment` is a separate FormData upload path with explicit Bearer token, refresh retry and expense cache invalidation. It does not use `request`/generic JSON handling.
- The BFF catch-all at `/api/bff/[...path]` sends paths registered in `RUST_ROUTE_PREFIXES` to the Rust API using the HttpOnly cookie; non-Rust paths beneath `/api/bff/*` go to the legacy upstream using Bearer auth. It filters hop-by-hop headers and forwards refresh credentials only for Rust refresh/logout. This catch-all does not intercept arbitrary direct `/api/<legacy-route>` requests.

### Exported method inventory

| API group / methods | Exact endpoint and verb | Transport and response contract |
|---|---|---|
| `usersApi.getAll/create` | GET/POST `/api/bff/admin/users` | Rust BFF; GET returns company-scoped user list; POST sends email, full_name, password, role_code and optional project_ids/project_role. |
| `usersApi.update` | PATCH `/api/bff/admin/users/:userId` | Rust BFF route plus compatibility synchronization to the legacy user record; sends full_name/role_code/status. Verify consistency/compensation on partial failure. |
| `usersApi.getLegacyCandidates/linkLegacyIdentity` | GET/POST `/api/bff/admin/identity-mappings` | Rust super-admin only; maps legacy identity to canonical Rust identity and migrates permission overrides. |
| `usersApi.getPermissions/setPermission/clearPermission` | GET/PUT/DELETE either `/api/users/:legacyUserId/permissions` or `/api/bff/admin/users/:userId/permissions` | Conditional dual path. Legacy-ID route requires `users:managePermissions`, a canonical Rust session and proxies the permission override to Rust while mirroring Prisma state with compensation on failure. Canonical route proxies directly to Rust and validates UUID, request origin and DTO. Payload casing differs by path: `permissionName` vs `permission_code`. |
| `costCentersApi.list/create/update/archive` | GET/POST `/api/bff/cost-centers`; PUT `/api/bff/cost-centers/:id`; POST `/api/bff/cost-centers/:id/archive` | Rust BFF. Update/archive use optimistic `expected_version`; archive body carries expected_version. |
| `projectsApi.list/create/update/listMembers/upsertMember/removeMember` | GET/POST `/api/bff/projects`; PATCH `/api/bff/projects/:id`; GET/PUT `/api/bff/projects/:id/members`; DELETE `/api/bff/projects/:id/members/:userId` | Rust BFF. List query supports status/search; create/update uses snake_case project DTO and minor-unit contract value; member writes carry user_id and role. |
| `projectExpensesApi.listAccounts/listCostCenters/create/budgetVariance` | GET `/api/bff/accounts`, GET `/api/bff/cost-centers`, POST `/api/bff/expenses`, GET `/api/bff/projects/:id/budget-variance` | Rust BFF. Expense request uses expense_date/account_id/amount_minor/currency/project_id/cost_center_id/description; response is Rust project-expense DTO including optional budget warnings. |
| `authApi.register/login/me/refresh/logout` | POST `/api/auth/register`, POST `/api/auth/login`, GET `/api/auth/me`, POST `/api/bff/auth/refresh`, POST `/api/bff/auth/logout` | Mixed compatibility facade. Register route deliberately returns 410 Gone; login/me proxy Rust and shape compatibility data; refresh/logout use static BFF handlers and cookie session. The register method remains present in client code but cannot successfully register. |
| `expensesApi.getAll/getById/create/update/delete/bulkDelete/bulkCreate/getDashboard/uploadAttachment` | GET/POST `/api/expenses`; GET/PUT/DELETE `/api/expenses/:id`; POST `/api/expenses/bulk-delete`, `/api/expenses/bulk`, `/api/expenses/upload`; GET `/api/expenses/dashboard` | Direct legacy handlers, not Rust BFF. GET filters serialize repeated category/paymentMethod values, dates, amount bounds, payer/payee IDs, tags, pagination and sort. Create/update/delete can affect linked finance records; bulk delete reverses linked transactions; bulk create validates referenced employee/contractor scopes. Upload is FormData and public upload path behavior is covered in §15. |
| `employeesApi.list` | GET `/api/employees/list?status&lite` | Direct legacy employee list handler; response `ApiResponse<EmployeeListItem[]>`. |
| `cashAdvanceApi.createTransaction/getTransactions/deleteTransaction/updateTransaction` | POST/GET `/api/cash-transactions`; DELETE/PATCH `/api/cash-transactions/:id` | Direct legacy cash transaction routes; permission and scope described in §18. |
| `cashAdvanceApi.createTransfer/getTransfers` | POST/GET `/api/employee-wallet/transfer` | Direct legacy employee wallet transfer. Create validates transfer DTO and invokes wallet transfer service; verify source/destination employee scope, balance and paired ledger entries atomically. |
| `cashAdvanceApi.transferToWallet` | POST `/api/employee-wallet/transfer-to-wallet` | Direct legacy handler requires both cashAdvance:create and wallets:manage; sends employeeId, walletId, amount, note and force. Verify employee/wallet company/project scope, force authorization, and balanced ledger effects. |
| `cashAdvanceApi.getEmployeeWallets/getEmployeeWallet/getEmployeeLedger` | GET `/api/employee-wallet`; GET `/api/employee-wallet?employeeId&dateFrom&dateTo&page&pageSize`; GET `/api/employee-wallet/ledger/:employeeId` | Direct legacy routes; employee ID is checked against employee access scope before wallet/ledger read. |
| `attendanceApi.getAll/create/getDay/update/delete/getSummary/bulkCreate` | GET/POST `/api/attendance`; GET `/api/attendance/day`, `/summary`; PUT/DELETE `/api/attendance/:id`; POST `/api/attendance/bulk` | Direct legacy attendance handlers; query DTOs include employee/search/date/status/page/pageSize; bulk sends `{records}`. Preserve attendance rules and payroll recomputation; see §18. |
| `approvalsApi.getAll/approve/approveMany/reject` | GET `/api/approvals`; POST `/api/approvals/:entity/:id`; POST `/api/approvals/bulk` | Direct legacy approval routes. Single action body action/note; bulk body items[{entity,id}]. Per-entity permission and transactional state transitions; see §18. |
| `accessApi.getGrants/grant/revoke` | GET/POST `/api/access?entity&entityId` / `/api/access`; DELETE `/api/access/:id` | Direct legacy record-access routes. Read requires expenses:view; grant/revoke require expenses:edit; entity names are validated against supported models and grant target/record authorization must be checked. |

### Cross-cutting gaps from this method inventory

1. `authApi.register` still advertises an operation whose handler is explicitly retired (410). The UI must not present it as an available self-registration path.
2. `usersApi` conditionally switches between a legacy compatibility endpoint and canonical Rust endpoint based on whether a legacyUserId is supplied. The DTO field naming, response envelope, permission authority and cache invalidation differ.
3. The `request` cache key includes the full endpoint string but does not include user/session identity. Session changes do not visibly clear all cached GET data. Verify logout/login account switching cannot expose stale prior-user responses; this is a high-priority browser acceptance case.
4. `mutate` invalidates only keys containing its caller-supplied module prefix. Confirm every mutation invalidates all dependent dashboards, summaries, wallet balances, payroll and reports; under-invalidation can leave stale finance data.
5. Several mutation methods interpolate IDs directly rather than consistently applying `encodeURIComponent` (for example expense, cash transaction, attendance and access IDs). Verify IDs are canonical UUIDs or encode them consistently.
6. The BFF client types use Rust snake_case and minor-unit monetary DTOs, while legacy clients use camelCase and major-unit numeric amounts. Adapters must explicitly convert and test rounding/sign conventions; no silent shape normalization is evidenced here.
7. Record-access grant/revoke is still legacy transport even though canonical project membership and permission overrides are Rust BFF. Do not assume the Rust membership model replaces record-level legacy grants without an explicit preserve/replace decision.
8. Direct `/api/expenses/*`, `/api/attendance/*`, `/api/employee-wallet/*` and `/api/access/*` requests are not redirected by the BFF prefix registry. A Rust prefix registration elsewhere does not prove these UI methods have migrated.

### Route and source anchors

- Generic client: `src/services/api.ts` SHA `40448bc3c5750a870e1bc0a53bba7f7553eafce5`.
- BFF catch-all: `src/app/api/bff/[...path]/route.ts` SHA `42a1e693687ccca83f2d8b175a2cc4a5987732bd`; registry `src/lib/bff-routing.ts` SHA `4d6b825b580004005e95b28f88ec9f64a7a2a010`.
- Auth route anchors: login `410c51e79190ec0e43462db7c03f026e16074f94`, register `640a8318a26839b85246f5223e7fda56de978837`, me `0e25db4b02d5e1ee2f435001dd009a8e50a9495a`, refresh `468e9603cf0f0b254fe11dda16e7737912fa5126`, logout `c32c94874768cbb3c5c469b58ddd9d66c1dfdf8c`.
- Permission compatibility route `src/app/api/users/[userId]/permissions/route.ts` SHA `f900ce0802a97bc10f2140ee71fe0e815ca9ed10`; canonical user permissions BFF `aa85676207aacf805ffd974ca3a1f5b86b5e1946`; identity mapping BFF `9af6462c0fc9fe2b19e864ac6d5de8fc37bb17aa`.
- Employee wallet routes: `d91ddcc9981c1048c9d3a3d743b98cbb1fc99dff`, `c0a2c66598092b049c993567d2f9e1a44d33db85`, `bc8ed8418b8341a1d63ff373b8106b060c70cf6`, `0ecc933b0d0203836d15ac93989ecd9ff9b83dd8`.
- Wallet management routes: `dbd5e601a4cfad2e3ad690a5ac681a75dcd3e674`, `11d114900c9fda2dcd1505bb594ebac800270c22`, `43a71240705a79021bc8c689b8ea7516fa8d2719`, `885a9e417fced262c66dc0bbb97db55c201139fd`, `80a774a101da9fd483ce43e387da63fcda67ceec`, `ca313ea38a5313bed61d3d496221fc1606a9d46f`.
- Record access routes: `926b70c2b766fdb5770cedcdc1f7188af3a04606`, `3d6122aeb4bc0c8bcc696abac0b4a4f202a35c88`.

This is a method inventory and source crosswalk, not a complete DTO proof. Rust handler schemas, all failure envelopes, tenant/project scope and exact browser consumers still need to be reconciled before any API is declared parity-complete. No code or test files changed and no tests were executed.


## 20. Dynamic upload, document-serving and export consumer paths: deeper reconciliation

### Browser-side dynamic paths

- Expense PDF download and preview are generated client-side from the already-loaded expense array using `@react-pdf/renderer`. They fetch company name through the legacy settings service, then create/revoke Blob URLs. The component-level PDF permission is `reports:generatePdf`; this is a UI gate, not a substitute for server-side row scope on the source expense query.
- Payroll export uses a direct raw `fetch('/api/payroll/export...')` with the current legacy Bearer token. CSV is downloaded as a server response Blob; JSON mode is fetched and transformed client-side into XLSX or PDF. The route enforces `employees:payroll:view` and employee access scope. JSON and CSV filters are built from the active payroll filters, but browser tests must verify exact parity between on-screen rows and every export format.
- Employee and contractor ID document tabs use direct multipart `fetch` calls to their upload endpoints, then separately PATCH the employee/contractor record with the returned public path. These are two independent writes: upload success followed by metadata update failure leaves an orphaned file. The current flow does not visibly delete or compensate the uploaded file after the second request fails.
- ID image rotation/capture is client-side (canvas/image processing) before upload. This does not establish server-side file-content validity.
- The employee/contractor document metadata endpoints accept `fileUrl` values in JSON. The upload route returns a public path; no server-side binding between the metadata URL and a previously uploaded object was found in the inspected handler. Validate URL/path ownership and allowed storage prefixes.

### Public upload serving route

`src/app/uploads/[...path]/route.ts` serves files directly from `public/uploads`, checks that the resolved path remains inside the uploads root, infers Content-Type from the extension, and responds with `Cache-Control: public, max-age=31536000, immutable`. It performs no authentication or record-level authorization. This is an explicit source finding; whether identity documents are intentionally public is a product/security decision that must be resolved before A8 approval. The catch-all test currently verifies content type, existing/missing file handling, traversal rejection and empty paths, but does not test anonymous access denial or private document access.

### Additional upload-handler source findings

| Handler | Current source behavior | Unresolved authorization/validation concern |
|---|---|---|
| POST `/api/employees/upload` | Requires `employees:create`; accepts optional employeeId and writes under that employee's public folder, or temp folder when absent. | Existing-record UI uses it for ID image updates, but the route still requires create permission and does not visibly verify employeeId existence or actor's employee scope. |
| POST `/api/machinery/upload` | Requires `machinery:create`; accepts optional machineryId and writes under that machinery's public folder or temp folder. | No visible machineryId record/scope lookup; existing-record edit flow may be blocked for users with edit but not create. |
| POST `/api/contractors/upload` | Chooses contractors:edit when contractorId is supplied, otherwise contractors:create; writes ID images to public folder. | Does not visibly resolve contractorId against actor scope before writing. |
| POST `/api/employees/:id/documents/upload` | Requires employees:documents:manage; shared helper validates declared MIME/size and saves to public folder. | Does not visibly look up parent employee or apply employee access scope before creating file. |
| POST `/api/employees/:id/contracts/upload` | Requires employees:contract:manage; shared helper saves to public folder. | Does not visibly look up parent employee or apply employee access scope before creating file. |
| POST `/api/assets/upload` | Requires assets:create; shared helper stores file under public assets folder. | No assetId/parent record binding; confirm whether this is intentionally an unattached staging upload. |
| POST `/api/expenses/upload` | Requires expenses:create; accepts broad image/PDF/Office/CSV MIME allow-list, preserves extension from supplied filename and writes to public uploads root. | No expenseId/parent scope binding; content is checked by declared MIME rather than a verified file signature in this handler. Filename extension and CSV/HTML active content handling need explicit policy. |
| POST `/api/settings/upload-logo` | Requires settings:edit; accepts SVG and common raster MIME, preserves user-supplied extension, stores under public uploads root. | SVG uploaded into public path needs active-content/content-disposition policy; signature validation and safe extension allow-list are not visible. |

The shared `saveEmployeeUpload/saveAssetUpload` helper limits size to 10 MB and declared MIME to JPEG/PNG/WebP/GIF/PDF; it uses Sharp for compressible images, but for GIF/PDF keeps original bytes and extension. Extension derives from the original filename for non-compressed files. No content-signature validation is visible in this helper.

### Existing tests inspected (coverage, not execution)

- `tests/api/assets-upload.test.ts`: image/PDF upload, MIME/size rejection and unauthenticated request denial.
- `tests/api/employee-uploads.test.ts`: employee document/contract upload, image resizing, MIME/size rejection and user-role denial. It does not visibly test cross-employee IDs or project/tenant scope.
- `tests/api/uploads-catchall.test.ts`: serves a file, MIME type, missing file, path traversal and empty path. No anonymous-vs-authenticated or private-document authorization case.
- `tests/api/payroll-export.test.ts`: JSON/CSV filters, single-employee scope and missing payroll permission. No CSV formula-injection test or full UI-vs-export equivalence across CSV/XLSX/PDF.

### New A8 acceptance requirements

1. Decide and document whether employee/contractor identity documents, contracts, expense attachments and other uploaded files are public. If private, replace public static serving with authenticated, tenant/project/record-scoped download and safe cache headers.
2. Add cross-tenant and cross-project upload tests for supplied employeeId, contractorId and machineryId; no file should be written on authorization or parent mismatch.
3. Align upload permission with the action (create vs edit/manage) and verify the referenced record is in actor scope.
4. Make upload + metadata persistence atomic where possible, or add compensating delete/orphan cleanup and retry-safe behavior.
5. Test actual file signatures, extension/content mismatch, oversized multipart bodies, malicious filenames, SVG handling and PDF/Office active content policy.
6. Test anonymous access, cache behavior after permission revocation, ID guessing, and direct URL sharing against every document category.
7. Add CSV formula-injection coverage for values beginning with `=`, `+`, `-`, `@`, tab and carriage return; standard quote escaping alone does not neutralize spreadsheet formulas.
8. Verify the payroll export endpoint returns only authorized rows for every filter combination and that client-generated XLSX/PDF exports contain exactly the same authorized dataset.
9. Verify all Blob URLs are revoked on close, replacement and error/unmount paths; avoid immediate revoke before download has safely started where browser behavior is unreliable.

Source anchors: PDF download `a664a7f7955ae6decb073ec1104a02c5c9e7e3f8`; PDF preview `30841e57bf04be4d088a649f98499b1957b4392e`; contractor ID tab `9a58d4b66f5b66feb056b81683bfc1a42ff49577`; employee ID tab `4a5047c7f70347d2bd0412b58ae15e6cb93103ae`; payroll export dropdown `047d55439e24f5e17732e6e04892e43beb6265a1`; upload file serving `3dec8a4f2468b1133cbaca8519a6d431dcd1ec0c`; upload helper `4dc6e9bb53887f54bfe47e2f021504672e8ad5cd`; employee upload `ebd49e638bcd25f6ecf75bb4fae4a18743d3acb5`; contractor upload `c4f5f68ad4c09c65004b7a7fe742a892d47a7d2c`; machinery upload `deaafab70cbb48fd2e0514e550853b2062b02f65`; employee document upload `f48b19803a608ac0a42c961958f2ae0690413c63`; employee contract upload `1d201fdb875a6a3d371dcb2fef04aea25d438f8b`; expense upload `25c1277395b9c93494c3496e5b4a43c8fcd2c5cd`; settings logo upload `84c1517f4f1d16dda3e0f99c5c86f0aa577e2bb4`; payroll export route `3f9ca6366cb6a0aedf973613a6205a856553f5fe`; contractor document metadata `5e486517c04037f3032668a6370f2453d5e2e92a` and `d4c6c1a60b4684e5de538f2afcb81144a15e5e60`; employee document metadata `05d6916f027f528419acfd5401e424232729bfa6`.

No runtime or test code changed and no tests were executed. The existing test files were read as evidence only.


## 21. Endpoint-to-test coverage reconciliation: selected adversarial domains

The repository tree at the current branch head contains 203 Next.js API route handlers and 61 `tests/api/*.test.ts` files. This is a repository inventory, not a 1:1 coverage ratio: several test files exercise multiple endpoints, while many route families share integration suites. The selected review below compares the highest-risk methods from §§17–20 with the existing test names/assertion intent.

| Domain / behavior | Existing test evidence | Remaining gap in inspected tests |
|---|---|---|
| Employee bulk action | `employee-bulk-deactivation.test.ts` covers quit date persistence, repeated deactivation and activation reset. | No visible test for delete requiring employees:delete, cross-scope bulk IDs, partial out-of-scope selections or zero mutation for unauthorized mixed IDs. Contractor bulk-action tests do cover permission separation and out-of-scope filtering, so employee parity is a concrete missing comparison. |
| HR child resources | `hr-endpoints.test.ts` covers sensitive permission gates, own-record scope for contracts, HR creation/list flows, payroll read/generate/approve. | No visible cross-parent leaveId test for PATCH `/employees/:id/leave/:leaveId`; no visible test that documents/contract upload parent ID is in employee scope. |
| Payroll bulk approval | `payroll-bulk-approve.test.ts` covers DRAFT-only, duplicate ID de-duplication, empty/oversized batch and manage permission. | No visible test with an out-of-scope employee payroll ID mixed with an in-scope ID, nor all-out-of-scope no-side-effect assertion. |
| Payroll reconciliation | `payroll-reconcile.test.ts` covers auth, reconciliation from linked salary expense and dry-run no-write behavior. | No visible supplied-payrollIds cross-scope test, repeated/concurrent reconciliation test, or explicit proof that reconciliation never mutates wallet/cash/ledger records under retry. |
| Payroll export | `payroll-export.test.ts` covers JSON/CSV filters, single-employee filter and payroll:view permission. | No visible formula-injection test; no XLSX/PDF browser-export parity test; no direct test for malformed sort/date/range combinations or very large result limits. |
| Inventory | `inventory.test.ts` covers master-data flow, duplicate code and route permissions; `stock.test.ts` covers receipt, invalid payload, permission gates, adjustment approval and reversal; `inventory-billing.test.ts` covers billable prices, issue cost basis, free issue, valuation and posted-value immutability. | Need explicit concurrent issue/transfer race tests, duplicate idempotency-key replay, cross-project warehouse/stock-card scope, partial transfer failure rollback, no negative stock under concurrency and zero-side-effect unauthorized movement. |
| Fuel | `fuel.test.ts` covers company/container balances, no-negative issue/transfer, same-container rejection, total-cost recompute and usage container validation. | Need cross-tenant/container scope tests for every operation, concurrent stock contention, retry/idempotency and no-side-effect rollback for failed paired transfers. |
| Machinery operations/supplies | `machinery-ops.test.ts` covers assignment history, daily log validation, duplicate date, downtime, fuel variance and out-of-scope access. `machinery-supplies.test.ts` covers auth, issue, install/reverse, settlements and claim attachment. | Need broader duplicate issue/reversal idempotency, cross-project parent/settlement substitution, concurrency and full stock+contractor ledger zero-side-effect assertions. |
| Reimbursements | `reimbursements.test.ts` covers payment state, employee mismatch, wallet requirement, permission and employee visibility scope. | Add duplicate/concurrent payment and explicit no duplicate wallet/expense/ledger postings. |
| Loans | `loans.test.ts` covers issue/approval, positive amount, edit restrictions, repayment balance and overpayment rejection. | Add cross-project loan IDs, duplicate/concurrent repayment and exact cash/wallet/expense/ledger side-effect assertions. |
| Employee wallet transfer | `transfer-to-wallet.test.ts` covers transfer, invalid amount, wallets:manage gate, insufficient balance and force behavior. | Add employee/wallet cross-scope, replay/concurrency and balanced paired ledger assertions for force path. |
| Uploads and file serving | `assets-upload.test.ts`, `employee-uploads.test.ts`, `uploads-catchall.test.ts` cover common MIME/size, role and path traversal cases. | Missing cross-tenant/parent ID binding, anonymous identity-file denial, cache/privacy after permission revocation, upload+metadata compensation and content signature tests. |
| Backup | `backup.test.ts` covers non-admin denial, password gate, create manifest and restore. | Add archive traversal/malformed archive, concurrent restore, CSRF/origin and rollback-on-failure coverage; inspect whether generated backup bytes can be reached through public uploads. |
| Approvals | `approvals-list.test.ts` covers pagination and auth; `approvals-bulk.test.ts` covers empty list, multi-record approval, already-approved skip and audit event. | Add mixed-entity permission boundary, cross-scope IDs, duplicate concurrent actions, stale-state race and all-or-nothing/partial-result semantics. |
| Record-level access | The route and UI wrapper exist; no dedicated `tests/api/access*.test.ts` appeared in the API test inventory. | Add supported-entity matrix, grantor authority, target user company/project scope, owner/self escalation, revoke-other-company grant and stale grant/cache behavior. |

### Source-level acceptance matrix additions

- **SEC-EMP-BULK-01:** unauthorized delete permission → 403 and zero employee mutations; **SEC-EMP-BULK-02:** mixed in/out-of-scope IDs → only explicitly allowed behavior, no silent unauthorized mutation.
- **SEC-EMP-CHILD-01:** leaveId belonging to another employee → 404/403 and no leave or audit write.
- **SEC-PAY-BULK-01:** bulk approve supplied out-of-scope payroll ID → no cross-scope approval; assert no approvedAt/approvedBy/audit/ledger side effects.
- **SEC-PAY-RECON-01:** cross-scope payrollIds → no data exposure or mutation; **TX-PAY-RECON-02:** repeated/concurrent reconcile → stable, no duplicate financial entries.
- **SEC-UPLOAD-PARENT-01:** employee/contractor/machinery upload ID outside actor scope → reject before filesystem write.
- **SEC-UPLOAD-PRIVATE-01:** anonymous GET for identity/contract/expense files → denied when policy says private; no public cache header.
- **SEC-UPLOAD-COMP-01:** metadata write failure after upload → file cleanup or durable retry/compensation.
- **SEC-CSV-01:** malicious spreadsheet formula values remain inert in CSV.
- **SEC-ACCESS-01:** record access grant/revoke must not permit cross-company or unauthorized grantor/target changes.
- **TX-INV-CONC-01:** concurrent issue/transfer cannot drive available quantity below zero; paired transfer rows and balances remain consistent.
- **TX-SUPPLY-01:** repeated install/reversal and claim settlement apply/remove cannot duplicate or orphan stock/contractor ledger postings.

This is test-source inspection only. It does not mean any listed test was run in this continuation. The endpoint/test map is still selected rather than exhaustive across all 203 handlers.


## 22. Additional nested consumer and raw-request reconciliation

This continuation inspected a targeted set of nested contractor/employee tabs, the record-access dialog, payroll export dropdown, PDF download component, contractor/employee report tabs, the legacy settings-import panel, the contract service client and contractor store. This is a targeted continuation, not a complete repository-wide import/use graph.

| Consumer | Source-observed request or data path | A8 implication |
|---|---|---|
| `src/components/contractor/contractor-contracts-tab.tsx` | The mounted contractor contracts tab calls `contractsApi.list/get/create/update/remove`, plus rate and variation operations. The service client uses direct `fetch` against `/api/contracts*`. | Contract UI is an active legacy consumer; contract routes must be reconciled method-by-method, including nested rate/variation authorization and parent-contract binding. |
| `src/components/employee/employee-records-tabs.tsx` | Employee contract and document forms perform direct multipart `fetch` to `/api/employees/:id/contracts/upload` and `/documents/upload` with legacy Bearer, then separately call `employeesApi.createContract/createDocument` with the returned `fileUrl`. | Confirms two-step upload/metadata persistence in the employee HR tabs. Upload can succeed while metadata creation fails; no compensating delete is visible in these callers. The upload endpoints must bind the parent employee and the returned file to the same authorized record. |
| `src/components/contractor/contractor-id-documents-tab.tsx` | Direct multipart `fetch('/api/contractors/upload')` with a localStorage Bearer token, then `updateContractor(id, {idImageFront/idImageBack})`. Preview and download use the stored path directly. | Confirms the contractor identity path is a separate upload and metadata mutation and bypasses the shared request/refresh helper. Failure after upload can orphan a public file. |
| `src/components/common/record-access-dialog.tsx` | On open, loads grants through `accessApi.getGrants(entity, entityId)` and loads users through direct `fetch('/api/users')` with `getToken()`; grant and revoke call `accessApi.grant/revoke`. | Confirms the record-access feature is actively consumed by a dialog, not merely dormant route code. The UI filters ADMIN users from the selectable list, but this is not a server-side authorization boundary. Grantor authority, target-user company/project scope, target-record access, and revoke-by-grant-ID checks remain server acceptance requirements. |
| `src/components/payroll/payroll-export-dropdown.tsx` | Direct Bearer `fetch` obtains JSON or CSV from `/api/payroll/export`; JSON is transformed client-side into XLSX and full/summary PDF. CSV and PDF paths create Blob URLs and revoke them immediately after triggering the anchor click. | Confirms CSV is server-generated while XLSX/PDF are client-generated from JSON. Validate identical authorized row sets and filter semantics across formats. Exercise download behavior in supported browsers; immediate Blob URL revocation may race download consumption and must be verified rather than assumed safe. |
| `src/components/pdf/pdf-download-button.tsx` | Expense PDF is generated from caller-provided loaded data, with company name obtained through the legacy settings client; the component creates and immediately revokes a Blob URL after clicking the download anchor. | The PDF permission remains a UI control. The source expense query must enforce row scope, and browser acceptance must verify download completion and URL cleanup behavior. |
| `src/components/reports/contractor-reports-tab.tsx` | Builds reports from contractor, timesheet, fuel-usage and machinery service queries; generates PDFs in the browser. | Report parity depends on the scope and filters of every source query, not just a report permission or PDF generator. Compare visible report inputs with PDF content and ensure all child queries share the same contractor/project scope. |
| `src/components/reports/employee-reports-tab.tsx` | Loads employee lists/details, wallet data and financial summaries; generates employee/list/summary PDFs and client-side Excel. | Sensitive employee/salary columns must be authorized at the source and export-column level. Test that permission changes and employee visibility scope apply equally to screen, PDF and Excel. |
| `src/components/settings/legacy-settings-import-panel.tsx` | The panel calls the legacy settings-import preview and apply client methods. | This is an active consumer of the legacy import workflow. The sanitized-source rehearsal remains a separate acceptance gate; preview/apply must be permissioned, replay-safe and auditable. |

### Hook/store and component graph boundary

The targeted contractor profile path also uses `use-contractor-store`, whose inspected implementation calls contractor, machinery, timesheet and fuel-usage clients. The contractor contracts tab uses a dedicated contract service rather than relying solely on the parent page's service imports. The employee records tab independently invokes employee upload routes and employee metadata methods. These findings demonstrate why page-level import lists alone undercount active API consumers.

The following source blob SHAs were inspected in this continuation:

- Contractor contracts tab: `2447a6c4ff6a658c1f94ccae90deaae5aeab86fd`.
- Contractor ID documents tab: `9a58d4b66f5b66feb056b81683bfc1a42ff49577`.
- Employee records tabs: `b5eb01f37eddf555faf3d8d60d28f6d909e57ff7`.
- Record-access dialog: `54bcc99a1357f76153f4f6d5575bf63b089ec512`.
- Payroll export dropdown: `047d55439e24f5e17732e6e04892e43beb6265a1`.
- PDF download button: `a664a7f7955ae6decb073ec1104a02c5c9e7e3f8`.
- Contractor reports tab: `f0cb9fc52ff4edce596e02b9370b372939c6df5c`.
- Employee reports tab: `44b25b3795709eae15f6fd45d7847b6750e380fa`.
- Legacy settings import panel: `58412732f34900a9e9f068a99e8a21343b2a1140`.
- Contract service client: `97c8621cbc7377fa21bc855748fe411285f14e25`.
- Contractor store: `cda2f53e5a766d3981beb73847a8fb5307696d24`.

### Additional acceptance requirements

1. Exercise record-access grant/list/revoke through the mounted dialog for owner, authorized manager, unrelated same-company user, cross-project user and cross-company user; assert denied attempts produce no grant or revoke mutation.
2. Verify employee/contractor multipart upload plus metadata create/update failure handling, including cleanup, retry and duplicate submission.
3. Verify payroll CSV/XLSX/PDF use the same scoped dataset for the same filters; include salary-field permission changes and out-of-scope employee IDs.
4. Verify PDF and export Blob downloads complete reliably before object URLs are revoked, and URLs are still cleaned on errors/unmount.
5. Verify contractor and employee report source queries apply consistent scope and date filters across all composed child datasets and rendered PDF/Excel output.
6. Exercise legacy settings import preview/apply using a sanitized export, including repeated apply, partial failure, audit trail and permission denial.

This continuation inspected only the named source files and selected call paths. It does not close the complete component/hook/PDF import-use graph, and it does not establish route/DTO parity. No code or test files changed; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 23. Route/service revalidation: record access, payroll payment, fuel bulk and supply reversal

This pass inspects the active server routes and service implementations for several high-impact consumers identified in §§21–22. Findings below are source-observed; no request was executed and no defect was reproduced dynamically.

### Record-level access grant/list/revoke

- `GET /api/access` requires `expenses:view`, validates entity type and then queries grants by caller-supplied `entity` + `entityId`. The inspected handler does not visibly load the parent record, apply `buildAccessScope`, or check that the caller may view that record before returning grant recipients. A user with the broad permission may therefore be able to enumerate grant metadata for a record outside their ordinary scope, subject to other unseen middleware/global guards.
- `POST /api/access` requires `expenses:edit`, loads the target record by ID, and calls `canManageRecord` using its creator. The handler does not visibly load or validate the target user or prove that the target user belongs to the same company/project scope as the record. Grant upsert and audit insertion are separate database operations rather than one transaction.
- `DELETE /api/access/[id]` requires `expenses:edit`, loads the grant by ID and deletes it. The inspected handler does not visibly resolve the parent record or check that the caller is its owner/admin before revocation. Delete and audit insertion are also separate operations.
- The tree contains no dedicated `tests/api/access*.test.ts` file. The record-access dialog consumer is confirmed in §22, but dedicated grant/list/revoke authorization and zero-side-effect tests were not found in the inspected API test set.

### Payroll project allocation and payment

- `GET/POST /api/payroll/[id]/allocations` delegate to `getProjectAllocations(id)` and `setProjectAllocations(id,...)` after permission checks. The route itself does not visibly scope the payroll by employee/project before calling those service methods. Existing `tests/api/payroll-allocations.test.ts` exercises normal set/get, clearing, audit shape, approved payroll behavior and permission denial; it does not visibly exercise cross-employee/cross-project payroll IDs, a mismatched URL parent, or concurrent writes.
- `recordPayrollPayment` in `hr.service.ts` reads the selected payroll, computes its outstanding amount and builds an employee-wide open-payroll allocation queue before entering the write transaction. The transaction writes wallet deduction, payment rows, cash transactions and expenses for the precomputed allocations. The inspected path does not visibly claim payroll/payment state with a conditional update or request idempotency key before those writes. Treat concurrent/replayed payment and exactly-once ledger/cash/expense effects as a P0 verification gate; source inspection alone does not prove overpayment will occur.
- The payment route accepts `walletId` and `evidenceUrl`; service-level wallet authorization and evidence ownership must be proven at the transaction boundary, not inferred from the UI or the caller's payroll permission.

### Bulk fuel usage

- `POST /api/fuel-usage/bulk` validates record shape and runs stock checks plus fuel-transaction/fuel-usage inserts inside one database transaction. This is a useful atomicity baseline for the batch itself.
- The inspected route does not visibly scope or resolve each supplied `contractorId` and `machineryId` against the caller's company/project access before inserting the linked records. It checks container fuel type and available stock, but those checks do not establish parent entity scope.
- The bulk audit log is inserted after the stock/usage transaction commits. If audit insertion fails, the operational writes may already be committed without their corresponding bulk audit event.
- Existing `tests/api/fuel.test.ts` cover single usage container type and insufficient stock, purchase/transfer balances and transaction cost recomputation. The inspected tests do not visibly cover bulk cross-scope parent IDs, duplicate/replay submissions, concurrent same-container contention, or audit failure after commit.

### Machinery supply reversal

- Machinery supply issue has an idempotency-key replay lookup before its transaction, and the creation transaction checks the referenced machinery, contractor, item, warehouse and stock balance. Preserve this positive behavior in the target acceptance baseline.
- Reversal is a multi-stage workflow: it reads the active supply and claim guards, calls stock-ledger reversal in a separate transaction, then finalizes the supply/settlement/claim-deduction changes in another transaction. The finalization transaction rechecks that the supply is still ACTIVE and writes its audit event atomically with finalization.
- If stock reversal commits but finalization later fails for a reason other than the unique reversal guard, the stock ledger and supply/settlement state may temporarily or permanently diverge. Acceptance must inject a finalization failure after the stock reversal and prove safe recovery/replay/repair without duplicate stock restoration or claim deductions.
- Existing `tests/api/machinery-supplies.test.ts` cover issue, installation, reversal, settlement attach/detach and several status guards. The inspected test names do not establish failure injection across the two reversal transactions, concurrent duplicate reversal, or cross-project parent substitution.

### Inspected source blobs

- `src/app/api/access/route.ts`: `926b70c2b766fdb5770cedcdc1f7188af3a04606`.
- `src/app/api/access/[id]/route.ts`: `3d6122aeb4bc0c8bcc696abac0b4a4f202a35c88`.
- `src/app/api/payroll/[id]/allocations/route.ts`: `cfebb1ea656792194a8813bf2ea1d50745d3b53a`.
- `src/app/api/payroll/[id]/payments/route.ts`: `a93cec43378f7726fe4ce87edf640d670ba4f003`.
- `src/services/hr.service.ts`: `da4cc7de684826a9a8b8227d315dae37ecf2534d`.
- `src/app/api/fuel-usage/bulk/route.ts`: `36112d93e3a572be19c72fafeb64f2142fae7cea`.
- `src/app/api/inventory/transactions/[id]/actions/route.ts`: `e1eca7214a5cfb78b4cac86ecf30bc2f18286718`.
- `src/app/api/machinery-supplies/[id]/actions/route.ts`: `93cc0a78c4b89c65667deedc5cbbb6535ef315ac`.
- `src/services/machinery-supply.service.ts`: `2066dd3d74c2f9c0a1c8c57b146ff14ea25165d8`.
- `tests/api/payroll-allocations.test.ts`: `ecc3df2d139796c15435d1f04b771d5c4ef8318f`.
- `tests/api/machinery-supplies.test.ts`: `7f9ad670c68f3f88ab5a0271f6d2f4efb1d2f368`.
- `tests/api/fuel.test.ts`: `a908db06f7ce9245de3ae7aa73f2b29aaa8571aa`.
- `tests/api/inventory.test.ts`: `92310a66bac248096eed72ec7dfb3ce4b109314a`.

No code or test files changed; no tests were executed. This section is a source-level revalidation, not a dynamic security or concurrency result. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 24. Focused test-name reconciliation for the new blockers

A follow-up inspection read the test names and selected assertions for the specific routes/services in §23. This narrows the known gaps; it does not establish test execution or complete coverage.

| Test file | Source-visible coverage | Still not evidenced by inspected test names/assertions |
|---|---|---|
| `tests/api/payroll-payment.test.ts` (6 tests) | Approval accounting entry, partial payments with different methods, over-remaining rejection, draft rejection, payment history and manage permission. | Two concurrent payments against the same outstanding balance; duplicate/replayed request; conditional state claim; wallet/cash/expense/payment rows remain exactly-once after contention or injected failure. |
| `tests/api/payroll-allocations.test.ts` (existing §23 reference) | Normal get/set/clear behavior, audit payload shape, approved payroll/payment interaction and permission denial. | Cross-employee/project payroll ID, project assignment scope, simultaneous conflicting allocation updates and zero side effects for out-of-scope IDs. |
| `tests/api/fuel.test.ts` (9 tests) | Purchase/transfer balance behavior, no-negative issue/transfer, same-container rejection, total-cost recomputation, single usage fuel-type match and stock guard, get-by-ID. | Bulk usage handler coverage, per-record contractor/machinery scope, repeated batch request, concurrent same-container batch contention and audit failure after commit. |
| `tests/api/machinery-supplies.test.ts` (19 tests) | Authentication/permission, validation, issue/list/detail, installation, reversal, settlement apply/detach and claim status guard. | Failure injection between committed stock reversal and final supply finalization, concurrent duplicate reversal, replay recovery and cross-project parent substitution. |
| `tests/api/contracts.test.ts` (26 tests) | Contract creation/list/detail, rate approval and effective-date snapshots, variation approval/rejection, deletion guards and field update. | This test file does not close the distinct active record-access grant/list/revoke authorization gap; no dedicated access API test file was found. |
| `tests/api/payroll-reconcile.test.ts` (3 tests) | Authentication, linked salary expense reconciliation and dry-run no-write behavior. | Cross-scope payroll IDs, concurrent/replayed reconcile and exact-once wallet/cash/ledger effects. |

Inspected test blob SHAs: payroll payment `49da08c187b36b97e0c6bc46c857099f5cb90bcb`; payroll reconcile `c7f36355a70fbfe8119cf2d1adfe936e1ef47398`; fuel `a908db06f7ce9245de3ae7aa73f2b29aaa8571aa`; machinery supplies `7f9ad670c68f3f88ab5a0271f6d2f4efb1d2f368`; contracts `04be08ebd8b51cb9634b43449d3ee6f569f30bd2`.

The acceptance plan should add deterministic concurrency barriers and fault-injection seams only after implementation approval, then assert exact row counts and balances across every affected ledger. Do not treat a passing single-request happy-path test as proof of exactly-once semantics. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 25. Report/PDF consumers and ID-document upload lifecycle continuation

Targeted component and hook inspection on branch `phase2a/contractor-contract-management` adds the following source evidence. The inspection covered the named components below; it is not a claim that every PDF renderer, report tab, or upload consumer in the repository has now been exhaustively traversed.

### Report and PDF data paths

- `PayrollExportDropdown` performs direct browser `fetch` calls to legacy `/api/payroll/export` for JSON and CSV, attaching the legacy Bearer token. JSON is converted client-side into spreadsheet output; full and summary PDF files are rendered client-side from the payroll rows supplied to the component. The UI permission gate for PDF is `reports:generatePdf`; the server-side export endpoint must independently enforce row and sensitive-field scope. CSV download creates an object URL and revokes it immediately after the anchor click; browser-level completion has not been verified.
- `EmployeeReportsTab` and `ContractorReportsTab` generate PDFs in the browser from component-loaded employee, contractor, financial, and operational data. UI PDF permission gates are present. This does not prove that every upstream dataset has the same server-side row scope or salary-field authorization, nor that report output is parity-equivalent to CSV/XLSX.
- `FuelReportsTab` renders purchased-fuel, issued-fuel and usage PDFs from the records already loaded into the component. The inspected export handlers do not make a fresh server-side export request; authorization and row scope therefore depend on the upstream data-loading path as well as the UI action gate.
- `MachineryReportsTab` renders multiple machinery summaries in the browser from component state and uses Blob URLs for downloads. Immediate revocation follows anchor clicks in the inspected handlers; download completion and browser compatibility remain unverified.
- `ProjectCostReportsTab` directly fetches legacy `/api/project-cost/summary` for display and again for PDF export. It conditionally attaches a legacy Bearer header when a token exists. The endpoint must enforce authentication, project scope and field-level financial permissions regardless of the optional client header; no inference about its middleware behavior is made here.
- `PdfDownloadButton` and `PdfPreviewModal` render expense PDFs client-side from supplied expense data and a company name. The download button revokes its object URL immediately after the click. The preview component revokes previous URLs during regeneration/cleanup; browser download/print behavior and lifecycle under rapid open/close remain acceptance-test items.
- The targeted report review did not exhaustively inspect every `src/components/pdf/*` renderer or every report-tab loader. PDF renderers should be treated as presentation-only: they are not an authorization boundary and must not independently widen the data supplied to them.

### ID-document and record upload consumers

- `EmployeeIdDocumentsTab` uploads to `/api/employees/upload`, then separately updates employee ID-image metadata through `employeesApi.update`. A metadata-update failure can leave a stored upload without a linked record unless a compensating cleanup/retry mechanism exists elsewhere; none is visible in this component flow.
- `ContractorIdDocumentsTab` uploads to `/api/contractors/upload`; the component reports success after receiving the returned path. The upload route's parent binding and the subsequent metadata persistence path require their own route/service proof; the component alone does not establish a parent-scope check.
- `EmployeeRecordsTabs` uploads employee contracts/documents first and then creates metadata records with the returned `fileUrl`. These are separate requests, so orphan-file handling and ownership binding must be explicit. Download links use the stored file URL.
- Both employee and contractor ID preview JSX call `URL.createObjectURL(pendingFile)` in render expressions. Repeated renders can allocate additional object URLs; the inspected components do not establish a stable one-per-file lifecycle with cleanup. Require a memoized/revocable preview URL and a test for replacement/unmount cleanup.
- These consumers use direct legacy routes and/or Bearer compatibility rather than demonstrating a complete Rust/BFF file transport. A successful upload response is not proof that the file is private, bound to the correct parent, or safe to serve anonymously.

### Hooks and shared transport boundary

The employee, contractor, asset, machinery and expense Zustand store hooks inspected here delegate their create/update actions to the corresponding service clients. They are state orchestration, not independent authorization boundaries. The shared `src/services/api.ts` still contains direct fetch, legacy Bearer refresh/retry and a separate expense attachment multipart path as recorded in §19; this targeted pass did not find evidence that these remaining direct routes have all been migrated.

### Acceptance additions

- Verify project-cost summary endpoint authentication, project scoping and financial-field permissions with missing, stale and valid session credentials.
- Compare the exact authorized row/field dataset across screen, CSV, XLSX and PDF outputs, including salary-sensitive fields and employee filters.
- Exercise download completion in supported browsers before revoking Blob URLs; test preview rapid open/close and unmount cleanup.
- Ensure every ID/contract/document upload is bound to an authorized parent and private storage reference; inject metadata-write failure and prove cleanup or safe recoverability.
- Test preview object-URL replacement and component unmount cleanup for employee/contractor ID images.
- Continue the full PDF renderer/import graph and raw fetch/upload/download inventory before declaring the component graph exhaustive.

This is source inspection only. No code or tests were changed or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 26. Complete PDF renderer directory source inventory

The repository tree at the reviewed branch head contains 44 TypeScript/TSX files under src/components/pdf/. All 44 files were fetched and scanned for direct network requests, API paths, authentication headers/tokens, browser storage, React state/effects, and file URL access.

Result of this static scan:

- No direct fetch/Axios API transport, authentication/session lookup, localStorage access or API route invocation was found in the PDF renderer/document files.
- No renderer was found to perform its own row lookup or enforce authorization. These files consume props and format the supplied records into PDF elements; they are presentation layers, not security boundaries.
- The inspected machinery timesheet form references a supplied companyLogo image prop; the scan did not find it retrieving a logo itself.
- The PDF download/preview components are different: they own browser state, rendering and Blob URL lifecycle, already described in §25. They are included in the 44-file directory count but should not be conflated with pure document renderers.
- One machinery financial PDF includes a comment tying its values to the machinery financial-report API response; this is a data-contract comment, not an API call from the renderer.

### Scope and remaining caller evidence

This closes the direct-transport scan for the 44 files in src/components/pdf/, not the entire PDF import-use graph. It does not establish that every renderer has a known active caller, that every dynamically imported renderer is reachable in production UI, or that every caller supplies server-authorized rows and fields. The report-tab and consumer inspection in §§22 and 25 remains targeted; the complete caller/import graph and every upstream data-loader-to-renderer relationship remain to be reconciled.

### Acceptance consequences

- Keep authorization and project/employee/record scoping in server endpoints/services; never rely on PDF renderers or hidden UI buttons.
- For each active renderer, map its caller, source query/service, permission gate, filters, sensitive fields and export counterpart.
- Assert row and field parity between the screen and each generated PDF/CSV/XLSX format.
- Treat unreferenced or legacy renderers as disposition candidates only after caller/import reachability is proven; do not delete or replace based solely on a zero-hit transport scan.

This is static source inspection. No tests, builds, browser workflows or runtime checks were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 27. Report preview loaders and legacy settings import path

A further targeted pass inspected the report preview modals, contractor finance/operations report tabs, machinery financial report dialog, PDF download helper and settings importer.

### Preview and report loaders

- The machinery financial report dialog obtains its data through machineryApi.getFinancialReport for the selected machinery and generates a PDF preview from that response. It stores and revokes the preview Blob URL through effect/ref cleanup, which is a stronger lifecycle pattern than immediate revocation after an anchor click. The endpoint/service still needs parent machinery/project scope and financial-field authorization proof.
- Contractor finance report tabs load statement, payable aging, retention, advance recovery, deductions, claims/payments and contract summary through contractorReportsApi. Contractor operations tabs load utilization, downtime, fuel variance and project-cost reports through report/operations service clients. The tabs then pass prepared data into PDF documents via preview modals. Each endpoint must independently authorize contractor/project scope; client composition does not establish cross-report parity or a shared authorization context.
- Contractor finance, contractor, employee and machinery preview modals use effect/ref-based Blob URL generation and cleanup. This is a more deliberate lifecycle than the immediate-revoke helper, but browser print/download completion, rapid close/reopen, stale async generation and unmount races remain untested.
- Employee PDF preview additionally loads employee wallet information through cashAdvanceApi.getEmployeeWallet alongside other employee report data. This is a sensitive financial source and needs employee self-scope versus payroll/financial permission proof, including whether the report PDF is allowed to include wallet values.
- The shared downloadPdfBlob helper creates an object URL, triggers an anchor click and revokes the URL immediately. This helper is used by several report consumers; its browser behavior remains unverified.
- Machinery financial report and contractor report APIs are called through service clients; the PDF renderer itself remains transport-free as recorded in §26.

### Legacy settings import

- The active settings import panel has separate preview and apply actions. Preview reports that it makes no data changes; apply requires an existing dry-run preview and is a separate explicit UI action.
- The legacy source is fetched from /api/settings with an optional legacy Bearer header. The target import is posted through /api/bff/company/settings/import.
- Preview fetches the current company and company settings as well as the legacy source. Apply re-reads the current source and compares it with the preview request before posting, rejecting if the source changed after preview. The request carries dry_run/apply mode and a confirmOverwrite flag derived from preview conflicts.
- This is useful preview-before-apply and stale-source protection in the client flow. It does not prove server-side actor/company authorization, import idempotency, atomicity, version conflict handling under concurrent apply, or audit persistence. The sanitized source rehearsal and API acceptance remain outstanding.

### Acceptance additions

- Test every contractor finance/operations report endpoint with cross-project and cross-company contractor IDs, plus a least-privilege user; assert no row or sensitive-field leakage.
- Test employee PDF preview wallet data with employee-self, employee-view and payroll/financial permission combinations; assert only authorized wallet fields are included.
- Exercise preview open/close/reopen, rapid data changes, generation completion after close, unmount and browser print/download in supported browsers; assert no stale preview or leaked Blob URL.
- Test settings import with stale source, stale company version, conflicting overwrite, repeated apply, concurrent apply, wrong company and unauthorized actor; assert exact no-write behavior on all rejected paths and one audited mutation on success.
- Keep the sanitized legacy AppSettings source rehearsal separate from production data.

This is source inspection only. No tests or browser workflows were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 28. Route/service revalidation: project-cost employee scope and settings import

This section corrects and refines the preliminary conclusions in §27 after inspecting the actual Next.js route, Rust import handler, HTTP test and legacy settings route. The earlier wording that server-side import concurrency/idempotency/audit behavior was not proven by the client was too broad; the Rust handler and test source provide positive evidence described below.

### P0: project-cost summary includes an unscoped employee salary query

- GET /api/project-cost/summary requires projectCost:view and constructs access scopes for expenses, fuel transactions, machinery, machinery rates and timesheets.
- The employee salary section then calls db.employee.findMany selecting id, fullName, salary, status and hireDate with no employee scope or company/project predicate visible in that query.
- It builds active salary accrual and inactive salary-paid detail rows from that unscoped employee collection. Salary expenses are filtered through the expense access scope, but that does not scope the employee master rows or prevent the endpoint from including employee salary/accrual details outside the caller's ordinary employee scope.
- The endpoint response removes employee IDs from salary detail rows but still returns names, status and calculated total/paid/unpaid amounts. Removing IDs does not remove the sensitive salary disclosure.
- This is a source-confirmed missing employee-scope boundary in the inspected route, not a dynamically reproduced leak. Confirm the intended projectCost:view policy and employee relationship model, then require an explicit employee access scope or separate salary permission before returning salary rows/aggregates.

Existing tests/api/project-cost.test.ts covers authentication, machinery rate calculations, report tie-outs, paid/unpaid machinery costs and approval filtering. The inspected test titles do not establish restricted-user employee salary scoping, cross-company employee exclusion or salary-field permission denial.

### Positive evidence: Rust legacy settings import is transactional and replay-safe in source

The importer implementation in backend/crates/api/src/routes/company.rs provides stronger evidence than the frontend-only review in §27:

- The route requires both company:edit and settings:edit and binds all reads/writes to the authenticated user's company_id.
- It locks the company row and existing company-settings row within one transaction, checks the existing company version and settings updated_at against the preview snapshot, and checks the source receipt by (company_id, source_key).
- An identical source key/hash returns already_applied. Reusing the same key with different content returns conflict.
- Apply writes company profile, company settings, audit event and immutable import receipt in the same PostgreSQL transaction. A dry-run rolls back without writes.
- The HTTP test tests/api? No: backend/crates/api/tests/company_settings_http.rs contains a test named legacy_app_settings_import_http_route_supports_preview_review_apply_and_replay. It asserts missing confirmation blocks overwrite, authorized apply changes expected fields, allowSignup is stored only under legacyCompatibility, exact replay returns already_applied, and exactly one receipt and audit row exist.
- The service test tests/services/legacy-settings-import.test.ts covers the client preview flow, stale legacy source rejection and apply request shape.

Remaining import evidence gaps: no executed test result is claimed; inspect whether the HTTP test covers missing/foreign-company authorization for this specific route, different-content source-key replay, stale expected company/settings versions, concurrent duplicate apply and injected audit/receipt failure rollback. The existing code-level row lock and single transaction are positive design evidence, but concurrency and fault behavior remain to be dynamically verified on the isolated DB. The sanitized legacy source rehearsal is still outstanding.

### P0: legacy GET /api/settings is unauthenticated in inspected route

- GET /api/settings directly returns the singleton Prisma AppSettings row and does not call requirePermission or another visible auth guard in this handler.
- The active settings importer reads this endpoint with an optional localStorage Bearer token; the route does not visibly require that token.
- The row contains companyName, companyLogo, address, phone, email, website, taxId and allowSignup. This is not merely a public logo/name response.
- PUT /api/settings does require settings:edit, but the GET handler has no corresponding permission check in the inspected source.
- This may be intentional legacy behavior for selected public company fields, but returning the entire settings object, especially taxId and contact details, to anonymous callers requires an explicit documented public-field policy and response projection. Otherwise require authentication/permission and return only the minimum public fields.

This source revalidation adds a confirmed route-level blocker and narrows the importer uncertainty. No tests or runtime checks were executed.
**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 29. Employee and contractor report loader-to-route revalidation

A further caller-to-route pass was performed for employee and contractor reports, with the following refinements to earlier provisional blockers.

### Employee PDF wallet data: server scope is present; permission composition remains open

- The employee report tab and employee PDF preview dynamically import the employee PDF renderer and call cashAdvanceApi.getEmployeeWallet(employeeId) before rendering wallet balance and ledger data.
- The client API maps this to GET /api/employee-wallet?employeeId=... .
- The inspected route requires cashAdvance:view, builds the employee access scope, and resolves the requested employee through withScope before returning wallet data. A caller cannot obtain another employee's wallet merely by substituting an employeeId if this route's visible scope is enforced.
- This is positive route-level authorization evidence and narrows the earlier concern that employee wallet data had no visible scope. The endpoint does not rely on the PDF renderer for authorization.
- A remaining functional/permission-composition question exists: the report UI's PDF affordance is gated by reports:generatePdf, while the wallet subrequest separately requires cashAdvance:view. A user allowed to generate an employee PDF but not view cash advances may encounter a failed PDF generation; conversely, the PDF must not include wallet/ledger fields unless cashAdvance:view is granted. Verify this behavior and make the optional wallet section explicit or gate the preview action on both permissions. The client currently treats wallet retrieval as a required part of generation.

### Employee list and report loaders

- Employee report tab loads ACTIVE and ALL employee lists through employeesApi.getList and loads a selected employee through employeesApi.getById. The all-employee list is then used for PDF/XLSX report construction, including optional salary fields and salary totals controlled by UI state.
- UI toggles such as showSalary do not establish server-side field authorization. Confirm employee list/detail endpoints independently enforce employee row scope and salary/payroll field permissions; test a restricted role requesting ALL employees and toggling salary output.
- Selected employee PDF generation separately requests wallet data as above, then uses expense relationships already present on the employee object and applies date filters client-side. Verify that the employee detail response scopes and filters those expense relations and sensitive fields before they reach the browser.

### Contractor report loaders and server-aggregated report routes

- The general contractor report tab loads contractor profile, timesheets, fuel usages and assigned machinery through four service clients using caller-selected contractor IDs. It then composes contractor and machinery PDFs from those loaded records. Each endpoint must independently authorize the contractor/machinery relationship and project scope; the PDF component itself is not a scope boundary.
- The all-contractors financial report uses contractorsApi.getFinancialReport and passes its server-returned array directly to the PDF renderer. This is a distinct broad financial export path and requires a specific role/field policy, not just the selected-contractor report policy.
- Contractor finance report API methods use a shared legacy Bearer request helper and call dedicated report endpoints. The inspected statement route requires reports:view and resolves contractorId through buildAccessScope/withScope. Payable-aging, retention, advance-recovery, deductions, claims-payments and contract-summary routes also require reports:view and build contractor access scope before calling their report services.
- Contractor operations report routes inspected for project cost also require reports:view and build contractor access scope. The client comment documents contractor scope, but full service-level data joins and every report endpoint's query behavior still need per-route review; do not infer all underlying related rows are correctly constrained solely from the route preamble.
- Contractor finance and operations tabs load their reports on demand. The UI passes date windows and contractor IDs, but endpoint authorization and filtering remain authoritative.

### Revised acceptance matrix

- Employee list/detail: restricted user cannot enumerate out-of-scope employees; salary fields require the intended payroll/financial permission regardless of client toggles.
- Employee PDF: test reports:generatePdf with and without cashAdvance:view; wallet data is absent without the latter, and the report still behaves according to the intended optional-section contract.
- Contractor selected report: cross-project contractor, machinery, timesheet and fuel IDs are denied or filtered consistently across all four source endpoints.
- All-contractor financial report: test explicit permission and company/project scope; assert no salary/contractor financial leakage to ordinary report viewers.
- Contractor report families: independently test each route and service join for contractor scope, linked machinery/timesheet/fuel/claim/retention/advance/settlement row scope, date-window consistency and zero side effects.

This is static source review only. No tests or runtime checks were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 30. Employee salary visibility and all-contractor financial report route review

This pass inspected the employee list/detail GET handlers, the broad contractor financial-report handler and their focused existing test sources. It refines two earlier broad statements.

### Employee list/detail salary projection: positive source and test evidence

- GET /api/employees requires employees:view, applies buildAccessScope(user, "employee") through withScope, checks employees:salary:view and runs sanitizeSalaryFields on every returned employee.
- GET /api/employees/[id] requires employees:view, resolves the employee within employee access scope, scopes expense relations and attendance aggregation, then checks employees:salary:view. When absent, it sanitizes salary fields and removes totalSalaryPaid and overtimePay from the response.
- tests/api/employee-salary-visibility.test.ts contains cases for ADMIN salary visibility, USER salary omission on list, MANAGER visibility for its own employee, and USER omission of salary-derived fields on detail. These are existing source-level test assertions only; they were not executed in this review.
- This is positive evidence for salary field projection on these two endpoints and narrows the earlier blocker wording. The separate GET /api/project-cost/summary salary aggregation remains a distinct path: it enumerates employees without a visible employee scope or employees:salary:view check in the inspected handler. The employee list/detail controls do not automatically protect that project-cost endpoint.

### All-contractor financial report endpoint

- POST /api/contractors/financial-report requires contractors:view.
- It builds access scopes for machinery and machinery rates, and list scopes for timesheets and expenses. Machinery is the anchor dataset; the endpoint derives contractor IDs from the scoped machinery, then constrains timesheets by those machinery IDs and expenses by those contractor IDs while applying the respective access scopes.
- The broad report is therefore not an unscoped arbitrary contractor enumeration in the inspected route. However, its permission policy is contractors:view rather than a dedicated reports:view or finance-specific permission. Confirm that this is the intended policy for salary/contractor financial data and that machinery scope is the intended business boundary for contractors with no assigned machinery.
- tests/api/contractors-financial-report.test.ts contains focused rate-tier and AFN receivable-threshold cases. It does not visibly establish restricted-role denial, cross-company/project exclusion, no-machinery contractor behavior or sensitive-field policy.
- Existing tests/api/employee-salary-visibility.test.ts provide useful salary projection assertions for employee list/detail. No test execution is claimed.

### Updated acceptance requirements

- Preserve the employee list/detail salary sanitizer and its intended employees:salary:view policy; add no duplicate or conflicting client-side field policy.
- Add project-cost-specific tests proving employees outside the caller's scope are excluded and salary details are unavailable without the approved salary permission.
- Verify the all-contractor financial report's contractors:view policy against product permission intent; test a restricted user, cross-project machinery, timesheets and expenses, and contractors with no scoped machinery.
- Do not describe employee list/detail salary projection as wholly unprotected; retain the narrower project-cost salary query as a separate P0 issue.

Static source/test inspection only. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 31. Export service binding and permission-composition refinement

A further check traced the employee list export service method to its exact route and confirmed the fuel summary route's independent data permission.

- `employeesApi.getAll` serializes its filters/page/pageSize and requests `GET /api/employees`; it does not call the names-only `/api/employees/list` picker endpoint. This confirms the employee PDF list export uses the employee collection handler that requires `employees:view`, applies employee access scope, and sanitizes salary-derived fields according to `employees:salary:view`. This is positive source evidence, not a claim that the 5,000-row export has been dynamically tested.
- The employee list export also calls `settingsApi.get()` to obtain companyName. The legacy `GET /api/settings` full-row unauthenticated response remains a distinct P0 privacy blocker already recorded in §28; do not misattribute this risk to the employee collection route.
- `fuelApi.getFinancialSummary` maps to `GET /api/fuel-transactions/financial-summary`. That route requires `fuelUsage:view`, scopes fuel transactions using the fuel-transaction access scope, and separately scopes machinery aggregation. The FuelPage PDF button checks `reports:generatePdf`; the two permission checks are not equivalent. This is a concrete UI/data permission composition mismatch to resolve at the policy level, not evidence that the endpoint itself is unscoped.
- The FuelPage PDF handler revokes the Blob URL immediately after `link.click()`. The employee list export follows the same create/click/remove/revoke sequence. Neither sequence proves that the browser has completed reading the Blob before revocation.

### Acceptance refinements

- Exercise employee list PDF with reports:generatePdf + employees:view, with and without employees:salary:view, and verify the server response and PDF field set. Test all filters and the 5,000-row paging cap for complete, unique, scoped output.
- Exercise fuel PDF with reports:generatePdf only, fuelUsage:view only, both and neither. Define the intended product permission composition and ensure no data is disclosed without fuelUsage:view.
- Treat settings data access as its own route-level blocker; do not use the presence of settingsApi.get() in an export as proof that employee/fuel endpoints are unscoped.
- Browser-test both direct-download flows for completed file bytes before object URL revocation.

Static source inspection only. No tests, builds or browser workflows were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 32. Asset, machinery and fuel report caller continuation

The remaining targeted module-page inspection identified additional active renderer callers and two further permission/pagination concerns.

### Asset list and asset usage logs

- `AssetsListPage` dynamically imports `assets-list-pdf-document` and renders a PDF from the current `assets` prop. Its PDF action is gated by `reports:generatePdf`, but the button is nested inside a `canCreate('assets')` block. A report-only actor without asset-create permission will not see the export action; this is a UI permission-composition issue, not evidence of server data bypass.
- `AssetLogsPage` loads asset logs and statistics through the asset store, refreshes them on the live-refresh interval, and loads up to 100 assets for the filter selector. It renders `asset-logs-pdf-document` from the currently loaded `assetLogs` and `logStats`, with date/asset/status filters. The PDF action is gated by `reports:generatePdf`. The PDF dataset is only as complete as the store's list/pagination behavior; the 100-row asset selector is not proof that all assets are represented in the log export.
- Both handlers create a Blob URL, click an anchor, and immediately revoke the URL. Browser download completion remains unverified.

### Machinery reports

- `MachineryReportsTab` actively imports four renderers: machinery-by-contractor, fuel-per-machinery, work-hours-per-machinery and machinery summary. It loads the machinery list through `machineryApi.getList()`; the three operational PDFs use separate summary endpoints with `pageSize: 1000`. The machinery summary PDF calls `contractorsApi.getFinancialReport({})`, a broad contractor financial dataset, then passes it to the machinery summary renderer.
- The UI export controls are gated by `reports:generatePdf`. The broad financial report endpoint's actual permission is `contractors:view` and its linked data scopes are documented in §30; confirm this is the intended permission composition for a machinery-report entry point.
- Machinery PDF handlers revoke Blob URLs immediately after clicking the download anchor. They also use fixed page sizes for the summary endpoints; verify the APIs return all intended rows or explicitly expose pagination/limit metadata.

### Machinery timesheet blank form

- `TimesheetFormDialog` generates a blank/configurable timesheet PDF from selected machinery, contractor, company settings/logo and period inputs. The action is gated by `reports:generatePdf`. This is a template document rather than a report of posted financial data; it should remain distinct from actual timesheet data exports and must not imply that the generated form is an approved/posted timesheet.
- It also revokes its Blob URL immediately after the anchor click. The source inspection did not find a server data export in the renderer itself.

### Fuel report tab permission and large-page behavior

- `FuelReportsTab` receives a `hasPermission` callback from `ReportsPage`, but the inspected tab does not use it to gate its Excel or PDF buttons. The tab itself is mounted when the caller has `fuelUsage:view`; therefore actors with fuel-usage view may see export controls even without `reports:generatePdf`. Data requests still go through fuel/fuel-usage API clients, whose routes must enforce their own permissions. This is a UI permission-policy inconsistency; it is not evidence of an unprotected API.
- Purchased fuel, issued fuel and fuel-usage Excel/PDF handlers request `pageSize: 100000`. This is a very large fixed cap, not proof of a complete export. Confirm server maximums, pagination semantics, response truncation and memory/runtime limits; if datasets can exceed the cap, implement explicit paginated retrieval or a server export job.
- Fuel PDF exports use the shared `downloadPdfBlob` helper, while the FuelPage summary PDF uses immediate object URL revocation. Browser behavior still requires acceptance coverage.

### Acceptance requirements

- Test report-only versus asset-create-only actors for the asset list PDF action; preserve a deliberate permission policy without accidentally hiding permitted reporting.
- Verify asset log exports contain the complete filtered dataset across pagination and that filter/stat totals match the exported rows.
- Verify machinery summary endpoints' pageSize 1000 behavior, maximums and complete row counts; test cross-project and linked contractor/machinery scope.
- Require an explicit reports:generatePdf gate in FuelReportsTab if that is the intended product policy; test direct API denial independently of the UI.
- Test fuel report data sets above normal page limits and ensure no silent truncation at 100,000.
- Browser-test all immediate-revoke Blob download handlers and shared downloadPdfBlob behavior.

Static source inspection only. No tests, builds or browser workflows were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 33. Payroll, asset, machinery and report loader-to-route reconciliation (2026-12-11)

This continuation traced active module callers through their service methods to the corresponding legacy Next.js route handlers and sampled the matching test files. The findings below are source-level only; test presence does not establish execution or complete acceptance coverage.

### Payroll list and exports

- `PayrollPage` calls `payrollApi.list` for `GET /api/payroll`. The route requires `employees:payroll:view`, builds employee access scope, and caps `pageSize` at 100 (default 10). The page offers 10/25/50/100 sizes. The list summary is aggregated over the full filtered set, not only the current page.
- `PayrollPage` separately loads `GET /api/payroll/summary`, which also requires `employees:payroll:view` and scopes through employee access. The focused summary test covers liability math, excluded statuses and permission denial.
- `PayrollExportDropdown` uses direct browser `fetch` with a legacy Bearer token to `GET /api/payroll/export?format=json` for Excel/PDF generation and to the same route for CSV. The route requires `employees:payroll:view` and applies the same employee access scope and filters as the list. Unlike the list route, it has no page/pageSize/limit and loads all matching payrolls and their lines in one query. Large export memory/runtime behavior is unbounded at the route level.
- CSV escaping quotes values containing comma, quote or newline, but the inspected implementation does not neutralize spreadsheet formula prefixes such as `=`, `+`, `-` or `@`. This is an unclosed CSV formula-injection acceptance gap.
- The dropdown always exposes CSV/Excel actions to the mounted payroll page; PDF actions additionally check `reports:generatePdf`. Server export authorization remains `employees:payroll:view`. The direct CSV/PDF download handlers revoke Blob URLs immediately after anchor click. The component also calls `settingsApi.get()` for company name, which depends on the independent unauthenticated full-row `GET /api/settings` finding in §28.
- Existing tests: `tests/api/payroll-export.test.ts` covers JSON/CSV format, status/employee/department/type filters and denial without payroll-view permission; `tests/api/payroll-filters.test.ts` covers server filtering and whole-set totals on paginated list responses; `tests/api/payroll-summary.test.ts` covers outstanding liability and permission. These do not establish export scope isolation, large export limits, CSV formula-injection safety, export/list field parity, or browser Blob completion. No tests were executed.

### Assets and asset logs

- `useAssetStore.fetchAssets` calls `assetsApi.getAll` → `GET /api/assets`. The store defaults to page 1/pageSize 10; the route requires `assets:view`, applies asset access scope and caps pageSize at 100. `AssetsListPage` renders its PDF from the currently loaded store array, so the default PDF represents only the current 10-row page, not all assets. The PDF affordance checks `reports:generatePdf` but is nested inside `canCreate('assets')`.
- `useAssetStore.fetchAssetLogs` calls `assetLogApi.getAll` → `GET /api/asset-logs`. The route requires `assets:view`, applies asset-log list scope and caps pageSize at 100; the store's default pageSize is 10. `AssetLogsPage` generates its PDF from the currently loaded page plus `GET /api/asset-logs/stats`; the statistics route requires `assets:view` and uses aggregate scope, but loads year-to-date rows without pagination to calculate totals and monthly distance. The filter selector separately requests up to 100 assets.
- No dedicated `tests/api/assets.test.ts` or `tests/api/asset-logs.test.ts` appears in the inspected test tree. `tests/api/assets-upload.test.ts` covers upload behavior only and does not establish list/log route pagination, scope or report completeness. The immediate Blob URL revocation remains unverified in browser behavior.

### Machinery and report tabs

- The report tab loads `machineryApi.getList()` → `GET /api/machinery/list`. This is an unpaginated list route requiring either `machinery:view` or `content:machinery`, and it applies machinery access scope. The list is therefore a separate permission path from the report summary endpoints.
- Machinery-by-contractor, fuel-per-machinery and work-hours-per-machinery PDFs call `GET /api/machinery/contractor-summary`, `GET /api/machinery/fuel-summary` and `GET /api/machinery/work-hours-summary` respectively, each with `pageSize=1000`. All three require `machinery:view`, cap pageSize at 1000, and paginate machinery rows. Fuel summary additionally scopes fuel-usage and timesheet aggregates. Work-hours summary scopes timesheets, but the inspected machinery-rate enrichment query filters by machinery IDs without an explicit machinery-rate access-scope predicate; retain this as a related-row scope verification item. Fixed 1000-row requests can truncate reports above the cap.
- The machinery summary PDF and Excel paths call `contractorsApi.getFinancialReport({})` → `POST /api/contractors/financial-report`. That route requires `contractors:view` and scopes machinery, machinery rates, timesheets and expenses using the scoped machinery/contractor set. This is a broader financial dataset and a different authorization policy from the report tab's `reports:view` visibility condition and the other machinery summary endpoints' `machinery:view` policy. Confirm the intended permission composition and test restricted users.
- Existing tests: `tests/api/machinery-work-hours-summary.test.ts` covers rate-tier/cost calculations and calls the 1000-row endpoint; `tests/api/machinery-ops.test.ts` covers assignment/log/downtime/fuel-variance behavior and selected watcher scope; `tests/api/machinery-financial-report.test.ts` covers per-machine report calculations and out-of-scope machine denial; `tests/api/contractor-ops-reports.test.ts` covers report calculations and a restricted WATCHER; `tests/api/contractor-reports.test.ts` covers contractor report calculations and restricted WATCHER scope. These do not prove the three 1000-row exports are complete, rate enrichment is correctly scoped, or the machinery-summary caller's contractors:view permission is intended. No tests were executed.

### Fuel report exports: confirmed server-side truncation

- `FuelReportsTab` requests `pageSize=100000` for purchase and issue transactions through `GET /api/fuel-transactions`, and for usage through `GET /api/fuel-usage`.
- Both route handlers require `fuelUsage:view`, apply their respective fuel-transaction/fuel-usage access scopes, and hard-cap pageSize at 100 (default 10). Therefore each report request returns at most the first 100 rows; the client request of 100000 does not override the server cap and no subsequent-page loop is present in the inspected export handlers. This is a confirmed completeness defect for any filtered result set larger than 100, not merely an unverified large-cap assumption.
- The tab receives a `hasPermission` callback but the inspected export buttons do not use it. The parent report tab is available to actors with `fuelUsage:view`; PDF and Excel UI permission policy must be made explicit. The API's `fuelUsage:view` check remains authoritative for data access.
- Existing `tests/api/fuel.test.ts` covers selected fuel transaction and usage behaviors, but does not establish export pagination beyond 100 rows or browser PDF/XLSX parity. No tests were executed.

### Acceptance requirements

- Add bounded/streamed or explicit cursor/page-based payroll export with a tested maximum, consistent filters and stable ordering; test employee-scope isolation and field parity with the paginated list.
- Neutralize CSV formula-leading values and test every user-controlled exported text field.
- Make asset and asset-log PDFs explicitly fetch all filtered pages or label themselves as current-page exports; test row count, stable ordering and scope. Add dedicated list/log API tests.
- For machinery summaries, either iterate all pages or visibly declare/report truncation; add tests above 1000 rows and verify machinery-rate enrichment scope. Confirm the intended `reports:view` / `machinery:view` / `contractors:view` composition for each export.
- Change fuel export handlers to iterate pages or use a dedicated bounded export route; test result sets of 101+ rows and ensure exact count/filter/scope parity. Enforce the intended export permission in the UI without weakening route authorization.
- Browser-test all affected direct-download handlers for completed file bytes before Blob URL revocation.

Static source and test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 34. Report-tab loader and employee picker scope reconciliation (2026-12-11)

The top-level ReportsPage and the remaining employee, contractor-finance, contractor-operations and project-cost tabs were traced to their data loaders and route handlers.

### Employee report tab: unscoped list route

- `EmployeeReportsTab` loads both ACTIVE and ALL employee collections through `employeesApi.getList`, which maps to `GET /api/employees/list`. The call does not request the route's `lite=1` projection.
- The list route requires either `employees:view` or `content:employees`, but the inspected handler does not call `buildAccessScope` or otherwise constrain employee rows to the caller's employee scope. It returns a broad employee projection including contact, identity, employment and salary fields; salary-derived fields are conditionally sanitized with `employees:salary:view`. Salary sanitization does not replace row-level employee scope.
- The subsequent selected-profile call uses `employeesApi.getById` → `GET /api/employees/:id`, which has its own route authorization/scope policy. That later check does not undo disclosure of the initial unscoped list payload.
- Existing `tests/api/employee-salary-visibility.test.ts` exercises salary inclusion/omission on the list/detail paths, but does not establish that the list route excludes employees outside caller scope. No dedicated employee-list scope test was found. This is a new P0/P1 row-scope blocker for the employee report picker and any other consumer of the non-lite list endpoint.

### Contractor finance and operations report tabs

- `ContractorFinanceReportsTab` loads the contractor picker through `contractorsApi.getList` → `GET /api/contractors/list`, which requires `contractors:view` or `content:contractors` and applies contractor access scope. Its seven report methods map to `GET /api/contractors/reports/statement`, `payable-aging`, `retention`, `advance-recovery`, `deductions`, `claims-payments` and `contract-summary`. Each route requires `reports:view` and builds contractor access scope; statement additionally resolves the requested contractor ID inside that scope. No pagination parameter is exposed by this report client; these are server-aggregated report responses.
- `ContractorOpsReportsTab` maps utilization and downtime to `GET /api/contractor-ops-reports/utilization` and `/downtime`, each requiring `reports:view` and machinery access scope. Project-cost maps to `GET /api/contractor-ops-reports/project-cost`, requiring `reports:view` and contractor scope. Its fuel-variance card instead calls `machineryOpsApi.fuelVariance` → `GET /api/machinery/fuel-variance`, which requires `machinery:view` and machinery scope. The tab's ReportsPage visibility condition is `canView('machinery') && reports:view`; the fuel-variance subrequest has an additional independent machinery:view API requirement.
- Existing `tests/api/contractor-reports.test.ts` covers the seven finance report families and restricted WATCHER behavior. `tests/api/contractor-ops-reports.test.ts` covers utilization, downtime, project-cost calculations and a restricted WATCHER. `tests/api/machinery-ops.test.ts` covers fuel-variance calculations and machinery:view denial. These tests were inspected only; no execution is claimed.

### Project-cost summary tab and top-level permission composition

- `ProjectCostReportsTab` loads `GET /api/project-cost/summary` directly using a legacy Bearer token from localStorage; the route requires `projectCost:view`. The PDF button separately checks `reports:generatePdf`. The route's employee salary query remains unscoped and has no visible `employees:salary:view` check, as recorded in §§28–30 and blocker matrix §44. The UI report gate does not correct this server-side query.
- `ReportsPage` itself requires `canView('reports')`; individual tabs are then conditionally mounted under module permissions. Contractor Finance and Contractor Ops additionally require `reports:view`; Employee Reports requires employee module view; Machinery Report requires machinery module view; Fuel Usage Reports requires fuelUsage module view; Cost Summary requires projectCost module view. Their internal PDF controls commonly add `reports:generatePdf`. These are visibility rules, not substitutes for each route's own data permission.

### Acceptance requirements

- Add `buildAccessScope(user, "employee")` (or an approved equivalent) to `GET /api/employees/list`, including the non-lite employee report payload; prove cross-user/project/company employees are excluded for both employees:view and content:employees paths.
- Keep `employees:salary:view` sanitization in addition to row scope. Extend tests to assert both dimensions independently; do not treat salary-only tests as list-scope evidence.
- Verify all contractor finance report related-record joins preserve contractor scope; retain existing restricted WATCHER tests and add explicit cross-project relationship substitution where missing.
- Define the intended permission combination for Contractor Ops fuel variance (reports:view and/or machinery:view) and test both the UI route composition and direct endpoint denial.
- Keep project-cost salary scope as a separate blocker; test employee scope and salary permission at the API boundary before allowing this tab to disclose salary accrual/paid data.

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 35. Remaining asset-store and fuel-page loader reconciliation (2026-12-11)

The asset store's non-export data loaders and the FuelPage summary path were traced to their exact routes to close the remaining asset-domain loader map.

- Asset dashboard: `assetsApi.getDashboard` → `GET /api/assets/dashboard`; requires `assets:view` and separately applies asset, maintenance and fuel-transaction scopes to its counts/aggregates. This is positive source evidence for the dashboard summary.
- Maintenance list: `maintenanceApi.getAll` → `GET /api/maintenance`; requires `assets:view`, applies maintenance access scope and caps pageSize at 100 (default 10). Asset detail requests 50 rows. The list is paginated; no active PDF export caller was found in the inspected asset pages.
- Asset detail: `AssetDetailPage` loads the asset by ID and then separately requests maintenance (pageSize 50), asset logs (20) and fuel ISSUE transactions (20). The parent asset detail route requires `assets:view` and scopes the asset ID; the nested collection routes independently require their own permissions and scopes. These are intentionally bounded detail panels, not complete histories.
- Fuel stock: `fuelApi.getStock` → `GET /api/fuel-transactions/stock`; requires `fuelUsage:view` and scopes both fuel transactions and active FUEL assets/containers.
- Fuel financial summary: `fuelApi.getFinancialSummary` → `GET /api/fuel-transactions/financial-summary`; requires `fuelUsage:view`, scopes fuel transactions and machinery separately, and returns server aggregates. FuelPage's PDF button checks `reports:generatePdf` and calls this route, so the UI permission is not sufficient to authorize the data request; this repeats the explicit permission-composition blocker in §31.
- FuelPage's ordinary transaction table is paginated through the asset store; the API caps fuel transaction pageSize at 100. The summary PDF is a separate server aggregate and is not derived from the currently visible table page. The PDF handler creates a Blob URL and revokes it immediately after anchor click.

Existing tests: `tests/api/fuel.test.ts` covers selected transaction/usage stock behavior; `tests/api/machinery-ops.test.ts` and asset upload tests do not establish dashboard/maintenance/asset-log list authorization. No dedicated asset list, dashboard, maintenance or asset-log route test files were found in the inspected test tree. No tests were executed.

Acceptance: add focused tests for asset dashboard and maintenance/list route scopes; verify each nested asset detail endpoint independently rejects cross-scope parent IDs; define the FuelPage PDF permission combination and browser-test its download lifecycle. Do not treat pageSize 20/50 detail panels as complete asset histories.

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 36. Employee report picker pagination clarification

The employee picker route finding in §34 also has no pagination parameters or result cap: `GET /api/employees/list` calls an unbounded `db.employee.findMany` for the requested ACTIVE/ALL status. The EmployeeReportsTab invokes it twice and receives the full matching employee projection. Therefore this is both a row-scope/privacy issue and an unbounded collection-load issue. Add a bounded, scoped picker DTO (prefer the existing lite projection where appropriate) and explicit paging or a deliberate capped roster contract; do not merely add salary sanitization and call the route safe.

No tests or runtime checks were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 37. Legacy contractor profile and expense PDF caller reconciliation (2026-12-11)

The remaining legacy report consumers and PDF preview/download wrappers were traced to their loaders and API contracts.

### Contractor profile and financial PDFs

- `useContractorStore.ensureProfileData` loads `GET /api/timesheets?contractorId=...&pageSize=100` and `GET /api/fuel-usage?contractorId=...&pageSize=100`. Both routes require their respective `timesheets:view` and `fuelUsage:view` permissions, apply `buildListScope` for timesheet/fuelUsage, and cap pageSize at 100. The profile's financial PDF uses these arrays; it is not a full-history export when either collection exceeds 100 rows.
- `ContractorReportsTab` separately requests `pageSize=500` for both collections, but the same route caps each response at 100. It also requests assigned machinery at pageSize 100. Its contractor and machinery PDFs filter only these returned arrays in memory; no next-page iteration is present in the inspected handlers. The apparent 500/100 request size therefore does not increase the effective dataset beyond 100 per collection.
- The profile-store failure path is independently unsafe for completeness signaling: `fetchTimesheets` and `fetchFuelUsages` each catch errors and set store error state without rethrowing. `ensureProfileData` awaits both actions with `Promise.all` and then sets `profileDataLoadedFor=id` even if one child request failed. Consumers can therefore see the profile as loaded while one or both datasets are absent/partial. The PDF hook reads the store arrays after this flag and has no explicit completeness check.
- Existing tests include `tests/api/timesheets-hours.test.ts`, `tests/api/fuel.test.ts`, `tests/api/contractor-financials.test.ts` and report tests. They cover selected create/calculation/report behavior, not GET pagination above 100, all-page PDF completeness, or injected request failure preserving an incomplete state. No tests were executed.

### Expense PDF and export data source

- `ExpensePage` fetches expenses into `useExpenseStore` on mount and live refresh. Store default pageSize is 50; `GET /api/expenses` requires `expenses:view`, applies expense access scope and caps pageSize at 100. The PDF preview/download components render the currently loaded store array, not an all-pages export. The current PDF may therefore represent only the selected/current page (default 50) even though the report UI shows aggregate dashboard statistics from a separate loader.
- The expense PDF preview/download controls check `reports:generatePdf`; expense data retrieval separately requires `expenses:view`. CSV/Excel actions in `ExpenseReportsTab` are passed callbacks from ExpensePage and are also gated by `reports:generatePdf` in this tab. The server-side expense list permission remains authoritative for the rows used by client exports.
- Existing `tests/api/expense-get.test.ts` is primarily a single-record GET test (including permission denial), not a complete list-pagination/export parity test. Other expense tests cover bulk and financial behaviors, not PDF current-page completeness or Blob download completion.

### Preview/download wrappers

- `ContractorFinanceReportsPreviewModal` receives a prebuilt PDF document element and generates a Blob URL; it does not fetch report data. It revokes prior URLs on replacement/cleanup and gates the Download button with `reports:generatePdf`.
- `ContractorPdfPreviewModal` and the shared expense `PdfPreviewModal` similarly render supplied data; they do not enforce row-level authorization. The expense preview loads company name separately via `settingsApi.get()`, preserving the independent settings privacy blocker in §28.
- `PdfDownloadButton` also renders the supplied expense array and gates on `reports:generatePdf`; its download handler revokes the Blob URL immediately after anchor click. The contractor profile direct download handlers also revoke immediately. Browser completion remains unverified.

### Acceptance requirements

- Make timesheet and fuel-usage PDF loaders fetch all filtered pages (or use dedicated bounded export endpoints) and compare exported row counts with server totals. Do not rely on caller pageSize=500 when the server cap is 100.
- Make `fetchTimesheets` and `fetchFuelUsages` propagate failure (or return explicit success results); only mark profile data loaded after both required collections have succeeded and their completeness is known. Add deterministic failure-injection tests.
- Decide whether expense PDF is a current-page export or a full filtered report. If full report, fetch all pages; if current page, label the scope clearly and avoid presenting aggregate totals as matching the PDF row set.
- Browser-test Blob URL lifetime and byte completion for all direct download wrappers. Keep PDF rendering components presentation-only; route handlers must enforce data permissions and row scope.

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 38. Employee and contractor profile PDF data completeness (2026-12-11)

The remaining profile-level PDF paths were checked against their exact employee/wallet/contractor routes.

### Employee register PDF

- `EmployeePage` calls `employeesApi.getAll({...filters, pageSize:5000)` → `GET /api/employees` once, then renders `EmployeeListPDFDocument`.
- The route requires `employees:view`, applies `buildAccessScope(user, "employee")`, and caps pageSize at 100. Thus the 5000 request returns at most 100 matching employees; the employee register PDF is truncated for larger filtered populations. The page does not iterate pages.
- Existing `tests/api/employee-salary-visibility.test.ts` tests sensitive field sanitization; it does not establish export completeness beyond 100 rows. No dedicated employee list pagination/export test was found in the inspected test tree.

### Employee profile financial PDF and wallet ledger

- `EmployeeProfile.handleDownloadPDF` fetches `GET /api/employee-wallet?employeeId=...` and `GET /api/employees/:id`. The wallet route requires `cashAdvance:view`, checks the employee ID through employee access scope, and when no paging/date parameters are provided returns `walletService.getAccountWithLedger` with the full ledger (no page limit). This means the employee profile PDF's wallet ledger source is unbounded by the route; large employee ledgers need a deliberate export bound/streaming policy.
- The employee detail route requires `employees:view`, scopes the employee parent record, scopes expense relations, and includes only the latest 20 `expensesPaidBy` and 20 `expensesPaidTo` rows. The profile PDF filters those arrays by date client-side, but the source arrays are capped at 20 each before filtering. A date filter cannot recover older matching expenses beyond those 20.
- The separate employee statement dialog calls `GET /api/employees/:id/statement`, requires `employees:payroll:view`, checks employee access scope and returns the statement service result. Existing `tests/api/employee-statement.test.ts` covers statement composition and debit/credit totals; it is not the same as the employee profile PDF's capped expense relations.
- Employee expense PDF action uses the current expense-dialog page data, while the employee financial profile PDF uses employee detail's 20+20 expense relations. These are different data paths and should not be conflated.

### Contractor profile financial PDF

- `ContractorProfile` renders contractor financial/overview PDFs from selected contractor data and the contractor store's current timesheet/fuel arrays. This is subject to the 100-row route caps and swallowed-child-error loaded-state issue documented in §37.
- The contractor statement and dedicated report APIs remain separate scoped report routes; a client-rendered profile PDF does not inherit the authorization guarantees of those server-side report routes merely because the PDF renderer is shared.

### Acceptance requirements

- Employee register PDF must fetch every page or explicitly declare a maximum of 100 rows; test 101+ employees and stable filtering/order.
- Employee profile PDF must either use a dedicated scoped export DTO for expenses and wallet ledger or explicitly cap/label its included history. Verify cashAdvance:view and employees:view permissions, cross-employee ID denial, and large-ledger behavior.
- Replace the employee detail route's fixed 20+20 expense relation cap for full financial exports, or label the PDF as a recent-activity snapshot. Test date filters against records older than the relation cap.
- Keep the dedicated employee statement route's payroll permission and employee scope independent from profile/PDF UI permissions.

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 39. Bulk employee financial-summary permission reconciliation (2026-12-11)

- `EmployeeFinancialSummary` receives selected employee IDs from `EmployeePage` and calls `employeesApi.financialSummary(ids)` → `POST /api/employees/financial-summary`. The route requires `employees:view`, applies employee access scope to the requested ID set, and separately scopes expense, cash-transaction and attendance aggregates.
- The route's selected employee projection includes `salary`, and its response includes salary totals/calculations and related financial metrics. The inspected route does not visibly require `employees:salary:view` or sanitize salary-derived fields for callers lacking that permission. This is a sensitive-field authorization gap distinct from the earlier employee list/detail sanitizer finding.
- The client-side PDF button is gated by `reports:generatePdf`; the endpoint's data authorization is `employees:view`. The PDF UI gate does not replace salary permission at the API boundary.
- Existing `tests/api/employee-salary-visibility.test.ts` covers salary sanitization in employee list/detail paths; it does not establish salary suppression in `POST /api/employees/financial-summary`. The employee financial-summary UI has no evidence in the inspected test tree of a route-specific salary-permission test. No tests were executed.

Acceptance: enforce `employees:salary:view` (or an explicitly approved role policy) before returning salary and salary-derived values; alternatively return a sanitized projection and omit salary totals for unauthorized callers. Test employee-scope filtering and salary permission independently, including mixed selected IDs where some are out of scope. Do not rely on the modal's PDF button gate.

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 40. Per-machinery financial PDF endpoint reconciliation (2026-12-11)

- `MachineryFinancialReportDialog` calls `machineryApi.getFinancialReport(machinery.id, filters)` → `GET /api/machinery/:id/financial-report`. The route requires `machinery:view`, verifies the machinery ID through machinery access scope, applies timesheet list scope and fuel-usage aggregate scope to its two transaction collections, and applies date filters to both. The route intentionally fetches all matching timesheet and fuel rows for one machine without pagination; unlike the fixed-page report routes, this avoids a 1000-row page truncation but leaves per-machine memory/runtime volume unbounded.
- The same endpoint loads all rate tiers with `where: { machineryId: id }` after confirming the parent machinery is in scope. There is no explicit machineryRate access-scope predicate on this relation query. Parent-child ownership makes this narrower than a global rate scan, but relation-level policy should be verified and tested rather than inferred from the parent check.
- Existing `tests/api/machinery-financial-report.test.ts` covers authentication, unknown machinery, rate-tier calculations, reconciliation and date filters. It does not establish behavior for very large per-machine histories, nor an explicit rate-scope substitution test.
- The dialog's PDF preview/download is a presentation wrapper around the endpoint response. Its PDF button is UI-gated by `reports:generatePdf`, while the data route requires `machinery:view`; both permissions must be satisfied according to the approved policy. The preview modal revokes prior URLs on replacement/cleanup; browser download completion remains a separate acceptance item.

Acceptance: retain complete per-machine date-filter semantics, but define a bounded/streamed strategy or explicit volume guard for very large histories; add large-history and related-rate-scope tests; explicitly compose reports:generatePdf with machinery:view for the data load and download action.

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 41. Source fingerprint index for the 2026-12-11 caller reconciliation

The following Git blob SHAs identify the exact frontend callers, loaders and route handlers inspected for §§33–40 on branch `phase2a/contractor-contract-management`. They are source fingerprints, not test results. Re-fetch the path at the current branch head before relying on any fingerprint after further code changes.

| Source path | Blob SHA |
|---|---|
| `src/components/payroll/payroll-page.tsx` | `fee903bdb8aa5028597e6f9ba5f0867c43cb56a0` |
| `src/components/payroll/payroll-export-dropdown.tsx` | `047d55439e24f5e17732e6e04892e43beb6265a1` |
| `src/app/api/payroll/route.ts` | `17401a541f12b6e9f6eb2b52930cc12a69e8a131` |
| `src/app/api/payroll/export/route.ts` | `3f9ca6366cb6a0aedf973613a6205a856553f5fe` |
| `src/components/assets/assets-list-page.tsx` | `3278de2526acedd81ba2cc027ef22e2ce075f39e` |
| `src/components/asset-logs/asset-logs-page.tsx` | `85167a695634bd70a42c611d62195711c86707c5` |
| `src/hooks/use-asset-store.ts` | `9a9d43d7e016cbafe4796b4952b0217b3e5ea913` |
| `src/app/api/assets/route.ts` | `01d738bb21b1e23b936ed29f3b9aff5911bd6acb` |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` |
| `src/components/reports/machinery-reports-tab.tsx` | `31543de88179e7d625642a4cc115b3d7bf3e9ecd` |
| `src/app/api/machinery/contractor-summary/route.ts` | `3776b44ce2471d49674ea85e5b1a2ac6ca54097e` |
| `src/app/api/machinery/fuel-summary/route.ts` | `a7b69f837d2f50f356a9b53d61eaf0d8edb2b290` |
| `src/app/api/machinery/work-hours-summary/route.ts` | `01dfc3738f149b12caf084d071a32266492d6566` |
| `src/components/reports/fuel-reports-tab.tsx` | `add4ac420802482fd8c05ea211f36a500e2a2817` |
| `src/app/api/fuel-transactions/route.ts` | `1ddf6e8ca4abbe6ee6921ab5559346c6b3e9cc10` |
| `src/app/api/fuel-usage/route.ts` | `395de3a3b1b39f5953393d6ba02dc7060ad135d9` |
| `src/components/reports/employee-reports-tab.tsx` | `44b25b3795709eae15f6fd45d7847b6750e380fa` |
| `src/app/api/employees/list/route.ts` | `d471bed94468e0bd66ab6316a3167e3101e48373` |
| `src/app/api/employees/financial-summary/route.ts` | `ed426c8ad9fc9a49972d06a614033b0fbb8aa94d` |
| `src/components/employee/employee-page.tsx` | `d40a4e9c7a5e2ce9cddc91ecfc765a1fc20486e1` |
| `src/app/api/employees/route.ts` | `cc736b467b2e84f4f4a135215e82e855f251efe6` |
| `src/app/api/employees/[id]/route.ts` | `82f8c64aa5626d6519a3953115251fb29f6c7012` |
| `src/app/api/employee-wallet/route.ts` | `d91ddcc9981c1048c9d3a3d743b98cbb1fc99dff` |
| `src/components/reports/contractor-reports-tab.tsx` | `f0cb9fc52ff4edce596e02b9370b372939c6df5c` |
| `src/hooks/use-contractor-store.ts` | `cda2f53e5a766d3981beb73847a8fb5307696d24` |
| `src/app/api/timesheets/route.ts` | `74aa16ad34ad2896ef292e2ed0c3718bc110f85c` |
| `src/components/expense/expense-page.tsx` | `75257494dc2bf3e0ce69886066586cdff5dcf4f7` |
| `src/app/api/expenses/route.ts` | `4ceddfb96cf523e7d9e749b0c53c9078958d34dd` |
| `src/app/api/machinery/[id]/financial-report/route.ts` | `627dd786ddebe8261e8c1f2969718f61df63c058` |
| `src/app/api/employees/[id]/statement/route.ts` | `99aafae92e814fbbbecbf587b2b7486a9d15387a` |
| `src/app/api/contractors/reports/statement/route.ts` | `b5c6fb85c41f6f81d42b85aa8a7677a8d2605fd1` |
| `src/app/api/contractors/financial-report/route.ts` | `2ac3614f2f329e91acf9827165b8934ddc00b2db` |

These fingerprints support the targeted findings in §§33–40. They do not prove that every frontend consumer in the repository has been exhaustively enumerated; the component/import graph is targeted and the remaining Phase A completeness audit must reconcile all remaining non-PDF consumers and every dynamic import edge.


## 42. Machinery operational tab and picker loader reconciliation (2026-12-11)

The machinery detail tabs and table filter-option loaders were traced beyond the report-only callers.

- Main machinery table: `useMachineryStore.fetchMachinery` → `machineryApi.getAll` → `GET /api/machinery`. The route accepts either `machinery:view` or `content:machinery`, applies machinery access scope, and caps pageSize at 1000. The store defaults to 20 rows and the table uses server pagination. This is not the unpaginated `/api/machinery/list` picker route.
- Machinery type filter: `machineryApi.getTypes` → `GET /api/machinery/types`; requires `machinery:view` and derives distinct types from scoped machinery rows.
- Machinery dropdown/list: `machineryApi.getList(status)` → `GET /api/machinery/list`; accepts either `machinery:view` or `content:machinery`, applies machinery scope, but returns the full matching list without pagination. It is used by report and machinery-supplies callers; this is an unbounded dropdown/list payload, separate from the paginated main table.
- Assignments tab: `machineryOpsApi.listAssignments(id)` → `GET /api/machinery/:id/assignments`; requires `machinery:view`, first verifies the parent machine through machinery scope, then returns all assignments without pagination. The tab loads this full history.
- Daily logs tab: `listDailyLogs(id, {page,pageSize:50})` → `GET /api/machinery/:id/daily-logs`; requires `machinery:view`, verifies parent machinery scope, and caps pageSize at 200. The tab uses page 50.
- Downtime tab: `listDowntime(id,{pageSize:100})` → `GET /api/machinery/:id/downtime`; requires `machinery:view`, verifies parent machinery scope, and caps pageSize at 200.
- Fuel variance tab: `machineryOpsApi.fuelVariance` → `GET /api/machinery/fuel-variance`; requires `machinery:view` and applies machinery access scope.
- Timesheets tab: `timesheetsApi.getAll` → `GET /api/timesheets`; requires `timesheets:view`, applies timesheet list scope, and caps pageSize at 100. The tab uses its fixed page size. This route's 100-row cap is already cross-referenced in §§37 and 40 for PDF consumers.
- Existing `tests/api/machinery-ops.test.ts` covers assignment history, daily logs, downtime and fuel variance including watcher scope. It does not establish assignment-history volume limits or large daily-log/downtime pagination. Machinery list/picker scope and pagination are not proven by the operations tests. No tests were executed.

Acceptance: add pagination or a deliberate cap to the assignment-history and machinery-list dropdown endpoints; test 201+ daily logs/downtime rows and cross-project parent IDs; add direct route tests for machinery list/types and content:machinery access. Keep machinery:view, content:machinery and timesheets:view as distinct route policies.

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 43. Machinery operational caller source fingerprints

Supplement to §41; exact Git blob SHAs for the operational machinery caller paths inspected in §42:

| Source path | Blob SHA |
|---|---|
| `src/components/machinery/machinery-table.tsx` | `f928365ed820de04927c60598b4fe38d0ed5a043` |
| `src/hooks/use-machinery-store.ts` | `f74116518f059c71f2e1c2019098606373dc6392` |
| `src/components/machinery/machinery-summary.tsx` | `c7aa44b3a27f407e1ec4b60a788ee5645a445a06` |
| `src/components/machinery/daily-logs-tab.tsx` | `43d115ba19a7c24e7d289f363ced6e5677511d73` |
| `src/components/machinery/assignments-tab.tsx` | `79833ab1fd1fe2fbba9e0d020e982b53105a2c18` |
| `src/components/machinery/downtime-tab.tsx` | `6f70dd7c0394340523eccafd95cc9a3b73754a2a` |
| `src/components/machinery/fuel-variance-tab.tsx` | `94effa42206c1a379edf38b4ebb208f9d776870f` |
| `src/components/machinery/timesheets-tab.tsx` | `921971b5d7afd32492864154e49db1496b504720` |
| `src/services/machinery-ops-api.ts` | `222419d858c34bf71fe7c20be6ee2b5fbf323642` |
| `src/app/api/machinery/[id]/assignments/route.ts` | `91d657a5bd4b3fa20f5ae1a7dbb218c22718d26f` |
| `src/app/api/machinery/[id]/daily-logs/route.ts` | `36f713c78b40299dbc93cddb963b32de81b2fcfa` |
| `src/app/api/machinery/[id]/downtime/route.ts` | `3fa6c34a39780b11dd1bcc65aa7319c2b6abc2b7` |
| `src/app/api/machinery/fuel-variance/route.ts` | `536ae53ebbe35a6f4e9701f9430d4cf95166cafe` |
| `src/app/api/machinery/route.ts` | `c305c7f690d448361fc3ae069460e71d9bc38b78` |
| `src/app/api/machinery/list/route.ts` | `d96d7693e348bd4a21a89bed22b222586aebf673` |

The service fingerprint was not captured in this pass; the path and exact method mapping were inspected, but do not invent a SHA. These fingerprints remain source snapshots, not test results.

## 44. Project Cost Summary employee scope and salary disclosure reconciliation (2026-12-12)

The ProjectCostReportsTab loads and downloads the same `GET /api/project-cost/summary` endpoint. The route requires `projectCost:view` and visibly builds scopes for expense, fuel transaction, machinery, machinery rate and timesheet records. Those scoped predicates are applied to the corresponding financial queries. The employee salary section is materially different: it calls `db.employee.findMany` for `id`, `fullName`, `salary`, `status` and `hireDate` with no visible employee `buildAccessScope` or `where` predicate. It computes active salary accruals for every returned active employee and includes inactive employees' salary-paid totals derived from scoped expense rows. The response therefore contains salary totals and employee-derived details without an explicit employee row-scope check in this handler.

The tab is displayed by the ReportsPage `canView('projectCost')` UI gate; the PDF button uses `reports:generatePdf`; the data endpoint independently requires `projectCost:view`. Those are distinct checks and neither visible UI condition establishes salary authorization. The route's employee query also does not visibly enforce `employees:salary:view`. Treat this as a P0 authorization/scope blocker pending confirmation of any global company boundary and an explicit approved salary-report policy.

Existing `tests/api/project-cost.test.ts` verifies linked/default machinery tier calculations and report reconciliation. It does not establish employee project scope or salary permission. Add route tests for users with projectCost:view but without employees:salary:view, employee rows outside the caller's project scope, and mixed-scope salary totals/details. If Project Cost is intended to include salary, require an explicit permission and employee scope; otherwise return salary-free aggregates.

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/components/reports/project-cost-reports-tab.tsx` | `6c963de11f54500a2cdba8ad601b442964f76870` |
| `src/components/reports/reports-page.tsx` | `159e1f47e86c9c2c2e09b73c8e55cec08c8b3946` |
| `src/app/api/project-cost/summary/route.ts` | `a021a9f596d4016d96f4759b86a71204a74ce20a` |
| `tests/api/project-cost.test.ts` | `fcb562ab2a705950e10dea82d5cc32c0b423b4d2` |

## 45. Payroll dashboard and export caller reconciliation (2026-12-12)

The dashboard payroll headline is gated in the UI by `employees:payroll:view` and calls `GET /api/payroll/summary`. The route independently requires the same permission and derives employee IDs from `buildAccessScope(user, "employee")` when that scope is nonempty. It aggregates approved/partially-paid payroll liabilities using scalar payroll projections and grouped line sums. Existing `tests/api/payroll-summary.test.ts` covers outstanding liability arithmetic, draft/paid exclusion and denial without payroll-view permission; it does not explicitly exercise cross-project employee scope or a user with a restricted employee scope.

The main PayrollPage requests one page at a time (page sizes 10/25/50/100) through `payrollApi.list` → `GET /api/payroll`; the route caps pageSize at 100 and returns pagination metadata and server-side whole-filtered-set summary aggregates. The export dropdown uses `payrollApi.export` (separate endpoint). `GET /api/payroll/export` applies the same employee scope construction and filter builder, but loads all matching payroll rows and lines in one unpaginated `findMany` for JSON or CSV. The export's all-filtered-set semantics are useful and should be preserved, but large exports are unbounded in memory and response size; define a volume guard, streaming or asynchronous export strategy.

The CSV serializer quotes values containing commas, quotes or newlines but does not neutralize values beginning with spreadsheet formula characters (for example `=`, `+`, `-` or `@`). Employee names and other exported text fields can therefore be interpreted as formulas by spreadsheet software. Existing `tests/api/payroll-export.test.ts` covers filters, format, employee selection and permission; it does not cover formula-injection payloads, large result volumes or restricted employee-scope export. Add formula-prefix tests and a safe CSV-cell policy, plus restricted-scope and large-export acceptance. No tests were executed.

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/components/dashboard/dashboard-page.tsx` | `96afea824d8a3cc1f567941fb583f76844df4bcc` |
| `src/components/payroll/payroll-page.tsx` | `fee903bdb8aa5028597e6f9ba5f0867c43cb56a0` |
| `src/services/payroll-api.ts` | `dc513bcc383a0105f9e013aed656ed537a2425c1` |
| `src/app/api/payroll/summary/route.ts` | `4dfdf4bbe0831cdcfd4138b4f07f2aefc99828c0` |
| `src/app/api/payroll/route.ts` | `17401a541f12b6e9f6eb2b52930cc12a69e8a131` |
| `src/app/api/payroll/export/route.ts` | `3f9ca6366cb6a0aedf973613a6205a856553f5fe` |
| `tests/api/payroll-summary.test.ts` | `32bce804caa996e3378e900cfbc894094e09238a` |
| `tests/api/payroll-export.test.ts` | `0625399d4d2d93ee06eb4ec5858a12abcefa2975` |

## 46. Asset dashboard, maintenance, asset-log and fuel-stock loader reconciliation (2026-12-12)

The asset dashboard widget issues two independent requests: `assetsApi.getDashboard()` → `GET /api/assets/dashboard`, and `fuelApi.getStock()` → `GET /api/fuel-transactions/stock`. The dashboard route requires `assets:view` and applies asset, maintenance and fuel-transaction scopes to its aggregates. The fuel stock route independently requires `fuelUsage:view`; the widget does not visibly gate the second request separately or catch its rejection. Treat the two permission policies as independent and test the dashboard's partial-failure state rather than assuming assets:view implies fuelUsage:view.

The general fuel-stock route scopes transaction aggregates and the full container list. Its optional `containerId` branch, however, resolves the requested container with `db.asset.findUnique({ where: { id: containerId } })` without a visible asset scope or category restriction, then returns container metadata alongside the scoped transaction-derived balance. A caller who can invoke the fuel-stock endpoint but cannot view that asset may receive its name/location/capacity metadata; the balance is computed only from the caller's scoped transactions. Require the requested container to be an accessible FUEL asset before returning any metadata or balance. Existing `tests/api/fuel.test.ts` covers company/container balance arithmetic and stock rules, but not cross-project container ID substitution.

The maintenance list route requires `assets:view`, applies maintenance scope, caps pageSize at 100 and verifies the selected asset through asset scope on create. The asset-log list route requires `assets:view`, applies asset-log list scope and caps pageSize at 100. The asset-log stats route uses aggregate scope for asset logs, but catches individual query failures and substitutes zero/empty values, which can present an incomplete report as a successful zero-valued report. Its secondary asset-name lookup is by IDs derived from the scoped aggregate; retain the scope provenance and add failure-state tests so partial database failures cannot silently appear as valid totals.

Asset dashboard and asset-log statistics have no matching dedicated API test file in the inspected test tree. Existing fuel tests cover selected stock behavior but not unauthorized container IDs. Acceptance: add asset dashboard permission/scope tests; fuel stock container parent-scope and FUEL-category tests; maintenance/log pagination and cross-parent tests; and asset-log stats fault-injection tests that require explicit partial/error status rather than fabricated zero success.

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/components/assets/asset-dashboard-widgets.tsx` | `e3688fce7440d69e9b329ce07fadef647063c221` |
| `src/services/asset-api.ts` | `a674a79f80d7388bc141b0593a698487c513a99e` |
| `src/hooks/use-asset-store.ts` | `9a9d43d7e016cbafe4796b4952b0217b3e5ea913` |
| `src/app/api/assets/dashboard/route.ts` | `f329d1bc16e504f050ebd2fcf877e2c0c8ae588c` |
| `src/app/api/fuel-transactions/stock/route.ts` | `7c6075b64dd444877fcb17612fc9a1f71fe9f892` |
| `src/app/api/maintenance/route.ts` | `d57c038fd90eb084fbc4f1e04d0cc1f78f82f85e` |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` |
| `src/app/api/asset-logs/stats/route.ts` | `c385075a9535efff4de112403eb06825fc6d8ecb` |
| `tests/api/fuel.test.ts` | `a908db06f7ce9245de3ae7aa73f2b29aaa8571aa` |

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 47. Fuel report export page-cap and payroll download lifecycle reconciliation (2026-12-12)

FuelReportsTab's purchase, issue and usage Excel exports each request `pageSize: 100000`. The corresponding PDF actions also request that size; purchase and issue PDF handlers dynamically import `@/components/pdf/fuel-transactions-pdf-document` at action time. The fuel-usage PDF follows the same report-tab pattern and dynamically loads its PDF document. Both `GET /api/fuel-transactions` and `GET /api/fuel-usage` clamp pageSize to 100 and return paginated results. None of these export handlers iterates pages or compares returned row count with the route's total. Therefore the large requested pageSize does not produce a complete report: each export is limited to at most 100 matching rows while its UI labels it as a report export. Existing `tests/api/fuel.test.ts` does not establish report completeness above 100 rows.

Acceptance: either use dedicated export endpoints with a documented volume strategy or iterate all pages; verify exported row count equals the server's filtered total for purchase, issue and usage. Test 101+ rows, date filters and row-scope continuity. Keep export permission and data-route permission independently enforced.

The payroll export dropdown is another direct Blob download path: it fetches CSV, creates an object URL, clicks an anchor and immediately revokes the URL. This repeats the lifecycle risk already identified for other direct PDF downloads; browser completion/byte integrity is not established by source inspection. Add browser-level completion coverage and use a managed cleanup strategy.

Dynamic import edges confirmed in this pass are the two action-time imports of the fuel-transactions PDF document from FuelReportsTab. This is a local edge inventory only; it does not establish that all repository dynamic imports, lazy components or PDF imports have been enumerated.

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/components/reports/fuel-reports-tab.tsx` | `add4ac420802482fd8c05ea211f36a500e2a2817` |
| `src/app/api/fuel-transactions/route.ts` | `1ddf6e8ca4abbe6ee6921ab5559346c6b3e9cc10` |
| `src/app/api/fuel-usage/route.ts` | `395de3a3b1b39f5953393d6ba02dc7060ad135d9` |
| `src/components/payroll/payroll-export-dropdown.tsx` | `047d55439e24f5e17732e6e04892e43beb6265a1` |
| `tests/api/fuel.test.ts` | `a908db06f7ce9245de3ae7aa73f2b29aaa8571aa` |

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 48. Contractor finance/operations report aggregation and permission composition (2026-12-12)

The Contractor Finance Reports tab calls seven `contractorReportsApi` endpoints. Each route requires `reports:view`; portfolio reports pass `buildAccessScope(user, "contractor")` into the read-only aggregation service. The statement route first resolves the requested contractor through contractor access scope, then calls the statement service with that verified contractor ID. The service's statement ledger queries are keyed by that ID. The finance aggregation service consistently filters child claims/contracts/releases/deductions/payments through the in-scope contractor relation. This is positive parent-scope provenance, distinct from a separate predicate on every child table.

The Contractor Operations Reports tab calls utilization, downtime and project-cost routes under `reports:view`; utilization/downtime receive machinery scope, while project-cost receives contractor scope. Fuel variance is a separate `GET /api/machinery/fuel-variance` endpoint requiring `machinery:view`. The ReportsPage tab gate is `canView("machinery") && hasPermission("reports:view")`; `canView("machinery")` resolves exactly to `machinery:view` in `usePermissions`. Therefore the UI and endpoint permission composition is aligned for this tab; do not record this as a permission mismatch. The fuel-variance service scopes FuelUsage by the scoped machinery relation, derives machinery IDs from those scoped usage rows, then queries machines and daily logs by those derived IDs.

The report services return full aggregate result sets rather than paginated pages. They use unbounded `findMany` calls for source rows (including full statement ledger lines, claims, releases, contracts, daily logs, downtime and fuel-usage rows) and perform portions of aggregation in application memory. This is consistent with current full-report semantics but has no visible volume guard, streaming, or bounded export strategy. Treat large-history memory/latency as a P1 capacity risk. Preserve the full-history/portfolio semantics while adding date-window expectations, volume tests, or a bounded/streamed report strategy. Do not silently truncate financial statements or portfolio totals.

Existing `tests/api/contractor-reports.test.ts` covers statement-to-ledger reconciliation, payable aging, retention, advances, deductions, claims/payments, contract summary, date windows, unauthenticated denial and restricted-Watcher contractor scope. It also verifies the AFN 1,000 receivable adjustment across reports. Existing `tests/api/contractor-ops-reports.test.ts` covers utilization, downtime clipping, fuel variance, project-cost reconciliation, date windows, unauthenticated denial and restricted-Watcher scope. These are meaningful source-level test coverage; they were inspected, not executed. They do not establish large-history capacity, query bounds, streaming, or deterministic performance under high row counts.

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/components/reports/reports-page.tsx` | `159e1f47e86c9c2c2e09b73c8e55cec08c8b3946` |
| `src/components/reports/contractor-finance-reports-tab.tsx` | `51920a6409b77fe43e6796c1dce1c2e0bf4c4694` |
| `src/components/reports/contractor-ops-reports-tab.tsx` | `79272c355a37dc419e5a68774cc5d0e612b8d312` |
| `src/hooks/use-permissions.ts` | `dce74124661fdbb7d21d0e5b60f6f4c44b4e6573` |
| `src/services/contractor-reports-api.ts` | `e8d5a42af891dd6abd85fd9e3f7c886a3e7c251a` |
| `src/services/contractor-reports.service.ts` | `e41e4f9ca1de406b8203808b08d7471d72bb2848` |
| `src/services/contractor-ops-report.service.ts` | `e6446be28962bc2236b1585650969d10087183bb` |
| `src/app/api/machinery/fuel-variance/route.ts` | `536ae53ebbe35a6f4e9701f9430d4cf95166cafe` |
| `src/services/fuel-variance.service.ts` | `7fbf289ce381a32b165ea4aca0f04c5f3acedd8e` |
| `tests/api/contractor-reports.test.ts` | `b40eb6f6ebee1350914c79ed76f0432e25f35f15` |
| `tests/api/contractor-ops-reports.test.ts` | `c016bb6cf71589046b3a01f1f6332e14b9eb7df4` |

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 49. Asset list PDF scope, export visibility and additional dynamic PDF edges (2026-12-12)

The AssetsListPage export uses the `assets` array already held by `useAssetStore`; it does not request another page or compare against the server total. The store initializes asset pagination at page 1, pageSize 10, and `GET /api/assets` caps pageSize at 100. The generated PDF therefore contains only the currently loaded page (normally 10 rows), not the complete filtered asset register. The PDF button is also nested inside the page's `canCreate("assets")` block, even though its own explicit gate is `reports:generatePdf`. A user with assets:view + reports:generatePdf but without assets:create cannot see the export control. Preserve the read-only export use case and make the export scope explicit or load all filtered pages through a dedicated export path.

The same page dynamically imports `assets-list-pdf-document` and `@react-pdf/renderer` at export time, then revokes the Blob URL immediately after the anchor click. This is another unverified browser-download lifecycle path.

Additional targeted dynamic PDF import edges inspected in this pass:
- `EmployeePage` dynamically imports `employee-list-pdf-document`; its export requests pageSize 5000 once, but the employee list route caps at 100, so the previously documented employee register PDF truncation remains.
- `EmployeeFinancialSummary` dynamically imports `financial-summary-pdf-document`; it renders the server response from `POST /api/employees/financial-summary`, whose salary permission/scope blocker is documented in §39.
- `FuelPage` dynamically imports `fuel-summary-pdf-document` and `@react-pdf/renderer`; the PDF uses `GET /api/fuel-transactions/financial-summary`, a separate server aggregate, not the current transaction table page. The summary route loads all scoped matching fuel transactions in memory, so it has the same full-history capacity risk as the other aggregate reports. The direct PDF download also revokes its Blob URL immediately after click.
- `AssetsListPage` dynamically imports `assets-list-pdf-document` and `@react-pdf/renderer` as described above.

This is a targeted set of verified dynamic import-use edges, not an exhaustive repository-wide dynamic import/lazy-component graph. Existing asset API tests inspected elsewhere do not establish complete asset-list PDF pagination, export visibility for read-only users, or browser download completion. No tests were executed.

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/components/assets/assets-list-page.tsx` | `3278de2526acedd81ba2cc027ef22e2ce075f39e` |
| `src/hooks/use-asset-store.ts` | `9a9d43d7e016cbafe4796b4952b0217b3e5ea913` |
| `src/app/api/assets/route.ts` | `01d738bb21b1e23b936ed29f3b9aff5911bd6acb` |
| `src/components/employee/employee-page.tsx` | `d40a4e9c7a5e2ce9cddc91ecfc765a1fc20486e1` |
| `src/components/employee/employee-financial-summary.tsx` | `9ba7f00e9dbbe2d59aa0e9f8f4e029b0ae8e8584` |
| `src/components/fuel/fuel-page.tsx` | `221803909eacec95cf4e027fbb2d5f12d865d2dd` |
| `src/app/api/fuel-transactions/financial-summary/route.ts` | `049fe1a2a3201e776d3eeead23f374148873e41e` |

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 50. Contractor profile advances, claims and payments tab pagination reconciliation (2026-12-12)

The contractor profile's Advances, Claims and Payments tabs each request `pageSize=100` for the selected contractor and store the returned first-page array. The advances, claims and payments list routes are paginated and return page metadata; their maximum accepted pageSize is 200. The inspected tab loaders do not request subsequent pages or expose a next-page traversal for these lists. Therefore each profile tab silently represents at most the first 100 matching rows even though the APIs can return additional pages. This is distinct from the contractor finance report services, which aggregate the full scoped portfolio/history.

The three list routes require separate permissions (`contractors:advances:view`, `contractors:claims:view`, `contractors:payments:view`) and apply contractor-derived scope. The caller-supplied contractorId is combined with the route scope, so a foreign contractor ID should not widen the result. Preserve these distinct permission contracts and parent-scope behavior.

Acceptance: either implement pagination in the profile tabs or label them as recent/first-page summaries and provide an explicit full-history view/export. Add 101+ row tests asserting pagination metadata is honored by the caller; add cross-contractor ID tests for each list route. Existing report tests cover aggregate finance reconciliation, but they do not establish profile-tab pagination completeness. No tests were executed.

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/services/contractor-financials-api.ts` | `afaa1df57eafb0d78cc710a341fd8469d84ff360` |
| `src/components/contractor/contractor-advances-tab.tsx` | `bcf11cbcec9b4a45ffddd9505f9f2f6de8504f68` |
| `src/components/contractor/contractor-claims-tab.tsx` | `5620ab2306afaf669fc33689bb6ce979b9758799` |
| `src/components/contractor/contractor-payments-tab.tsx` | `55b9f7c58d690d4561612c09a9e193af44c4e669` |
| `src/app/api/contractor-advances/route.ts` | `24bb8eff599b793a035161b37d8cc79ddb8ab045` |
| `src/app/api/contractor-claims/route.ts` | `ac5645ecb04639c9c3530c8b080256bfcdebb249` |
| `src/app/api/contractor-payments/route.ts` | `262f9deab4e6c666084169f6422e7a47faf68c19` |

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 51. Asset usage-log PDF row scope versus aggregate-stat scope (2026-12-12)

AssetLogsPage's PDF document receives the currently loaded `assetLogs` store array plus `logStats`. The asset-log store shares the default page size of 10; `GET /api/asset-logs` is paginated and caps pageSize at 100. The page does not fetch all filtered pages before generating the PDF. Therefore the PDF's detail rows represent only the current page (normally 10), while the supplied stats endpoint independently aggregates all scoped rows for the current year and total/month counts. The PDF can consequently juxtapose a page-limited detail table with broader aggregate figures without clearly declaring the different populations. The PDF control is gated by `reports:generatePdf`; row retrieval separately requires `assets:view`.

The page also loads the asset filter options with `assetsApi.getAll({ pageSize: 100 })` once. The asset list route caps at 100; projects with more than 100 assets may not have every accessible asset available in the filter selector.

Acceptance: choose and label a current-page versus full-filtered-report contract. If full report, fetch all filtered log pages or use a dedicated export endpoint and ensure the summary totals cover exactly the same filtered population. If current-page, label the row subset and clearly separate all-period statistics. Add 101+ log and >100 asset picker tests, plus PDF row-count/summary reconciliation. Browser download completion remains unverified because the handler revokes the Blob URL immediately after click (previously captured in §37).

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/components/asset-logs/asset-logs-page.tsx` | `85167a695634bd70a42c611d62195711c86707c5` |
| `src/hooks/use-asset-store.ts` | `9a9d43d7e016cbafe4796b4952b0217b3e5ea913` |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` |
| `src/app/api/asset-logs/stats/route.ts` | `c385075a9535efff4de112403eb06825fc6d8ecb` |

Static source/test-file inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 52. Application-shell lazy module import graph (2026-12-12)

The Next.js application entry page `src/app/page.tsx` dynamically imports the primary module screens through `next/dynamic`, each with the shared `PageSkeleton` loading fallback. The inspected entrypoint has these 20 lazy module edges:

| Lazy module | Target |
|---|---|
| DashboardPage | `@/components/dashboard/dashboard-page` |
| ExpensePage | `@/components/expense/expense-page` |
| EmployeePage | `@/components/employee/employee-page` |
| PayrollPage | `@/components/payroll/payroll-page` |
| WalletsPage | `@/components/wallet/wallets-page` |
| ContractorPage | `@/components/contractor/contractor-page` |
| MachineryPage | `@/components/machinery/machinery-page` |
| TimesheetPage | `@/components/timesheet/timesheet-page` |
| FuelUsagePage | `@/components/fuel-usage/fuel-usage-page` |
| FuelStockPage | `@/components/fuel/fuel-page` |
| ProjectsPage | `@/components/projects/projects-page` |
| CostCentersPage | `@/components/cost-centers/cost-centers-page` |
| ProjectCostPage | `@/components/project-cost/project-cost-page` |
| ReportsPage | `@/components/reports/reports-page` |
| CashAdvancePage | `@/components/cash-advance/cash-advance-page` |
| ApprovalsPage | `@/components/approvals/approvals-page` |
| SettingsPage | `@/components/settings/settings-page` |
| AssetsPage | `@/components/assets/assets-page` |
| InventoryPage | `@/components/inventory/inventory-page` |
| UsersPage | `@/components/users/users-page` |

The list contains 20 target modules (Dashboard through Users); the entrypoint has 20 dynamic imports. The source was re-read from the current branch. This confirms the app-shell lazy-loading edges and shared fallback, but does not prove that nested components, hooks, PDF renderers or other source files contain no additional dynamic/lazy imports. The PDF-specific dynamic import edges already captured in §49 remain a separate targeted set.

No runtime behavior or chunk loading was exercised. No tests/builds/browser workflows were executed.

Source fingerprint:
| Source path | Blob SHA |
|---|---|
| `src/app/page.tsx` | `3d03e725f3a554569e632aae0d215f8eec461c90` |

Static source inspection only. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 53. Employee/contractor report-tab dynamic PDF edges and source datasets (2026-12-12)

The remaining report-tab dynamic PDF import edges inspected in this pass are:

- `EmployeeReportsTab` dynamically imports `employee-pdf-document` for a selected employee report. Its data comes from the selected employee detail response, the employee wallet endpoint, and the expense arrays embedded in the employee response. The existing profile-PDF cap and wallet/expense permission details remain in §38; this report-tab path does not establish full expense history beyond the employee detail endpoint's 20-row child projections.
- `EmployeeReportsTab` dynamically imports `employee-list-pdf-document` for the employee roster. The picker loads `GET /api/employees/list` for ACTIVE and ALL once; §36 records that this route has no pagination or result cap and no explicit visible employee row scope. Salary display is separately controlled by the client toggle, but that does not replace server-side salary authorization.
- `EmployeeReportsTab` dynamically imports `employee-summary-pdf-document` after calling `employeesApi.financialSummary([])`, which requests the bulk financial summary for all employees. This is the same sensitive route and salary-scope blocker recorded in §39 and §44; the PDF layer adds no independent authorization.
- `ContractorReportsTab` dynamically imports `machinery-pdf-document` for a selected contractor's selected machinery. It requests timesheets and fuel usages with pageSize=500, but the source list routes cap responses at 100 and this caller does not traverse pages. This is the same truncation behavior recorded for contractor PDFs in §37.
- The all-contractor financial report in this tab uses the server financial-report endpoint and a statically imported PDF document; it is not another dynamic import edge.

These edges extend the targeted dynamic import-use graph from §§49 and 52. They do not complete a repository-wide search of all dynamic imports, lazy components, or PDF rendering dependencies. No tests or browser workflows were executed.

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/components/reports/employee-reports-tab.tsx` | `44b25b3795709eae15f6fd45d7847b6750e380fa` |
| `src/components/reports/contractor-reports-tab.tsx` | `f0cb9fc52ff4edce596e02b9370b372939c6df5c` |

Static source/test-file inspection only. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 54. Employee report PDF wallet permission composition (2026-12-12)

The selected-employee PDF handler in EmployeeReportsTab is exposed when the tab's PDF controls pass `reports:generatePdf`. Before rendering the PDF it always calls `cashAdvanceApi.getEmployeeWallet(selectedEmployee.id)` to obtain the wallet ledger and balance, regardless of whether the user has enabled the PDF's ledger section. The wallet endpoint independently requires `cashAdvance:view`. The component does not receive/check that permission before showing the PDF action or before making the wallet request. A user with employees:view + reports:generatePdf but without cashAdvance:view can therefore see the action but have PDF generation fail at the wallet request. This is a UI/API permission-composition defect, not a reason to weaken the wallet route.

Acceptance: either gate the wallet-dependent PDF sections and wallet fetch on cashAdvance:view (and render a clear omitted-section state), or require the combined permission before enabling this PDF action. Add tests for reports:generatePdf with and without cashAdvance:view and verify no wallet data is fetched for a user lacking the permission. Preserve the separate employee salary permission checks and employee detail scope.

Source fingerprints:
| Source path | Blob SHA |
|---|---|
| `src/components/reports/employee-reports-tab.tsx` | `44b25b3795709eae15f6fd45d7847b6750e380fa` |
| `src/app/api/employee-wallet/route.ts` | `d91ddcc9981c1048c9d3a3d743b98cbb1fc99dff` |
| `src/services/api.ts` | `40448bc3c5750a870e1bc0a53bba7f7553eafce5` |

Static source inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime or test files changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 55. Nested machinery template, maintenance picker and payroll dialog consumer continuation (2026-12-12)

This pass extends the caller graph below the previously mapped page and service boundaries. It is source inspection only; the route/test evidence below was inspected, not executed.

### Machinery timesheet template and operational tabs

| Caller | Data path and observed behavior | Reconciliation |
|---|---|---|
| `MachineryPage` → `MachineryTimesheetTemplate` | Loads `machineryApi.getAll({ pageSize: 1000 })` plus settings. For each selected machine it calls `timesheetsApi.getAll({ machineryId, dateFrom, dateTo, pageSize: 50 })` and `fuelUsageApi.getAll({ machineryId, dateFrom, dateTo, pageSize: 50 })`. It consumes only `data.data` and computes daily rows, fuel rows and total hours from those arrays. | Both source list routes cap pageSize at 100 and return pagination metadata. The template does not follow `totalPages`; any machine with more than 50 matching timesheets or fuel-usage rows has an incomplete printable monthly template. The machinery picker itself is capped at 1,000 by the caller and is not paged. P1 completeness gate for monthly template output. |
| `TimesheetsTab` | Calls `timesheetsApi.getAll` with machine ID, current page and a fixed page size; renders total and current-page hours and exposes page navigation. | Correctly page-oriented for the visible table; do not confuse this with the separate template's first-page-only export behavior. |
| `DowntimeTab` | Calls `machineryOpsApi.listDowntime(machineId, { pageSize: "100" })` once and stores only returned rows. | Route accepts page/pageSize and caps pageSize at 200. The component has no page state or next-page loop, so histories above 100 rows are not fully visible. This is a bounded UI-history limitation, not evidence of a route authorization bypass. |
| `MachinerySummary` | Contractor and fuel summaries send page/pageSize=10, consume total/totalPages and expose pagination; overall summary uses a separate aggregate endpoint. | Pagination is present in the two list summaries. Preserve the separate aggregate contract and test its scope independently. |
| `AssignmentsTab` | Loads all assignments for the scoped machine, obtains contractor options from `contractorsApi.getList()`, then loads active contracts for the selected contractor. | The parent machine is checked by the assignment route. The contract/contractor IDs still require same-company and parent relationship tests; the UI selection is not authorization. |

### Payroll nested dialog and row-detail graph

| Caller | Child request(s) | Route/permission and test reconciliation |
|---|---|---|
| `PayrollAdjustmentDialog` | `employeesApi.list()`, then `payrollApi.createAdjustment()`. | Employee picker calls `GET /api/employees/list` without `lite`, status or pagination. The route requires employees:view or content:employees and returns the full employee list; salary fields are separately sanitized by employees:salary:view. The route has no visible employee project/record scope. This caller therefore inherits the employee-picker scope and permission-composition blocker already recorded in the employee directory review. |
| `PayrollGenerateDialog` | `walletApi.list()`; for a single selected employee, `payrollApi.periodExpenses(employeeId, periodStart, periodEnd)`; then `payrollApi.generate()`. | Wallet listing is a separate permission dependency. Period-expenses requires payroll:view but the route passes the supplied employee ID to the HR service without a visible employee-scope lookup. Keep the existing P0 scope finding; do not infer employee authorization from the parent payroll page. |
| `PayrollAllocationDialog` | `payrollApi.getAllocations(payrollId)` and `setAllocations(payrollId, payload)`. | Uses `GET/POST /api/payroll/:id/allocations` with payroll:view/manage. Route delegates by payroll ID without visible employee scope or project membership validation. Existing allocation tests cover normalization and financial guards, not foreign-payroll/project adversarial cases. |
| `PayrollActions` | Uses payroll approve/revert/pay/delete and wallet listing; mounts the allocation dialog. | Preserve approval/payment separation and wallet permission checks. Every ID-based action needs the payroll-to-employee scope and actor checks recorded in the payroll lifecycle review. |
| `PayrollRowDetails` → `LazyPayments` | Lazily calls `payrollApi.payments(payrollId)` when a row is expanded. | `GET /api/payroll/:id/payments` requires payroll:view but queries payment rows by payrollId before a scoped payroll lookup. Existing payment tests cover payment behavior and permission, but the nested detail path needs foreign-payroll scope coverage. |

### Asset and maintenance form child loaders

- `AssetForm` loads `employeesApi.list()` and `walletApi.list()` for assignment/payment controls and uploads a document through `assetsApi.uploadDocument(file)`. The upload is a separate request before the asset form save; the upload route accepts no asset ID, requires `assets:create`, and returns a stored path for later attachment. On the edit form this means an assets:edit-only user cannot complete the upload action, and abandoning the form can leave an unattached file. The server must bind attachment upload to an authorized parent/action and clean up abandoned uploads; the client MIME/size check is not a security control.
- `MaintenanceForm` loads assets once with `assetsApi.getAll({ pageSize: 100 })`; the asset list route caps pageSize at 100. The form does not page the selector, so assets beyond the first 100 are not selectable through this dialog. The maintenance create route does resolve the chosen asset through the caller's asset scope; preserve that server-side parent check.

### Existing tests inspected; not executed

- `tests/api/machinery-ops.test.ts` covers selected assignment, daily-log and downtime API behavior; `tests/api/machinery-work-hours-summary.test.ts` covers work-hours summary behavior. Neither is a component/browser test for the monthly template's 50-row truncation.
- `tests/api/payroll-adjustments.test.ts`, `tests/api/payroll-allocations.test.ts` and `tests/api/payroll-payment.test.ts` cover selected route/business behavior. They do not establish that nested dialogs load the intended scoped data or that a row expansion cannot request a foreign payroll ID.
- No component-level or browser acceptance test was identified in this pass for the maintenance asset picker, asset edit-upload permission composition, payroll dialog loaders or machinery monthly template completeness.

### Source fingerprints

| Source path | Blob SHA |
|---|---|
| `src/components/machinery/machinery-timesheet-template.tsx` | `a81661b77364261a9bb227170d3d1240d2e0e67f` |
| `src/components/machinery/downtime-tab.tsx` | `6f70dd7c0394340523eccafd95cc9a3b73754a2a` |
| `src/app/api/timesheets/route.ts` | `74aa16ad34ad2896ef292e2ed0c3718bc110f85c` |
| `src/app/api/fuel-usage/route.ts` | `395de3a3b1b39f5953393d6ba02dc7060ad135d9` |
| `src/components/payroll/payroll-adjustment-dialog.tsx` | `be4856250e90680503d7f361514f81549eef5699` |
| `src/components/payroll/payroll-allocation-dialog.tsx` | `70a4567f38a6980956be2ee4cc3649b39682a37f` |
| `src/components/payroll/payroll-generate-dialog.tsx` | `c74207d2552aae00c7911ada4a5e745e17b86af5` |
| `src/components/payroll/payroll-actions.tsx` | `7c87fc8e8aad9bcfcc5051e7457add8bdcd83e3b` |
| `src/components/payroll/payroll-row-details.tsx` | `177d3605a220752e5ff11b5463beda12b3a08078` |
| `src/components/maintenance/maintenance-form.tsx` | `48f4fb2a326b824f1cc2d2feb300bf1beb50ff29` |
| `src/app/api/maintenance/route.ts` | `d57c038fd90eb084fbc4f1e04d0cc1f78f82f85e` |
| `src/app/api/employees/list/route.ts` | `d471bed94468e0bd66ab6316a3167e3101e48373` |
| `src/app/api/payroll/period-expenses/route.ts` | `563b517a6c68ba335a2e226942403b749029f29f` |
| `src/app/api/payroll/[id]/allocations/route.ts` | `cfebb1ea656792194a8813bf2ea1d50745d3b53a` |
| `src/app/api/payroll/[id]/payments/route.ts` | `a93cec43378f7726fe4ce87edf640d670ba4f003` |
| `tests/api/machinery-ops.test.ts` | `68fafd0aa7b9dc695e9328275b65e6224f951874` |
| `tests/api/machinery-work-hours-summary.test.ts` | `550d2a53af96d006a21e5afb8bd288e577fea6d4` |
| `tests/api/payroll-adjustments.test.ts` | `550e25379e864f7611fece53ae4adcbd4f9d8a38` |
| `tests/api/payroll-allocations.test.ts` | `ecc3df2d139796c15435d1f04b771d5c4ef8318f` |
| `tests/api/payroll-payment.test.ts` | `49da08c187b36b97e0c6bc46c857099f5cb90bcb` |

Static source inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime/test files or database were changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 56. Report-tab loader and machinery summary PDF endpoint reconciliation (2026-12-12)

This pass traces the remaining report-tab composition and the server data sources used by the machinery report exports. It revalidates the earlier report/PDF disposition against current source and records only additional caller/endpoint evidence.

### Report page → report-tab graph

| Mounted report tab | Consumer/data source | Transport and permission boundary |
|---|---|---|
| Employee reports | `EmployeeReportsTab` calls `employeesApi.getList('ACTIVE'/'ALL')`, selected employee detail, employee wallet ledger and bulk financial summary; it dynamically imports employee, employee-list and employee-summary PDF renderers. | Employee list/detail and wallet are separate legacy endpoints with independent permissions and scope requirements. Preserve the previously recorded unscoped/unpaginated employee picker, bulk salary-scope and PDF wallet permission-composition findings (§§36, 39, 44, 53–54). |
| Contractor reports | `ContractorReportsTab` loads contractor detail, timesheets, fuel usage and assigned machinery for the selected contractor; it also loads all-contractor finance report data. It dynamically imports the machinery PDF renderer. | Timesheet and fuel list callers request pageSize=500 while the corresponding list routes cap pageSize=100; machinery list request is pageSize=100. The selected-contractor PDF therefore remains first-page-only for time/fuel histories above 100 rows. The all-contractor finance report is a separate server aggregate and must not be conflated with the detail PDF. |
| Contractor finance reports | `ContractorFinanceReportsTab` loads statement, payable-aging, retention, advance-recovery, deductions, claims/payments and contract-summary datasets through `contractorReportsApi`; its PDF renderers are statically imported. | Preserve the route-specific reports:view and contractor scope checks already mapped in §48. The caller does not add a new dynamic import edge. Full-history service aggregation remains a capacity/large-history test requirement. |
| Contractor operations reports | `ContractorOpsReportsTab` loads utilization, downtime, fuel variance and contractor project-cost datasets; PDF renderers are statically imported. | Preserve the independent machinery:view requirement for fuel variance and the existing parent reports:view gate. Existing report tests cover selected calculations and restricted-Watcher scope, not large-history capacity. |
| Machinery reports | `MachineryReportsTab` loads the machinery picker with `machineryApi.getList()`; PDF actions request contractor summary, fuel-per-machinery and work-hours-per-machinery with pageSize=1000. | Each summary route requires machinery:view, applies machinery/aggregate scope and caps pageSize at 1000 while returning page metadata. The caller consumes the one requested page and does not iterate. Reports above 1,000 grouped rows are truncated. Existing work-hours summary tests use pageSize=1000 but do not assert behavior beyond the cap. |
| Fuel reports | `FuelReportsTab` uses fuel transaction and fuel-usage list clients for CSV/Excel/PDF; PDF renderer imports are dynamic. | Existing §47 finding remains: callers request pageSize=100000, while source list routes cap each response at 100. No page traversal occurs; exports are truncated beyond 100 matching rows. |
| Project-cost reports | `ProjectCostReportsTab` uses raw `fetch('/api/project-cost/summary')` for preview and PDF, reading the legacy bearer from localStorage. | Route requires projectCost:view and scopes expense/fuel/machinery/timesheet inputs, but the employee salary query remains the P0 missing-scope/permission blocker in §44. Keep the direct transport and the server salary policy visible in the same caller row. |
| Expense reports | `ExpenseReportsTab` consumes the existing expense store rather than a dedicated report service call; PDF controls use the report permission. | Trace the store to its expense query/API route; do not count the tab's client-side aggregation as an independent server report endpoint. |

### Machinery summary endpoint contract

| Endpoint | Caller request | Server behavior |
|---|---|---|
| `GET /api/machinery/contractor-summary` | `pageSize=1000` from the PDF export; pageSize=10 from the interactive summary widget. | Requires machinery:view, applies machinery scope to machine rows and returns paginated `data/total/page/pageSize/totalPages`. Max pageSize 1000. |
| `GET /api/machinery/fuel-summary` | `pageSize=1000` from PDF export; pageSize=10 from the interactive summary widget. | Requires machinery:view, applies machinery and aggregate fuel scope and returns pagination metadata. Max pageSize 1000. |
| `GET /api/machinery/work-hours-summary` | `pageSize=1000` from PDF export. | Requires machinery:view, applies machinery/timesheet/rate scopes and returns pagination metadata. Max pageSize 1000. |
| `GET /api/machinery/list` | `machineryApi.getList()` for report picker. | Requires machinery:view or content:machinery and applies machinery scope; this is an unpaginated dropdown list. |

### Test evidence and gaps

- `tests/api/machinery-work-hours-summary.test.ts` covers rate resolution and requests pageSize=1000; it does not test a result set larger than 1,000 or verify an export's count against totalPages.
- `tests/api/machinery.test.ts` covers machinery auth/create/detail/default-rate behavior; it does not establish the three summary-export endpoints' pagination completeness.
- `tests/api/contractor-ops-reports.test.ts` covers selected utilization, downtime, fuel variance, project-cost calculations and restricted-Watcher scope; it does not establish export capacity for large histories.
- The contractor and fuel report API tests remain legacy route tests. They do not prove PDF/Excel caller pagination or browser download completion.
- No tests were executed in this pass.

### Source fingerprints

| Source path | Blob SHA |
|---|---|
| `src/components/reports/machinery-reports-tab.tsx` | `31543de88179e7d625642a4cc115b3d7bf3e9ecd` |
| `src/components/reports/contractor-reports-tab.tsx` | `f0cb9fc52ff4edce596e02b9370b372939c6df5c` |
| `src/components/reports/employee-reports-tab.tsx` | `44b25b3795709eae15f6fd45d7847b6750e380fa` |
| `src/components/reports/project-cost-reports-tab.tsx` | `6c963de11f54500a2cdba8ad601b442964f76870` |
| `src/components/reports/contractor-finance-reports-tab.tsx` | `51920a6409b77fe43e6796c1dce1c2e0bf4c4694` |
| `src/components/reports/contractor-ops-reports-tab.tsx` | `79272c355a37dc419e5a68774cc5d0e612b8d312` |
| `src/app/api/machinery/contractor-summary/route.ts` | `3776b44ce2471d49674ea85e5b1a2ac6ca54097e` |
| `src/app/api/machinery/fuel-summary/route.ts` | `a7b69f837d2f50f356a9b53d61eaf0d8edb2b290` |
| `src/app/api/machinery/work-hours-summary/route.ts` | `01dfc3738f149b12caf084d071a32266492d6566` |
| `src/app/api/machinery/list/route.ts` | `d96d7693e348bd4a21a89bed22b222586aebf673` |
| `src/app/api/project-cost/summary/route.ts` | `a021a9f596d4016d96f4759b86a71204a74ce20a` |
| `tests/api/machinery.test.ts` | `678c6ab35ac733eb0d2eb21751548e693f6d7ddc` |
| `tests/api/machinery-work-hours-summary.test.ts` | `550d2a53af96d006a21e5afb8bd288e577fea6d4` |
| `tests/api/contractor-ops-reports.test.ts` | `c016bb6cf71589046b3a01f1f6332e14b9eb7df4` |

Static source inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime/test files or database were changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 57. Endpoint-to-test crosswalk for the newly traced nested callers (2026-12-12)

This section reconciles the caller edges from §55–56 against the current test-tree inventory and selected test source. It records test presence and gaps only; no tests were executed.

| Caller / endpoint family | Existing test evidence in tree | What that evidence does not establish |
|---|---|---|
| Machinery monthly template → timesheets and fuel usage | `tests/api/machinery-ops.test.ts`, `tests/api/machinery-work-hours-summary.test.ts`, `tests/api/contractor-ops-reports.test.ts` | No test drives the template caller with more than 50 rows per machine, asserts all-page PDF population, or compares rendered rows/totals with the filtered API total. |
| Machinery downtime tab | `tests/api/machinery-ops.test.ts` | No test establishes the UI's first-100-row behavior, pagination metadata consumption, or a 101+ record history acceptance contract. |
| Machinery summary report exports | `tests/api/machinery.test.ts`, `tests/api/machinery-work-hours-summary.test.ts`, `tests/api/contractor-ops-reports.test.ts` | Work-hours tests cover rate/cost resolution and a pageSize=1000 request, but no >1,000 row export or page traversal/count assertion was identified. Separate contractor/fuel summary PDF caller tests were not identified. |
| Payroll adjustment dialog / employee picker | `tests/api/payroll-adjustments.test.ts`, `tests/api/employee-salary-visibility.test.ts` | Adjustment route tests do not prove the picker is project-scoped, bounded or compatible with payroll-manage-only users. Salary visibility tests do not establish employee row scope for the list route. |
| Payroll generation / period expenses | `tests/api/payroll-filters.test.ts`, `tests/api/expense-payroll-guard.test.ts`, `tests/hr/payroll-expense-reconcile.test.ts` | No adversarial employeeId-outside-caller-scope case was identified for `GET /api/payroll/period-expenses` or the Generate dialog caller. |
| Payroll allocations and payment-history row expansion | `tests/api/payroll-allocations.test.ts`, `tests/api/payroll-payment.test.ts`, `tests/api/payroll-audit.test.ts` | Existing tests cover allocation/payment behavior, but do not close the foreign payroll/employee parent-binding gap for allocation, payment history or row expansion. |
| Asset form upload | `tests/api/assets-upload.test.ts`, `tests/api/uploads-catchall.test.ts` | Upload tests cover file/auth handling, not upload-to-authorized-asset parent binding, edit-only permission, orphan cleanup, or authenticated download authorization. |
| Maintenance form and maintenance routes | No dedicated `tests/api/maintenance*.test.ts` file was found in the current test tree. | Parent asset scope, create/edit/delete authorization, picker completeness, atomic audit behavior and cross-project references lack a focused API test file in the inspected tree. |
| Asset list, asset detail and asset-log lifecycle | No dedicated `tests/api/assets*.test.ts` or `tests/api/asset-logs*.test.ts` file was found; `tests/api/assets-upload.test.ts` is the upload-specific exception. | Asset CRUD scope, asset-log parent binding, aggregate-stat failure behavior and PDF population do not have focused route/component test evidence in the current tree. |
| Contractor, fuel and project-cost reports | `tests/api/contractor-reports.test.ts`, `tests/api/contractor-ops-reports.test.ts`, `tests/api/project-cost.test.ts`, `tests/api/financial-report-rate-alignment.test.ts` | Route calculation/scope tests do not establish client pagination, complete PDF/Excel row populations, or browser download completion. Project-cost salary scope remains P0. |

### Required acceptance additions

1. Add a component or browser test for the machinery monthly template with 51+ timesheets and fuel rows per selected machine; assert that output count and totals equal the filtered server total.
2. Add 101+ downtime rows and prove the tab either pages all rows or labels the bounded subset explicitly.
3. Add a machinery grouped-report fixture exceeding 1,000 groups and verify all-page/dedicated-export behavior or a deliberate capped-result contract.
4. Add cross-project/foreign-employee cases for the employee picker and payroll period-expenses; include a payroll-manage-only user without employees:view.
5. Add foreign payroll IDs for allocation GET/POST and payment-history GET; bind child records to the URL payroll and authorized employee.
6. Add maintenance and asset/asset-log route tests for parent binding, action-specific permission, tenant/project scope and 101+ picker/report rows.
7. Add upload tests for edit-only attachment, unauthorized parent, orphan cleanup, actual file-content validation and authorized file retrieval.
8. Add browser tests for PDF/CSV/XLSX downloads that verify the downloaded file content, row counts and completion before Blob URL cleanup.

The test-tree inventory is source evidence, not a claim that no external or untracked tests exist. Static inspection only; no tests or CI were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 58. Asset detail, asset-log picker and machinery driver-ID upload caller reconciliation (2026-12-12)

### Asset detail child datasets

`AssetDetailPage` loads the asset detail plus three child histories in parallel:

- maintenance records: pageSize=50;
- asset usage logs: pageSize=20;
- fuel ISSUE transactions: pageSize=20.

The corresponding list APIs are paginated and allow up to 100 rows. The detail page consumes the returned first-page arrays and does not maintain page/total state for these child lists. A machine/asset with longer history therefore shows a bounded subset without an explicit "recent records" label. The server routes apply their respective asset/maintenance, assetLog and fuelTransaction access scopes; the caller limitation is completeness, not a demonstrated authorization bypass.

### Asset-log form picker

`AssetLogForm` loads vehicles/machinery using `assetsApi.getAll({ categories: ['VEHICLE', 'MACHINERY'], pageSize: 100 })` and loads employees using `employeesApi.list()`. The asset endpoint caps the request at 100; the employee picker is unpaginated and uses the legacy employee-list permission/scope behavior already recorded in §§36 and 55. Asset-log create/update continues through `assetLogApi`; server-side asset/operator relationship checks remain the security boundary and need cross-project relationship tests.

### Machinery driver-ID upload path

`MachineryForm` only enables driver-ID upload after a machine exists. It sends a multipart request to `POST /api/machinery/upload` with the selected front/back image and a caller-supplied `machineryId`, then separately updates the machinery record with the returned public path.

The route currently requires `machinery:create` regardless of whether the target machine already exists. It does not visibly load the target machine under the caller's company/project scope before writing the file. The helper incorporates the supplied machinery ID into a path beneath `public/uploads/machinery`; no visible canonical-parent validation or resolved-path containment check is performed in this route. Consequences to preserve as explicit blockers:
- edit-only users cannot upload a driver-ID image to an existing machine;
- a caller with create permission can submit an arbitrary machinery ID without the route proving ownership/scope;
- path construction must not trust the multipart ID; require an authorized parent lookup, opaque server-generated storage key and canonical containment check before any write;
- the upload and subsequent machinery update are separate requests, so failed update/abandoned form handling can leave an unreferenced public file.

This is a source-level security finding, not a claim of runtime exploit reproduction. The existing upload security review's parent-binding/private-storage requirements remain controlling.

### Existing tests and remaining coverage

- `tests/api/assets-upload.test.ts` and `tests/api/uploads-catchall.test.ts` cover selected upload/file-serving behavior, but no test was identified for the machinery driver-ID route's create-vs-edit permission, foreign-machine ID, path containment or upload/update orphan lifecycle.
- The inspected test tree still has no dedicated asset/asset-log/maintenance route test file. Existing `tests/api/machinery-ops.test.ts` is not a substitute for the machinery image upload route.
- No component/browser test was identified for asset detail child-history completeness or the asset-log form's 100-row asset picker.

### Source fingerprints

| Source path | Blob SHA |
|---|---|
| `src/components/assets/asset-detail-page.tsx` | `133bd73c7a5337887bfd22e89e6914b47ba94be5` |
| `src/components/asset-logs/asset-log-form.tsx` | `77af9a2b24c8cec87fbb791d4e52b4fc845d5223` |
| `src/components/machinery/machinery-form.tsx` | `214a6f4745bdd9d9f066551905b381b965ab7851` |
| `src/app/api/machinery/upload/route.ts` | `deaafab70cbb48fd2e0514e550853b2062b02f65` |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` |
| `src/app/api/fuel-transactions/route.ts` | `1ddf6e8ca4abbe6ee6921ab5559346c6b3e9cc10` |
| `src/app/api/fuel-usage/route.ts` | `395de3a3b1b39f5953393d6ba02dc7060ad135d9` |
| `src/app/api/maintenance/route.ts` | `d57c038fd90eb084fbc4f1e04d0cc1f78f82f85e` |
| `tests/api/assets-upload.test.ts` | `3676196f9766e5a0601c99ae6431870353c5d7d1` |
| `tests/api/uploads-catchall.test.ts` | `6e30853678f33dca00779f570cc3cbd585b6c57d` |

Static source inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime/test files or database were changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 59. Machinery supplies tab, installation picker and fuel-analysis export caller graph (2026-12-12)

This pass links the previously reviewed supply/fuel service boundary to its actual mounted frontend consumers and checks caller pagination against service limits.

### Machinery supplies tab

| Consumer action | Caller request | Endpoint/service behavior | Reconciliation |
|---|---|---|---|
| Option loading | `machineryApi.getAll()`, `inventoryItemsApi.getAll({ pageSize: 500 })`, `warehousesApi.getAll()`, `contractorsApi.getList('ACTIVE')`. | Inventory item list caps pageSize at 100 and returns pagination metadata. Warehouse list is unpaginated. | Supply issue form silently has at most 100 item options even though it requests 500. It does not consume totalPages. |
| Supply ledger | `machinerySuppliesApi.getAll({ page, pageSize: 25, filters })`. | `listSupplies` caps pageSize at 200 and returns total/page/totalPages plus aggregates. | Main ledger is paginated; verify its UI consumes all returned pagination fields and preserve server aggregates. |
| Installation history | `machinerySuppliesApi.getInstallations()`. | `listInstallations` returns at most 500 records; no pagination metadata. | Caller receives a bounded installation history with no indication that older rows were omitted. |
| Pending settlements | `machinerySuppliesApi.getPendingSettlements()`. | `listPendingSettlements` returns at most 500 rows; optional contractor filter only. | Pending settlement view is bounded to the newest 500; no pagination or explicit cap indicator. |
| Consumption report | `machinerySuppliesApi.getConsumptionReport({ from, to })`. | Service groups the full filtered supply table by machinery and returns aggregate rows. | No page traversal required for this aggregate; tenant/project scoping remains the P0 service-boundary finding in the dedicated fuel/supplies security review. |
| Apply settlement | Loads contractor claims for the selected contractor with pageSize=50, then applies a selected settlement to a claim. | Claim list route/service applies its own caller scope; settlement service itself accepts settlement/claim IDs and loads both globally by ID. | UI filtering is not authorization; keep claim and settlement parent binding enforced inside the mutation transaction. |

### Fuel usage page and analysis

- The main `FuelUsagePage` correctly uses page=pageSize=20 for the fuel-usage ledger and separately paginates asset ISSUE transactions, consuming totalPages for both.
- Filter option loaders call `machineryApi.getList()` and `contractorsApi.getList()` without page state. Their route policies and result limits must be treated separately from the paginated record tables.
- `FuelUsageAnalysis` loads monthly analysis through the dedicated server endpoint; the analysis summary's pagination is client-side over the returned aggregate rows. The HTML report download calls a separate endpoint, which independently requires fuelUsage:view and applies machinery plus fuel-usage aggregate scope.
- `BatchFuelUsageForm` requests machinery with pageSize=1000. Confirm the machinery route's actual maximum before treating the form as a complete fleet selector; this is a bounded option-loader risk, not evidence that the batch-write route lacks per-row parent validation.

### Payroll export transport cross-check

`PayrollExportDropdown` fetches the JSON export once and uses that dataset for Excel and PDF; CSV uses the same export route's CSV representation. The route requires employees:payroll:view, applies employee access scope by deriving permitted employee IDs, then queries all matching payroll rows without pagination. This is a complete filtered export by query shape (not a page-size truncation), but it is unbounded in memory/response size and needs large-volume capacity testing. The PDF controls are separately hidden unless reports:generatePdf; the server-side export endpoint still independently enforces employees:payroll:view.

### Existing tests and caller-level gaps

- `tests/api/machinery-supplies.test.ts` exists and covers auth/validation, issue/list/detail, pending settlement, install/reverse, consumption report and claim settlement lifecycle.
- Its inspected cases do not create a second company/project and prove that list/detail/installations/pending settlements/consumption report/issue/action IDs cannot cross the caller's scope. This matches the existing P0 finding in `phase-a8-fuel-supplies-settlements-security-review.md`; the new evidence here does not create a separate root-cause finding.
- No component/browser test was identified for the 100-item picker truncation, 500-row installation/settlement limits or complete settlement/claim selection.
- Payroll export route scope is present in source, but no browser test was identified that downloads CSV/XLSX/PDF and reconciles exported row count to the caller-scoped payroll total.

### Source fingerprints

| Source path | Blob SHA |
|---|---|
| `src/components/machinery/machinery-supplies-tab.tsx` | `351e9fef82785a06c517944ea54234d8295fa066` |
| `src/services/machinery-supply.service.ts` | `2066dd3d74c2f9c0a1c8c57b146ff14ea25165d8` |
| `src/app/api/machinery-supplies/route.ts` | `d67cb6604523b5b7c53067357dc49cda3768a3ee` |
| `src/app/api/machinery-supplies/installations/route.ts` | `2fcc65dedc85247d15cd3f183a5ca763b3e20778` |
| `src/app/api/machinery-supplies/settlements/route.ts` | `a823eab9503b143a1ab5450505d4f27d939e310c` |
| `src/app/api/machinery-supplies/reports/consumption/route.ts` | `5fa6a4cfa05f98033b9e0e0c3422ba752df9219b` |
| `src/app/api/machinery-supplies/[id]/route.ts` | `bd63efd603dc7230d167a97eb379afb834b2c267` |
| `src/app/api/machinery-supplies/[id]/actions/route.ts` | `93cc0a78c4b89c65667deedc5cbbb6535ef315ac` |
| `src/app/api/inventory/items/route.ts` | `015fd8f3862ba2e7752cad476125ff550a319717` |
| `src/app/api/inventory/warehouses/route.ts` | `53b54772aa7fa3b311c6a315a53e8e654a7569b1` |
| `src/components/fuel-usage/fuel-usage-page.tsx` | `44704ea69497ce8521f9ae21ef4dd182c663525a` |
| `src/components/fuel-usage/fuel-usage-analysis.tsx` | `5929af3b542aebd79bc778f3bba7d1cc80ea41fd` |
| `src/components/payroll/payroll-export-dropdown.tsx` | `047d55439e24f5e17732e6e04892e43beb6265a1` |
| `src/app/api/payroll/export/route.ts` | `3f9ca6366cb6a0aedf973613a6205a856553f5fe` |

Static source inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime/test files or database were changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 60. Asset-list and asset-log PDF export population reconciliation (2026-12-12)

This pass resolves the actual dataset size passed to the two asset PDF renderers rather than leaving it as a generic pagination caveat.

| PDF caller | Dataset source | Effective population |
|---|---|---|
| `AssetsListPage` → `assets-list-pdf-document` | `useAssetStore.fetchAssets()` | Store default pageSize is 10; PDF receives only the current `assets` page. The page component does not fetch all pages before generating the PDF. |
| `AssetLogsPage` → `asset-logs-pdf-document` | `useAssetStore.fetchAssetLogs()` | Store default assetLogPagination pageSize is 10; PDF receives only the current `assetLogs` page plus aggregate stats. Changing table page changes the subset exported. |

Both source routes return pagination metadata and apply their existing asset/assetLog scope. This is a client export completeness issue, not a route scope bypass. The existing A8 finding that the assets-list PDF button is nested under an assets:create UI gate remains unchanged. Both PDF handlers immediately revoke their Blob URL after the click; browser completion and downloaded content remain unverified.

### Verification gap

No component/browser test was identified that:
- seeds more than 10 assets or asset logs and verifies the PDF contains all filtered rows;
- checks whether the export intentionally means “current page” or “all filtered records”;
- verifies report-only users can access the export control independent of create permission;
- waits for and validates the downloaded PDF before Blob URL cleanup.

### Source fingerprints

| Source path | Blob SHA |
|---|---|
| `src/components/assets/assets-list-page.tsx` | `3278de2526acedd81ba2cc027ef22e2ce075f39e` |
| `src/components/asset-logs/asset-logs-page.tsx` | `85167a695634bd70a42c611d62195711c86707c5` |
| `src/hooks/use-asset-store.ts` | `9a9d43d7e016cbafe4796b4952b0217b3e5ea913` |
| `src/app/api/assets/route.ts` | `01d738bb21b1e23b936ed29f3b9aff5911bd6acb` |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` |

Static source inspection only. No tests, builds, browser workflows or runtime checks were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 61. Asset-log create parent binding and payroll child-route scope reconciliation (2026-12-12)

This pass traces the asset-log create form and payroll adjustment/allocation/payment dialogs through their route and service boundaries. Findings below are static-source observations; no cross-company exploit was executed.

### Asset-log creation parent binding

- `AssetLogForm` supplies a selected `assetId` and optional `operatorId` to `POST /api/asset-logs`.
- The POST route requires `assets:create` and validates DTO shape, but unlike GET/PUT it does not call `buildListScope` / `buildAccessScope` to resolve the selected asset or operator before `db.assetLog.create`.
- The create data persists caller-supplied `assetId` and `operatorId` directly. The route's GET list and detail/update paths are scoped, but that does not prove that create-time foreign parent IDs are rejected.
- No dedicated asset-log route test file was present in the inspected test tree. Existing asset upload tests do not exercise this relationship.
- Disposition: P0/P1 parent-binding security gate pending adversarial verification. Add tests using an asset and employee/operator outside the caller's company/project scope; enforce authorized parent resolution in the create transaction before writing.

### Payroll child routes: exact authorization boundary

| Caller / action | Route and service path | Source behavior | Current evidence disposition |
|---|---|---|---|
| Payroll adjustment dialog: create adjustment for selected employee | `POST /api/payroll/adjustments` → `createPayrollAdjustment(employeeId)` | Route checks `employees:payroll:manage`, but does not build employee access scope. Service resolves employee with global `findUnique(id)`, creates adjustment, and recalculates that employee's open payrolls. | Foreign employee ID is not visibly rejected at route or service boundary. P0 employee-scope gate; add adversarial cross-company/project tests. |
| Payroll allocation dialog: read/write allocations | `GET/POST /api/payroll/[id]/allocations` → `getProjectAllocations` / `setProjectAllocations` | Routes check payroll view/manage permission only. Services load payroll by global ID and read/write allocations by payrollId without employee/company/project scope. | Child payroll ID is treated as sufficient locator after coarse permission. P0 payroll-parent scope gate. |
| Payroll row details: record payment / view payment history | `POST/GET /api/payroll/[id]/payments` → `recordPayrollPayment` / direct payment and payroll queries | POST checks manage permission, then service loads payroll globally by ID and writes payments. GET checks view permission, queries payments by payrollId, then loads payroll globally. No scoped parent resolution is visible in either direction. | Foreign payroll ID may cross employee/company/project boundary for a user with the coarse payroll permission. P0 payroll-parent scope gate. |

The distinction between the scoped adjustments GET and unscoped POST is important: the list route uses `buildAccessScope(user, "employee")`, but the create route does not inherit that filter. Likewise, the top-level payroll list's row scope does not authorize a separately supplied child ID.

### Existing tests and uncovered adversarial cases

- `tests/api/payroll-adjustments.test.ts` covers adjustment calculations, posting/release behavior and permission denial, but the inspected suite does not create a second company/project and attempt an adjustment against its employee.
- `tests/api/payroll-allocations.test.ts` covers normalization, exact gross reconciliation, clearing, audit entries, payment freeze and coarse permission denial; no foreign payroll parent test was identified.
- `tests/api/payroll-payment.test.ts` covers approval/payment chronology, partial payments, overpayment/draft rejection, payment history and coarse permission denial; no foreign payroll parent test was identified.
- No dedicated `tests/api/asset-logs*.test.ts` file was present in the inspected tree.
- These are missing test proofs plus source-visible scope omissions; actual cross-tenant access was not attempted.

### Source fingerprints

| Source path | Blob SHA |
|---|---|
| `src/components/assets/asset-form.tsx` | `1d7707663a937834d6759b2d44784d675056d35f` |
| `src/components/asset-logs/asset-log-form.tsx` | `77af9a2b24c8cec87fbb791d4e52b4fc845d5223` |
| `src/app/api/asset-logs/route.ts` | `ebb428f18db2648988be23acc67d8a79d036bc0d` |
| `src/components/payroll/payroll-adjustment-dialog.tsx` | `be4856250e90680503d7f361514f81549eef5699` |
| `src/components/payroll/payroll-allocation-dialog.tsx` | `70a4567f38a6980956be2ee4cc3649b39682a37f` |
| `src/components/payroll/payroll-row-details.tsx` | `177d3605a220752e5ff11b5463beda12b3a08078` |
| `src/app/api/payroll/adjustments/route.ts` | `9bef34e4e84b77be727833a725038943f2f847c3` |
| `src/app/api/payroll/[id]/allocations/route.ts` | `cfebb1ea656792194a8813bf2ea1d50745d3b53a` |
| `src/app/api/payroll/[id]/payments/route.ts` | `a93cec43378f7726fe4ce87edf640d670ba4f003` |
| `src/services/hr.service.ts` | `da4cc7de684826a9a8b8227d315dae37ecf2534d` |
| `tests/api/payroll-adjustments.test.ts` | `550e25379e864f7611fece53ae4adcbd4f9d8a38` |
| `tests/api/payroll-allocations.test.ts` | `ecc3df2d139796c15435d1f04b771d5c4ef8318f` |
| `tests/api/payroll-payment.test.ts` | `49da08c187b36b97e0c6bc46c857099f5cb90bcb` |

Static source inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime/test files or database were changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 62. Machinery assignment and daily-log nested-reference validation (2026-12-12)

This pass extends the machinery detail-tab graph from §42 through the transfer and daily-log mutation inputs. The parent machinery is scoped, but nested contractor/contract references are not consistently bound to that parent or the actor's access scope.

### Assignment transfer and edit

- `AssignmentsTab` loads all transfer history from `GET /api/machinery/:id/assignments`; the route verifies the machinery under `buildAccessScope(user, "machinery")`, then calls `listAssignments(id)`. The service returns all rows without pagination. This unbounded history was already identified in §42; it is not a new root cause.
- Transfer creation checks the parent machinery under scope, but resolves the submitted `contractorId` with global `contractor.findUnique({id})`. If a `contractId` is supplied, it resolves that contract globally and checks only that its `contractorId` matches the submitted contractor. No actor-scoped contractor/contract lookup or project/company relationship to the machinery is visible.
- The UI contractor and contract pickers are convenience filters, not authorization. A caller can submit IDs other than those returned by the pickers.
- Assignment edit correctly verifies that the assignment belongs to the scoped parent machine, but its service accepts replacement `contractId` and updates it without visible parent-contract validation. This needs the same parent relationship check as transfer creation.

### Daily-log contract reference

- `DailyLogsTab` uses pageSize=50 and consumes pagination metadata; the route caps at 200 and scopes the parent machinery. This caller is paginated, unlike the downtime tab's first-100-only request (already identified in §42).
- Daily-log POST verifies the parent machine under machinery scope, but a supplied `contractId` is checked only with global `contractorContract.findUnique({id})`. It is not visibly checked against the machine's current/dated contractor assignment, project, or actor's contract scope.
- The daily-log service independently loads machinery by global ID, then writes the supplied contractId. The route's scoped parent check protects the machinery ID, but it does not bind the optional contract to that machine.

### Existing test relationship

`tests/api/machinery-ops.test.ts` covers assignment history/transfer behavior, contract mismatch to target contractor, daily-log validation and duplicate date, downtime and fuel variance. The inspected cases do not attempt:
- a contractor or contract outside the actor's access scope as the transfer target;
- a contract belonging to a different machine/project or unrelated to the machine's assignment in a daily log;
- a replacement contract ID outside the parent relationship on assignment edit;
- assignment history beyond the expected operational volume or downtime results beyond the first 100 UI rows.

Disposition: P0/P1 nested-reference binding gate pending adversarial tests. Resolve contractor and contract parents under actor scope and validate the intended machinery↔contractor↔contract relationship inside the write transaction. Keep the already-correct parent machinery and assignment-to-machine checks.

### Source fingerprints

| Source path | Blob SHA |
|---|---|
| `src/components/machinery/machinery-detail-modal.tsx` | `70c8dbddcdb29093ccb7a8d0ee5f3bae91463262` |
| `src/components/machinery/assignments-tab.tsx` | `79833ab1fd1fe2fbba9e0d020e982b53105a2c18` |
| `src/components/machinery/daily-logs-tab.tsx` | `43d115ba19a7c24e7d289f363ced6e5677511d73` |
| `src/components/machinery/downtime-tab.tsx` | `6f70dd7c0394340523eccafd95cc9a3b73754a2a` |
| `src/app/api/machinery/[id]/assignments/route.ts` | `91d657a5bd4b3fa20f5ae1a7dbb218c22718d26f` |
| `src/app/api/machinery/[id]/assignments/[assignmentId]/route.ts` | `7451b8536fe2c551357e37b3e36dc748b8c85033` |
| `src/services/machinery-assignment.service.ts` | `28c74fde498b4c7fd835f118513ea8208fa62a78` |
| `src/app/api/machinery/[id]/daily-logs/route.ts` | `36f713c78b40299dbc93cddb963b32de81b2fcfa` |
| `src/services/machinery-log.service.ts` | `88de872db340c06f1b9c84906f30a2b0a0bb4649` |
| `src/app/api/machinery/[id]/downtime/route.ts` | `3fa6c34a39780b11dd1bcc65aa7319c2b6abc2b7` |
| `src/app/api/machinery/fuel-variance/route.ts` | `536ae53ebbe35a6f4e9701f9430d4cf95166cafe` |
| `tests/api/machinery-ops.test.ts` | `68fafd0aa7b9dc695e9328275b65e6224f951874` |

Static source inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime/test files or database were changed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 63. Asset assignment, asset-log operator, maintenance and document-upload caller reconciliation (2026-12-12)

This pass traces the remaining asset forms and maintenance callers to their route-level scope behavior. It distinguishes correctly scoped maintenance parent validation from unvalidated nested references in asset and asset-log writes.

### Asset create/edit assigned employee reference

- AssetForm loads the employee picker through employeesApi.list() and submits assignedToId to POST /api/assets and PUT /api/assets/:id.
- Asset create requires assets:create and creates the asset, but persists assignedToId directly. No employee lookup under actor employee scope is visible before create.
- Asset edit first resolves the existing asset under asset access scope, but then copies the submitted assignedToId into the update without resolving the target employee under employee access scope.
- The picker does not provide authorization. A crafted request can name an employee outside the actor's employee record access. No dedicated assets route test file was found; the only matching API test file is the upload test.
- Disposition: P1 nested-reference gate. Resolve the employee under the actor's applicable employee access policy before asset create/edit; add cross-scope assignedToId tests and verify null/unassign behavior.

### Asset-log operator reference

- AssetLogForm loads assets with pageSize=100 and employees through employeesApi.list(); it submits assetId/operatorId for create and operatorId for edit.
- POST /api/asset-logs still has the unscoped asset/operator parent-binding issue recorded in §61.
- PUT /api/asset-logs/:id correctly resolves the existing log under assetLog edit scope, but copies a supplied operatorId directly into the update. No employee scope check is visible. This is a distinct mutation path from create and needs a foreign-operator test.
- The route's PATCH approval/status action does not accept operatorId; it is not part of this nested-reference finding.

### Maintenance positive-control and pagination findings

- MaintenanceForm loads assets with pageSize=100. POST /api/maintenance checks the submitted asset using buildAccessScope(user, "asset") before creating the maintenance record; this is a positive parent-binding control.
- GET /api/maintenance requires assets:view, scopes records using maintenance access, and returns page/totalPages with a hard pageSize cap of 100. Maintenance page consumes the pagination metadata for the main list; the asset detail page requests only pageSize=50 for its embedded maintenance history.
- GET/PUT/DELETE /api/maintenance/:id resolve the maintenance record under maintenance scope. PUT does not change assetId, so no replacement asset reference is accepted by that route.
- However, the maintenance POST writes the maintenance record, asset status change and audit log as separate operations rather than one transaction. A later status/audit failure can leave a partially completed create. This is a transactional integrity concern, not a parent authorization bypass.
- Existing test inventory contained no tests/api/maintenance*.test.ts; no dedicated maintenance route lifecycle or pagination tests were found.

### Asset purchase, employee and wallet nested references

- Asset create optionally creates a purchase expense in the same Prisma transaction when createExpense=true; it checks expenses:create and requires purchase price/payment method.
- The submitted walletId is passed to createPurchaseExpense, which creates the expense and invokes companyWalletService.deductForExpense when payNow=true. That service checks wallet existence, active state and balance, but the inspected path does not call the wallet user-access check before deduction.
- This means the UI wallet picker and general expenses:create permission are not sufficient proof that the caller may spend from the submitted wallet. Treat wallet ownership/access binding as a P0/P1 financial authorization gate; add unauthorized-wallet tests with zero wallet/expense/ledger side effects.
- Asset assignedToId is independently unvalidated as described above. paidBy and paidTo are free-text values, not identity foreign keys.

### Asset document upload

- Asset form uploads a file before saving the asset metadata, then stores the returned public path in the asset images field.
- POST /api/assets/upload requires assets:create, accepts a file and writes it under public/uploads/assets; it has no assetId/record parent binding. The upload helper enforces 10 MB and MIME allowlist and resizes supported images, but PDF/GIF bytes are not signature-verified in the inspected helper.
- Files are publicly served by their /uploads/assets/... path; no authenticated retrieval route or per-asset authorization is involved. Confirm that asset attachments are intended to be public. If any asset documents may contain private identity, title, invoice or contract information, they must not be stored in this public directory.
- The asset form uploads before metadata create/update; if the subsequent asset write fails, the file can remain orphaned. The existing upload test covers generic upload permission/type/size/path behavior, not parent binding, file-signature validation, authenticated retrieval, public-cache policy or orphan compensation.

### Source fingerprints

| Source path | Blob SHA |
|---|---|
| src/components/assets/asset-form.tsx | 1d7707663a937834d6759b2d44784d675056d35f |
| src/components/asset-logs/asset-log-form.tsx | 77af9a2b24c8cec87fbb791d4e52b4fc845d5223 |
| src/components/maintenance/maintenance-form.tsx | 48f4fb2a326b824f1cc2d2feb300bf1beb50ff29 |
| src/components/maintenance/maintenance-page.tsx | 523ae071e3d945bea190a4d00efa3e5461dfc9bb |
| src/app/api/assets/route.ts | 01d738bb21b1e23b936ed29f3b9aff5911bd6acb |
| src/app/api/assets/[id]/route.ts | b60fe560223dcccfc216e822e3602989ce0ae9d1 |
| src/app/api/assets/upload/route.ts | 50d2ddccbd56d3479df21fb3ca654e0ffd6b3841 |
| src/app/api/asset-logs/route.ts | ebb428f18db2648988be23acc67d8a79d036bc0d |
| src/app/api/asset-logs/[id]/route.ts | 31e301eae5b9ac2c818b7f40e30941f6ddc609ef |
| src/app/api/maintenance/route.ts | d57c038fd90eb084fbc4f1e04d0cc1f78f82f85e |
| src/app/api/maintenance/[id]/route.ts | 4bd4a6b8449e8490297f9912acb355e03a4c9a3c |
| src/lib/uploads.ts | 4dc6e9bb53887f54bfe47e2f021504672e8ad5cd |
| src/services/purchase-expense.service.ts | 6e90a6895967380d84593cf713b73490d148a56a |
| src/services/company-wallet.service.ts | 01418a45a04c20ba1286928355abbb3b89772e71 |
| tests/api/assets-upload.test.ts | 3676196f9766e5a0601c99ae6431870353c5d7d1 |

Static source inspection only. No tests, builds, browser workflows or runtime checks were executed. No runtime/test files or database were changed. A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.


## 64. Final machinery, payroll, asset and report caller/import graph continuation (2026-12-12)

This pass completes the remaining named frontend domains by tracing mounted pages, hooks, forms, dialogs, report tabs, dynamic PDF imports, service wrappers and direct fetches to their route handlers. It also follows the newly surfaced payroll mutation callers into their services. The source tree contained 1,320 paths and GitHub reported `truncated=false`; this was a repository-tree inspection plus targeted source tracing, not a claim that every unrelated application component was reviewed.

### Machinery caller graph

- `MachineryPage` mounts the machinery list and the supplies tab behind `machinerySupplies:view`; its create/edit/delete handlers are gated by the corresponding machinery permissions. The financial-report action is gated in the UI by `reports:generatePdf`.
- Machinery site-operation consumers are `AssignmentsTab`, `DailyLogsTab`, `DowntimeTab` and `FuelVarianceTab`. `machineryOpsApi` maps them to:
  - `GET/POST /api/machinery/:id/assignments`, `PUT /api/machinery/:id/assignments/:assignmentId`;
  - `GET/POST /api/machinery/:id/daily-logs`, `PUT/DELETE /api/machinery/:id/daily-logs/:logId`;
  - `GET/POST /api/machinery/:id/downtime`, `PUT/DELETE /api/machinery/:id/downtime/:recordId`;
  - `GET /api/machinery/fuel-variance`.
- Existing route permission and nested contractor/contract binding findings are recorded in §§42 and 62; do not duplicate those root causes. Daily logs consume pagination metadata. Downtime still requests only its first 100 rows while the route can return 200; assignment history has no pagination contract.
- `TimesheetsTab` uses `timesheetsApi.getAll` and the timesheet route. The route requires `timesheets:view`, scopes through the timesheet list scope, caps pageSize at 100 and returns total/page/pageSize/totalPages. The component's paginated list is distinct from report callers that request a single large page.
- `TimesheetFormDialog` has a local printable PDF action gated by `reports:generatePdf`; this is a client-rendered template download, not an API export.
- `BatchFuelUsageForm` requests machinery pageSize=1000 and fuel containers. `/api/machinery` caps pageSize at 1000 and returns pagination metadata, so the request reaches the route cap but does not prove completeness when more than 1,000 machines match.
- `FuelUsagePage` loads machinery types, contractor list and machinery list for selectors; the main fuel-usage ledger uses pageSize=20 and consumes server pagination, while asset ISSUE transactions are loaded separately with their own page state. Its create/edit/delete controls use fuelUsage permission helpers.
- `FuelUsageAnalysis` uses the scoped monthly aggregate endpoint and a separate monthly-analysis PDF/HTML response. These aggregate/report endpoints are not the same dataset contract as the paginated fuel ledger.
- `MachineryReportsTab` uses `machineryApi.getList()` for the full machinery selector/list, Excel exports, and summary data. It requests pageSize=1000 once for contractor, fuel and work-hours summary exports. Each summary route caps at 1000 and returns totalPages; the caller does not traverse later pages. This is a P2 export-completeness/capacity gate for datasets over 1,000.
- `ContractorReportsTab` selects a contractor then requests timesheets pageSize=500, fuel usage pageSize=500 and machinery pageSize=100; the selected-machine report repeats the 500-row timesheet/fuel requests. Timesheet and fuel routes cap at 100, so the PDF can silently omit older matching rows beyond the first 100. The machinery list request is also one page only.
- `ContractorOpsReportsTab` calls the server-aggregated utilization, downtime and project-cost report APIs plus the machinery fuel-variance API. These are distinct report endpoints, not client-side traversals of the underlying ledgers. Existing endpoint security dispositions remain controlling.
- Machinery report PDF renderer imports include machinery financial, utilization, downtime, contractor summary, fuel-per-machinery and work-hours documents. The report-tab dynamic import of `machinery-pdf-document` is used for selected contractor/machinery output.

### Payroll caller graph and newly confirmed route-scope gates

- `PayrollPage` uses `payrollApi.list`, with UI page/pageSize/filter/sort state. `GET /api/payroll` requires `employees:payroll:view`, derives employee IDs from employee access scope, caps pageSize at 100, and returns pagination metadata. Its summary aggregates the whole filtered set rather than only the current page.
- `PayrollActions` calls approve/revert through `POST /api/employees/:id/payroll`, payment through `POST /api/payroll/:id/payments`, and deletion through `DELETE /api/payroll/:id`. The separate allocation dialog uses `GET/POST /api/payroll/:id/allocations`. Existing allocation/payment child-scope findings are in §61.
- `PayrollGenerateDialog` calls `GET /api/payroll/period-expenses?employeeId=...` and `POST /api/payroll`. The latter sends explicit employeeIds when the form has a selection.
- **P0 — payroll generation employee scope:** `POST /api/payroll` checks `employees:payroll:manage`, but applies employee access scope only when employeeIds are omitted. When the browser supplies employeeIds, the route passes them directly to `generatePayroll`; the service resolves the employee globally by ID. The route does not visibly reject IDs outside the caller's employee scope. Add foreign employee ID tests and scope every supplied ID before any payroll, advance, expense or ledger side effect.
- **P0 — period-expense disclosure:** `GET /api/payroll/period-expenses` checks only `employees:payroll:view`, accepts a caller-supplied employeeId and calls `getPeriodExpensesMinor`, which aggregates expenses by that employee ID without visible employee-scope resolution. Bind the employee to caller scope before returning the amount/count; test a foreign employee ID.
- **P0 — employee payroll child route:** `GET /api/employees/:id/payroll` checks the coarse payroll-view permission and queries by the path employee ID without visible employee scope. Its POST checks payroll-manage, accepts payrollId in the body, and invokes approve/revert by that payrollId without visibly verifying that it belongs to the path employee or is within caller scope. Bind both employee and payroll parent IDs; reject mismatched and foreign IDs.
- **P0 — bulk approval scope:** `POST /api/payroll/bulk-approve` checks payroll-manage and queries DRAFT payrolls by submitted IDs globally before approving them. The route does not visibly apply employee access scope. Restrict the candidate query to payrolls whose employees are in the caller's scope and test mixed in-scope/out-of-scope batches.
- **P0 — payroll line update scope:** `PATCH /api/payroll/:id` checks payroll-manage but passes body lineId to `updatePayrollLine`; the service resolves the payroll line globally and loads its parent payroll without visible actor scope. The route's :id is not used to bind the line to that payroll. Enforce both route-parent and employee scope in the service transaction and test foreign line IDs and mismatched :id/lineId.
- **P0 — payroll reconciliation scope:** `POST /api/payroll/reconcile-payments` checks payroll-manage and passes optional payrollIds to `reconcilePayrollPaymentsFromExpenses`; the service queries those payroll IDs globally, or all reconcilable payrolls when IDs are omitted. No employee-scope predicate is visible. Restrict reconciliation to the caller's permitted employees and test explicit foreign IDs and the no-ID path.
- `GET /api/payroll/export` independently requires `employees:payroll:view` and applies employee access scope, but fetches every matching payroll and all lines in one query without pagination/streaming. CSV, Excel and both PDF exports consume that one complete response. This is an unbounded export-capacity concern, not the same scope defect as the mutation routes.
- Existing manual adjustment, allocation and payment child route findings remain cross-referenced to §61. No new test execution was performed for any of these source-visible gates.

### Asset and asset-log caller graph

- `AssetDetailPage` loads asset detail, maintenance, asset logs and fuel ISSUE transactions. Its bounded 50/20/20 child-history requests and missing child pagination remain as recorded in §60.
- `AssetsListPage` sends the current asset-store page to its dynamically imported assets-list PDF renderer; it does not fetch all filtered pages. The default store page size is 10, as recorded in §60.
- `AssetLogForm` and `AssetForm` are the create/edit callers for asset and asset-log references. Assigned employee and operator nested-reference findings remain recorded in §63; asset-log POST parent binding remains recorded in §61.
- `MaintenancePage` uses the scoped maintenance list API and pagination metadata; asset detail embeds only a bounded history. The create route's asset-parent scope positive control and non-atomic status/audit writes remain recorded in §63.
- Asset, asset-log and maintenance API surfaces, their UI callers and the corresponding PDF renderers have no additional unreviewed caller edge identified in this pass. Existing upload privacy, parent-binding, orphan cleanup and maintenance atomicity gates remain open.

### Report tabs, direct fetches and dynamic PDF imports

- `ReportsPage` gates report-tab mounting through the relevant domain `canView` checks; individual PDF controls additionally use `reports:generatePdf`. The server route permission remains authoritative.
- `FuelReportsTab` has six list exports (purchase, issue and fuel usage in Excel and PDF). Each calls the corresponding list API with pageSize=100000 and consumes only `res.data.data`; it never follows totalPages. `GET /api/fuel-transactions` and `GET /api/fuel-usage` both cap pageSize at 100, return pagination metadata and apply their domain access scope. Therefore all six exports are first-page-only and return at most 100 matching rows despite the 100000 request. This is a confirmed P1 report-completeness defect; add >100-row Excel/PDF browser assertions and use all-page traversal or a scoped export endpoint.
- Fuel report dynamic imports: `fuel-transactions-pdf-document` and `fuel-usage-list-pdf-document`. Other fuel surfaces dynamically import `fuel-analysis-pdf-document`, `fuel-summary-pdf-document` and related stock/financial renderers; their route/report contracts remain separate from the list exports above.
- `ContractorReportsTab` dynamically imports `machinery-pdf-document`; its contractor/machinery data loading and 100-row cap mismatch are described above.
- `EmployeeReportsTab` dynamically imports employee, employee-list and employee-summary PDF documents. It loads ACTIVE/ALL employee lists through `/api/employees/list`; that route is an unpaginated scoped picker/list, with salary fields conditional on the separate salary permission. Employee summary uses the bulk financial-summary endpoint; the existing employee salary/row-scope blocker remains open.
- `ContractorFinanceReportsTab` calls the server-aggregated statement, payable-aging, retention, advance-recovery, deductions, claims/payments and contract-summary endpoints. `ContractorOpsReportsTab` calls utilization, downtime and project-cost aggregates. Their PDF previews use dedicated report document components. Keep each route's own server permission and scope as the authorization boundary; tab visibility or PDF permission is not a substitute.
- `ProjectCostReportsTab` directly fetches `/api/project-cost/summary` for display and again for PDF generation; its existing salary-scope finding remains cross-referenced rather than duplicated.
- `MachineryReportsTab` dynamically renders machinery PDF documents and uses the summary endpoints. Summary endpoints return page metadata at a 1,000-row cap; the report caller does not traverse pages. `machineryApi.getList()`, `contractorsApi.getList()` and `employeesApi.getList()` are separate lightweight list endpoints with actor scope but no page/total metadata; large selector/list capacity remains a P2 concern, not a demonstrated authorization bypass.
- Blob URL cleanup/download completion remains unverified where callers revoke immediately after anchor click; retain the browser-download acceptance gate already recorded in §60 and §59.

### Endpoint-to-test reconciliation

- Existing timesheet, machinery operations, fuel usage and fuel transaction suites cover portions of their route behavior, but no inspected browser test proves the report exports above 100 rows or the machinery summary exports above 1,000 rows.
- Payroll domain tests cover arithmetic and workflow behavior, while the earlier route suites cover adjustment/allocation/payment behavior. The newly identified generation, period-expense, employee payroll child, bulk-approval, line-update and reconciliation scope gates need dedicated cross-company/project adversarial tests.
- No dedicated browser tests were identified for the six fuel list exports, selected-contractor PDF completeness, employee list/summary exports, machinery summary page traversal or PDF download completion.
- The full route-to-test matrix must link these findings to the existing test names and explicitly mark each missing adversarial/browser assertion. Do not interpret an existing arithmetic test as proof of authorization or export completeness.

### Source fingerprints

| Source path | Blob SHA |
|---|---|
| `src/components/machinery/machinery-page.tsx` | `84ceb1feacd4036c45ca3ee446ed182c1d6bbd4c` |
| `src/components/machinery/timesheets-tab.tsx` | `921971b5d7afd32492864154e49db1496b504720` |
| `src/components/machinery/timesheet-form-dialog.tsx` | `5e36196582540595f99f7c8cb0d01f524a90446d` |
| `src/components/machinery/fuel-variance-tab.tsx` | `94effa42206c1a379edf38b4ebb208f9d776870f` |
| `src/components/payroll/payroll-page.tsx` | `fee903bdb8aa5028597e6f9ba5f0867c43cb56a0` |
| `src/components/payroll/payroll-actions.tsx` | `7c87fc8e8aad9bcfcc5051e7457add8bdcd83e3b` |
| `src/components/payroll/payroll-generate-dialog.tsx` | `c74207d2552aae00c7911ada4a5e745e17b86af5` |
| `src/components/payroll/payroll-export-dropdown.tsx` | `047d55439e24f5e17732e6e04892e43beb6265a1` |
| `src/services/payroll-api.ts` | `dc513bcc383a0105f9e013aed656ed537a2425c1` |
| `src/services/hr.service.ts` | `da4cc7de684826a9a8b8227d315dae37ecf2534d` |
| `src/services/payroll-reconcile.service.ts` | `f55aec18014aa3d666e32fdf691efe58154cf963` |
| `src/app/api/payroll/route.ts` | `17401a541f12b6e9f6eb2b52930cc12a69e8a131` |
| `src/app/api/payroll/export/route.ts` | `3f9ca6366cb6a0aedf973613a6205a856553f5fe` |
| `src/app/api/payroll/period-expenses/route.ts` | `563b517a6c68ba335a2e226942403b749029f29f` |
| `src/app/api/payroll/bulk-approve/route.ts` | `5f5673fc8996b90c61e5bb5d6b197d028692f83c` |
| `src/app/api/payroll/reconcile-payments/route.ts` | `9058c1ace44c66ec0041e5435d2124e6060d24a7` |
| `src/app/api/payroll/[id]/route.ts` | `c4f85bc93ae01d3d80176c39cd69165146932fdd` |
| `src/app/api/employees/[id]/payroll/route.ts` | `c54e70f352b010b477089c2646020bc063b08adb` |
| `src/app/api/timesheets/route.ts` | `74aa16ad34ad2896ef292e2ed0c3718bc110f85c` |
| `src/components/reports/fuel-reports-tab.tsx` | `add4ac420802482fd8c05ea211f36a500e2a2817` |
| `src/components/reports/contractor-reports-tab.tsx` | `f0cb9fc52ff4edce596e02b9370b372939c6df5c` |
| `src/components/reports/employee-reports-tab.tsx` | `44b25b3795709eae15f6fd45d7847b6750e380fa` |
| `src/components/reports/machinery-reports-tab.tsx` | `31543de88179e7d625642a4cc115b3d7bf3e9ecd` |
| `src/components/reports/contractor-ops-reports-tab.tsx` | `79272c355a37dc419e5a68774cc5d0e612b8d312` |
| `src/components/reports/contractor-finance-reports-tab.tsx` | `51920a6409b77fe43e6796c1dce1c2e0bf4c4694` |
| `src/components/reports/project-cost-reports-tab.tsx` | `6c963de11f54500a2cdba8ad601b442964f76870` |
| `src/components/reports/reports-page.tsx` | `159e1f47e86c9c2c2e09b73c8e55cec08c8b3946` |
| `src/components/assets/asset-detail-page.tsx` | `133bd73c7a5337887bfd22e89e6914b47ba94be5` |
| `src/components/assets/assets-list-page.tsx` | `3278de2526acedd81ba2cc027ef22e2ce075f39e` |
| `src/components/fuel-usage/fuel-usage-page.tsx` | `44704ea69497ce8521f9ae21ef4dd182c663525a` |
| `src/components/fuel-usage/fuel-usage-analysis.tsx` | `5929af3b542aebd79bc778f3bba7d1cc80ea41fd` |
| `src/components/fuel-usage/batch-fuel-usage-form.tsx` | `810b91c372ed82b43aa8e325d799154ecd8bf567` |
| `src/app/api/fuel-transactions/route.ts` | `1ddf6e8ca4abbe6ee6921ab5559346c6b3e9cc10` |
| `src/app/api/fuel-usage/route.ts` | `395de3a3b1b39f5953393d6ba02dc7060ad135d9` |
| `src/app/api/machinery/route.ts` | `c305c7f690d448361fc3ae069460e71d9bc38b78` |
| `src/app/api/machinery/contractor-summary/route.ts` | `3776b44ce2471d49674ea85e1b5a1a2ac6ca54097` |
| `src/app/api/machinery/fuel-summary/route.ts` | `a7b69f837d2f50f356a9b53d61eaf0d8edb2b290` |
| `src/app/api/machinery/work-hours-summary/route.ts` | `01dfc3738f149b12caf084d071a32266492d6566` |

Static source inspection only. No runtime/test files, database, migrations, workflows or application behavior were changed. No tests, builds, browser workflows or CI were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 65. Payroll generation explicit employee-ID scope remediation (2026-12-12)

The P0 source finding from §64 was addressed in `src/app/api/payroll/route.ts`:

- The POST route now builds the employee access scope once before selecting generation targets.
- Explicit employee IDs are de-duplicated and resolved using `withScope({ id: { in: employeeIds } }, scope)`.
- If any requested ID is missing or inaccessible, the route returns 404 before invoking `generatePayroll` for any employee. This prevents a mixed authorized/foreign batch from partially generating payrolls.
- The implicit all-accessible path continues to use the same scope and preserves its existing TERMINATED exclusion.
- Administrator/content-permission full-access behavior continues to follow `buildAccessScope`.

An adversarial API test was added to `tests/api/hr-endpoints.test.ts`: a MANAGER can generate for an owned employee, but a batch containing both that employee and an ADMIN-owned employee is rejected, and the test asserts no payroll rows were created for that attempted period.

Code commit: `e84c4b98b4fb8b9ac86e03883d11df62214a9a06`.
Test commit: `6441496b9af2a1b691e637c83cef165692651ce7`.

This is a source change plus an added test, not a verified test pass. The test/build/browser/CI suite has not been executed in this environment. The P0 generation-ID finding is **remediated in source; verification pending**. Other payroll P0 findings remain open. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 66. Payroll period-expense preview employee-scope remediation (2026-12-12)

The P0 period-expense disclosure finding from §64 was addressed:

- `GET /api/payroll/period-expenses` now builds the caller's employee access scope and resolves the requested employee ID through `withScope` before calling `getPeriodExpensesMinor`.
- Missing or inaccessible employees receive the same 404 response, avoiding disclosure of whether a foreign employee exists.
- The aggregate service is not invoked for an inaccessible employee.
- A regression test was added to `tests/api/hr-endpoints.test.ts`: a MANAGER can preview the period expenses of an employee it owns, while a foreign ADMIN-owned employee returns 404.

Route commit: `010476aea8aa8df61d181f0ec7d46893bd94011e`.
Test commit: `bffebd29a3fbbe3fd688222eb9f8557b9206bc0e`.

Status: **source remediation and test added; test execution pending**. The payroll generation scope remediation is recorded in §65 and likewise awaits test execution. Other payroll P0 findings remain open. No tests/builds/browser workflows/CI were run. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 67. Employee payroll history and action parent-scope remediation (2026-12-12)

The employee payroll child-route finding from §64 was addressed in source:

- GET /api/employees/:id/payroll now resolves the path employee under `buildAccessScope(user, "employee")` before listing payroll records.
- POST approve/revert resolves the path employee under the same scope, then resolves the submitted payrollId with both `id` and `employeeId` predicates before invoking the payroll service.
- Missing, foreign or mismatched parent resources return 404 before mutation.
- `tests/api/hr-endpoints.test.ts` adds adversarial coverage for foreign employee history and a payroll ID belonging to another employee; it asserts the foreign payroll remains DRAFT.

Route commit: `c825d12b0264688ce566244e577d3492efda41e7`.
Test commit: `4fa6de2d323a6c48d12e7ed2bdd5bc336454e318`.

Source remediation and test addition only; test execution pending.


## 68. Payroll bulk-approval employee-scope remediation (2026-12-12)

POST /api/payroll/bulk-approve now resolves every existing requested payroll's employee under the caller's employee access scope before approving any draft. If any existing requested payroll belongs to an inaccessible employee, the entire batch returns 404 before the approval loop. Unknown IDs preserve the existing skipped behavior; non-DRAFT rows remain skipped.

`tests/api/payroll-bulk-approve.test.ts` adds a MANAGER batch containing one manager-owned and one ADMIN-owned payroll and asserts the route rejects the batch and both payrolls remain DRAFT.

Route commit: `bc420fa96f4bcdc2032f8af9c79378cad6c24bd6`.
Test commit: `007b9b897da84e55226fc0d6723596daa3ae287a`.

Source remediation and test addition only; test execution pending.


## 69. Payroll line update route-parent and employee-scope remediation (2026-12-12)

PATCH /api/payroll/:id now resolves the submitted payroll line using both `lineId` and the route's payroll ID, then resolves the parent employee under the caller's employee access scope before calling the existing update service. A foreign line or mismatched route parent returns 404 before mutation.

`tests/api/hr-endpoints.test.ts` adds a manager attempt to patch a foreign employee's payroll line through an owned payroll route and asserts 404 plus unchanged line data.

Route commit: `df927fef89bf3f8f92591bdc3118abaf97360775`.
Test commit: `ddeb2fff08611b75ba5601250d5b852e788d7b30`.

Source remediation and test addition only; test execution pending.


## 70. Payroll payment reconciliation employee-scope remediation (2026-12-12)

The reconciliation route now:
- builds the caller's employee access scope;
- checks every existing explicitly requested payroll ID against its parent employee and returns 404 before reconciliation if any is inaccessible;
- when payrollIds is omitted, enumerates only payrolls belonging to accessible employees and passes those IDs to the service;
- preserves unknown-ID no-match behavior.

The service now treats an explicitly supplied empty payrollIds array as an empty set, not as an instruction to reconcile all payrolls. This is necessary so a scoped caller with no accessible payrolls cannot fall back to a global reconciliation.

`tests/api/payroll-reconcile.test.ts` adds a manager case proving a foreign explicit payroll ID is rejected and an omitted-ID request examines zero foreign payrolls, leaving the foreign payroll APPROVED and unpaid.

Service commit: `05eb9d459d011e98f630468833f1560a646bbf93`.
Route commit: `c79039998cf26f9a9496707743f5d5a793fe40ef`.
Test commit: `c4cec7e48c6cb96cd46026a67423d6e0e07d8a23`.

Source remediation and test addition only; test execution pending. All changes require isolated DB test execution and build/CI verification before any P0 is considered verified.


## 71. Fuel report export all-page traversal remediation (2026-12-12)

The six fuel report exports in `FuelReportsTab` (purchase, issue and fuel-usage Excel/PDF) no longer request pageSize=100000 and consume only the first response. They now use `fetchAllPages` with pageSize=100 and traverse the server's `totalPages` metadata.

A shared helper was added at `src/lib/fetch-all-pages.ts`. It:
- loads pages sequentially in stable order;
- requires pagination metadata and fails closed rather than silently exporting the first page;
- rejects if totalPages changes during traversal, avoiding a knowingly inconsistent export;
- handles a valid zero-page result.

A focused helper test was added at `tests/lib/fetch-all-pages.test.ts` for multi-page ordering, missing metadata, changing page count and empty results. The six export handlers use the helper. Existing server list routes and their authorization/scope logic are unchanged.

Commits:
- Fuel report caller: `49ce4d0e943d2386d425fcd84f79eaf69ef90927`.
- Shared helper import refactor: `73b4858ce4d4e3a05d2b6c37d1691315b28667be`.
- Helper implementation: `d4eb661336107585bcfc43400600888ffdebb0dd`.
- Helper tests: `6460bc6c24c712280b888e2773b7a0616867fec1`.

Status: **source remediation and focused unit test added; test execution pending**. Component-level Excel/PDF output and large-dataset browser acceptance remain required. This does not resolve contractor PDF or machinery summary pagination. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 72. Contractor and selected-machinery PDF pagination remediation (2026-12-12)

`ContractorReportsTab` now uses the shared `fetchAllPages` helper for:
- selected contractor timesheets (pageSize 100; route cap 100);
- selected contractor fuel usage (pageSize 100; route cap 100);
- assigned machinery selector data (pageSize 1000; machinery route cap 1000);
- selected machinery timesheets (pageSize 100);
- selected machinery fuel usage (pageSize 100).

The PDF date filters still apply after the complete scoped dataset is loaded. The existing report document components and download behavior are unchanged. The helper's missing-metadata and changing-page-count fail-closed behavior applies to all these calls.

Caller commit: `3e22b009c2f92660671633a4ea82358e374850af`.
The helper and its unit tests are recorded in §71.

Status: **source remediation committed; test execution and browser PDF row-count verification pending**. This closes the known first-page truncation path for these selected contractor/machinery PDF inputs at source level, but does not verify runtime PDF output. Machinery grouped summary exports remain a separate open pagination item. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 73. Machinery grouped summary export pagination remediation (2026-12-12)

The three PDF exports in `MachineryReportsTab` now use the shared `fetchAllPages` helper:
- machinery-by-contractor summary;
- fuel-per-machinery summary;
- work-hours-per-machinery summary.

Each route is requested with pageSize=1000 (its current maximum), and the caller traverses all returned pages rather than consuming only the first page. Existing PDF document components, calculations, and report titles remain unchanged. The helper fails closed if pagination metadata is missing or the page count changes during traversal.

Caller commit: `c9f3a4f69afc06f67280dd2a92411e659e908f68`.
Shared helper and unit tests: §71.

Status: **source remediation committed; test execution and large-dataset PDF/browser verification pending**. This removes the known first-1,000-row truncation at source level, but does not verify the final PDFs or address large-memory behavior for extremely large reports. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 74. Machinery timesheet template, downtime and batch-fuel selector pagination remediation (2026-12-12)

Three additional frontend truncation edges now use complete page traversal:

- `MachineryTimesheetTemplate` loads all machinery pages (pageSize 1000) for its selection map and all timesheet/fuel-usage pages (pageSize 100) for each selected machine's printable period.
- `DowntimeTab` now requests pageSize 200 and traverses the downtime endpoint's `total/page/pageSize` response. Since that endpoint does not expose totalPages, the caller adapts `ceil(total/pageSize)` into the shared helper's pagination contract.
- `BatchFuelUsageForm` loads all operational/under-maintenance machinery pages (pageSize 1000), instead of only the first page.

Commits:
- Machinery timesheet template: `c874921417c9aec25d29c238ea0a0ed428db7d40`.
- Downtime tab: `6cc08aaf900f975446947918b4fb57b51b1b3aaf`.
- Batch fuel selector: `fa622aada8cc4b1c3aea2f27d6c4e15c857abdf8`.

The shared pagination helper and focused tests are recorded in §71. Status: **source remediation committed; test execution and browser acceptance pending**. The assignment history route remains unpaginated by design/current API contract and is a separate scale review item. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 75. Asset detail histories and filtered PDF export pagination remediation (2026-12-12)

Additional asset consumers now use the shared page loader:

- Asset detail loads all maintenance, asset-log and fuel ISSUE pages (100/page), replacing bounded 50/20/20 requests.
- Asset-list PDF now fetches all pages matching the current asset filters and sort order (100/page), rather than rendering only the current 10-row table page.
- Asset-log PDF now fetches every page matching the current asset/status/date filters (100/page), rather than rendering only the current table page.
- Asset-log PDF summary totals are calculated from the same filtered rows included in the PDF (count, distance, fuel and engine hours), aligning the detail and summary populations.
- Asset-log asset selector now traverses all asset pages instead of loading only the first 100.

Commits:
- Asset detail histories: `3fa90f07211f6df21d536e003749d58373113dd8`.
- Asset-list PDF: `d652c8c6d8eedf0fd169d85a2efa7445a1a83c43`.
- Asset-log PDF and selector: `ad4411157867e8e09bdfb4de4860ccabde31390d`.

Status: **source remediation committed; helper test execution and browser PDF row-count/download verification pending**. Large all-record PDFs remain a browser memory/performance concern; an asynchronous server-side export may be required at scale. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 76. Additional asset and machinery-supplies picker pagination remediation (2026-12-12)

Two more first-page-only pickers now traverse their complete scoped datasets:
- Machinery supplies inventory-item picker uses `fetchAllPages` at pageSize 100, matching the inventory route cap.
- Asset-log form vehicle/machinery picker and maintenance form asset picker use `fetchAllPages` at pageSize 100, matching the asset list route cap.

Commits:
- Machinery supplies picker: `f9e24d042e8cf7533325be82e9c556795c8897eb`.
- Asset-log form picker: `5c4fd53cbc773318f8109735d4b9ce83ac2422c1`.
- Maintenance form picker: `c732901b78bca87865ccbc74ec2ccdb6f0dce242`.

The shared helper's pagination metadata and changing-page-count checks apply to these loaders. Status: **source remediation committed; test execution and UI acceptance pending**. Machinery-supplies installation and pending-settlement services still expose capped 500-row unpaginated lists and remain a separate API pagination concern. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.
