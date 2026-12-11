# Phase A8 — top-level legacy API route inventory reconciliation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Purpose and limits

The current `src/app/api` directory was enumerated and reconciled against the Phase A8 source-review artifacts. This checks that every top-level route family has an evidence destination; it does **not** claim every nested route, service caller, UI consumer or test has been exhaustively inspected. Individual review artifacts state their exact fetched paths and blob SHAs.

The unauthenticated root `GET /api` route returns only a static `{"message":"Hello, world!"}` response (blob SHA `0277710b3e8ce8861be944e9d69f62481dc57471`). No sensitive data or mutation is exposed by that root route.

## 2. Route-family coverage map

| Top-level route family | Phase A8 evidence destination |
|---|---|
| `access` | `phase-a8-record-access-and-user-admin-security-review.md`; `phase-a8-legacy-security-findings-disposition.md` |
| `approvals` | `phase-a8-approvals-asset-log-security-review.md`; `phase-a8-generic-approvals-security-revalidation.md` |
| `asset-logs` | `phase-a8-approvals-asset-log-security-review.md` |
| `assets` | `phase-a8-upload-and-nested-resource-security-review.md`; `phase-a8-expense-asset-reference-security-review.md`; `phase-a8-asset-machinery-nested-resource-revalidation.md` |
| `attendance` | `phase-a8-attendance-timesheets-leave-types-security-review.md` (route tree); `phase-a8-attendance-payroll-loans-wallet-security-review.md` |
| `auth` | `phase-a8-sync-auth-backup-security-review.md` (legacy auth routes and logout) |
| `backup` | `phase-a8-disaster-recovery-readiness-assessment.md`; `phase-a8-sync-auth-backup-security-review.md` |
| `bff` | `phase-a8-legacy-security-findings-disposition.md` (catch-all/auth/admin/middleware); consolidated blocker matrix |
| `cash-transactions` | `phase-a8-cash-contractor-financial-reference-review.md`; `phase-a8-loans-cash-transactions-wallet-security-review.md` |
| `contractor-advances` | `phase-a8-cash-contractor-financial-reference-review.md`; `phase-a8-contracts-claims-supply-settlement-scope-review.md` |
| `contractor-claims` | `phase-a8-contracts-claims-supply-settlement-scope-review.md` |
| `contractor-ops-reports` | `phase-a8-reporting-dashboard-scope-reconciliation.md`; `phase-a8-contractor-machinery-root-route-revalidation.md` |
| `contractor-payments` | `phase-a8-cash-contractor-financial-reference-review.md` |
| `contractors` | `phase-a8-contractor-machinery-root-route-revalidation.md`; `phase-a8-upload-and-nested-resource-security-review.md` |
| `contracts` | `phase-a8-contracts-claims-supply-settlement-scope-review.md` |
| `employee-wallet` | `phase-a8-employee-wallet-transfer-scope-review.md`; `phase-a8-employee-financial-profile-reimbursement-review.md` |
| `employees` | `phase-a8-employee-directory-bulk-scope-review.md`; `phase-a8-employee-payroll-assignment-nested-route-review.md`; `phase-a8-employee-financial-nested-write-review.md`; upload review |
| `expenses` | `phase-a8-expense-asset-reference-security-review.md`; `phase-a8-reports-expenses-fuel-timesheets-review.md` (dashboard and upload included) |
| `fuel-containers` | `phase-a8-fuel-usage-container-scope-review.md` |
| `fuel-transactions` | `phase-a8-fuel-supplies-settlements-security-review.md`; `phase-a8-fuel-usage-container-scope-review.md` |
| `fuel-usage` | `phase-a8-fuel-usage-container-scope-review.md`; `phase-a8-fuel-supplies-settlements-security-review.md` |
| `inventory` | `phase-a8-inventory-api-scope-revalidation.md`; `phase-a8-inventory-master-stock-ledger-security-review.md` |
| `leave-types` | `phase-a8-attendance-timesheets-leave-types-security-review.md`; `phase-a8-user-directory-permission-admin-review.md` |
| `loans` | `phase-a8-attendance-payroll-loans-wallet-security-review.md` (current route tree/service revalidation) |
| `machinery-supplies` | `phase-a8-fuel-supplies-settlements-security-review.md`; `phase-a8-contracts-claims-supply-settlement-scope-review.md` |
| `machinery` | `phase-a8-machinery-nested-service-boundary-review.md`; `phase-a8-contractor-machinery-root-route-revalidation.md`; prior asset/machinery reviews |
| `maintenance` | `phase-a8-maintenance-lifecycle-review.md`; `phase-a8-assets-machinery-maintenance-security-review.md` |
| `payment-authorizations` | `phase-a8-payment-authorizations-and-settings-security-review.md` |
| `payroll` | `phase-a8-payroll-lifecycle-and-export-scope-review.md` (all 12 current handlers mapped) |
| `project-cost` | `phase-a8-reporting-dashboard-scope-reconciliation.md`; `phase-a8-reports-expenses-fuel-timesheets-review.md` |
| `settings` | `phase-a8-payment-authorizations-and-settings-security-review.md` (root/logo routes); `phase-a8-appsettings-import-rehearsal-disposition.md` |
| `sync` | `phase-a8-sync-auth-backup-security-review.md` |
| `timesheets` | `phase-a8-attendance-timesheets-leave-types-security-review.md` (all five current handlers mapped); reporting review |
| `users` | `phase-a8-user-directory-permission-admin-review.md`; `phase-a8-record-access-and-user-admin-security-review.md` |
| `wallets` | `phase-a8-company-wallet-assignment-scope-review.md`; `phase-a8-employee-wallet-transfer-scope-review.md` |

## 3. Coverage gaps still open

- This is a directory-family index, not proof that every nested route or imported service has been reviewed. The supporting artifacts are targeted and list exact file paths.
- The remaining reconciliation must walk each route family's nested tree and enumerate frontend consumers and imported service entry points against the source review.
- Any top-level route added after this inventory must be added to the map and reviewed before A8 approval.
- Existing positive controls and test evidence must remain distinguished from unreviewed paths; an evidence link alone does not imply route-level closure.

## 4. Disposition

The top-level route-family inventory has been mapped to Phase A8 evidence artifacts, including newly reviewed approval, asset-log, cash/contractor-financial, fuel-usage/container, maintenance, user-admin and payment-authorization paths. The nested-route/service-consumer reconciliation is still open; this inventory does not close A8.

No code, tests, migrations, workflows, databases or data were modified. No tests or CI were run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 5. Latest nested-route evidence additions

The following additional source revalidations are now linked to their route families:
- Machinery: `phase-a8-machinery-nested-service-boundary-review.md`.
- Contractor detail/ledger/lifecycle: `phase-a8-contractor-detail-ledger-service-review.md`.
- Employee financial nested writes and uploads: `phase-a8-employee-financial-nested-write-review.md`.
- Payroll and timesheet complete route trees: the payroll and attendance/timesheet review artifacts.
- Company wallet and employee-wallet transfer: the two wallet scope reviews.
- Fuel transaction route tree and machinery-supply service: `phase-a8-fuel-supplies-settlements-security-review.md`.
- Record access grants, BFF auth/middleware and legacy auth: the updated access/admin and legacy security artifacts.
- Expense dashboard/update references and asset dashboard: `phase-a8-expense-asset-reference-security-review.md`.

This inventory remains a route-family index, not an assertion that every imported service or frontend consumer is closed.


## 6. Employee and reporting review links added during final reconciliation

- Employee directory/profile/root and HR action review: `phase-a8-employee-directory-profile-security-review.md` (employee list, profile, bulk actions, payroll, reimbursements, salary history, assignments, dashboard, uploads and related services).
- Reporting/dashboard aggregate scope review: `phase-a8-reporting-dashboard-scope-reconciliation.md` (project-cost salary and machinery/timesheet intersection, contractor enrichment and machinery-supply consumption report).

These additions close the route-family-to-artifact index for the newly consolidated reviews only. Nested handler, imported service, frontend consumer and test execution evidence remain separate requirements. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Active frontend consumer/transport evidence

The targeted page-to-service and transport review is recorded in `phase-a8-frontend-consumer-transport-reconciliation.md`. It confirms active direct legacy API clients for employee, payroll, contract, contractor financial/compliance, machinery operations, assets/fuel, inventory, settings, sync and backup, alongside the wallet BFF/Rust adapter. This is a consumer-transport index, not a route-by-route parity certificate. The nested import graph and direct fetch calls outside service modules remain open.


## 8. Current frontend consumer evidence artifact

The route-family inventory now has a companion transport/consumer review: `phase-a8-frontend-consumer-transport-reconciliation.md`. It records page-level imports, service-client route bases, the BFF Rust prefix registry, the 13-test Playwright scope and remaining legacy-screen browser gaps. This supplements, but does not replace, nested route and method-level source review.
