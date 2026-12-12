# A3 — Frontend Consumer and Legacy-Test Reconciliation

**Repository:** `alpamish/yakledger`  
**Audit branch:** `phase2a/contractor-contract-management`  
**Evidence baseline:** `96bc06b107fb18921c5fef343bb13167606d8e8c`  
**Scope:** frontend API consumers, BFF routing, legacy route/test inventory, and final disposition matrix.  
**Status:** A3 source reconciliation complete. This is an audit-only deliverable; no runtime code, migration, database, or production data was changed.

## 1. Executive conclusion

The frontend has not completed a broad migration to Rust. Most contractor, contract, machinery, fuel, inventory, and operational-asset clients still call the legacy Next.js `/api` routes directly. The BFF is a strangler router, but its Rust prefix list does not redirect those direct calls. A prefix in `RUST_ROUTE_PREFIXES` is therefore not evidence that a screen has migrated.

The exception in the reviewed clients is the wallet client: `src/services/wallet-api.ts` calls `/api/bff`, which routes `/wallets` to Rust. That client is not yet contract-compatible with the legacy wallet UI. Wallet cutover remains blocked.

Legacy Vitest tests are valuable evidence of business behavior, but they execute against the legacy Prisma/Next.js implementation. They do not establish Rust parity. The test suite must be ported or replaced with Rust/PostgreSQL integration tests and browser/BFF contract tests before each feature is cut over.

**No service URL should be switched merely because a Rust route prefix exists.** Each consumer needs an explicit DTO adapter, endpoint/action parity, authorization parity, and acceptance tests before migration.

## 2. Frontend consumer reconciliation

| Consumer / screen family | Observed client path | Actual path today | Rust status / decision |
|---|---|---|---|
| Contracts, rates, variations | `src/services/contract-api.ts`, `API_BASE="/api"` | `/api/contracts...` | Legacy Next.js/Prisma. Rust contract foundation exists, but rate/variation and full UI DTO parity are not established. Preserve UI workflow; replace persistence incrementally only after endpoint/test parity. |
| Contractors | `src/services/contractor-api.ts`, `API_BASE="/api"` | `/api/contractors...` and legacy machinery/fuel-usage paths | Legacy Next.js/Prisma. Rust contractor/contract masters are a foundation, not full legacy response/workflow parity. Keep on legacy API until each child resource is mapped. |
| Contractor claims, advances, payments, compliance, ledger and reports | Dedicated service modules under `src/services/` | Legacy Next.js APIs and Prisma services | Rust claims/advances/payments provide partial foundations. Preserve lifecycle/accounting semantics; do not redirect the entire contractor namespace until every nested route, permission, response and financial invariant is covered. |
| Machinery master, assignments, daily logs, downtime, rates and reports | `src/services/contractor-api.ts`, `src/services/machinery-ops-api.ts` | Direct `/api/machinery...` and legacy timesheet routes | No equivalent first-class Rust machinery domain/route family in the reviewed registry. Legacy-only target gap; preserve workflows, replace implementation with scoped Rust machinery resources before cutover. |
| Fuel transactions, containers and usage | `src/services/asset-api.ts`, `src/services/contractor-api.ts` | Direct `/api/fuel-transactions`, `/api/fuel-containers`, `/api/fuel-usage` | No equivalent Rust fuel domain/route family in the reviewed registry. Inventory FUEL role and generic stock moves are not a substitute for container, purchase, transfer, issue, usage and machinery attribution semantics. |
| Machinery supplies and settlements | Inventory/machinery supply client in `src/services/inventory-api.ts` | Direct `/api/machinery-supplies...` and claim settlement child routes | Legacy-only workflow in the reviewed Rust surface. Preserve issue snapshots, free vs recoverable treatment, installation, reversal, settlement and claim linkage; build explicit Rust supply domain and accounting policy before cutover. |
| Inventory masters and movements | `src/services/inventory-api.ts`, `API_BASE="/api"` | Direct `/api/inventory/*` | Legacy Next.js/Prisma. Rust has item/warehouse/move/issue/adjustment/on-hand foundations, but lacks category/UOM parity, warehouse update/archive, receipt/return/consumption/transfer commands, draft adjustment approval, reversal, stock card, valuation and alerts. No inventory UI cutover. |
| Operational assets, maintenance, logs and uploads | `src/services/asset-api.ts`, `API_BASE="/api"` | Direct `/api/assets...`, `/api/asset-logs...`, maintenance and upload routes | Rust fixed-asset accounting is not operational-asset parity. Keep operational workflows on legacy until scoped custody, maintenance, logs, attachments and lifecycle routes exist. |
| Wallets | `src/services/wallet-api.ts`, `API_BASE="/api/bff"` | BFF routes `/wallets` to Rust | Partially migrated, but client contract mismatch remains: legacy cash/bank and employee/user grants/opening balance/global transaction listing differ from Rust custodial/personal and holder-based model. Keep migration blocked pending policy, DTO adapters, access grants, idempotency and tests. |
| PDF/report consumers | Report and PDF components under `src/components/pdf` and `src/components/reports` | Legacy feature endpoints and client-side report generation | Preserve required report content and Dari/RTL presentation. Replace data sources only when equivalent scoped Rust report endpoints and snapshot tests exist. Defer advanced report redesign until source-domain parity. |

### 2.1 BFF routing finding

`src/lib/bff-routing.ts` currently lists Rust prefixes including `/wallets`, `/contracts`, `/contractors`, `/inventory` and `/assets`. It does not list explicit Rust prefixes for `/machinery-supplies`, `/fuel-transactions`, `/fuel-usage` or `/fuel-containers`.

The catch-all `src/app/api/bff/[...path]/route.ts` forwards Rust-known prefixes to Rust and all other paths to legacy Next.js. However, the reviewed contract, contractor, machinery, fuel, inventory and asset clients use `API_BASE="/api"`, not `/api/bff`. They bypass the BFF entirely and continue to call the legacy Next.js routes. Only the reviewed wallet client uses `/api/bff`.

**Routing rule:** a future migration must change the specific consumer to the BFF (or another canonical Rust client) only after its full endpoint contract has passed. Do not add a broad prefix as a shortcut for missing endpoints; an unmatched operation could otherwise be sent to a Rust 404 instead of its legacy implementation.

## 3. Legacy test reconciliation

The following existing test groups were confirmed in the repository tree and sampled at the evidence baseline. They demonstrate legacy behavior, not Rust parity.

| Legacy test file(s) | Behavior evidenced | Reconciliation / target Rust tests |
|---|---|---|
| `tests/api/contracts.test.ts`, `tests/api/contract-types-schedule.test.ts` | Contract create/list/update/delete, sequential numbering, date/type validation, rate and variation workflows, timesheet linkage | Port DTO validation, scope, contract lifecycle, rate snapshots, variation approval and measurement linkage to Rust/PostgreSQL; add browser contract tests. |
| `tests/api/contractor-compliance.test.ts`, `tests/api/contractors-scoping.test.ts`, `tests/api/contractors-delete.test.ts` | Contractor compliance and access/scoping/deactivation behavior | Preserve action-specific permissions, parent-derived project scope, document expiry/blocking and safe deactivation. Add cross-company/project and nested-resource tests. |
| `tests/api/contractor-financials.test.ts`, `tests/api/contractor-reports.test.ts`, `tests/api/contractors-financial-report.test.ts`, `tests/lib/contractor-financials.test.ts` | Contractor ledger/report calculations and financial summaries | Reconcile every total to posted subledger and GL; test as-of dates, rounding, reversals, allocations and report scope in Rust. |
| `tests/api/contractor-ops-reports.test.ts`, `tests/api/machinery-ops.test.ts`, `tests/api/machinery-work-hours-summary.test.ts`, `tests/api/machinery-financial-report.test.ts`, `tests/api/machinery.test.ts` | Machinery assignment/operations, hours, downtime and reporting | Rust machinery domain needs scoped temporal assignments, meter monotonicity, approval separation, cost attribution, replay and report reconciliation tests. |
| `tests/api/fuel.test.ts`, `tests/api/fuel-billing.test.ts`, `tests/api/fuel-purchase-expense.test.ts` | Fuel purchase, internal transfer, container/company balances, no-negative-stock and billable issue behavior | Build a distinct fuel movement ledger and test purchase/transfer/issue/usage, source-container balances, machine/contractor attribution, billing snapshot, reversal, concurrency and GL. |
| `tests/api/inventory.test.ts`, `tests/services/inventory.test.ts` | Category hierarchy/cycle, UOM code immutability, inherited item defaults, warehouse generation/type, invalid/inactive references, safe deactivation and permission flows | Port relational category/UOM/warehouse semantics, tenant/project tuple validation and archive behavior. Rust text category/unit fields are insufficient. |
| `tests/api/inventory-billing.test.ts`, `tests/api/machinery-supplies.test.ts`, `tests/services/machinery-supply.test.ts` | Billable/free issue, price snapshots, company-cost vs recoverable valuation, settlement linkage, supply reversal and installation-related behavior | Port as separate issue/settlement domain with immutable cost/charge snapshots, idempotent claim application/removal, exact-once posting, stock/GL reconciliation and double-reversal tests. |
| `tests/api/assets-upload.test.ts` | Image compression, declared MIME allow-list, 10 MB limit, PDF acceptance and authentication | Existing fake header-only PDF fixture does not prove PDF validity or signature inspection. Replace public unlinked upload with private opaque storage, content validation, scoped parent linkage and authorized download tests. |
| Asset maintenance/log route coverage | The inspected test tree has no dedicated focused API suite for maintenance lifecycle or asset-log meter/approval invariants | Add tests for scoped asset/operator IDs, monotonic meters, approval revocation on edit, creator/approver separation, atomic audit, safe delete/void and repair completion. |
| `tests/api/wallet-transactions.test.ts`, `tests/api/transfer-to-wallet.test.ts`, `tests/services/company-wallet.test.ts`, `tests/services/wallet.service.test.ts`, `tests/services/employee-wallet-to-company.test.ts`, `tests/hr/payroll-wallet.test.ts` | Legacy wallet access, transaction, transfer and employee-wallet integration behavior | Rust tests must cover grant-scoped reads/writes, opening balances, instrument vs custody, filtered global listing, all transaction idempotency, both transfer legs, reimbursement and payroll-wallet boundaries. |

### 3.1 Test execution and evidence limits

- This reconciliation inspected test source and the repository tree; it did not execute the legacy Vitest suite in this audit step.
- Previously reported Rust workspace and browser CI passes are evidence for the commits/workflows named in the existing audit, not proof that every legacy test above has a Rust equivalent.
- A passing legacy test is not a migration gate by itself. For each feature, the acceptance evidence must include Rust/PostgreSQL integration tests, BFF request/response contract tests, and browser acceptance for the actual consuming screen.
- Add explicit negative tests for company and project boundary violations, replay/concurrent duplicate requests, rollback, reversal ordering, and authorization inherited through parent records.

## 4. Complete preserve / replace / defer / unsupported matrix

The dispositions below apply to business behavior and target architecture, not a requirement to retain legacy implementation details.

| Domain / capability | Preserve | Replace | Defer | Unsupported / prohibited target behavior | Current cutover decision |
|---|---|---|---|---|---|
| Contractor identity and categories | Person/company identity, contacts, legal/tax identity, documents, status, eight user-confirmed contractor categories | Fragmented contractor/supplier identity with shared Business Partner identity and role-specific records | Advanced partner relationship automation | Duplicate identities as the permanent source of truth; free-text-only identity/category model | Preserve legacy client; target design in B, no cutover yet |
| Contractor/supplier roles | One party may hold both roles with role-specific compliance and permissions | Separate duplicate party masters with one shared partner plus independent roles | Advanced role-specific workflow automation | Assume contractor and supplier are mutually exclusive | Target foundation B |
| Contracts and parties | Multiple contracts per contractor, lifecycle, dates, variations, payment terms and approved snapshots | Single-contractor contract row with multi-party/consortium and contract-party relations; free-text project names with project FKs | Advanced multi-tier subcontract waterfall and certification | Qaisar-Laman-specific code branches; implicit share basis | Core model C; no cutover |
| Pricing, BOQ and measurement | Fixed, unit-rate, hourly/daily/monthly, milestone and mixed pricing; measurable lines and UOM precision | Ad hoc rate fields/manual claim arithmetic with typed contract lines, rate schedules and measurement records | Advanced earned-value and certification automation | Unvalidated text UOM; silently changing approved rate snapshots | C/F; no cutover |
| Responsibilities and guarantees | Company/contractor resource responsibilities and guarantee obligations | Contract-wide booleans with line-level responsibility assignments and guarantee lifecycle | Complex guarantee claim automation | Treat guarantee as a generic note or untracked attachment | C/G; no cutover |
| Claims, retention and advances | Draft/review/approval/post lifecycle, FIFO recovery, retention, deductions, immutable posted facts, exact-once ledger posting | Legacy Prisma ledger as target persistence with Rust transactional services and journals | Multi-party certification waterfall | Editing posted claim facts in place; double recovery; deleting posted history | Rust foundation exists; feature-by-feature parity gate |
| Contractor payments | Partial allocations, authorization/compliance checks, bounce/reversal, idempotency | Legacy expense-coupled payment persistence with Rust payment/allocation and journal services | Complex multi-party distribution | Payment without funding/GL reconciliation; duplicate retry cash-out | Rust foundation exists; parity tests required |
| Machinery register and assignments | Machinery identity, ownership, contractor relationship, rates, temporal assignments, utilization | Machine as a loose legacy asset/contractor pointer with dedicated Rust operational machinery domain | Advanced telemetry and predictive maintenance | Treat fixed-asset register alone as machinery operations | Legacy-only; build in E before cutover |
| Machinery operations | Daily logs, timesheets, meter readings, downtime, approvals, work-hour and utilization reports | Unscoped or separately committed writes with scoped transactional Rust commands and audit | Advanced dispatch/optimization | Negative meter deltas; creator self-approval where separation is required | Legacy-only; build in E |
| Fuel | Purchases, container stock, internal transfer, issue, usage, machine/contractor attribution, billing snapshots | Fuel-as-asset shortcuts and non-ledger balances with dedicated fuel/container stock movements integrated to GL | Fuel forecasting and advanced variance analytics | Treat internal transfer as company consumption; allow negative stock; overwrite posted billing snapshots | Legacy-only; build in E |
| Inventory categories and UOM | Hierarchical categories, inherited defaults, immutable codes, UOM precision, active/inactive lifecycle | Free-text category/unit with relational masters and validated references | Advanced category templates/import | Unvalidated category/unit text as authoritative master data | Rust partial; no UI cutover |
| Warehouses and items | Warehouse types/dimensions; item nature, tracking, accounting treatment, billability, use area, compatibility | Narrow item/warehouse DTOs with full scoped master services | Advanced replenishment optimization | Delete referenced masters or rewrite codes/history in place | Rust partial; no UI cutover |
| Stock movement and valuation | Receipt, issue, return, consumption, transfer, stock card, ledger-derived balances, valuation and alerts | Generic issue/adjust-only route with explicit immutable movement commands, posting engine, lock/no-negative-stock checks and reversal journals | Automated replenishment, forecasting | Negative stock, silent balance edits, treating procurement GRN as every direct receipt path | Rust partial; no UI cutover |
| Contractor machinery supplies | Free issue, recoverable/billable issue, issue-time cost/charge snapshots, installation, return/reversal, pending/applied/posted settlement and claim linkage | Legacy mixed supply/settlement flags with explicit issue and settlement resources | Advanced cross-project recovery automation | Rewriting posted prices; applying same settlement twice; conflating company cost and charge amount | Legacy-only; build in F/G |
| Asset accounting | Acquisition, depreciation, reversal ordering, disposal journal and fixed-asset register | Legacy operational asset model as the accounting ledger with Rust fixed-asset accounting services | Advanced impairment/revaluation policy | Physical deletion of posted acquisition/depreciation facts | Rust accounting foundation reusable; preserve separate |
| Operational asset custody | Assignment, custody, transfer, sale/loss/repair status, maintenance, inspection/logs and returnable asset tracking | Fixed asset as a catch-all for fuel containers, machinery and consumables with separate operational/custody resources | Advanced lifecycle analytics | Treat returnable custody as expense or contractor receivable at handover | Legacy-only operationally; scoped child resources needed |
| Asset attachments | Uploads, evidence history, uploader/time and parent association | Public URL files and MIME-only validation with private opaque storage, signature/content checks, scoped parent relation and authorized download | OCR and document classification | Public unlinked sensitive files; trust client MIME; header-only fake PDF acceptance | Must be replaced before migration |
| Wallets | Cash/bank instrument, holder, employee/user grants, opening balance, transaction filtering, funding/adjustment/transfer/reimbursement | Legacy wallet DTO with Rust custody/holder model plus separate instrument/account and grant-aware API adapters | Advanced wallet automation | Map CASH/BANK directly to CUSTODIAL/PERSONAL; drop grants/opening balances; silently expose company-wide wallets | Partially routed to Rust; cutover blocked |
| Reports and PDFs | Financial meaning, filters, auditability, formal Dari/RTL and English/LTR output | Legacy data-source coupling with scoped Rust reporting endpoints and stable response contracts | Advanced analytics and dashboard redesign | Change report totals during UI migration; remove required RTL outputs | Keep legacy until report parity |
| Permissions and tenancy | Existing role intent and creator/admin/project access distinctions | Inconsistent route-level checks with service-layer authorization, composite tenant FKs, parent-scope checks and action-specific permissions | Fine-grained custom policy builder | Trust UI visibility; company-only checks where project scope applies; cross-company parent links | Security gates required before each release |
| Audit, idempotency and reversals | Actor, timestamp, immutable posted facts, retry safety, compensating reversal | Separate/non-atomic legacy audit writes and weak retry paths with transactional outbox/audit and idempotency | Event streaming and long-term analytics | Silent destructive edits/deletes; duplicate posting; double reversal | Mandatory cross-cutting implementation |
| AI assistant | Bottom-right chat dialog, permission-gated read-only queries, audit trail | Any direct write path or unrestricted database access with read-only query service and authorization | Natural-language breadth and advanced analytics | AI writes/approves/posts or bypasses permission checks | Product requirement; separate UX/security gate |
| Advanced project participation allocation | Generic parent/main contractor and subcontractor relationships with explicit share basis | Project-specific hardcoding with generic participation and contract-party allocation model | Advanced certification, tiered allocation and settlement waterfall | Hardcoded Aria Khan/Qaisar-Laman names, percentages or project branches | Deferred to later phase; generic foundation only |

## 5. Cutover gates derived from this reconciliation

A feature may move from legacy to Rust only when all of the following are true:

1. Every active frontend consumer and nested route for that feature is listed and intentionally routed.
2. Rust request/response DTOs and status/error behavior are compatible or a tested BFF adapter is in place.
3. Read, create, update, approve, post, reverse, delete/archive, export and nested-resource permissions are mapped.
4. Company and project ownership are validated through every parent-child relationship.
5. Financial, inventory, custody and reporting effects are reconciled to the correct subledger and GL.
6. Idempotency, concurrency, rollback and reversal tests pass on isolated PostgreSQL.
7. BFF contract tests and Playwright browser acceptance exercise the real screen.
8. The legacy path is retained as fallback until acceptance passes; cutover and rollback are explicit.

## 6. A3 exit statement and A8 boundary

A3 frontend-consumer and legacy-test reconciliation is complete at the source-audit level. The complete disposition matrix is recorded above. This does **not** mean the listed Rust gaps have been implemented or that any broad frontend cutover is approved.

The following remain explicitly blocked:
- Wallet migration, pending ownership/instrument/grant/opening-balance and transaction-list decisions plus complete DTO/test parity.
- Inventory UI migration, pending category/UOM and complete movement/adjustment/reversal/valuation/alert parity.
- Machinery, fuel, supply-settlement and operational-asset migration, pending first-class Rust domains and accounting/security tests.
- Asset upload migration, pending private storage, content validation, parent linkage and scoped download.
- Any Phase B implementation until A8 review and explicit approval.

**Phase B remains blocked pending A8 approval.** This addendum records audit evidence and target decisions only; it does not authorize production migration, PR merge, runtime changes or data mutation.


## 7. A8 current frontend transport evidence addendum (2026-12-11)

The A3 disposition matrix remains the business-behavior baseline. The A8 consumer pass adds current transport evidence and sharpens cutover status:

| Domain | Current inspected frontend transport | Disposition refinement |
|---|---|---|
| Wallets | `wallet-api.ts` uses `/api/bff/wallets*` and Rust cookie auth; wallets page and payroll page import it. | Partial BFF/Rust adoption only; complete DTO, grant, opening-balance, transaction, transfer, reconciliation and browser parity still gates cutover. |
| Contracts | `contract-api.ts` calls direct `/api/contracts*`; BFF registry has Rust `/contracts`. | Keep direct legacy path until client is deliberately switched and contract/rate/variation workflows pass BFF contract and browser tests. |
| Contractors | contractor and compliance/financial/report clients call direct `/api/contractors*`, `/api/contractor-claims*`, `/api/contractor-payments*`; BFF has `/contractors` but not those separate claim/payment prefixes. | No blanket switch; separate contractor master parity from legacy claims/payments lifecycle. Preserve the multi-party foundation without cutting over unfinished finance workflows. |
| Employees and HR | employee, reimbursement, loan and payroll clients call direct legacy routes; BFF has payroll prefix but not employees, loans or reimbursement. | No path rewrite; preserve legacy screens until each Rust domain/adapter and nested parent-scope contract exists. |
| Machinery and operations | contractor client and machinery-ops client call direct machinery/timesheet/fuel routes; BFF has no machinery prefix. | Legacy-only operations; first-class Rust domain and assignment/log/downtime/usage parity required. |
| Assets, fuel and maintenance | asset client calls direct legacy asset, asset-log, fuel-transaction/container and maintenance routes; BFF has assets prefix only. | Assets prefix is not proof that operational asset logs, fuel custody or maintenance have parity. Keep feature-level boundaries. |
| Inventory | inventory client calls direct `/api/inventory*`; BFF registry has `/inventory`. | Rust route existence and current direct UI usage coexist; no UI cutover until category/UOM, warehouse, movement, valuation, alert, permissions and stock ledger parity are verified. |
| Expenses and reports | core `api.ts` uses generic `/api` direct client for legacy expense/approval; selected explicit BFF calls cover projects, cost centers and project expense operations. | Mixed route-by-route state; never change global API base. Keep legacy expense and approval operations until method-level DTO and side-effect parity. |
| Settings, sync and backup | settings/sync/backup clients call direct legacy paths; AppSettings import panel uses explicit Rust company-settings BFF adapter. | Keep settings read/write, sync and backup separate from the imported company-settings slice; no blanket migration. |

The full targeted page/client/blob mapping is in `phase-a8-frontend-consumer-transport-reconciliation.md`. The current 13-test Playwright suite covers Rust project/finance/settings migration workflows, not all legacy domain screens. The direct service clients and BFF route registry are source evidence; they are not runtime route execution proof.

**A3 disposition matrix remains valid as a preserve/replace/defer/unsupported business matrix.** This addendum does not certify frontend cutover, complete nested import coverage or method-level parity. No tests were run and no runtime/test code changed. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 8. Current A8 evidence overlay for preserve / replace / defer / unsupported decisions

This status overlay does not replace the domain-by-domain behavior matrix in §4. It connects that matrix to current frontend transport evidence and records the decision that must govern any later cutover.

| Domain | Preserve | Replace | Defer | Unsupported / prohibited | Current disposition |
|---|---|---|---|---|---|
| Contractor/business identity and roles | Existing identity, legal/contact/compliance data and contractor categories; allow one party to hold multiple roles. | Shared business-partner master with role-specific contractor/supplier/other relations. | Advanced partner automation. | Duplicate permanent identity masters; project-specific hardcoded identities. | Legacy consumer remains active; BFF prefix exists but no broad UI cutover evidence. |
| Contracts, claims, advances and payments | Contract lifecycle, multiple contracts, party obligations, approved snapshots, claim/retention/recovery, partial allocations, reversal and exact-once posting. | Rust contract/financial services and journals with tested DTO/BFF adapters. | Multi-tier subcontract certification/waterfall. | Editing posted facts, double posting/recovery, unscoped payment or hardcoded share percentages. | Contract UI still calls direct legacy contract API; contractor claims/payments remain legacy clients; Rust route presence alone is insufficient. |
| Machinery and operations | Equipment identity, temporal assignment, daily logs, meter, timesheets, downtime, utilization and supply attribution. | Dedicated Rust machinery/operations domain with atomic audit and scope. | Dispatch, telemetry, predictive maintenance. | Negative meter movement, cross-project operator/machine references, unscoped operational logs. | Legacy-only direct clients; no machinery BFF prefix; no cutover. |
| Fuel and containers | Purchase, container stock, transfer, issue, usage, attribution, billing snapshot and reconciliation. | Immutable Rust stock movements integrated to GL and machinery usage. | Forecasting and advanced variance analytics. | Negative stock, treating internal transfer as consumption, overwriting posted billing snapshots. | Legacy asset/contractor clients remain active; no complete Rust domain parity demonstrated. |
| Inventory | Categories, UOM precision, warehouses, item nature/tracking/accounting treatment, movements, valuation and alerts. | Rust inventory master and ledger with complete movement/reversal APIs. | Replenishment optimization. | Negative stock, silent balance edits, deleting referenced masters. | Inventory BFF prefix exists but inspected UI client still calls direct legacy `/api/inventory*`; no cutover. |
| Assets, custody, maintenance and files | Fixed-asset accounting separate from operational custody; assignment, inspection, logs, repair and evidence history. | Rust fixed-asset accounting plus separate operational/custody resources; private scoped file storage. | OCR/classification and advanced lifecycle analytics. | Public sensitive files, MIME-only trust, deleting posted asset history, treating custody as expense. | Assets BFF prefix exists but asset logs, fuel, maintenance and uploads still use direct legacy client paths; no blanket asset cutover. |
| Wallets, cash and employee advances | Holder/grant model, opening balances, cash/bank instrument, transaction history, transfer, reimbursement and signed-ledger semantics. | Rust wallet/custody API with compatibility adapter and reconciliation. | Advanced automation. | Dropping grants/opening balances, mapping instrument types incorrectly, cross-company transfer or duplicate debit. | Wallet API uses BFF/Rust; cash advances, loans and reimbursements remain legacy clients; mixed-screen parity open. |
| Employees, attendance and payroll | Employee identity, attendance rules, payroll periods/adjustments, advances, reimbursements, salary privacy and audit. | Rust HR/payroll services with scoped nested resources and exact payment/GL reconciliation. | Advanced HR automation. | Salary disclosure through broad list/aggregate, unscoped employee child writes, duplicate payroll payment. | Direct legacy employee/attendance/loan clients remain; payroll client is direct legacy despite Rust payroll BFF prefix. |
| Expenses, budgets and reports | Existing financial meaning, approval workflow, project/cost dimensions, reports and formal Dari/RTL output. | Rust scoped expense/journal/report services and stable BFF DTOs. | Advanced analytics. | Changing totals during migration, broad aggregates, client-side-only permission or unscoped exports. | Project expenses and budget controls have Rust E2E evidence; legacy expenses/approvals/report tabs remain mixed/direct. |
| Settings, sync and backup | Company profile/settings meaning, explicit import preview/replay safety, backup integrity and restore gates. | Rust company/settings BFF with versioned importer; separate hardened backup lifecycle. | Broader settings administration and sync replacement. | Unreviewed overwrite/import, token exposure, unverified restore. | Company settings import has browser acceptance; general settings, sync and backup clients remain direct legacy paths. |
| Permissions, audit and identity | Creator/admin/project distinctions, exact record grants, actor attribution, immutable history and maker/checker. | Central Rust authorization, parent/child validation, composite tenant-safe relations and transactional audit. | Custom policy builder. | Trust UI visibility, VIEW-as-MANAGE, unscoped nested mutation, non-atomic financial audit. | Cross-cutting A8 blockers remain; no runtime remediation or adversarial test execution. |
| AI assistant | Bottom-right chat UX, permission-gated read-only queries, conversation privacy and audit. | Rust AI tool layer delegates every query to authorized domain services. | Wider natural-language coverage. | AI writes/approves/posts, raw unrestricted SQL, scope bypass. | AI widget uses BFF; domain-specific read-only authorization and browser tests remain a separate gate. |
| Main/subcontractor participation | Generic participation and contractual share basis; preserve user-confirmed project economics as data, not code. | Generic project/contract party allocations and typed share basis. | Advanced multi-tier waterfall/certification. | Hardcoding Aria Khan, Qaisar-Laman or 5% into reusable code. | Keep generic foundation in later phase; Phase B frozen. |

### A8 gate interpretation

- **Preserve** means preserve the business behavior and historical semantics, not the legacy implementation or its security defects.
- **Replace** means a deliberately scoped Rust/BFF implementation with compatible contracts, permissions, audit, ledger and reversal behavior.
- **Defer** means keep out of the MVP/cutover until a later approved phase; it does not authorize partial unsafe behavior.
- **Unsupported** means explicitly reject the behavior in the target system.
- A domain marked as having a Rust route, BFF prefix or isolated passing test is not cut over until its active consumers, nested operations, DTOs, security, financial effects and browser workflows are proven together.

This overlay is a current evidence disposition, not A8 approval. The full nested frontend graph, method-level legacy/Rust contract matrix, test implementation/execution, CI evidence and remediation remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 9. Nested-consumer evidence overlay refinements (2026-12-11)

The targeted nested-component inspection recorded in the A8 frontend artifact §22 sharpens, but does not reverse, the §8 preserve/replace/defer/unsupported decisions:

| Domain / behavior | Preserve | Replace | Defer | Unsupported / prohibited | Updated evidence disposition |
|---|---|---|---|---|---|
| Employee and contractor identity/HR documents | Preserve document metadata, audit history, parent relationship and user-visible workflows. | Replace public file paths with private, authenticated, record-scoped file references; coordinate upload and metadata persistence with cleanup/retry. | OCR, document classification and advanced retention automation. | Anonymous/public retrieval of confidential identity scans or contracts; unbound arbitrary fileUrl values. | Mounted employee/contractor tabs confirm direct multipart uploads followed by a separate metadata write. Public static serving and missing parent binding remain A8 blockers. |
| Record-level access | Preserve explicit, auditable record grants where the business model requires exceptions to default scope. | Replace UI-only assumptions with centralized grantor/target/record authorization and scoped list/grant/revoke operations. | Delegated access workflows and policy automation. | Cross-company/project grants, self-escalation, unauthorized revoke, UI filtering as security. | RecordAccessDialog is an active consumer. Dedicated API test coverage was not found in the inspected tests; no grant/revoke adversarial acceptance has been executed. |
| Payroll and employee/contractor reporting | Preserve report meaning, filters, approved row scope and salary confidentiality. | Replace inconsistent exports with server-authorized datasets and versioned export adapters; align screen/CSV/XLSX/PDF. | Advanced analytics and scheduled exports. | Export-only access to out-of-scope rows or salary fields; formula-executable CSV values. | Mounted payroll and report tabs use direct legacy clients and browser-side XLSX/PDF generation. Dataset parity, sensitive-column scope and Blob download lifecycle remain unverified. |
| Contracts and nested contract operations | Preserve contract, rate and variation history, approval and exact-once financial effects. | Replace direct legacy client with deliberate Rust/BFF contract adapter after method-level parity and parent binding. | Multi-tier subcontract certification/waterfall. | Treating a registered Rust prefix as proof of active frontend migration; unbound child rate/variation operations. | ContractorContractsTab is confirmed active and uses direct `/api/contracts*`; no blanket contract cutover. |
| Settings importer | Preserve preview-before-apply and explicit legacy data mapping. | Replace ad hoc legacy settings transport with versioned, audited import contract and idempotent apply. | Broader settings administration and automated mapping. | Unreviewed destructive import, repeated duplicate apply or production rehearsal. | LegacySettingsImportPanel is an active consumer. Sanitized-source rehearsal remains outstanding. |

### Disposition rule reaffirmed

The matrix dispositions describe target business behavior and migration strategy, not permission to execute a cutover. Preserve does not mean retain a known public-file or authorization defect. Replace does not mean rewrite a URL without DTO, permission, parent-scope, financial-side-effect and browser parity. Defer remains outside the MVP/cutover until separately approved. Unsupported behavior must fail closed at the server boundary, not merely be hidden in the UI.

No code or test files changed and no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 10. A8 mutation-boundary evidence overlay (2026-12-11)

The A3 preserve/replace/defer/unsupported matrix remains the business-behavior baseline. The latest A8 route/service and test-source review adds the following implementation disposition without authorizing implementation or cutover:

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Record-level sharing | Preserve explicit owner/admin-controlled record grants, view/edit semantics and audit history. | Replace broad-permission-only list/revoke with parent-record scoped authorization, target-user relationship checks and atomic audit. | Delegated grant administration and automated access policy. | Cross-scope grant enumeration, unauthorized revoke, self-escalation or trusting UI filtering. | Active UI consumer exists; route-level scope gaps are visible in source; dedicated API tests were not found. |
| Payroll payment | Preserve partial payments, payment methods, chronological allocation, cash/payment/expense/accounting trails and immutable evidence. | Replace precomputed unguarded payment queue with transactional conditional claims, replay protection and wallet/evidence ownership validation. | Automated bank reconciliation and scheduled payroll settlement. | Duplicate salary payment, overpayment through concurrent requests, arbitrary evidence URL or cross-scope payroll mutation. | Happy-path and over-balance tests exist; concurrency/replay and exact-once side-effect proof remain missing. |
| Bulk fuel issue | Preserve container stock, fuel type, cost basis, machinery/contractor attribution and batch atomicity. | Replace unscoped parent IDs and post-commit audit with transactional parent validation and atomic/durable audit. | Fuel forecasting and automated variance analytics. | Negative stock, cross-project machinery/contractor attribution or committed unaudited batches. | Existing fuel tests cover single usage/stock rules; bulk cross-scope/replay/concurrency/fault tests not evidenced. |
| Machinery supply reversal | Preserve stock restoration, settlement and claim deduction integrity, reversal history and reason. | Replace two-transaction reversal gap with a recoverable atomic/saga design and idempotent finalization. | Automated maintenance reorder and advanced settlement workflow. | Duplicate stock restoration, orphaned ledger reversal or claim deduction corruption. | Issue has idempotency protection; reversal spans separate stock and finalization transactions; failure-injection coverage remains open. |

These are acceptance constraints for a later approved remediation phase. No implementation or tests were performed during this source-evidence continuation. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 11. Report, PDF and identity-file consumer disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Financial and operational reports | Preserve report definitions, filters, totals, project attribution and salary confidentiality. | Replace client-composed multi-source exports with a server-authorized, stable dataset contract shared by screen/CSV/XLSX/PDF. | Advanced analytics and scheduled report delivery. | PDF/CSV generation as an authorization boundary; export-only access to hidden or out-of-scope rows. | Payroll, employee, contractor, fuel and machinery report components render from loaded client data; project-cost summary uses a direct legacy fetch. Dataset parity and upstream scope remain unproven. |
| PDF and download lifecycle | Preserve user-selected report content and accessible preview/download/print behavior. | Replace immediate Blob URL revocation and render-time preview URL allocation with managed lifecycle and verified download behavior. | Advanced preview annotations and archival workflow. | Leaked object URLs, broken downloads due to premature revocation, or treating generated PDFs as canonical financial records. | Multiple handlers revoke immediately after anchor clicks; employee/contractor ID previews allocate object URLs in render expressions. Browser lifecycle tests remain open. |
| Identity/contract/document files | Preserve parent record, document type, upload metadata and audit history. | Replace separately staged upload + metadata writes with parent-authorized, private object references and cleanup/retry semantics. | OCR, automated classification and advanced retention. | Anonymous access to identity documents, arbitrary fileUrl references, cross-parent attachment or orphaned files without recovery. | Employee ID and employee record consumers perform separate upload/metadata requests; contractor ID upload path requires parent-binding proof. |

This overlay adds acceptance requirements only. It does not authorize implementation or transport cutover. See A8 frontend evidence §25 for the inspected components and exact observations. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 12. PDF renderer and caller boundary disposition (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| PDF document renderers | Preserve report meaning, Dari/RTL layout, formatting, totals and selected fields. | Replace only after caller-to-dataset and DTO parity is established; keep renderers free of transport and authorization responsibilities. | Unreferenced legacy renderers pending reachability and product decision. | Treating a renderer or hidden UI button as an authorization boundary; removing a renderer solely because its own file has no API calls. | Static scan covered all 44 files under src/components/pdf/; no direct API/auth/storage transport was found in renderer files. Caller/import reachability and upstream row/field scope remain incomplete. |

The renderer directory scan closes one bounded source-inventory item; it does not close the broader component/hook/import graph. See A8 frontend evidence §26. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 13. Report preview and settings import disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Report preview loaders | Preserve selected entity filters, financial meanings and report fields. | Replace ad hoc per-report client composition with explicit scoped report contracts and shared permission/data rules. | Cross-report analytics and scheduled snapshots. | Treating a PDF preview component as a server authorization boundary or including employee wallet/salary data without permission. | Contractor finance/operations tabs call multiple report clients; employee preview also loads wallet data; server scope and cross-report parity remain to be proven. |
| Preview/download lifecycle | Preserve preview, print and download behavior. | Standardize managed Blob URL lifecycle and stale-generation cancellation. | Advanced annotations/archive. | Immediate revocation that breaks browser downloads, leaked URLs or stale preview after close/unmount. | Several preview modals use effect/ref cleanup; shared downloadPdfBlob revokes immediately after click. Browser acceptance is outstanding. |
| Legacy settings import | Preserve explicit dry-run preview, conflict display and reviewed overwrite choice. | Replace client-only stale-source comparison with server-enforced company/source version checks, atomic idempotent apply and durable audit. | Automated field mapping and broad settings migration. | Blind apply, replayed duplicate import, cross-company import or overwrite after stale preview. | Panel separates preview/apply and client re-reads source before apply; server-side concurrency/idempotency/authorization proof and sanitized rehearsal remain open. |

See A8 frontend evidence §27. This is a disposition update only; no implementation or tests were performed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 14. Project-cost salary and legacy settings access disposition (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Project-cost salary section | Preserve valid earned/paid/unpaid salary meaning and financial reconciliation. | Replace unscoped employee enumeration with explicit employee access scope and salary-specific permission policy. | Portfolio-wide salary analytics until separately authorized. | ProjectCost:view implicitly disclosing all employee names, status and salary accrual/paid amounts outside the caller's employee scope. | Route scopes expenses/fuel/machinery/timesheets but its employee.findMany salary query has no visible employee scope; test source does not establish restricted-user salary exclusion. |
| Legacy settings read | Preserve minimum public company identity fields if product requires them. | Replace whole-row unauthenticated settings response with authenticated/permission-gated settings access and an explicit public-field projection. | Public company branding endpoint if required. | Anonymous disclosure of tax ID, contact and private settings by returning the full singleton settings row. | GET /api/settings has no visible requirePermission; PUT is permission-gated. Public-field intent needs an explicit decision. |
| Legacy settings importer | Preserve tenant-scoped transactional import, optimistic version checks, source receipts, replay response and atomic audit. | Add missing adversarial test evidence and keep the client aligned with Rust version/receipt semantics. | Sanitized rehearsal until separately scheduled. | Recasting importer as unimplemented or replacing the existing receipt/transaction design without evidence. | Rust route requires company:edit + settings:edit, locks company/settings, checks versions and receipt, and commits company/settings/audit/receipt together; HTTP test covers preview/overwrite/apply/exact replay. Concurrency/fault and foreign-tenant cases remain to be checked. |

See A8 frontend evidence §28. These are source-evidence dispositions, not implementation authorization. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 15. Employee wallet and contractor report authorization refinement (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Employee PDF wallet section | Preserve wallet/ledger section for actors explicitly authorized to view employee cash advances and within employee scope. | Replace unconditional wallet fetch as a required PDF-generation dependency with an explicit optional section/permission contract, if reports are permitted independently. | Consolidated employee finance statement until policy is approved. | Include wallet/ledger values solely because reports:generatePdf is granted; allow employeeId substitution outside employee scope. | GET /api/employee-wallet requires cashAdvance:view and scopes employeeId via buildAccessScope/withScope. The PDF client separately gates its download affordance; permission composition and optional-section behavior remain unverified. |
| Employee salary report fields | Preserve salary summaries for authorized payroll/financial users. | Replace UI-only salary toggles with server-authorized field projections. | Broad salary analytics. | Treat client showSalary toggles as field authorization. | Employee report tab loads ACTIVE/ALL lists; server field-level permission and row scope need endpoint review. |
| Contractor report families | Preserve report meanings and contractor/date filters. | Replace mixed ad hoc client composition with consistent server-authorized dataset contracts and related-row scope. | Advanced cross-project contractor analytics. | Trust a contractorId query parameter or PDF renderer to authorize related machinery/timesheet/fuel data. | Dedicated report routes inspected require reports:view and build contractor scope; selected contractor tab also combines four direct service clients. Full service-join scope remains open. |

See A8 frontend evidence §29. This refines, rather than closes, earlier report privacy blockers. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 16. Employee salary and contractor financial report scope refinement (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Employee list/detail salary | Preserve employees:salary:view field-level policy and employee row scope. | Replace no behavior unless parity review finds a concrete mismatch; keep sanitization centralized server-side. | Broader salary analytics. | Treating client salary toggles as authorization or weakening existing sanitizer. | Employee list/detail GET routes scope employee rows and sanitize salary-derived fields; existing salary visibility test source covers admin/user/manager cases. Not executed. |
| Project-cost salary aggregate | Preserve valid salary accrual/paid totals for authorized project-cost viewers. | Replace all-employee salary enumeration with explicit employee scope and employees:salary:view enforcement or an approved project aggregate that discloses no employee-level details. | Portfolio-wide salary totals. | ProjectCost:view silently granting employee salary details outside employee scope. | Separate GET /api/project-cost/summary path still has no visible employee scope or salary permission check. |
| All-contractor financial report | Preserve rate-tier calculations, date filters and receivable adjustment behavior. | Replace permission only if policy review confirms contractors:view is too broad; keep linked machinery/timesheet/expense scopes consistent. | Cross-portfolio financial report without dedicated approval. | Treating a client-selected contractorId as the authorization boundary. | POST /api/contractors/financial-report anchors contractor IDs in scoped machinery and scopes related timesheets, expenses and rates; existing tests cover calculation/threshold, not restricted roles or cross-project access. |

See A8 frontend evidence §30. This is source/test inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 17. Employee and fuel export permission composition refinement (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Employee list export | Preserve employee filters, scoped collection, and server-side salary sanitizer. | Keep employeesApi.getAll bound to GET /api/employees and validate full pagination/export behavior. | Scheduled roster exports. | Treat client salary display flags as authorization or bypass employee collection scope. | Service method maps directly to /api/employees; route applies employee scope and employees:salary:view sanitization. |
| Fuel summary export | Preserve date filters and fuel/machinery financial scope. | Align the UI action permission with the endpoint's fuelUsage:view requirement. | Broader analytics. | reports:generatePdf alone granting fuel financial data. | UI PDF gate is reports:generatePdf; data route requires fuelUsage:view and scopes both fuel transactions and machinery. |
| Download lifecycle | Preserve PDF download behavior. | Use a verified Blob URL lifecycle that waits until browser consumption is complete. | Browser-specific optimizations. | Assume anchor.click() means download bytes are safely consumed before immediate revoke. | Employee and fuel direct PDF handlers revoke immediately after click; browser completion unverified. |

See A8 frontend evidence §31. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 18. Asset, machinery and fuel export disposition (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Asset list PDF | Preserve current asset filters and inventory presentation. | Separate report permission from asset-create UI nesting if reporting is intended independently. | New asset valuation analytics. | Hide permitted report actions solely because actor cannot create assets. | PDF action checks reports:generatePdf but is nested inside canCreate('assets'). |
| Asset usage log PDF | Preserve current filters, log statuses and summary meaning. | Ensure store pagination yields complete filtered dataset. | Advanced utilization analytics. | Presenting a partial loaded page as a complete audit report. | PDF consumes currently loaded assetLogs/logStats; full pagination parity remains open. |
| Machinery report PDFs | Preserve contractor, fuel, work-hours and machinery financial report meanings. | Align report permission with underlying contractor/machinery report endpoint policies and use explicit pagination. | Portfolio comparisons. | Silent truncation at fixed pageSize 1000 or broad contractor financial data through unintended policy. | Four active renderers; three summary endpoints use pageSize 1000; machinery summary calls contractor financial report. |
| Fuel report exports | Preserve purchase/issue/usage filters and formats. | Gate export actions with intended reports:generatePdf policy and implement explicit complete pagination. | Large asynchronous export jobs until required. | Treat fixed pageSize 100000 as proof of full export or omit report permission unintentionally. | FuelReportsTab receives but does not use hasPermission; requests pageSize 100000; server API remains independently authoritative. |
| Blank machinery timesheet form | Preserve configurable period, locale and company identity template. | Keep separate from posted/approved timesheet records. | Template variants. | Treat a generated blank form as an approved operational record. | Template is generated client-side and gated by reports:generatePdf. |

See A8 frontend evidence §32. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 19. Payroll, asset, machinery and report export disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Payroll list and export | Preserve employee scope, payroll filters, whole-filtered-set summaries, payroll fields and CSV/Excel/PDF formats. | Replace unbounded export query with bounded/paged or streamed export; add CSV formula neutralization and export/list parity checks. | Asynchronous bulk export jobs if required by scale. | Treat a UI report permission as data authorization; assume the unpaginated export is safe at arbitrary volume; emit unneutralized formula-leading cells. | List route requires employees:payroll:view, scopes employees and caps at 100; export route applies same scope but has no pagination/limit. CSV escaping does not neutralize formula prefixes. |
| Asset list PDF | Preserve asset list content and filters. | Fetch all filtered pages or explicitly label a current-page report; separate reports:generatePdf visibility from asset-create nesting. | Asset valuation analytics. | Call the current page a complete asset register. | Store defaults to 10 rows; route caps at 100 and scopes assets; PDF consumes current store page and is nested under canCreate('assets'). |
| Asset-log PDF | Preserve selected filters and aggregate statistics. | Explicitly retrieve every filtered page and reconcile row counts; add route tests. | Longitudinal utilization analytics. | Treat the current 10-row store page as a complete log export. | API caps at 100; store defaults to 10; PDF consumes loaded page while stats separately aggregate year-to-date rows. No dedicated asset-log API test file found. |
| Machinery reports | Preserve machinery, contractor, fuel and work-hour calculations. | Paginate through all summary pages and scope machinery-rate enrichment; align each report's permission policy. | Portfolio-scale comparisons and asynchronous jobs. | Treat a 1000-row page as guaranteed complete; silently use contractors:view financial data under reports:view alone. | Three summary routes require machinery:view and cap at 1000. Work-hours rate enrichment lacks an explicit rate-scope predicate. Machinery summary uses POST /api/contractors/financial-report requiring contractors:view. |
| Fuel purchase/issue/usage exports | Preserve date filters, purchase/issue/usage semantics and Excel/PDF outputs. | Iterate server pages or provide a dedicated export endpoint; use explicit export permission. | Async exports for very large periods. | Treat pageSize=100000 as effective when server clamps to 100; expose export controls without a deliberate permission policy. | Fuel transaction and usage routes both cap pageSize at 100 and require fuelUsage:view; current export handlers request 100000 once and do not paginate. |
| Download lifecycle | Preserve file bytes and reliable browser downloads. | Standardize Blob URL cleanup after browser consumption is complete. | Browser-specific download optimization. | Immediate URL revocation as proof of successful file delivery. | Payroll, asset and machinery direct handlers revoke immediately after anchor click; browser acceptance remains outstanding. |

See A8 frontend evidence §33. Source/test-file inspection only; no tests or browser workflows were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 20. Employee and report-tab loader disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Employee report picker | Preserve ACTIVE/ALL selection, search and profile selection behavior; preserve salary-field sanitizer. | Add employee row scope to /api/employees/list and extend tests to cover both row scope and salary projection. | Portfolio employee directory only if separately authorized. | Treat employees:salary:view sanitization as row-level authorization; return out-of-scope employee PII through a picker. | EmployeeReportsTab calls employeesApi.getList → GET /api/employees/list without lite=1. Route checks employees:view or content:employees but has no visible employee access scope. |
| Contractor finance reports | Preserve seven financial report meanings and date/as-of filters. | Keep report contracts server-aggregated and verify all linked records remain inside contractor scope. | Cross-portfolio consolidated reporting. | Treat contractor picker visibility or renderer as report authorization. | Picker route uses contractor scope; seven report routes require reports:view and contractor scope. Existing contractor report tests cover restricted WATCHER. |
| Contractor operations reports | Preserve utilization, downtime, fuel variance and project-cost metrics. | Define consistent permission composition for the fuel-variance subrequest. | Cross-module operational analytics. | Assume reports:view alone authorizes GET /api/machinery/fuel-variance. | Utilization/downtime/project-cost use reports:view with machinery/contractor scope; fuel variance uses machinery:view and machinery scope. |
| Project-cost summary | Preserve fuel, machinery, salary and expense breakdowns. | Enforce employee row scope and salary permission on the salary query. | Portfolio salary aggregation pending explicit policy. | Expose employee names/status/salary accrual through projectCost:view without employee scope or salary permission. | Component calls /api/project-cost/summary; route still has unscoped employee salary enumeration. |

See A8 frontend evidence §34. Source/test-file inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 21. Asset detail, dashboard and fuel summary disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Asset dashboard | Preserve scoped counts, category/status breakdowns, maintenance and fuel totals. | Add route tests for each underlying aggregate scope. | Additional asset KPIs. | Treat dashboard's asset permission as blanket authorization for nested fuel/maintenance data. | GET /api/assets/dashboard requires assets:view and applies separate asset, maintenance and fuel-transaction scopes. |
| Maintenance and asset detail panels | Preserve bounded detail history and independent child-resource checks. | Keep explicit pagination and verify parent/child scope consistency. | Complete all-history export. | Present 20/50-row detail panels as complete histories. | Maintenance route requires assets:view, maintenance scope and caps at 100; asset detail loads maintenance 50, logs 20 and fuel issues 20 with independently scoped endpoints. |
| Fuel summary PDF | Preserve server-side fuel/machinery aggregation and date filters. | Require the intended fuel data permission in addition to any PDF-generation permission; verify browser Blob completion. | Async report generation. | reports:generatePdf alone authorizing GET /api/fuel-transactions/financial-summary. | Route requires fuelUsage:view and applies fuel transaction/machinery scopes; FuelPage button checks reports:generatePdf and revokes Blob URL immediately. |

See A8 frontend evidence §35. Source/test-file inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 22. Employee report picker pagination clarification

The employee report picker uses an unpaginated `GET /api/employees/list` query with no server-side result cap, in addition to the missing visible employee row scope. Preserve only the minimum picker fields, enforce employee scope, and define a bounded or paginated response contract. Existing salary-visibility tests do not establish either row scope or collection-size behavior. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 23. Legacy contractor and expense PDF disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Contractor profile financial PDF | Preserve timesheet/fuel filters, financial calculations and localized report renderers. | Fetch all pages or use a dedicated export endpoint; make profile load state reflect both child request outcomes. | Asynchronous full-history export. | Treat pageSize=100 or requested 500 as a complete history; mark profile loaded after swallowed child errors. | Both APIs cap at 100; profile store requests 100; legacy reports tab requests 500; no page loop. Child fetch actions swallow failures before ensureProfileData marks loaded. |
| Expense PDF | Preserve selected expense filters, company header and report renderer. | Explicitly choose current-page vs all-filtered export semantics and align visible totals/row counts. | Large filtered report job. | Describe the default 50-row store page as a full expense register. | Expense store defaults to 50; GET /api/expenses caps at 100 and applies expense scope; PDF consumes loaded store array. |
| PDF wrappers | Preserve document rendering, preview, cleanup and download affordances. | Standardize browser-safe URL lifecycle and keep authorization at data endpoints. | Renderer replacement only if separately justified. | Treat presentation renderer or UI PDF permission as row-level authorization. | Preview wrappers receive data; expense preview fetches settings separately; direct download handlers revoke immediately. |

See A8 frontend evidence §37. Source/test-file inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 24. Employee and contractor profile PDF disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Employee register PDF | Preserve employee filters and salary-field sanitizer. | Fetch all pages or explicitly constrain and label the report; test above 100 rows. | Async register generation. | Treat pageSize=5000 as a server-side 5000-row guarantee. | GET /api/employees requires employees:view, applies employee scope, caps at 100; page requests 5000 once. |
| Employee financial profile PDF | Preserve wallet balance, expense dates and statement calculations. | Use a dedicated scoped export contract or explicitly label capped expense/wallet history; test large ledgers. | Full immutable employee statement archive. | Treat 20 paid-by + 20 paid-to rows as all history; ignore wallet ledger size. | Employee detail route scopes parent/expense relations but caps each expense relation at 20; wallet route returns full ledger when no paging is requested. |
| Employee statement dialog | Preserve date filtering, debit/credit totals and net balance. | Keep separate route authorization and add cross-scope ID tests. | PDF export of canonical statement if required. | Substitute reports:generatePdf for employees:payroll:view. | GET /api/employees/:id/statement requires employees:payroll:view and employee scope. |
| Contractor profile PDFs | Preserve contractor financial and operational renderers. | Use all-page scoped loaders and reliable load-completion state. | Dedicated server-rendered exports. | Reuse capped profile arrays as a complete report. | Same 100-row timesheet/fuel caps and false-loaded state described in §37. |

See A8 frontend evidence §38. Source/test-file inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 25. Bulk employee financial-summary disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Selected employee financial summary | Preserve selected-ID filtering, employee row scope and scoped expense/cash/attendance aggregation. | Enforce salary permission or return sanitized salary-free projections for unauthorized callers; add direct route tests. | Portfolio-wide salary analytics only with explicit policy. | Treat employees:view or reports:generatePdf as permission to disclose salary and salary-derived totals. | POST /api/employees/financial-summary requires employees:view and scopes all listed aggregate sources, but selects salary and returns salary-derived values without visible employees:salary:view enforcement. |

See A8 frontend evidence §39. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 26. Per-machinery financial report disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Per-machinery financial PDF | Preserve all matching timesheet/fuel rows, date filters and tier-aware pricing for the selected scoped machine. | Define a bounded/streamed strategy for large histories and test machineryRate relation scope; explicitly compose PDF and data permissions. | Async per-machine report job if large histories require it. | Assume unpaginated query has no operational limit; infer machineryRate scope solely from parent without acceptance evidence. | GET /api/machinery/:id/financial-report requires machinery:view, scopes parent/timesheet/fuel rows, but loads all rows and rate tiers for the machine without pagination; existing tests cover calculation/date filters. |

See A8 frontend evidence §40. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 27. Source fingerprint cross-reference

The caller reconciliation source fingerprints are recorded in A8 frontend evidence §41. Preserve the branch/path/blob association and re-fetch current source before implementation. The inventory is targeted to the caller families in §§33–40; it is not an assertion that the entire frontend consumer graph is exhaustive.


## 28. Machinery operational loader disposition overlay (2026-12-11)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Machinery main table | Preserve search/filter/sort and paginated list. | Keep list route tests for both machinery:view and content:machinery. | Additional fleet filters. | Conflate paginated /api/machinery with unpaginated /api/machinery/list. | GET /api/machinery requires either permission, scopes machinery and caps at 1000; store defaults to 20. |
| Machinery dropdown and assignment history | Preserve scoped dropdown and complete assignment history semantics. | Add deliberate caps/pagination and large-result tests. | Cached picker options. | Treat unbounded list/history as volume-safe. | /api/machinery/list and /api/machinery/:id/assignments return all scoped rows without pagination. |
| Daily logs and downtime | Preserve date/flag/chargeable filters and parent machine scope. | Test page traversal and datasets above the 200-row cap. | Long-range archive. | Treat one page of 50/100 as complete history. | Routes require machinery:view, verify parent scope and cap pageSize at 200. |
| Fuel variance and timesheets | Preserve machinery and timesheet scope. | Keep permission-specific direct route tests. | Combined operational dashboard. | Treat machinery:view as equivalent to timesheets:view. | Fuel variance requires machinery:view; timesheet list requires timesheets:view and caps pageSize at 100. |

See A8 frontend evidence §42. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 29. Machinery operational source fingerprint cross-reference

The additional machinery operational caller and route blob fingerprints are indexed in A8 frontend evidence §43. The service SHA is recorded in the §43 index. The graph remains targeted, not exhaustive.

## 30. Project Cost Summary salary authorization and scope overlay (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Project Cost Summary salary figures | Preserve machinery/fuel/expense/timesheet calculations and report shape where authorized. | Add explicit employee row scope and salary permission, or omit salary-derived values for callers without that policy; test cross-project rows. | Dedicated salary-report capability if product policy requires it. | Treat projectCost:view, reports:generatePdf or UI tab visibility as implicit employees:salary:view. | Route explicitly scopes other domains but employee.findMany has no visible employee scope and selects salary for active/inactive employees. P0. |

See A8 frontend evidence §44. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 31. Payroll export scalability and CSV safety overlay (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Payroll export | Preserve all-filtered-set export semantics, payroll filters and employee scope. | Add formula-safe CSV cell serialization and bounded/streamed/async export behavior; test restricted employee scopes and large exports. | Background export job if volume warrants it. | Treat quote/delimiter escaping as formula neutralization or unbounded findMany as volume-safe. | Export query loads all filtered payrolls and lines; CSV escape only quotes delimiters/newlines/quotes. P1. |

See A8 frontend evidence §45. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 32. Asset dashboard and fuel container access overlay (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Asset dashboard and fuel stock widgets | Preserve independently scoped asset and fuel aggregates. | Model independent assets:view/fuelUsage:view partial states; scope containerId asset lookup before returning metadata. | Consolidated dashboard endpoint only if it retains distinct permission contracts. | Assume assets:view implies fuelUsage:view; expose container metadata from an unscoped findUnique. | Dashboard route scopes its aggregates; fuel stock containerId branch loads asset metadata without visible asset scope. P1. |
| Asset-log statistics | Preserve aggregate scope and summary measures. | Surface query failures explicitly instead of returning successful zero/empty substitutes; add fault-injection coverage. | Cached summary materialization. | Present database failures as valid zero-valued analytics. | Individual aggregate queries catch errors and substitute zero/empty results. P1 reliability. |

See A8 frontend evidence §46. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 33. Fuel report export completeness and payroll Blob lifecycle overlay (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Fuel purchase/issue/usage exports | Preserve date filters, scoped report rows and existing PDF/XLSX formats. | Fetch every filtered page or use an export endpoint; assert exported count equals filtered server total. | Async export for very large histories. | Treat pageSize=100000 as overriding the API's 100-row cap. | FuelReportsTab requests 100000 once for both Excel and PDF; fuel transaction and usage routes cap at 100. P1 completeness blocker. |
| Payroll CSV direct download | Preserve CSV content and filename behavior. | Manage object URL lifetime and verify browser download completion. | Shared download helper. | Assume immediate URL revocation after anchor click is byte-safe. | PayrollExportDropdown revokes the URL immediately; browser completion unverified. |

See A8 frontend evidence §47. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 34. Contractor finance and operations report service disposition (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Contractor finance reports | Preserve full-history statement, portfolio reports, AFN 1,000 adjustment and report-to-ledger reconciliation; retain reports:view plus contractor scope. | Add high-volume capacity strategy without truncating totals/statement lines; test large histories and bounded execution. | Streaming/background report generation if required by measured volume. | Assume full unbounded findMany aggregation is capacity-safe; weaken contractor parent scope. | Services aggregate scoped child rows in memory; tests cover reconciliation and restricted-Watcher scope, not scale. P1 capacity risk. |
| Contractor operations reports | Preserve machinery/contractor parent scope, date-window semantics, utilization/downtime/fuel variance and finance reconciliation. | Add large-history capacity strategy and performance/volume acceptance. | Precomputed summaries if needed. | Treat reports:view as replacing machinery:view for fuel variance; current UI requires both reports:view and machinery:view, aligned with API. | UI permission composition verified against usePermissions; service uses scoped machinery-derived IDs. P1 capacity risk only. |

See A8 frontend evidence §48. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 35. Asset register PDF completeness and read-only export visibility (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Asset register PDF | Preserve scoped asset fields and PDF layout. | Export all filtered pages or use a dedicated export endpoint; expose export to assets:view + reports:generatePdf users without requiring assets:create. Label current-page export if intentionally retained. | Async export for very large asset registers. | Treat the currently loaded page as the full register or make asset creation permission a prerequisite for read-only export. | Store defaults to 10 rows, route caps at 100, PDF uses current store array; button is nested under canCreate('assets'). P1 completeness and UX authorization blocker. |

See A8 frontend evidence §49. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 36. Contractor profile financial child-list pagination disposition (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Contractor advances/claims/payments profile tabs | Preserve separate permissions and contractor parent scope for each list. | Traverse pages or explicitly label the UI as a first-page/recent subset and link to full history; test >100 records and foreign contractor IDs. | Dedicated full-history exports. | Treat pageSize=100 response as complete lifetime history. | Each tab requests only pageSize=100 once; APIs paginate up to 200 and return page metadata; no page traversal in loaders. P1 completeness. |

See A8 frontend evidence §50. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 37. Asset usage-log PDF population consistency (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Asset usage-log PDF | Preserve scoped log details, filters and statistics. | Define current-page versus full-filtered export; align detail-row population and summary population or label them separately. Load all filtered pages for a full report. | Dedicated export endpoint and larger asset-picker search if needed. | Present 10 current-page rows as a complete history while displaying whole-year/all-time stats as if populations match. | Store defaults to 10; PDF receives current page and independently fetched broader stats. Asset picker fetches only first 100. P1 completeness. |

See A8 frontend evidence §51. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 38. Application-shell lazy-loading disposition (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Module-level code splitting | Preserve the 20 app-shell lazy module imports and shared PageSkeleton fallback unless bundle/runtime evidence justifies a change. | Reconcile each module target with route authorization and module ownership in the final consumer graph. | Bundle-size/chunk performance optimization until build profiling. | Claim the full lazy/dynamic import graph is complete from app/page.tsx alone. | 20 dynamic module imports verified in the app entrypoint; nested dynamic/PDF imports remain targeted and incomplete. |

See A8 frontend evidence §52. Static source inspection only; no tests/builds/browser workflows executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 39. Employee and contractor report-tab PDF import/data-source disposition (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Employee report PDFs | Preserve selected employee, roster and summary report formats. | Keep salary and employee scope enforced at the API boundary; define roster/export completeness and align PDF row data with scoped server results. | Consolidate report data into dedicated scoped export endpoints. | Treat PDF import laziness or client salary toggle as authorization; treat summary PDF as independent from the bulk financial-summary route. | Three dynamic PDF edges traced; selected report uses detail/wallet data, roster uses unbounded employee list picker, summary uses all-employee financial summary route. P0/P1 dependencies already in §§36, 39, 44. |
| Contractor machinery PDF | Preserve machinery/contractor report content and date filters. | Fetch all pages or explicitly label first 100 rows; compare output to filtered totals. | Dedicated export endpoint. | Treat pageSize=500 as overriding API cap 100. | Dynamic machinery PDF import consumes caller arrays sourced from timesheet/fuel routes capped at 100. P1 completeness. |

See A8 frontend evidence §53. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 40. Employee PDF wallet permission composition disposition (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Selected employee report PDF wallet section | Preserve cashAdvance:view at the wallet API and the existing employee row scope. | Gate wallet-dependent section/fetch on cashAdvance:view or require the combined permission before showing the PDF action; test allowed/denied behavior. | Omit wallet section for users without wallet permission. | Treat reports:generatePdf as implicit cashAdvance:view or weaken wallet API authorization. | PDF action is gated only by reports:generatePdf but always calls employee wallet route requiring cashAdvance:view. P1 functional permission mismatch. |

See A8 frontend evidence §54. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 41. Nested machinery template, payroll dialog and maintenance picker disposition (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Machinery monthly timesheet template | Preserve selected-machine/date filtering, timesheet hours, fuel entries and printable output. | Fetch all pages or use a dedicated scoped monthly export endpoint; assert row counts and totals match the server's filtered totals. | Async export for very large machine histories. | Treat pageSize=50 as a full monthly dataset when the source routes return page metadata and cap requests at 100. | Template reads only the first 50 timesheet and fuel-usage rows per machine; P1 completeness gate. |
| Payroll nested dialogs and row details | Preserve separate payroll view/manage, wallet and employee permissions; preserve approval/payment separation and payment history. | Bind every child route to the authorized payroll and employee; apply employee/project scope at the service boundary and test the actual nested caller. | Unified dialog data loader after scope parity. | Infer child authorization from a parent page permission or from a payroll ID supplied by the browser. | Adjustment, generation, allocation and payment-history dialogs call employee/wallet/payroll child APIs; the existing route-level scope blockers remain open. |
| Maintenance asset selector | Preserve server-side asset scope on maintenance creation. | Page the asset picker or provide a scoped searchable picker with explicit result counts. | Virtualized picker for very large asset registers. | Assume the first 100 assets are the full selectable asset set. | Maintenance form loads only one page of 100 assets; P2 usability/completeness issue. |
| Asset document upload during edit | Preserve action-specific edit permission and evidence history. | Bind upload to an authorized asset parent and allow assets:edit for an existing asset; clean abandoned uploads. | Background orphan cleanup once private storage lifecycle exists. | Treat assets:create as sufficient for attachment to an existing asset, or store unlinked public files. | AssetForm supports create/edit but upload route requires assets:create and has no parent ID; functional permission mismatch and attachment-lifecycle gate. |

See A8 frontend evidence §55. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 42. Report-tab loader and machinery summary export disposition (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Machinery grouped summary PDFs | Preserve contractor, fuel-per-machine and work-hours summary datasets and existing filters. | Fetch all pages or expose a dedicated export endpoint; assert exported row count equals filtered total. | Async export for very large datasets. | Treat pageSize=1000 as an unlimited result set. | MachineryReportsTab requests 1000 once; summary routes cap at 1000 and return totalPages. P2 capacity/completeness gate. |
| Contractor and fuel detail PDFs | Preserve selected contractor/machine/date filters and current PDF content. | Fetch all pages or clearly label first-page output; compare output rows with filtered server totals. | Dedicated export endpoint for large histories. | Treat pageSize=500 or 100000 as overriding API caps of 100. | Contractor PDF requests 500 rows from 100-row routes; fuel reports request 100000 from 100-row routes. Existing P1 truncation remains. |
| Project-cost PDF | Preserve server-computed expense, fuel, machinery and payroll totals. | Enforce salary visibility and employee project scope on the report endpoint before exposing any salary aggregate. | Report redesign after policy parity. | Infer salary permission from projectCost:view or reports:generatePdf. | Raw-fetch PDF caller uses project-cost summary route; missing employee salary scope remains P0. |

See A8 frontend evidence §56. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 43. Endpoint-to-test coverage disposition for nested callers (2026-12-12)

| Domain | Preserve | Replace / verify | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Machinery template and report exports | Preserve monthly machine/time/fuel content and financial calculations. | Add component/browser row-count tests for 51+, 101+ and 1,001+ datasets; assert output equals filtered totals. | Async exports for very large histories. | Treat route-level calculation tests as proof of PDF completeness. | Existing machinery API tests do not exercise the monthly template's first-page-only loader or all grouped PDF exports. |
| Payroll nested child routes | Preserve current payroll arithmetic, payment chronology and action-specific permissions. | Add foreign payroll/employee ID tests for allocations, payments, period expenses and row expansion; verify child-to-parent binding. | Common scoped payroll data loader after service parity. | Trust payroll list scope or parent page visibility to authorize child IDs. | Existing payroll tests cover domain behavior but leave the nested route scope gaps documented in A8. |
| Asset and maintenance routes | Preserve scoped parent asset references and maintenance history. | Add focused route tests for CRUD, asset-log parent scope, maintenance, file parent binding and picker completeness. | UI picker virtualization. | Treat upload-only tests as full asset/maintenance security coverage. | Current test tree has upload tests but no dedicated asset/asset-log/maintenance route test files. |

See A8 frontend evidence §57. Source/test-tree inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 44. Asset detail child history and machinery driver-ID upload disposition (2026-12-12)

| Behavior | Preserve | Replace | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Asset detail child histories | Preserve maintenance, usage-log and fuel-issue history with server scope. | Add page navigation or an explicit recent-history label; compare child counts to API totals. | Virtualized histories for high-volume assets. | Treat pageSize=20/50 as full asset history. | Asset detail loads first 20 logs, first 20 fuel issues and first 50 maintenance rows without paging. P2 completeness. |
| Asset-log employee/asset picker | Preserve asset/operator relationship validation at the API. | Use a scoped searchable/paginated picker and verify employee/asset references server-side. | Picker virtualization. | Assume first 100 assets or unpaginated employee list is an authorized complete set. | Form uses one 100-row asset page and the legacy employee list; scope remains a server-side gate. |
| Machinery driver-ID upload | Preserve private, auditable driver identity evidence and correct image orientation/format. | Resolve the target machine under company/project scope; distinguish create from edit permission; generate opaque storage keys; prove path containment; coordinate file/DB lifecycle. | Orphan-file cleanup worker after secure storage exists. | Trust multipart machineryId for a public filesystem path or use machinery:create as edit authorization. | Upload route requires machinery:create for all targets, does not visibly scope the parent and embeds the supplied ID in a public storage path. P0/P1 security gate pending adversarial verification. |

See A8 frontend evidence §58 and the upload/nested-resource security review. Source inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 45. Machinery supplies and fuel-analysis caller disposition (2026-12-12)

| Behavior | Preserve | Replace / verify | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Machinery supply issue options | Preserve machine, contractor, warehouse and inventory item selection with server-side reference validation. | Page/search inventory items; validate selected item/warehouse/machine/contractor in one authorized company/project at service boundary. | Virtualized selectors. | Treat pageSize=500 as complete when inventory API caps at 100. | Supply tab item picker requests 500 but receives at most 100. |
| Supply installation and pending-settlement history | Preserve installation due-date tracking and pending deduction workflow. | Add page/total metadata or a scoped server-side query with explicit truncation indication; test >500 rows. | Lazy-load older history. | Present the first 500 records as complete history. | Services cap installation and settlement lists at 500 with no pagination metadata. |
| Supply ledger and consumption report | Preserve issue snapshots, cost/billing aggregates, reversal and settlement semantics. | Keep the ledger paginated and scope every service query/aggregate to the authorized company/project. | Async exports for very large histories. | Infer row scope from the route's broad machinerySupplies permission. | Main list is paginated; aggregate/report and nested services retain P0 tenant/project scope finding in A8 security review. |
| Fuel usage analysis | Preserve server-side filtered monthly calculations and the dedicated HTML report. | Verify caller and report outputs against scoped totals; add browser download test. | Large report streaming. | Treat client-side pagination of aggregate rows as pagination of underlying transactions. | Main fuel ledger is server-paginated; analysis is a separate aggregate endpoint and report download. |
| Payroll export | Preserve CSV/XLSX/PDF formats and employee-scoped payroll filtering. | Add browser export tests and large-volume limits/streaming strategy. | Background export jobs. | Treat UI PDF visibility as the only server authorization. | Export route independently requires employees:payroll:view and applies employee scope; all matching rows are queried without a page cap. |

See A8 frontend evidence §59 and the existing machinery supply/fuel security review. Static inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 46. Asset and asset-log PDF current-page-only disposition (2026-12-12)

| Behavior | Preserve | Replace / verify | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Asset list PDF | Preserve asset filters, ordering and document layout. | Decide and label current-page vs all-filtered export; for full export, use a scoped export endpoint or traverse all pages and assert row count. | Background generation for very large registers. | Present the current 10-row page as the full asset register. | Renderer receives the current Zustand store page; default pageSize=10. |
| Asset-log PDF | Preserve date/status/asset filters and summary statistics. | Export all filtered logs (or clearly label current-page output); verify row count and aggregate consistency. | Async export for high-volume histories. | Treat the current 10-row table page as the full filtered log report. | Renderer receives current assetLogs page; default pageSize=10. |
| PDF browser download | Preserve current PDF renderer and explicit reports:generatePdf gate. | Add browser download completion/content assertions and delay URL cleanup until the browser has consumed the Blob. | Shared export helper after behavioral parity. | Assume an anchor click plus immediate URL.revokeObjectURL proves a successful download. | No browser download acceptance evidence identified. |

See A8 frontend evidence §60. Static inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 47. Asset-log and payroll nested-child authorization disposition (2026-12-12)

| Behavior | Preserve | Replace / verify | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Asset-log create | Preserve odometer/engine-hour derivation, approval initialization and audit event. | Resolve asset and operator under the caller's company/project scope in the create transaction; add foreign-parent tests. | Scoped searchable picker after API enforcement. | Trust the selected assetId/operatorId from the browser or infer create authorization from list-page scope. | POST checks assets:create and DTO shape but does not visibly scope either parent reference before inserting the log. No dedicated asset-log route test file identified. P0/P1 parent-binding gate. |
| Payroll adjustment create | Preserve adjustment sign semantics, recalculation of open payrolls and audit history. | Resolve employee under caller employee scope before service mutation; prove cross-company/project rejection. | Shared scoped payroll command service. | Treat employees:payroll:manage as permission to mutate any employee ID. | GET adjustments applies employee scope; POST only checks coarse permission and service uses global employee findUnique. P0. |
| Payroll allocations | Preserve normalized allocation totals, audit history and post-payment immutability. | Resolve payroll parent under caller scope for GET and POST; add foreign payroll ID tests. | Consolidated scoped payroll loader. | Treat a payroll ID as authorization or rely on the parent page's scoped list. | Both routes check coarse payroll permission only; service loads payroll globally by ID. P0. |
| Payroll payment and history | Preserve approval/payment separation, partial payments and chronological settlement. | Resolve payroll parent under caller scope before payment writes and before exposing history; add foreign payroll ID tests. | Common scoped payroll payment service. | Expose payment rows or post cash/accounting entries from an unscoped child ID. | GET and POST check coarse payroll permission only; service/direct queries load by global payrollId. P0. |

See A8 frontend evidence §61. Static inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 48. Machinery transfer and daily-log contract parent-binding disposition (2026-12-12)

| Behavior | Preserve | Replace / verify | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Machinery contractor transfer | Preserve chronological assignment history and transactional assignedContractorId pointer updates. | Resolve target contractor and optional contract under actor scope; verify they are valid for the machine/project and same intended contractor inside the transaction. | Scoped contractor/contract search in transfer dialog. | Treat contractor/contract IDs from the browser or a globally existing contractor as authorization. | Parent machine is scoped, but transfer route globally resolves contractor and contract IDs and checks only contractor match. P0/P1 reference-binding gate. |
| Assignment contract edit | Preserve parent machine and assignment-to-machine checks and non-deletable history. | Validate replacement contract scope and relationship to the assignment's contractor/machine before update. | Shared assignment command service. | Assume assignment parent validation also validates a changed contractId. | Route binds assignment to parent machine; service replacement contract update lacks visible parent-contract validation. |
| Machinery daily log | Preserve meter-jump calculation, unique machine/date and daily operating hours. | Resolve optional contract under actor scope and validate relationship to machine's assignment/date before create. | UI contract selector filtered to machine's valid contract. | Accept any globally existing contractorContract ID for a scoped machine. | Parent machinery is scoped, but optional contract is checked only for global existence. P0/P1 nested-reference gate. |
| Downtime and operational history | Preserve scoped machine parent checks and full daily-log pagination. | Add large-history assertions; paginate downtime tab beyond first 100 rows and define assignment-history cap/pagination. | Lazy loading older history. | Present first 100 downtime rows as complete history. | Daily logs tab consumes 50-row pagination; downtime UI requests only 100; assignment history is unpaginated. P1 completeness. |

See A8 frontend evidence §62. Static inspection only; no tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**

## 49. Asset employee/wallet references, maintenance integrity and upload disposition (2026-12-12)

| Behavior | Preserve | Replace / verify | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Asset employee assignment | Preserve nullable assigned employee and unassign behavior. | Resolve assignedToId under employee access scope on asset create and edit; add foreign employee tests. | Scoped employee picker. | Treat the picker or assets:create/edit as employee authorization. | Both asset routes persist assignedToId without visible employee scope resolution. P1 nested-reference gate. |
| Asset-log operator | Preserve odometer/engine-hour derivation and approval transitions. | Resolve operatorId under employee scope on create and update; include foreign-operator tests. | Filtered operator picker. | Treat assetLog parent scope as authorization for a different employee ID. | POST issue is already recorded in §47/§61; PUT separately copies operatorId without visible employee validation. |
| Asset purchase wallet | Preserve asset + purchase expense transaction and wallet ledger deduction semantics. | Check wallet user-access/ownership in the transaction before spending; assert unauthorized wallet produces zero expense and ledger side effects. | Shared authorized wallet command helper. | Rely on wallet existence, active state and balance as authorization. | Asset purchase passes walletId to deductForExpense; inspected helper checks existence/active/balance but not caller access. P0/P1 financial authorization gate. |
| Maintenance | Preserve maintenance history, scoped record reads/updates/deletes and asset UNDER_REPAIR transition. | Make create + status + audit atomic; add route lifecycle and pagination tests. | Embedded asset-detail history pagination/older-history view. | Claim maintenance create is transactionally atomic or embedded 50-row history is complete. | POST correctly scopes submitted asset and maintenance list/detail routes are scoped/paginated. Status/audit writes are separate after record create; no dedicated maintenance tests found. |
| Asset documents | Preserve image/PDF upload support and file size/type allowlist. | Confirm public visibility policy; signature-validate file content; add upload-before-metadata compensation and retrieval/privacy tests. | Parent-bound upload token or staging/finalize flow. | Store private title/invoice/identity/contract documents in public uploads. | Upload route is authenticated only by assets:create, has no parent ID and saves under public path. File may be orphaned if later asset save fails. |

See A8 frontend evidence §63. Static inspection only; no tests were executed. A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.


## 50. Final machinery, payroll, asset and report caller disposition (2026-12-12)

| Behavior | Preserve | Replace / verify | Defer | Unsupported / prohibited | Current evidence disposition |
|---|---|---|---|---|---|
| Fuel transaction and usage exports | Preserve purchase, issue and usage filters, spreadsheet columns and PDF layouts. | Use a scoped export endpoint or traverse all result pages; assert export count equals filtered total for >100 rows. | Async/streaming export for very large histories. | Treat pageSize=100000 as overriding the API's 100-row cap. | Six Excel/PDF export paths request 100000 but read only first-page data; both list routes cap at 100 and return totalPages. P1 completeness defect. |
| Contractor selected-record PDFs | Preserve contractor/machinery/date filters and existing report contents. | Traverse timesheet and fuel-usage pages; assert full row counts. Verify machinery selector completeness. | Server-side PDF export for large histories. | Treat pageSize=500 as complete when routes cap at 100. | Selected contractor and selected machinery PDFs silently use at most 100 timesheet and 100 fuel rows. |
| Machinery grouped summary exports | Preserve contractor, fuel-per-machine and work-hours calculations and report layouts. | Traverse totalPages or use dedicated export routes; test >1,000 rows. | Background export for high-volume projects. | Treat one pageSize=1000 response as unlimited. | Summary routes cap at 1,000 and return totalPages; UI consumes only the first page. P2 capacity/completeness. |
| Machinery/employee/contractor selector lists | Preserve actor-scoped list data and salary-specific field gating. | Add search/pagination or an explicit capacity contract; browser-test large selectors. | Virtualized selectors. | Assume an unpaginated list is suitable for arbitrarily large registers. | Lightweight list endpoints return all scoped records without page metadata; this is a capacity concern, not proof of scope bypass. |
| Payroll generation | Preserve employee selection, 31-day payroll calculations, adjustment and advance logic. | Scope every explicit employeeIds value before generation and prove zero side effects for foreign IDs. | Shared scoped payroll command service. | Treat employees:payroll:manage as authorization for arbitrary employee IDs. | Generate route only scopes the implicit all-employee path; explicit employeeIds flow to global service lookups. P0. |
| Payroll period-expense preview | Preserve the pre-generation outstanding-expense total/count. | Resolve employeeId under employee scope before aggregation. | Shared scoped payroll query service. | Return expense totals for arbitrary employee IDs based only on payroll:view. | Route accepts employeeId and calls global employee-keyed aggregation after coarse permission only. P0. |
| Payroll employee child route | Preserve employee payroll history, approval and revert workflows. | Bind path employee and body payroll IDs under actor scope and verify payroll belongs to path employee. | Common parent-bound payroll action service. | Use body payrollId independently of the employee path or fetch by foreign employee ID. | GET queries payroll by employeeId without visible scope; POST approves/reverts submitted payrollId without visible path-parent binding. P0. |
| Payroll bulk approval | Preserve batch size limit, draft-only behavior and per-record approval service. | Apply employee scope in candidate query; test mixed foreign and authorized IDs. | Batch command service after scope parity. | Approve arbitrary payroll IDs based only on coarse manage permission. | Bulk route globally queries submitted draft IDs and approves them. P0. |
| Payroll line edit | Preserve editable-state checks, recomputation and audit behavior. | Bind route payroll ID, line ID and employee scope inside service transaction. | Shared scoped payroll line loader. | Treat lineId as authorization or ignore a mismatched route parent. | PATCH passes body lineId to a global service lookup; route :id is not visibly bound to that line. P0. |
| Payroll payment reconciliation | Preserve idempotent expense-based reconciliation and audit history. | Apply employee scope to explicit IDs and the all-payroll path; test foreign IDs and default invocation. | Admin-only reconciliation job after permission model is explicit. | Let a payroll-manage caller reconcile every payroll by omitting IDs. | Route passes optional IDs to a service that queries globally when omitted; no employee scope is visible. P0. |
| Payroll CSV/XLSX/PDF export | Preserve all matching rows and employee scope. | Add large-volume/browser content assertions and a streaming/background strategy. | Async export jobs. | Assume an unbounded query is safe for arbitrarily large payroll histories. | Export route independently checks payroll:view and applies employee scope, but loads all matching payrolls/lines in one request. Capacity gate. |
| Asset and asset-log histories/PDFs | Preserve scoped detail histories, filters, summary statistics and PDF layout. | Page child histories and decide current-page vs all-filtered PDF semantics. | Virtualized child histories and async PDFs. | Present first 20/50 detail rows or current 10-row table page as complete history. | Existing A8 §§60 and 63 findings remain controlling; no additional asset caller edge was found in this pass. |
| Report-tab authorization and direct fetches | Preserve per-domain view gating and explicit PDF generation permission. | Verify every server route has its own domain permission and row scope; add browser tests for each export. | Consolidated report data loaders after scope parity. | Treat ReportsPage visibility or reports:generatePdf as a substitute for route authorization. | Fuel, contractor, employee, machinery, contractor finance/ops and project-cost tabs are traced to their dedicated APIs; project-cost salary-scope issue remains open. |

The new P0 payroll findings and P1 fuel export truncation are source-level findings, not reproduced cross-tenant exploits. They require adversarial tests and server-side remediation before A8 can be considered. See A8 §64 for caller-to-route detail and source fingerprints. No tests were executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 51. Payroll generation employee-ID scope disposition (2026-12-12)

The explicit-ID payroll generation bypass identified in A8 §64 has a targeted source remediation:

- POST /api/payroll now resolves all explicit employee IDs under the same employee access scope as the implicit all-accessible path.
- Duplicate IDs are normalized.
- Any missing or inaccessible ID rejects the entire batch with 404 before payroll generation begins.
- The all-accessible path retains its TERMINATED exclusion and existing behavior.
- A manager-scope API regression test covers allowed owned-employee generation and a mixed owned/foreign batch, asserting that the rejected period creates no payroll rows.

Disposition: **REMEDIATED IN SOURCE; TEST EXECUTION PENDING.** This does not close the remaining P0 period-expense, employee-payroll child, bulk-approval, line-update or reconciliation scope findings. No test/build/browser/CI run is claimed. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 52. Payroll period-expense preview scope disposition (2026-12-12)

The employee-ID disclosure in `GET /api/payroll/period-expenses` has been addressed in source. The route now resolves the requested employee under `buildAccessScope(user, "employee")` before aggregating expenses; inaccessible and missing employees both return 404. A manager-owned/foreign employee regression test was added to `tests/api/hr-endpoints.test.ts`.

Disposition: **REMEDIATED IN SOURCE; TEST EXECUTION PENDING.** The generation-ID fix is separately recorded in §51. Employee payroll child routes, bulk approval, line update and payment reconciliation remain open. No runtime verification is claimed.


## 53. Employee payroll child-route parent binding disposition

GET employee payroll history now resolves the path employee under the actor's employee scope. Approve/revert resolves the same employee and binds the submitted payroll ID to that employee before service mutation. Adversarial tests were added for foreign history and mismatched payroll IDs. **Remediated in source; test execution pending.**

## 54. Payroll bulk-approval scope disposition

Bulk approval now validates every existing selected payroll's employee against the caller's employee scope before approving any draft. Mixed accessible/foreign batches are rejected without partial approval; unknown IDs and non-draft rows preserve their prior skipped behavior. A mixed-batch API regression test was added. **Remediated in source; test execution pending.**

## 55. Payroll line-update scope and parent binding disposition

PATCH /api/payroll/:id now requires the submitted line to belong to the route payroll and resolves the parent employee under actor scope before invoking the update service. A foreign-line/mismatched-parent regression test was added. **Remediated in source; test execution pending.**

## 56. Payroll payment reconciliation scope disposition

The reconciliation route now restricts explicit payroll IDs and the implicit all-candidates path to payrolls belonging to accessible employees. The service treats an explicitly empty ID list as no candidates, preventing a no-access fallback to global reconciliation. A foreign-ID and omitted-ID regression test was added. **Remediated in source; test execution pending.**


## 57. Fuel report export pagination disposition

The six purchase/issue/usage Excel/PDF export handlers now traverse every page at the route's supported pageSize=100 through a shared `fetchAllPages` helper. The helper requires totalPages metadata, preserves page order, fails closed on missing metadata and rejects a changing page count. Focused unit tests were added for multi-page traversal, missing metadata, changing page count and empty results.

Disposition: **REMEDIATED IN SOURCE; TEST EXECUTION AND BROWSER EXPORT VERIFICATION PENDING.** Contractor and machinery report pagination remain open.


## 58. Contractor/machinery PDF pagination disposition

Selected contractor and selected machinery PDF loaders now traverse all pages for timesheets, fuel usage and assigned machinery using the shared fail-closed helper. This replaces the prior pageSize=500 request against 100-row routes and the one-page machinery selector request. The existing date filters and PDF document layouts are preserved.

Disposition: **REMEDIATED IN SOURCE; TEST EXECUTION AND BROWSER PDF VERIFICATION PENDING.** Machinery grouped summary exports remain open.


## 59. Machinery grouped summary export pagination disposition

The contractor, fuel-per-machinery and work-hours-per-machinery PDF callers now traverse all pages from their summary routes at pageSize=1000 using the shared fail-closed helper. This replaces the prior single-page request. PDF document layout and server-side aggregation remain unchanged.

Disposition: **REMEDIATED IN SOURCE; TEST EXECUTION AND LARGE-DATASET PDF VERIFICATION PENDING.** Very large export memory/performance remains a capacity consideration.


## 60. Machinery template, downtime and batch selector pagination disposition

The machinery monthly template now traverses all machinery, timesheet and fuel-usage pages; downtime history traverses its total/page/pageSize response (adapted to the shared pagination helper); and batch fuel usage loads all machinery selector pages. The shared helper's fail-closed page metadata behavior applies to the first and third paths.

Disposition: **REMEDIATED IN SOURCE; TEST EXECUTION AND BROWSER ACCEPTANCE PENDING.** Assignment history remains unpaginated at the API contract and requires a separate decision.


## 61. Asset detail and PDF export pagination disposition

Asset detail now loads all maintenance, asset-log and fuel ISSUE pages. Asset-list PDF exports all filtered asset pages rather than the current table page. Asset-log PDF exports all filtered log pages and computes its summary totals from the same filtered rows. Asset-log asset picker now traverses all asset pages.

Disposition: **REMEDIATED IN SOURCE; TEST EXECUTION AND BROWSER PDF/DOWNLOAD VERIFICATION PENDING.** Very large PDF memory/performance remains a capacity concern.


## 62. Asset and machinery-supplies picker pagination disposition

Machinery supplies inventory picker, asset-log form vehicle/machinery picker and maintenance form asset picker now traverse all pages at the corresponding API caps. The shared fail-closed pagination helper is used by all three.

Disposition: **REMEDIATED IN SOURCE; TEST EXECUTION AND UI ACCEPTANCE PENDING.** Machinery-supplies installations and pending settlements remain capped at 500 without pagination metadata and require a separate API-level pagination decision.
