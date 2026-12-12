# A8 — Consolidated Phase A blocker matrix (current evidence)

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Branch: `phase2a/contractor-contract-management`  
Evidence documentation head before this matrix: `377c344e01997c8a0ac0ff013a302d9ba1752df4`  
Code baseline used by the existing A8 package: `96bc06b107fb18921c5fef343bb13167606d8e8c`

## 1. Decision

**A8: HOLD / NOT APPROVED. Phase B: FROZEN.**

This matrix consolidates source findings from the Phase A documentation passes. It is not an implementation sign-off. Recent GitHub fetches inspected source and test files, but did not execute tests or CI. No application code, tests, migrations, workflows or databases were modified.

## 2. Priority blocker matrix

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | BFF session | BFF refresh response exposes legacy JWT in JSON `token` field despite HttpOnly-only session model. | Remove JSON token; retain HttpOnly cookie; add non-disclosure regression test. |
| P0 | Record access grants | Grant GET exposes grant metadata for arbitrary entity IDs with only expenses:view; DELETE can revoke any grant ID with expenses:edit and no record-owner/manage check; grantee company/project eligibility not validated. | Enforce entity-specific scope/authority on read/create/revoke; bind recipient to allowed company/project; atomic grant + audit. |
| P0 | Employee directory/actions | `/employees/list` returns global employee data without employee scope; bulk action mutates arbitrary IDs without scope; employee upload accepts employeeId without scoped lookup and stores public ID images. | Scope list/bulk IDs; transactional per-record audit; private identity-document storage and create/edit-specific scoped upload. |
| P0 | Payroll | Detail/nested routes (line edit, delete, employee payroll, adjustment delete, bulk approve, reconciliation, period expenses, allocations, audit, payments) accept IDs without employee/payroll scope. Line PATCH ignores URL payroll ID and edits by body lineId. | Add employee/payroll scope and parent-child binding to every route/service; preserve payroll financial transactionality. |
| P0 | Attendance/timesheets | Attendance create/bulk create can target employees without employee scope; day roster exposes global employee roster. Timesheet create/bulk/approve accept contractor/machinery/contract/rate IDs without complete scope. | Scope employee and relationship IDs; scope roster; bind timesheet approval to authorized row. |
| P0 | Contractor claims/settlements | Claim creation accepts contract/timesheet/schedule IDs without caller contract scope. Settlement apply checks contractor equality, not same project/company. Settlement DELETE does not pass expected URL claim ID to service. | Scope contract and all claim source rows; add tenant/project constraints; bind settlement to expected claim ID in transaction. |
| P0 | Inventory | Legacy inventory catalog, transactions, adjustments, balances, alerts and valuation rely on permissions without visible company/project scope; projectId optional but not validated; balances aggregate item/warehouse across projects. | Decide global/company/project stock model and enforce consistently in all reads/writes/balances. |
| P0 | Expense/asset references | Single expense POST lacks employee/contractor/wallet access checks present in bulk create; bulk misses paidByContractorId. Asset create/update accepts assignedToId without employee scope. | Align single/bulk validation; validate both contractor fields and wallet access; validate asset assignment. |
| P0 | Fuel/supplies | Fuel transaction create/update references not fully scoped; stock helpers lack tenant scope; supply/settlement services load IDs without scope; fuel update commits before settlement sync; supply report aggregate unscoped. | Service-level scope contracts; same-company/project validation; atomic source + settlement sync; scope report aggregate. |
| P1 | Loans/wallets | Loan create/edit/repayment and employee transfers lack visible employee/loan scope; manual repayment splits cash transaction, balance and wallet writes. Wallet list by employeeId and wallet assignment mutations lack employee scope; contractor advance contract/wallet refs not fully validated. | Add scope and relationship validation; atomic repayment; explicit wallet access and tenant rules. |
| P1 | Employee subresources | Assignment/contract/leave/document writes use URL employee ID without parent scope; leave PATCH updates leaveId without proving it belongs to URL employee. Salary-history POST and reimbursement POST also lack employee scope; reimbursement wallet lacks wallet authorization. | Scoped parent/child validation and wallet access; atomic audit. |
| P1 | Asset/machinery maintenance | Assignment/daily-log contractor/contract references are not all scoped; asset-log create does not scope asset/operator; maintenance create splits record/status/audit; driver-ID upload does not scope machineryId. | Validate same-company/project references; scope child services; transactional maintenance/audit; private ID uploads. |
| P1 | Settings | Settings GET returns full AppSettings without auth; logo upload accepts SVG and trusts declared MIME/client extension into public uploads. | Public-safe projection or protected read; safe image-only upload and server-generated extension; link/cleanup lifecycle. |
| P1 | Legacy sync | Process-local lock, whole-table local-to-Neon upserts without tenant/conflict policy; partial failures still mark done and advance sync timestamp. | Disable or maintenance-gate sync; durable lock, dry-run diff, tenant mapping, conflict policy and fail-closed progress. |
| P1 | Auth/admin | Legacy logout reports success if Rust revocation fails; BFF admin compensation lacks durable repair state; user permission overrides lack visible audit. | Observable revocation/retry; durable reconciliation queue/status; audit permission changes. |
| P1 | Operational backup | Next API backup is SQLite-only; PostgreSQL depends on separate native scripts; offsite storage/key recovery and RPO/RTO remain open. | Keep DB-specific runbooks clear; complete offsite encryption/key recovery, RPO/RTO and production-sized restore drill. |
| P1 | Reporting | Project-cost summary salary query lacks employee scope; contractor dashboard/machinery contractor-summary enrichments unscoped; work-hours contractor/rate enrichment; supply consumption aggregate. | Apply same scopes to enrichment and aggregate queries; cross-company totals tests. |
| P2 | Payment authorization | Revoke and audit are separate writes; update audit not visible; mutation after scoped pre-check can race. | Atomic mutation+audit and in-transaction revalidation. |
| P2 | Project/settings data migration | Supplied `custom.db` has no AppSettings rows and no Project table/rows; populated-source rehearsal/profiling impossible. | Obtain sanitized populated source export; rehearse importer and read-only project mapping before any migration. |
| P2 | CI provenance | No same-head code CI attached to current documentation evidence head. Historical Rust validation on code commit `6887aa5` failed two claim fixture tests; backup/restore skipped. | Identify authoritative code head and run required Rust, frontend, browser and backup/restore workflows on that exact code head. |
| P2 | Finance policy | COA role conflicts, payable mapping, depreciation normal balance and historical as-of limitations remain source findings. | Finance owner decisions; posting/reversal/replay/concurrency acceptance evidence. |
| P2 | Disaster recovery | Historical scratch restore evidence exists, but operational DR requirements are incomplete. | Approve offsite encryption, key recovery, RPO/RTO, installation window and representative restore drill. |

## 3. Positive controls that must be preserved

- Rust/BFF session separation, explicit identity mapping, live-session checks and fail-closed legacy middleware.
- Employee/contractor/machinery/expense scopes in routes where present; restricted-WATCHER negative tests.
- Contractor contract scope, rate snapshots, variation approval and contract deletion guards.
- Claim postedAt exactly-once, FIFO advance recovery, ledger sign conventions, compensating reversals, retention release caps and payment history.
- Payroll approval/payment separation, chronological partial-payment allocation, wallet/accounting transactionality, dry-run reconciliation and no-double-post behavior.
- Inventory negative-stock prohibition, stock-ledger idempotency/reversal, moving-average valuation and supply/fuel settlement snapshots.
- Expense bulk atomicity, company-wallet reversals, payroll-generated expense deletion guards.
- Upload size/type controls and Sharp re-encoding, while replacing public storage for identity documents.
- Native PostgreSQL backup/restore scripts and guard-rollback behavior; SQLite backup must not be represented as PostgreSQL backup.

## 4. Evidence still required before A8 approval

1. Resolve the historical audit's old Section 127 approval statement in favor of the current explicit HOLD, and obtain a fresh owner approval only after review.
2. Decide whether to retain, isolate or revert the pre-existing B1 migration 0038, integration test and workflow artifacts. Do not execute them while frozen.
3. Establish the authoritative code head and attach same-head Rust/PostgreSQL, frontend and browser checks; the documentation-only commits are not code CI.
4. Obtain populated sanitized legacy source export for AppSettings and project-string rehearsal; the uploaded `custom.db` is empty and is not the final ERP database.
5. Obtain finance-owner COA/account-role decisions and accounting acceptance tests.
6. Complete schema-accurate company/project relationship inventory and adversarial cross-tenant tests.
7. Complete operational DR requirements and representative recovery evidence.
8. Reconcile every legacy frontend consumer with Rust parity and preserve legacy routes until endpoint-level cutover acceptance.

## 5. Explicit freeze

Until a separate explicit owner approval:
- Do not apply migration 0038 or modify B1/B2–B7.
- Do not modify application code, tests, migrations or workflows as Phase B remediation.
- Do not run production/legacy imports, perform backfills, deploy, merge or cut over frontend consumers.
- Do not treat documentation commits, source inspection or historical CI as current-head code verification.

**Final disposition: A8 HOLD / NOT APPROVED. Phase B FROZEN.**


## 6. Additional approval-queue and asset-log findings (subsequent source pass)

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Generic approvals | Combined approval queue GET queries all configured entity models by approval status without entity-specific record scope; a user with one approve permission can see unrelated company/project approval records. Individual and bulk approve/reject load and mutate records by ID only after permission checks. | Filter entities by the caller's corresponding approve permission; apply entity-specific list scope to queue/count; scope and revalidate individual/bulk records inside transaction; bind claim posting to authorized claim scope. |
| P1 | Asset logs | Create accepts assetId/operatorId without visible asset/employee scope; update accepts operatorId without employee scope; create/update audit writes are separate from mutations. | Validate asset and operator relationships under scope; make mutation and audit atomic; add cross-company/project and rollback tests. |

Evidence: [A8 approvals and asset-log security review](./phase-a8-approvals-asset-log-security-review.md). Source/test files were inspected, tests were not executed, and no runtime changes or CI occurred. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 7. Cash transaction and contractor financial relationship findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Cash transaction create | Employee and company-wallet IDs are passed to wallet service without visible caller scope; audit is written after financial transaction commits. | Scope employee/wallet, atomically write audit, revalidate in transaction. |
| P0 | Contractor advances/payments | Contractor ID is scoped, but contract, wallet and payment-authorizer relationships are not visibly validated against same contractor/company/project; services re-read IDs without caller scope. | Validate all related IDs at transaction boundary; pass actor scope into services; bind idempotency replay to contractor/tenant. |
| P1 | Cash allocation query | Payroll advance allocation aggregation is global, although response maps only scoped transaction IDs. | Restrict groupBy to scoped advance IDs. |

Evidence: [A8 cash and contractor financial reference review](./phase-a8-cash-contractor-financial-reference-review.md). Tests were inspected, not executed; no runtime changes or CI occurred. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 8. Maintenance lifecycle findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Maintenance | Create, asset status update and audit are separate writes; update/delete and audit are separate after a scoped precheck; service-type edits do not visibly synchronize asset status. No dedicated API tests found in inspected directory. | Transactionally bind maintenance record, asset status and audit; revalidate scope in transaction; define status transitions and add adversarial tests. |

Evidence: [A8 maintenance lifecycle review](./phase-a8-maintenance-lifecycle-review.md). Source inspection only; no tests or CI. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 9. Fuel usage and container scope findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Fuel usage create/bulk | Single/bulk create accept contractor, machinery and container IDs without visible caller scope or same-company/project validation; single create accepts linkedExpenseId without expense scope. | Scope and relationship-check every referenced ID; revalidate inside stock transaction. |
| P1 | Fuel audit and parity | Single/bulk audit writes happen after stock/usage transaction; bulk has no visible billable-settlement path. | Make audit atomic; decide and test billable bulk parity. |
| P1 | Fuel container selector | `content:fuel-containers` bypasses asset and fuel transaction scopes and returns global container/stock data. | Explicitly designate as privileged global reference permission or enforce company/project scope. |

Evidence: [A8 fuel usage and container scope review](./phase-a8-fuel-usage-container-scope-review.md). Source/test files inspected; tests not executed. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 10. User directory and permission administration findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | User directory and permission administration | users:view returns global users/permission assignments without visible company scope; permission override target user is not scoped; grants/revocations lack visible audit and durable Rust/Prisma reconciliation; delegation ceilings are undefined. | Define platform-global vs company-scoped identity; enforce target-admin scope and delegated privilege ceiling; audit every change; durable sync reconciliation and adversarial tests. |
| P1 | Leave-type catalog | Leave types are global reference data; ownership policy is not explicit. | Confirm global catalog or add company-scoped ownership. |

Evidence: [A8 user directory and permission admin review](./phase-a8-user-directory-permission-admin-review.md). Source inspection only; no tests or CI. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 11. Payment-authorization audit and mutation-boundary findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Payment authorizations | Create and update lack visible audit events; revoke and audit are separate writes; update/revoke scope checks occur before, not within, the mutation transaction. | Audit create/update/revoke atomically; revalidate contractor scope in transaction; add lifecycle and audit rollback tests. |

Evidence: [A8 payment-authorizations and settings security review](./phase-a8-payment-authorizations-and-settings-security-review.md). Source inspection only; no tests or CI. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 12. Top-level route-family inventory status

The [top-level API route inventory](./phase-a8-top-level-api-route-inventory.md) now maps every current `src/app/api` top-level route family to one or more Phase A8 evidence artifacts. This is a navigation/completeness aid only. Nested-route, imported-service and frontend-consumer reconciliation remains open; it does not close any individual finding or establish exhaustive coverage. The root `GET /api` route returns only a static greeting. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 13. Adversarial test-gap matrix

The [A8 adversarial test-gap matrix](./phase-a8-adversarial-test-gap-matrix.md) now defines the required P0 cross-tenant access tests, P1 transaction/audit rollback and lifecycle tests, privacy/policy cases, and evidence requirements. This is test design only; implementation and execution remain unauthorized while Phase B is frozen. A8 remains HOLD / NOT APPROVED.


## 14. Residual nested-route and service-caller reconciliation

The top-level route-family map is complete as an index, but nested coverage is not. Explicit remaining items include:
- Inventory transaction route inventory is reconciled: `inventory/transactions/[id]` contains only the reviewed `actions/route.ts`; no separate `[id]/route.ts` detail handler exists. The action handler's scope gap remains documented.
- Full machinery-supply/install/reversal/settlement service caller graph and report aggregates.
- Remaining payroll/HR service methods and route callers outside the exact functions recorded in the payroll review.
- Remaining employee nested resources and all upload-serving/private-download paths.
- Remaining frontend consumer and legacy-test parity mapping for endpoints that still call direct Next.js APIs.

Earlier fuel transaction financial-summary scope evidence and later fuel-usage summary enrichment findings refer to distinct routes and must not be conflated. See Section 54 of the A8 package for the chronology and distinction. These open items keep A8 on HOLD; no Phase B work is authorized.


## 15. Machinery-supply service caller and lifecycle findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Machinery supplies | All route/service operations lack actor company/project scope; issue accepts item/warehouse/machinery/contractor/project IDs without tenant validation; pending settlements and consumption report aggregate globally; settlement apply checks contractor equality only. | Add actor scope contracts to every service method; validate all relationships under one company/project; scope list/detail/installations/settlements/reports; add cross-tenant tests. |
| P1 | Supply reversal | Stock ledger reversal and supply/settlement finalization run in separate transactions; failure can leave a split state. | Design atomic orchestration or durable compensating state with concurrency/failure-injection tests. |
| P1 | Supply idempotency | Replay lookup returns supply by stock transaction idempotency key before tenant/actor binding. | Bind replay key to tenant/actor and request/resource identity. |

Evidence: [A8 fuel, supplies, settlements and contractor payment review](./phase-a8-fuel-supplies-settlements-security-review.md), Section 9. Source/test inspection only; no tests or CI. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 16. Machinery nested service-boundary findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Machinery assignments/daily logs | Assignment create/update accept contractor/contract IDs without full same-company/project scope; daily-log contract ID is existence-only on create and unvalidated on update. | Validate contractor/contract against scoped machine and active assignment/project; revalidate in service transaction. |
| P1 | Machinery log/downtime services | Assignment/log/downtime services accept IDs without actor scope; route prechecks reduce direct exposure but leave service-call and TOCTOU gaps. Downtime service has no visible audit events. | Add scope context and in-transaction parent/child binding; define atomic audit policy; add direct service-call and rollback tests. |

Evidence: [A8 machinery nested service-boundary review](./phase-a8-machinery-nested-service-boundary-review.md). Tests inspected, not executed. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 17. Contractor-claim service and nested-route findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Claim creation/lifecycle | Claim POST does not scope contract/timesheet IDs; service checks occur outside create transaction; lifecycle services accept claim ID without actor scope. | Scope contract, timesheets and schedule items; pass actor scope to services; revalidate inside transaction for create and every transition. |
| P0 | Supply settlement detach/apply | DELETE does not bind settlement to URL claim ID; apply checks contractor equality but not company/project relationship. | Pass expected claimId to service and enforce settlement source company/project match inside transaction. |
| P1 | Claim tests | No dedicated claim service/API test file found in inspected test directories. | Add direct service, cross-tenant, project mismatch, concurrent apply/post/reverse and exactly-once acceptance tests. |

Evidence: [A8 contracts, claims and supply-settlement review](./phase-a8-contracts-claims-supply-settlement-scope-review.md), Section 8. Source/test inspection only; no tests or CI. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 18. Employee payroll and assignment nested-route findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Employee payroll | Employee payroll GET is unscoped; POST accepts body payrollId without verifying URL employee binding or employee scope; HR approve/revert services mutate payroll by ID only. | Scope employee and payroll, enforce payroll.employeeId === URL employee ID, revalidate in service transaction; add foreign-ID tests. |
| P1 | Employee assignment | Assignment POST does not scope-check URL employee before create; project is free text without registered project ownership validation. | Scope parent employee; define and validate project reference policy. |
| P1 | Employee financial summary/statement | Routes scope-check employee, but HR service methods accept employeeId without actor scope and reload financial rows by ID. | Add service-level scope context/revalidation and direct-service isolation tests. |

Evidence: [A8 employee payroll and assignment nested-route review](./phase-a8-employee-payroll-assignment-nested-route-review.md). Tests inspected, not executed. A8 remains HOLD / NOT APPROVED; Phase B remains FROZEN.


## 19. Project-cost summary employee and machinery scope findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Project-cost salary summary | Employee query returns all employee IDs/names/salary/status/hire dates without employee scope. | Scope employee rows; ensure accrued and paid salary aggregates use the same employee/company/project visibility. |
| P0 | Project-cost machinery summary | Approved timesheet query uses timesheet scope but is not restricted to the already scoped machinery IDs, so broader timesheet scope can contribute foreign machinery cost totals and contractor names. | Add scoped machinery ID predicate to timesheet query and verify all related report dimensions share compatible scope. |

Evidence: [A8 reporting/dashboard scope reconciliation](./phase-a8-reporting-dashboard-scope-reconciliation.md), Section 9. Existing tests cover arithmetic/reconciliation, not cross-tenant isolation. Tests were inspected, not executed.


## 20. Contractor detail, ledger and lifecycle service findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Contractor detail update | Scoped precheck, then update and audit as separate writes. | Revalidate in transaction and atomically commit update/audit. |
| P1 | Compliance/ledger/outstanding services | User-facing routes scope-check contractor, but services accept contractorId only and do not carry actor scope. | Distinguish trusted internal service entry points from scoped user-facing methods; revalidate scope at service boundary. |
| P1 | Contractor lifecycle | Prior status check occurs before transaction; concurrent lifecycle requests can pass stale checks and overwrite. | Conditional transition/in-transaction status compare and audit atomicity; add concurrency test. |

Evidence: [A8 contractor detail and ledger service review](./phase-a8-contractor-detail-ledger-service-review.md). Existing tests cover financial lifecycle and some concurrency, but not these specific boundary/race cases.


## 21. Contract/rate/variation route-tree disposition

The contract root, detail, rates, rate approval and variation routes were all fetched and inspected. Positive controls: contract/contractor scope, nested child-to-parent binding, transactional audit for rate/variation operations, effective-dated rate history and timesheet snapshot preservation; contract API tests cover approval and deletion guards. No material cross-tenant bypass was found in these handlers. Remaining P2 hardening is in-transaction scope/status revalidation for concurrent permission or lifecycle changes. See Section 9 of the contracts/claims review. This is positive evidence, not a new P0/P1 blocker.


## 22. Timesheet route-tree scope and audit findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Timesheet approve | Per-ID approve handler loads/updates by ID without timesheet scope; a user with approve permission can approve a foreign row. | Apply timesheet scope and revalidate inside transaction; bind audit/status atomically. |
| P0 | Timesheet create/bulk/update | Single/bulk create and update accept contractor/machinery/contract IDs without caller scope or same-company/project validation. | Scope-check every reference and enforce contract/contractor/machinery relationship inside transaction. |
| P1 | Timesheet audit | Bulk audit is after row transaction; update audit is separate; delete audit occurs before separate delete. | Make each mutation and audit atomic; add failure injection. |

Positive control: list/monthly-summary scopes, approved-record edit/delete guards and effective-dated rate snapshots are documented in the attendance/timesheet review. Existing tests do not cover the new adversarial cases.


## 23. Attendance employee-scope findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Attendance create/bulk | New attendance rows can be created for employee IDs without employee scope; bulk only blocks foreign IDs when a conflicting attendance row already exists. | Scope-check every employee ID before single/bulk create and revalidate inside transaction. |
| P0 | Attendance day roster | Day roster loads all employees without employee scope and returns PII/work schedule, counting foreign employees as unmarked. | Apply employee scope to roster and summary; ensure employee and attendance scopes align. |
| P1 | Attendance audit/recalc | Payroll recalculation is best-effort after attendance commit; attendance routes show no audit event. | Confirm HR audit policy; make recalculation failures observable/retryable without changing attendance commit semantics. |

Evidence: [A8 attendance, timesheets and leave-types review](./phase-a8-attendance-timesheets-leave-types-security-review.md), Section 9. Existing tests cover existing-row overwrite denial, not foreign employee creation or roster isolation.


## 24. Loan route and repayment transaction findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Loan create/edit/repayment | Loan create employeeId is not employee-scoped; loan PATCH and repayment target loanId without loan/employee scope. | Scope employee/loan before all actions and revalidate in service transaction. |
| P0 | Loan repayment | Cash repayment row, loan balance/status and wallet recompute are separate writes; no visible repayment audit; cash transaction employeeId/loan employeeId relation is not revalidated in approval. | Atomically post repayment + loan + wallet + audit; enforce employee/loan relationship; add failure/replay tests. |
| P1 | Loan audit | Pending loan creation has no visible audit; approved loan audit and wallet recompute occur after transaction. | Define and atomically audit pending/approved loan lifecycle; make wallet recompute durable/observable. |

Evidence: [A8 attendance, payroll, loans and wallet review](./phase-a8-attendance-payroll-loans-wallet-security-review.md), Section 10. Existing tests cover basic repayment and approval behavior, not foreign IDs or failure injection.


## 25. Company-wallet assignment and tenant findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Wallet employee selector | `GET /wallets?employeeId` returns active wallets for arbitrary employeeId without employee scope. | Scope-check employee and ensure wallet results match caller's employee visibility. |
| P0 | Wallet assignment access | listForUser/hasUserAccess ignore walletEmployee assignments; no user assignment means universal access even when employee assignment list is restricted. | Define employee vs user assignment semantics and enforce consistently across all wallet endpoints. |
| P1 | Wallet create/update | employeeIds/userIds assignments are created/replaced without company/tenant membership validation. | Validate each assigned employee/user under wallet manager's company scope. |
| P1 | Wallet tenant model | Global wallet queries and transfer have no explicit company ownership/same-company transfer rule. | Define wallet company ownership and prevent implicit cross-company transfers. |

Evidence: [A8 company-wallet assignment scope review](./phase-a8-company-wallet-assignment-scope-review.md). Existing tests cover ledger and balance behavior, not assignment authorization.


## 26. Employee-wallet transfer findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Employee-to-employee transfer | Transfer POST accepts from/to employee IDs without employee scope; service writes transfer/account/balance/audit as separate operations. | Scope both employees, enforce same-company/project policy, transact transfer/account/balance/audit together. |
| P0 | Employee-to-company wallet bridge | No employee scope or wallet hasUserAccess/active check; service loads both IDs directly; force flag can overdraw; audit after commit. | Scope employee, validate wallet access and active state, restrict force permission, atomically audit. |

Evidence: [A8 employee-wallet transfer scope review](./phase-a8-employee-wallet-transfer-scope-review.md). Existing tests cover normal and force transfers but not foreign employee/wallet access.


## 27. Fuel-transaction route-tree findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Fuel transaction create/update | Create accepts asset/container/destination/contractor/machinery IDs without caller scope; update accepts replacement IDs without scope or relationship validation. | Scope-check all references and enforce same-company/project relationship in transaction. |
| P0 | Fuel stock single-container lookup | `/fuel-transactions/stock?containerId` loads asset by ID only. | Apply asset scope before returning container metadata or stock. |
| P1 | Fuel settlement synchronization | Update commits transaction/FuelUsage, then synchronizes settlement after commit; failure can leave inconsistent state. | Atomically coordinate source, usage and settlement or durable retry/outbox state. |
| P1 | Fuel create audit/wallet | Create audit is after commit; optional purchase walletId needs wallet access validation. | Atomic audit and explicit wallet authorization/active-state check. |

Evidence: [A8 fuel, supplies, settlements and contractor payment review](./phase-a8-fuel-supplies-settlements-security-review.md), Section 10. Existing tests cover stock and billing invariants, not foreign references or settlement-sync failure.


## 28. Asset dashboard positive-scope confirmation

The current asset dashboard source independently applies asset, maintenance and fuel-transaction scopes to its counts and aggregates. Asset detail resolves its parent under asset scope. Preserve these positive controls; child maintenance/log/fuel relation integrity remains a schema-level tenant invariant. Existing assignedToId and asset audit-atomicity blockers remain unchanged.


## 29. Employee financial nested-write findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Reimbursement POST | Target employee is loaded by ID only; walletId is passed to deduction without visible caller wallet access check. | Scope employee, validate expense IDs and wallet access/company/active state, keep payment/ledger/audit atomic. |
| P0 | Salary-history POST | URL employeeId is passed to ID-only salary service without employee scope. | Scope employee and pass actor scope into salary-change service transaction. |
| P1 | Employee contract/document uploads | Existing employee upload routes do not scope-check parent employee and write into public employee upload storage. | Scoped parent + edit/manage permission; private authenticated document storage and downloads. |
| P1 | Leave approval | leaveId is updated by ID without proving it belongs to URL employeeId; audit may be attributed to another employee. | Bind child to parent and revalidate in transaction. |

Evidence: [A8 employee financial nested-write review](./phase-a8-employee-financial-nested-write-review.md). Existing tests cover reimbursement GET isolation, not POST target/wallet scope.


## 30. Payroll route-tree scope findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Payroll nested routes | Line edit/delete, allocations, audit, payment history/payment, adjustment delete lack employee/payroll scope; PATCH ignores URL payroll ID and edits by body lineId. | Scope payroll and employee on every nested read/write; bind line to URL payroll; revalidate inside HR service transaction. |
| P0 | Payroll bulk approval/reconciliation | Bulk approve queries all DRAFT payrolls globally; reconciliation with no IDs can mutate all eligible payrolls. | Apply employee scope and authorized payroll ID set before service calls; dry-run/actual reconcile same scope. |
| P0 | Payroll period-expenses | Arbitrary employeeId reaches ID-only expense total service. | Scope employee and expense rows; test foreign employee ID. |
| P1 | Payroll adjustment create | POST accepts employeeId without employee scope. | Scope employee and revalidate in create adjustment transaction. |

Positive controls: payroll list/create/export/summary/adjustment list scope employee IDs; approval/payment separation and financial invariants are covered by existing tests.


## 31. Settings and logo-upload current-source findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Settings GET | Unauthenticated endpoint returns full AppSettings record including company contact/tax data and signup control. | Define public-safe settings projection; protect admin fields behind settings permission. |
| P1 | Settings PUT | No visible audit event for settings mutation. | Audit settings changes with actor and changed-field receipt. |
| P1 | Logo upload | Accepts SVG, trusts client MIME/extension and stores original bytes in public uploads. | Restrict to safe raster formats or sanitize/encode server-side; server-generated extension; lifecycle/cleanup; test content sniffing. |

Evidence: [A8 payment-authorizations and settings security review](./phase-a8-payment-authorizations-and-settings-security-review.md), Section 8. No dedicated settings API tests found.


## 32. Legacy sync worker current-source findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Sync fail-closed semantics | Per-row errors still yield table status done and overall success true; lastSyncTimestamp advances despite failures, potentially skipping failed rows. | Fail closed or persist row-level retry cursor; advance watermark only when every row is accounted for. |
| P1 | Sync lock/tenant policy | Process-local lock only; full-table fallback on updatedAt query failure; whole-table primary-key upserts without tenant mapping/conflict/source-of-truth policy; identity/permission/audit tables included. | Durable distributed lock; no silent full-table fallback; dry-run diff, explicit tenant mapping and conflict policy; separate identity/permission reconciliation. |

Evidence: [A8 sync, auth and backup security review](./phase-a8-sync-auth-backup-security-review.md), Section 7. Sync was not executed.


## 33. BFF auth/admin route revalidation

The BFF catch-all preserves Rust-vs-legacy credential separation and forwards refresh credentials only to Rust auth endpoints. The refresh route still returns the legacy JWT in JSON, a P0 token-exposure blocker. BFF admin user PATCH performs best-effort legacy compensation without durable reconciliation or visible audit. BFF logout correctly returns non-success when Rust revocation fails; keep this distinct from the separate legacy logout finding. See Section 7 of the legacy security disposition.


## 34. Legacy auth logout current-source finding

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Legacy logout | Rust logout is fire-and-forget; non-2xx/network failure is ignored; local cookies cleared and success:true returned. | Propagate revocation failure or persist a durable retry/reconciliation state; do not report success while canonical session may remain live. |

Positive controls: login delegates to Rust, legacy compatibility JWT stays HttpOnly, auth/me validates Rust session and legacy registration is disabled. Distinguish this legacy logout route from BFF logout.


## 35. Backup engine positive-control confirmation

Current Next backup source is SQLite-only and explicitly rejects PostgreSQL; PostgreSQL uses native Rust backup scripts. SQLite path has ADMIN-only controls, password re-authentication for restore, online snapshot, checksum manifest, integrity/FK verification, atomic publication and symlink-safe restore validation. Preserve this separation. Offsite encrypted storage/key recovery, RPO/RTO and representative production-sized PostgreSQL restore remain open operational blockers.


## 36. BFF legacy-fallback authentication mismatch

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | BFF legacy fallback | BFF strips Cookie and forwards legacy JWT as Authorization Bearer; production getAuthenticatedUser reads only legacy cookie and only parses Authorization in test-only branch. Legacy fallback requests therefore appear unauthenticated. | Align trusted BFF-to-legacy auth transport while preserving canonical Rust session, identity mapping, designated company and company-wide project checks; add end-to-end proxy tests. |

This is source-level evidence, not runtime reproduction. Do not weaken auth by accepting arbitrary bearer tokens without Rust session validation.


## 37. Expense update reference-scope extension

The single-expense employee/contractor/wallet reference-scope gap also applies to `PUT /expenses/[id]`: the existing expense is scoped and update/audit/wallet ledger changes are transactional, but replacement paidById/paidToId/contractor IDs/walletId are not visibly scope-checked. Apply identical reference validation to both POST and PUT. Expense dashboard aggregate/list scope is a positive control.


## 38. Current P0/P1 blocker summary (supersedes the initial table in Section 2)

This summary incorporates all later source revalidations through Section 37. Supporting artifacts contain exact paths, blob SHAs, positive controls and test gaps.

### P0 — must be resolved before A8 approval

| Domain | Current blocker |
|---|---|
| BFF/auth | Refresh exposes legacy JWT in JSON; BFF strips Cookie but forwards Bearer while production legacy middleware reads cookie only, breaking legacy fallback authentication. |
| Record-access grants | Grant GET is not entity-scoped; revoke accepts arbitrary grant ID; recipient company/project membership is not validated. |
| Generic approvals | Combined queue is globally unscoped; single/bulk approval mutates by ID without entity record scope. |
| Employee/attendance | Employee picker and bulk action are unscoped; attendance single/bulk can create for foreign employee; day roster exposes global employee PII/work schedules. |
| Payroll | Nested line/allocations/audit/payment/adjustment routes lack payroll/employee scope; line PATCH ignores URL payroll ID; bulk approval/reconciliation can target global payrolls. |
| Timesheets | Single/bulk create accepts unscoped contractor/machinery/contract IDs; per-ID approval is unscoped; update accepts foreign replacement references. |
| Claims/settlements | Claim create and lifecycle services lack actor scope; settlement delete is not bound to URL claim; settlement apply checks contractor but not company/project. |
| Inventory | Catalog, transactions, adjustments, balances, alerts and valuation lack consistent company/project scope; stock ownership model is undefined. |
| Expenses/assets | Expense POST and PUT accept unscoped employee/contractor/wallet references; asset assignment accepts unscoped employee ID. |
| Fuel | Fuel transaction and fuel usage create/update accept unscoped asset/container/contractor/machinery references; stock-by-container lookup is ID-only. |
| Machinery supplies | All service routes lack actor scope; foreign item/warehouse/machinery/contractor/project references accepted; reports/settlements global; reversal split across transactions. |
| Cash/loans/wallets | Cash transaction and loan actions accept foreign employee/loan IDs; employee-wallet transfers lack employee scope; company-wallet employee list/access ignores employee assignment constraints. |
| Project-cost summary | Employee salary query is global; machinery cost timesheets are not intersected with scoped machinery IDs. |
| Settings | Unauthenticated settings GET returns full AppSettings, including company/tax/contact and signup fields. |

### P1 — required before production/tenant cutover

| Domain | Current blocker |
|---|---|
| Uploads | Employee/contractor/machinery identity/contract files are stored publicly; parent scope and private download authorization are incomplete; SVG logo upload is unsafe. |
| Financial audit/atomicity | Several asset/maintenance/fuel/cash/loan/payment-authorization mutations separate audit from state changes; failed operations can leave partial or unaudited records. |
| Service boundaries | Contractor, machinery, claim, employee financial and wallet services often accept IDs without actor scope; route prechecks leave direct-call/TOCTOU gaps. |
| Sync | Process-local lock, full-table fallback, false success on row failures and watermark advance despite failed rows; no tenant/conflict policy. |
| User administration | Global user listing and target permission changes lack tenant boundary/audit/durable Rust-Prisma reconciliation/delegation ceilings. |
| Legacy logout | Rust revocation is fire-and-forget while endpoint reports success. |
| Maintenance/contractor lifecycle | Non-atomic audit and pre-transaction lifecycle checks permit inconsistent state/races. |
| Payment authorizations | Create/update lack audit; revoke and audit separate; no in-transaction scope revalidation. |
| Disaster recovery | Offsite encryption/key recovery, RPO/RTO and representative production-sized restore remain incomplete. |

### Evidence status

- All findings above are source-level. Targeted tests were inspected but not executed; no test result is claimed.
- No application code, tests, migrations, workflows, database or data were changed. No CI, migration rehearsal, import, deployment, merge or cutover was performed.
- Historical Rust CI failure on code commit `6887aa5` remains unresolved; no current code-head CI is established.
- Positive controls are listed in the supporting artifacts and must be preserved during any future remediation.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 28. Contractor advance, claim, payment and authorization findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Claim creation | Contract, timesheet and schedule-item IDs are loaded by ID without caller contract/employee scope; matching contract IDs alone do not establish caller visibility. | Scope every referenced row and enforce same contractor/company/project relationships inside transaction. |
| P0 | Advance/payment references | Contract IDs are not checked against selected contractor; wallet IDs are not checked against caller access at route/service boundary. | Validate contract ownership and wallet access/active state before financial writes. |
| P0 | Payment idempotency | Global Idempotency-Key lookup returns an existing payment before verifying it belongs to requested contractor or caller scope. | Bind key to safe replay principal + tenant + contractor + payload fingerprint and reauthorize existing result. |
| P1 | Claim service boundary | Mutating service functions reload claim by ID only and do not accept actor scope; route prechecks are not a service boundary. | Add actor/scope-aware service entry points and transactional revalidation. |
| P1 | Authorization/audit | Authorization create/update lack visible audit; revoke audit occurs after mutation; deduction removal has no visible audit. | Audit every lifecycle mutation atomically or via durable outbox. |
| P1 | Contractor profile | Contractor update and audit are separate writes. | Commit update and audit atomically. |

Evidence: [A8 contractor finance security review](./phase-a8-contractor-advance-claim-payment-security-review.md). Tests were not fully inspected or executed in this pass.


## 29. Contractor profile and nested-resource findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Contractor ID upload | Supplied contractorId is not resolved under contractor scope before writing to public contractor path. | Scope-check parent before file write, bind upload to parent record and use protected retrieval for sensitive IDs. |
| P1 | Profile and nested audit | Contractor update + audit are separate; contact/document/bank CRUD have no visible audit; bank verification audit is separate. | Define and atomically persist audit events or use durable outbox. |
| P1 | Document URL | Document PUT accepts arbitrary fileUrl. | Accept only validated owned upload references/private document IDs. |
| P1 | Nested resource TOCTOU | Parent and child-parent relationship are prechecked then child mutated by ID separately. | Revalidate parent-child relation in same transaction/write predicate. |
| P1 | Service boundary / PII | Ledger/outstanding/compliance services rely on route prechecks; contractor detail returns PII to contractors:view. | Scope-aware service entry points and role-based PII minimization. |

Evidence: [A8 contractor profile and nested-resource review](./phase-a8-contractor-profile-nested-resource-security-review.md). Tests were not opened or executed in this pass.


## 30. Fuel usage and container stock findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Fuel usage single/bulk create | contractorId, machineryId, containerId and linkedExpenseId are not scope-checked; bulk has no reference authorization. | Scope-check every referenced entity and validate company/project relationships inside stock transaction. |
| P0 | Fuel container content permission | content:fuel-containers bypasses asset and fuel transaction scope and returns global live stock balances. | Separate metadata from stock or apply normal asset/transaction scope. |
| P1 | Fuel usage update | Replacement contractor/machinery/expense references are not validated against caller scope/relationship. | Validate every changed reference inside update transaction. |
| P1 | Fuel usage summary | Machinery lookup derived from scoped usage is then queried without machinery scope. | Intersect with scoped machinery visibility. |
| P1 | Fuel usage audit | Create/update/bulk audit after commit; delete audit before delete transaction. | Atomic audit or durable outbox. |
| P1 | Bulk/summary semantics | Bulk endpoint has no billable settlement path; stock summary filter population differs from usage summary. | Define and test explicit behavior/metric semantics. |

Evidence: [A8 fuel usage and container scope review](./phase-a8-fuel-usage-container-scope-security-review.md). Tests were inspected by name, not run.


## 31. Contractor report and dashboard findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Contractor dashboard | Top contractor names are fetched by IDs derived from expense scope with no contractor scope. | Intersect IDs with contractor scope before resolving names. |
| P1 | Dashboard aggregates | Expenses, timesheets and fuel totals may cover broader scopes than visible contractors. | Define dashboard as global or portfolio-scoped; enforce consistent intersection. |
| P1 | Financial report | Machinery-scoped rows include assigned contractor names and expenses without contractor-scope intersection. | Enforce/verify machinery-to-contractor visibility invariant. |
| P1 | Report service boundary | Statement/ledger service functions accept contractorId after route-level scope check only. | Keep internal or pass authorized scope. |
| P2 | Date filters | Raw date strings and reversed windows are not uniformly validated. | Shared strict date-window validation. |

Evidence: [A8 contractor reports and dashboard scope review](./phase-a8-contractor-reports-dashboard-scope-review.md). Test bodies were not inspected or executed.


## 32. Machinery lifecycle and assignment findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Machinery contractor assignment | Create/edit/transfer accept contractorId without contractor scope. | Scope-check contractor and enforce company/project relation in transaction. |
| P0 | Assignment contract | Assignment edit accepts contractId without verifying it belongs to assignment contractor/machinery. | Validate contract ownership/scope on assignment create/edit. |
| P1 | Daily-log contract | Create checks contract existence only; update does not validate contractId. | Enforce machine-contract/contractor relationship in create/update. |
| P1 | Service boundaries | Assignment/log/downtime services load and mutate by child ID without actor scope. | Scope-aware service entry points and transactional parent-child revalidation. |
| P1 | Operational audit | Assignment/log/downtime mutations lack visible audit; bulk machinery status audit is non-atomic. | Transactional audit or durable outbox. |
| P0 | Driver-ID upload | Machinery upload lacks scoped parent lookup and stores sensitive images under public uploads. | Parent authorization and private authenticated document storage. |
| P1 | Rate content permission | content:machinery-rates bypass semantics need explicit proof of approved-reference-only scope. | Define permission contract and adversarially test. |

Evidence: [A8 machinery lifecycle and assignment review](./phase-a8-machinery-lifecycle-assignment-security-review.md). Tests were not opened or executed in this pass.


## 33. Assets and asset-log findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Asset-log create | assetId/operatorId are accepted without asset/operator scope checks. | Scope-check both references and tenant/project relationship inside create transaction. |
| P0 | Asset assignee | Asset create/update accepts assignedToId without employee/user scope. | Validate assignee membership and authorization. |
| P1 | Asset detail/list relations | Nested maintenance/log/fuel and linked expense rows lack their own scopes. | Apply child-specific and expense list scopes; minimize wallet fields. |
| P1 | Asset-log stats | Asset names are resolved from scoped log IDs without asset scope. | Intersect asset IDs with asset visibility. |
| P1 | Asset/asset-log audit | Several update/delete/create mutations and audit writes are separate operations. | Atomic audit or durable outbox. |
| P1 | Asset upload | Existing-asset upload authorization and private retrieval policy remain unclear. | Define create-vs-edit upload flow and protect documents. |
| P2 | Asset-log stats errors | Failed aggregates are silently replaced by zero/empty while success is returned. | Surface failure or explicit partial status. |

Evidence: [A8 assets and asset-log security review](./phase-a8-assets-asset-logs-security-review.md). Tests were not executed.


## 34. Inventory tenant and stock-ledger findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Inventory schema | InventoryCategory, InventoryItem, Warehouse, UnitOfMeasure, InventoryBalance and StockTransaction have no company/tenant ownership. | Decide global-vs-multi-company policy; final ERP needs company-scoped schema and composite relationship constraints. |
| P0 | Inventory API/services | Routes and service methods use global IDs and global list/stock/valuation/alert/reconcile queries; no actor company/project scope. | Enforce tenant/project scope at every API and service boundary. |
| P0 | Stock idempotency | Global key replay returns an existing transaction/transfer pair without actor/company/request binding. | Bind idempotency to tenant + principal + request fingerprint and reauthorize replay. |
| P1 | Project references | projectId is free-form, Warehouse.projectName free-form; no project FK or warehouse/project compatibility. | Use relational company-scoped project references. |
| P1 | Master-data references | Item category/UOM and category parent references are ID-only and not tenant-bound. | Add same-company composite FKs and scoped reference validation. |

Evidence: [A8 inventory tenant-scope review](./phase-a8-inventory-tenant-scope-security-review.md). Tests were inventoried by name, not run.


## 35. Expense and wallet-reference findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Single expense create/update | Employee, contractor and wallet references accepted without caller scope/access validation. | Validate every reference and wallet authorization before and inside transaction. |
| P1 | Bulk expense references | paidByContractorId omitted from contractor scope checks; access prechecks not transaction-bound. | Validate both contractor directions and revalidate at write boundary. |
| P1 | Purchase-expense helper | Shared helper can deduct caller-supplied company wallet without hasUserAccess. | Enforce wallet access/active status in shared helper transaction. |
| P1 | Expense attachments | Upload writes public original bytes, trusts declared MIME/extension and is not bound to an expense. | Private content-validated storage linked to scoped draft/record. |
| P1 | Employee wallet projection | Reconciliation after expense commit is best-effort and has no durable retry. | Durable projection rebuild/outbox and observable failure state. |
| P2 | Expense dates | Date parsing accepts invalid strings. | Strict ISO/date validation. |

Evidence: [A8 expense wallet-reference security review](./phase-a8-expense-wallet-reference-security-review.md). Tests were inspected by name, not run.


## 36. Contract lifecycle and approval findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Contract status authorization | PUT accepts ACTIVE/SUSPENDED/COMPLETED/TERMINATED via contracts:edit without contracts:approve. | Separate lifecycle actions and enforce explicit permission/transition matrix. |
| P0 | Variation exactly-once | Approval pre-reads PENDING then updates by ID without conditional state transition; concurrent decisions can double-apply effects. | Conditional transactional PENDING claim, unique posting guard and concurrency tests. |
| P1 | Closed-contract variation | Pending variation may be approved after contract becomes COMPLETED/TERMINATED. | Recheck eligible parent status inside approval transaction. |
| P1 | Rate delete race | Timesheet count check is outside delete transaction. | Lock/recheck and rely on FK restrict as final guard. |
| P2 | Project relation | Contract projectName is free-form text. | Relational company-scoped projectId for final ERP. |

Evidence: [A8 contract lifecycle approval review](./phase-a8-contract-lifecycle-approval-security-review.md). Tests were inspected by name, not run.


## 37. Project-cost report scope findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Project-cost summary salary privacy | Loads all employees without employee scope and returns names/status/accrued salary details. | Scope employees and salary aggregates to caller-visible employee IDs. |
| P1 | Project-cost contractor names | Timesheet scope is used, but related contractor names are returned without contractor scope. | Intersect contractor IDs with contractor visibility or enforce same-company relationship. |
| P1 | Main project-cost relation scope | Expense scope rows include employee/contractor names; cash/transfer aggregates join employee data. | Prove/intersect child entity visibility before returning names and per-entity details. |
| P2 | Project-cost date semantics | Main endpoint accepts invalid/reversed dates; summary salary accrual is cumulative to now. | Validate date windows and label cumulative salary basis. |

Evidence: [A8 project-cost report scope review](./phase-a8-project-cost-report-scope-security-review.md). Tests were inspected by name, not run.


## 38. Payroll employee scope and payment findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Payroll generation | Explicit employeeIds bypass employee scope; generation service uses employee ID only. | Scope every requested employee and revalidate in service transaction. |
| P0 | Payroll child endpoints | Line PATCH ignores URL payroll ID; delete, allocation, audit and payment routes load by payroll/child ID without employee scope. | Resolve scoped payroll and bind every child ID to parent URL. |
| P0 | Bulk approval/reconciliation | Bulk approve uses arbitrary IDs; reconciliation without IDs mutates every open payroll globally. | Scope by employee visibility at route and service boundaries. |
| P0 | Payroll wallet references | Generation, line edit and payment accept walletId without caller access/active-state validation. | Enforce wallet access in financial transaction. |
| P0 | Adjustments/period expense | Create/delete adjustment and period-expense lookup accept arbitrary employee/adjustment IDs. | Scope employee/adjustment before read/write. |
| P1 | Payroll concurrency | Approval/payment compute state before transaction and lack conditional state/balance claims. | Serialize/conditionally update to guarantee exactly-once approval and no overpayment. |
| P1 | Adjustment audit | Adjustment create/delete and audit/recalculation are separate operations. | Atomic mutation/audit or durable outbox. |
| P1 | Payment evidence | evidenceUrl is arbitrary string. | Validate owned private evidence reference. |

Evidence: [A8 payroll security review](./phase-a8-payroll-employee-scope-payment-security-review.md). Tests were inspected by name, not run.


## 39. Employee directory and HR action findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Employee list | /employees/list allows employees:view or content:employees but omits employee scope; full mode returns sensitive PII and lite mode lists all employees. | Apply employee scope to both modes; split minimal picker from HR roster and field-level PII. |
| P0 | Bulk employee action | Caller-supplied IDs are deleted/activated/deactivated without scope; financial-link guard is bypassed; audit separate. | Scope IDs, preserve single-delete guard, transact mutation + audit. |
| P0 | Salary permissions | Employee create/update accepts salary under employees:create/edit without employees:salary:manage. | Enforce salary-specific permission on create/update. |
| P0 | Employee payroll subroute | GET uses arbitrary employeeId; POST accepts payrollId without matching URL employee or caller scope. | Scope parent employee/payroll and bind payrollId to URL employee. |
| P0 | Reimbursement | POST does not scope employee and service does not check wallet access. | Scope employee and authorize wallet inside reimbursement transaction. |
| P1 | Salary history/assignment | POST operations rely on ID-only service/route references without scoped employee lookup; assignment project free-form. | Scope parent and relational project; audit assignment changes. |
| P1 | Employee dashboard | Returns total/average salary to employees:view without salary:view. | Gate salary aggregates separately. |
| P1 | Profile update/upload | Update + audit separate; ID upload public and no scoped parent lookup. | Atomic audit; private authenticated ID documents. |

Evidence: [A8 employee directory/profile security review](./phase-a8-employee-directory-profile-security-review.md). Tests were inspected by name, not run.


## 40. Record-access, payroll payment, fuel-bulk and supply-reversal revalidation

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Record-access grant listing | GET grants by caller-supplied entity/entityId after only a broad expenses:view permission; no visible parent-record scope check. | Resolve and authorize the parent record before listing grants; test cross-record, cross-project and cross-company enumeration denial. |
| P0 | Record-access revocation | DELETE loads a grant by ID and deletes it with expenses:edit; no visible owner/admin check against the parent record. | Re-authorize the grantor against the parent record and target grant; assert denied revoke has zero mutation. |
| P1 | Record-access grant target | Grant creation checks the grantor against record creator but does not visibly validate target user company/project membership; audit write is separate from grant upsert. | Validate target user and record relationship in the same transaction; make grant + audit atomic. |
| P0 | Payroll payment exactly-once | Payment amount and employee-wide allocation queue are precomputed before the transaction; no visible conditional state claim/idempotency key in the inspected service path. | Lock/conditionally claim affected payroll rows, re-read balances in transaction, add replay protection and concurrent double-payment tests across wallet, cash, expense and payment ledgers. |
| P0 | Payroll allocation scope | Allocation route delegates caller-supplied payroll ID to service after permission only; cross-employee/project parent binding is not demonstrated. | Scope payroll and every allocation project at service transaction boundary; test cross-scope IDs and concurrent set operations. |
| P0 | Bulk fuel parent scope | Batch inserts fuel usage and issue transactions after stock/container checks; contractorId and machineryId scope validation is not visible in route. | Validate each contractor/machinery relationship and active project access inside the transaction before any stock mutation. |
| P1 | Bulk fuel audit atomicity | Bulk fuel records commit before the separate audit-log write. | Include audit in the transaction or use a durable outbox; inject audit failure and assert no unaudited committed batch. |
| P0 | Machinery supply reversal | Stock-ledger reversal commits in a separate transaction before supply/settlement/claim finalization. | Design recoverable saga/outbox or one atomic transaction where feasible; inject post-stock finalization failure and prove safe replay/reconciliation. |
| P1 | Coverage | No dedicated access API test file found in inspected test tree; payroll allocation/fuel/machinery-supply tests do not visibly cover the newly identified cross-scope, concurrency, replay and failure-injection cases. | Add focused API/service tests and zero-side-effect assertions after implementation approval; execute only on isolated test DB. |

Evidence: [A8 frontend consumer and transport reconciliation §§22–23](./phase-a8-frontend-consumer-transport-reconciliation.md). This is source inspection only; tests were not run and findings have not been dynamically reproduced.


## 41. Report/PDF parity, project-cost access and ID-file lifecycle

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Project-cost summary | Active report consumer fetches legacy `/api/project-cost/summary`; client conditionally attaches Bearer token. Endpoint-level authentication, project scope and financial-field authorization must be proven independently. | Require server-side session and project/field authorization for every request; test missing/stale/valid credentials and cross-project access. |
| P0 | Report/export parity | Payroll, employee, contractor, fuel and machinery PDFs are assembled client-side from component-loaded datasets; screen/CSV/XLSX/PDF parity and sensitive-field scope are not demonstrated. | Define one authorized dataset contract and assert identical row/field scope across every export format. |
| P1 | Blob URL lifecycle | Several report download handlers revoke Blob URLs immediately after anchor click; browser download completion is unverified. | Use a tested download lifecycle; add browser acceptance for CSV/PDF/XLSX download completion and rapid preview open/close. |
| P1 | ID preview URLs | Employee and contractor ID preview expressions call `URL.createObjectURL(pendingFile)` during render; stable allocation and cleanup are not established. | Memoize URL by file identity and revoke on replacement/unmount; test repeated render and cleanup. |
| P0 | Employee ID upload binding | Employee ID image upload and employee metadata update are separate requests; metadata failure may leave an unlinked upload. | Bind upload to authorized employee server-side and implement compensating cleanup or durable recoverable staging. |
| P0 | Employee contract/document upload | File upload and metadata record creation are separate operations using returned `fileUrl`; orphan and arbitrary-reference handling require proof. | Use private object references bound to the parent record, validate ownership, and compensate/reconcile failed metadata writes. |
| P0 | Contractor ID upload | Active component uses legacy contractor upload route; parent binding and metadata authorization are not proven by the consumer. | Verify parent existence, tenant/project scope and permission before storage; test cross-parent IDs and zero-side-effect denial. |
| P1 | Evidence completeness | Only selected report/PDF consumers and file-upload components were inspected in this continuation; the entire renderer/import graph is not yet exhaustive. | Finish the remaining component/import and dynamic fetch/upload/download graph before A8 closure. |

Evidence: [A8 frontend consumer and transport reconciliation §25](./phase-a8-frontend-consumer-transport-reconciliation.md). Source inspection only; no tests were executed and no runtime behavior was dynamically reproduced.


## 42. PDF renderer directory and caller authorization boundary

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | PDF authorization boundary | Static scan of all 44 src/components/pdf/ files found no direct API/auth/session lookup in document renderers; they format caller-supplied props and do not enforce row scope. | Keep authorization in server-side data loaders/endpoints; map every active caller to its scoped source query and assert no export-only disclosure. |
| P1 | Renderer reachability | Complete active caller/import reachability for all 44 files is not yet reconciled; zero direct transport in a renderer does not establish dead code or safe removal. | Finish import/use graph, classify active/legacy/unreferenced renderer, and preserve behavior until approved disposition. |
| P0 | Export parity | Renderer source scan cannot prove parity of rows, fields, totals or filters against screen/CSV/XLSX. | Build caller-to-dataset matrix and acceptance assertions for row/field parity, salary confidentiality and project scope. |

Evidence: A8 frontend consumer/transport reconciliation §26. Static scan only; no tests or runtime checks were executed.


## 43. Report preview data scope and settings-import concurrency

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Employee PDF wallet data | Employee PDF preview additionally loads employee wallet information; whether the preview/report endpoint and permission gate restrict those values is not established by the component. | Prove employee-self versus employee-view/payroll/financial permission boundaries; assert wallet values are absent for unauthorized users. |
| P0 | Contractor finance/operations reports | Active tabs compose statement, aging, retention, advances, deductions, claims, contract summary, utilization, downtime, fuel variance and project-cost datasets through multiple service clients. | Scope each endpoint by contractor/project/company and reconcile consistent filters, totals and permissions across report families. |
| P1 | Preview Blob lifecycle | Several preview modals manage URLs through effects/refs, while shared downloadPdfBlob revokes immediately after click. Stale async generation and browser download completion remain unverified. | Browser-test close/reopen/unmount/rapid-generation and print/download; standardize cancellation and URL cleanup. |
| P0 | Legacy settings import | Client separates dry-run and apply and re-reads source to detect staleness, but server-side company authorization, concurrent version check, atomicity, idempotency and audit are not proven by this client source. | Enforce actor/company scope and source/company version checks in the import transaction; prove replay-safe single apply and durable audit with concurrent/fault tests. |
| P1 | Import rehearsal | Sanitized legacy AppSettings source rehearsal remains outstanding. | Rehearse only against a sanitized export and isolated disposable company; record source hash, conflicts, expected changes and rollback evidence. |

Evidence: A8 frontend consumer/transport reconciliation §27. Source review only; no tests or runtime checks were executed.

## 44. Project-cost salary scope and unauthenticated legacy settings read

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Project-cost salary disclosure | GET /api/project-cost/summary builds scopes for expenses, fuel, machinery, machinery rates and timesheets, but its employee.findMany salary query has no visible employee scope. It returns employee names/status and calculated salary earned/paid/unpaid details to projectCost:view callers. | Add explicit employee row scope and salary-specific permission policy; test restricted user, cross-project/company employee IDs and zero salary-detail disclosure when denied. |
| P0 | Legacy settings GET | GET /api/settings returns the full singleton AppSettings row without a visible authentication or permission check. Fields include tax ID and contact information, not just public branding. | Define public company fields; return only an explicit projection or require auth/permission. Test anonymous access and sensitive-field omission. |
| P1 | Legacy settings import evidence | Rust import route has positive source evidence for dual permissions, tenant binding, row locks, expected versions, source-hash receipt, transactional profile/settings/audit/receipt and exact replay. Remaining dynamic evidence includes cross-tenant denial, stale-version conflict, concurrent duplicate apply and fault rollback. | Preserve the existing design; execute focused isolated-DB acceptance only after approval. Do not misclassify importer as lacking idempotency/atomicity based on client source alone. |

Evidence: A8 frontend consumer/transport reconciliation §28; project-cost tests source SHA fcb562ab2a705950e10dea82d5cc32c0b423b4d2; import HTTP test source SHA 768de87ccd52d4716879a70f41c4877b0a53763f. Tests were inspected but not executed.


## 45. Employee/contractor report scope and permission composition

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Employee salary fields | Employee report tab loads ACTIVE and ALL employee lists and supports salary columns/totals through UI toggles. The inspected component does not establish server-side salary field authorization. | Verify employee list/detail endpoint projections and payroll/financial permission; restricted actors must not obtain salary data by toggling UI options. |
| P0 | Employee wallet in PDF | GET /api/employee-wallet requires cashAdvance:view and scopes employeeId through buildAccessScope/withScope. This is positive evidence; however, PDF generation unconditionally fetches wallet data while its visible PDF affordance uses reports:generatePdf. | Define permission composition: wallet values only with cashAdvance:view; make wallet section optional or require both permissions. Test reports-only and cash-advance-only actors, including PDF failure behavior. |
| P0 | Contractor selected reports | Selected contractor PDF combines contractor profile, timesheets, fuel usage and machinery fetched through separate service clients. The PDF renderer cannot enforce cross-resource scope. | Test each source endpoint for contractor/project/parent relationship and ensure mixed or substituted IDs cannot compose a cross-scope report. |
| P0 | All-contractor financial report | General contractor reports tab requests a broad all-contractor financial report and passes the result to a PDF renderer. | Prove explicit financial permission, company/project scope and sensitive-field projection for the broad report endpoint. |
| P1 | Contractor report route families | Statement and related finance routes require reports:view and build contractor scope; full service joins and linked-record scope across every report remain to be reconciled. | Review each report service's related-record queries and test date filters, linked entity scope and no cross-project leakage. |

Evidence: A8 frontend consumer/transport reconciliation §29. Source review only; no tests or runtime checks were executed.


## 46. Refined employee salary and all-contractor report findings

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Project-cost employee salary query | Employee list/detail endpoints do apply employee row scope and employees:salary:view sanitization, with focused test source. The separate GET /api/project-cost/summary still enumerates employees without a visible employee scope or salary permission check. | Keep this blocker narrowly scoped to project-cost summary; enforce approved employee scope/salary policy and add endpoint-specific restricted-role tests. |
| P1 | All-contractor financial report policy | POST /api/contractors/financial-report requires contractors:view and scopes machinery, machinery rates, timesheets and expenses using linked machinery/contractor IDs. Existing focused tests cover rate resolution and receivable threshold, not restricted-role or cross-project denial. | Confirm contractors:view is the intended financial-data permission; add restricted actor, cross-project linked rows and no-scoped-machinery tests. |
| P1 | Employee salary projection | Employee list/detail handlers sanitize salary-derived fields unless employees:salary:view is granted; existing test source covers ADMIN, USER and MANAGER cases. | Preserve this control and verify it remains consistent across alternate list routes and exports. |

Evidence: A8 frontend consumer/transport reconciliation §30; tests/api/employee-salary-visibility.test.ts and tests/api/contractors-financial-report.test.ts source. No tests were executed.


## 47. Employee/fuel export binding and permission composition

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Employee list PDF binding | employeesApi.getAll maps to GET /api/employees, whose route applies employee row scope and employees:salary:view sanitization. Export uses pageSize 5000; completeness and unique pagination are untested. | Preserve server controls; test large export paging, filters, cross-scope denial and salary omission. |
| P0 | Fuel PDF permission mismatch | FuelPage shows PDF action for reports:generatePdf, while financial-summary API requires fuelUsage:view and scopes the data. | Explicitly require both or define an equivalent permission policy; test all permission combinations and zero disclosure without fuelUsage:view. |
| P1 | Employee/fuel Blob lifecycle | Both direct-download handlers revoke object URLs immediately after anchor click. | Browser-test actual file completion before revocation and standardize cleanup behavior. |
| P0 | Settings read dependency | Employee export obtains companyName through settingsApi.get(); GET /api/settings full-row anonymous exposure is independently recorded in §44. | Resolve the settings route privacy policy separately; do not infer employee/fuel collection scope from settings client behavior. |

Evidence: A8 frontend consumer/transport reconciliation §31. Static source inspection only; no tests or browser workflows were executed.


## 48. Asset, machinery and fuel export policy/pagination

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Asset list PDF visibility | PDF action is gated by reports:generatePdf but nested inside canCreate('assets'). | Decide intended policy and separate report visibility from create permission if appropriate. |
| P1 | Asset log PDF completeness | PDF consumes currently loaded assetLogs/logStats; full list pagination is not established. | Test complete filtered export across pages and reconcile row totals. |
| P0 | Machinery report permission | Machinery summary PDF calls broad contractor financial report endpoint; UI checks reports:generatePdf while endpoint requires contractors:view. | Confirm approved permission composition and test direct route and linked entity scope. |
| P1 | Machinery report pagination | Summary PDF handlers request pageSize 1000. | Verify endpoint maximum and completeness; paginate explicitly or report truncation. |
| P1 | Fuel report UI permission | FuelReportsTab receives hasPermission but does not use it to gate export controls; parent tab is available to fuelUsage:view users. | Apply intended reports:generatePdf policy while retaining server-side fuel API permission enforcement. |
| P1 | Fuel report pagination | Purchase/issue/usage exports request pageSize 100000. | Verify server caps, truncation and memory limits; prove complete retrieval above cap. |
| P1 | Blank timesheet template semantics | Client-generated blank timesheet PDF is a form template, not a posted timesheet. | Keep separate from operational record exports and approvals. |

Evidence: A8 frontend consumer/transport reconciliation §32. Static source review only; no tests or browser workflows were executed.


## 49. Payroll, asset, machinery and fuel export completeness blockers

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Payroll export unbounded query | GET /api/payroll/export requires employees:payroll:view and applies employee scope, but has no pageSize/limit and loads every matching payroll with lines in one query. | Add bounded/streamed or explicit pagination, stable ordering and large-volume acceptance; test employee scope and parity with the paginated list. |
| P1 | Payroll CSV formula injection | CSV escaping handles comma/quote/newline but does not neutralize formula-leading user text. | Sanitize spreadsheet formula prefixes and test all user-controlled exported text fields. |
| P1 | Asset list PDF partial data | Store defaults to 10 rows; AssetsListPage PDF renders only currently loaded assets although the API supports pages up to 100. | Implement all-page export or label current-page scope; test filters, totals and cross-scope exclusion. |
| P1 | Asset-log PDF partial data | Store defaults to 10 rows and the API caps at 100; PDF uses currently loaded logs. No dedicated asset-log API test file was found in the inspected tree. | Add dedicated list/stats scope and pagination tests; implement all-page export and compare row totals. |
| P1 | Machinery report 1000-row cap | Three machinery report callers request pageSize=1000; their endpoints clamp at 1000. | Paginate through all pages or explicitly signal truncation; test datasets exceeding 1000 rows. |
| P1 | Machinery work-hours related-rate scope | Work-hours summary scopes machinery and timesheets, but machineryRate enrichment query is filtered by scoped machinery IDs without an explicit machinery-rate access-scope predicate. | Verify relation-level scope and add restricted cross-project rate tests. |
| P0 | Fuel report hard truncation | FuelReportsTab asks for pageSize=100000, but /api/fuel-transactions and /api/fuel-usage both clamp to 100; export handlers do not iterate subsequent pages. | Implement all-page export or dedicated export routes; test 101+ rows and exact filters/scope. |
| P1 | Export permission composition | Machinery summary uses contractors:view while report tab visibility uses reports:view; other machinery summaries require machinery:view. Fuel export buttons receive but do not use hasPermission. | Approve and enforce a consistent policy per dataset; retain server authorization and test every permission combination. |
| P1 | Blob URL completion | Payroll, asset and machinery download handlers revoke URLs immediately after anchor click. | Browser-test byte completion and use managed URL cleanup. |

Evidence: A8 frontend consumer/transport reconciliation §33. Source/test-file inspection only; no tests, builds or browser workflows were executed.


## 50. Employee report picker and report-tab permission blockers

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Employee report picker row scope | GET /api/employees/list requires employees:view or content:employees and sanitizes salary fields, but does not visibly apply employee row scope. EmployeeReportsTab requests the non-lite full employee projection for ACTIVE and ALL. | Enforce employee access scope on all list branches; test cross-project/company employee exclusion independently of salary omission. |
| P0 | Project-cost salary data | GET /api/project-cost/summary requires projectCost:view but employee.findMany remains unscoped and lacks a visible employees:salary:view check. | Enforce employee row scope and approved salary permission; test zero detail leakage to restricted actors. |
| P1 | Contractor Ops fuel-variance permission | Contractor Ops tab is shown under reports:view + machinery module visibility, but its fuel variance call uses GET /api/machinery/fuel-variance requiring machinery:view. | Confirm and test the intended combined permission policy; route-level permission remains authoritative. |
| P1 | Contractor finance linked-record scope | Seven report routes require reports:view and contractor scope; full joins and linked record substitutions need continued acceptance coverage. | Keep related machinery/timesheet/fuel/expense/contract rows constrained to the same scoped contractor/project. |

Evidence: A8 frontend consumer/transport reconciliation §34; employee salary visibility test source SHA 9fae765573fef323c5e17740a7f2b40e1e96b7f8; contractor reports test source SHA b40eb6f6ebee1350914c79ed76f0432e25f35f15; contractor ops reports test source SHA c016bb6cf71589046b3a01f1f6332e14b9eb7df4. Source inspection only; no tests were executed.


## 52. Asset dashboard, maintenance and fuel summary acceptance gaps

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Asset dashboard and maintenance tests | Dashboard and maintenance routes show scoped queries, but dedicated route tests were not found in the inspected test tree. | Add permission, parent scope and aggregate-scope tests for assets/dashboard and maintenance. |
| P1 | Asset detail nested history | Asset detail intentionally requests only 50 maintenance, 20 log and 20 fuel issue rows. | Label as bounded recent history; test cross-scope parent IDs on each child route; do not use as complete export. |
| P0 | Fuel summary PDF permission mismatch | FuelPage PDF button checks reports:generatePdf; financial-summary route requires fuelUsage:view. | Enforce approved permission composition before data retrieval and test all permission combinations. |
| P1 | Fuel summary Blob lifecycle | FuelPage revokes object URL immediately after anchor click. | Browser-test download completion and standardize URL cleanup. |

Evidence: A8 frontend consumer/transport reconciliation §35. Source/test-file inspection only; no tests were executed.


## 53. Unbounded employee report picker query

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Employee picker unbounded list | GET /api/employees/list uses findMany without page/pageSize/limit; EmployeeReportsTab requests ACTIVE and ALL full projections. | Return a scoped minimal picker DTO with an explicit cap or pagination; test large employee populations and row-scope isolation. |

Evidence: A8 frontend consumer/transport reconciliation §36. Source inspection only; no tests were executed.


## 54. Legacy contractor and expense PDF completeness blockers

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Contractor profile data marked loaded after child failure | fetchTimesheets/fetchFuelUsages swallow errors; ensureProfileData marks profileDataLoadedFor after Promise.all even when a child loader failed. | Propagate failures or return explicit results; set loaded only when both required datasets succeed; add injected-failure tests. |
| P1 | Contractor profile PDF pagination | Timesheet and fuel-usage routes cap pageSize at 100; profile requests 100 and legacy reports tab requests 500 once. | Fetch every page or use export endpoints; test datasets above 100 rows and row-count parity. |
| P1 | Expense PDF current-page scope | Expense store defaults to 50 and API caps at 100; PDF uses currently loaded store rows rather than all filtered rows. | Define current-page vs full-filtered export; label and test exact row/filter parity. |
| P1 | Direct PDF download lifecycle | Expense and contractor direct-download handlers revoke object URLs immediately after anchor click. | Browser-test byte completion and managed cleanup. |

Evidence: A8 frontend consumer/transport reconciliation §37. Source inspection only; no tests were executed.


## 55. Employee profile and register PDF blockers

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Employee register PDF cap | EmployeePage requests pageSize=5000 once; GET /api/employees clamps to 100 and applies employee scope. | Iterate pages or explicitly label the 100-row maximum; test 101+ rows. |
| P1 | Employee profile PDF expense cap | GET /api/employees/:id scopes expense relations but returns only 20 paid-by and 20 paid-to rows. | Provide a scoped export query for complete filtered expenses or label the PDF as a recent-activity snapshot; test dates outside latest 20. |
| P1 | Employee profile wallet ledger volume | GET /api/employee-wallet?employeeId=... requires cashAdvance:view and verifies employee scope, but returns the full ledger without pagination when no filters are passed. | Define a bounded/streamed export contract and test large employee ledgers and cross-employee IDs. |
| P1 | Employee profile multi-source permission | PDF joins employee detail (employees:view) and wallet ledger (cashAdvance:view); PDF UI permission does not grant either data permission. | Test each endpoint's permission independently and ensure partial failure does not produce a misleading complete PDF. |

Evidence: A8 frontend consumer/transport reconciliation §38. Source inspection only; no tests were executed.


## 56. Bulk employee financial-summary salary permission gap

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Bulk employee salary disclosure | POST /api/employees/financial-summary requires employees:view and scopes employee/expense/cash/attendance rows, but selects employee.salary and returns salary-derived metrics without visible employees:salary:view check or sanitizer. | Enforce salary permission at route boundary or omit salary fields/derived values; test allowed/denied/mixed-scope selections. |

Evidence: A8 frontend consumer/transport reconciliation §39. Source inspection only; no tests were executed.


## 57. Per-machinery financial PDF large-history and relation-scope gaps

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Per-machine unbounded report query | GET /api/machinery/:id/financial-report scopes machine/timesheet/fuel rows but loads all matching timesheets and fuel usages without pagination. | Define a volume guard or streaming/export job and test large histories. |
| P1 | Machinery-rate relation scope | Rate tiers are queried by machineryId after scoped parent load, with no explicit machineryRate scope predicate. | Confirm parent-child ownership is the approved policy and test cross-project/rate substitution. |
| P1 | PDF/data permission composition | Dialog UI uses reports:generatePdf; data route requires machinery:view. | Define and test both permissions at UI and route boundaries. |

Evidence: A8 frontend consumer/transport reconciliation §40. Source inspection only; no tests were executed.


## 58. Source fingerprint and graph-completeness status

Source path/blob fingerprints for the latest payroll, asset, machinery, fuel, employee, contractor and expense caller reconciliation are recorded in A8 frontend evidence §41. This establishes reproducible source snapshots for the inspected paths only. The full repository-wide component/import graph and every dynamic import edge remain an open evidence-completeness item; do not mark A8 complete based on the targeted caller set.


## 59. Machinery operational loader completeness gaps

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Machinery picker list unbounded | GET /api/machinery/list is scoped and permissioned but returns all matching machines without pagination; used by dropdown/report/supply callers. | Define minimal picker DTO and cap/paginate; test large fleets and scope. |
| P1 | Assignment history unbounded | GET /api/machinery/:id/assignments verifies scoped parent but returns all assignment rows. | Add cursor/page limit or explicit bounded-history contract and large-history tests. |
| P1 | Daily logs/downtime page caps | Both routes cap pageSize at 200; UI requests 50/100. | Ensure UI exposes next-page traversal and test 201+ rows and filter continuity. |
| P1 | Machinery list permission composition | Main table/list/type routes have distinct policies: machinery:view or content:machinery; types only machinery:view. | Test both allowed and denied combinations at route boundaries. |

Evidence: A8 frontend consumer/transport reconciliation §42. Source inspection only; no tests were executed.


## 60. Machinery operational source evidence traceability

The exact machinery operational caller/route fingerprints are indexed in A8 frontend evidence §43. The machinery-ops service blob SHA is recorded in the §43 index; all listed hashes are exact inspected blobs.

## 61. Project Cost Summary employee salary scope blocker

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Project Cost salary disclosure and employee scope | `GET /api/project-cost/summary` requires projectCost:view and scopes expense/fuel/machinery/rates/timesheets, but its employee query selects salary/name/status/hireDate without a visible employee access-scope predicate or employees:salary:view check. | Define approved salary-report permission; scope employee rows; test unauthorized salary access, cross-project and mixed-scope totals/details. |

Evidence: A8 frontend consumer/transport reconciliation §44. Existing Project Cost tests cover machinery-rate calculation/reconciliation, not employee salary authorization. No tests executed.


## 62. Payroll export volume and CSV formula-safety blockers

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Payroll export unbounded query | `GET /api/payroll/export` loads every matching payroll and line in one findMany with no page/volume bound. | Preserve full-filtered-set semantics through streaming, volume guard or asynchronous export; test large datasets. |
| P1 | Payroll CSV formula injection | CSV escape quotes delimiters, quotes and newlines but does not neutralize spreadsheet formula prefixes in exported text cells. | Apply a documented safe-cell policy for formula-leading values and add tests for =, +, - and @ prefixes. |

Evidence: A8 frontend consumer/transport reconciliation §45. Existing payroll export tests cover filters, formats, employee selection and permission, not formula prefixes or large-volume behavior. No tests executed.


## 63. Asset dashboard and fuel container scope blockers

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Fuel stock container metadata scope | `GET /api/fuel-transactions/stock?containerId=...` loads the container through an unscoped asset findUnique and returns its metadata; transaction rows remain scoped. | Resolve container through asset access scope and require category FUEL before returning metadata/balance; test cross-project IDs. |
| P1 | Asset dashboard independent permission state | Widget calls asset dashboard and fuel stock independently; routes require assets:view and fuelUsage:view respectively, while the widget has no visible independent gate/error state. | Keep permission contracts distinct and test partial denial/failure behavior. |
| P1 | Asset-log stats fail-open analytics | Individual statistics queries catch errors and substitute zeros/empty arrays, then return success-shaped analytics. | Return explicit partial/error status and add fault-injection tests; never report query failure as valid zero totals. |

Evidence: A8 frontend consumer/transport reconciliation §46. No dedicated asset dashboard/stats API test file was found in the inspected tree; fuel tests do not cover inaccessible container IDs. No tests executed.

## 64. Fuel report export truncation and payroll download lifecycle

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Fuel report export truncation | FuelReportsTab requests pageSize=100000 for purchase, issue and usage PDF/XLSX exports, but GET /api/fuel-transactions and GET /api/fuel-usage cap pageSize at 100; caller does not iterate pages. | Use all-page retrieval or dedicated export endpoints; test 101+ filtered rows and exported-count parity. |
| P1 | Payroll CSV Blob lifecycle | PayrollExportDropdown immediately revokes its object URL after anchor click. | Add browser-level completion/byte-integrity coverage and managed URL cleanup. |

Evidence: A8 frontend consumer/transport reconciliation §47. Existing fuel tests do not establish >100-row report completeness. No tests executed.

## 65. Contractor finance and operations report capacity risk

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Full-history report aggregation capacity | Contractor finance and operations services use unbounded findMany source-row loads and in-memory aggregation. Existing tests cover reconciliation and restricted-Watcher scope, not large-history volume, memory or latency. | Preserve full-history/portfolio semantics while defining date-window expectations, large-volume acceptance and streaming/bounded/background strategy where required. Do not silently truncate statements or totals. |

Evidence: A8 frontend consumer/transport reconciliation §48. The suspected fuel-variance permission mismatch was checked and is not a blocker: UI requires both machinery:view and reports:view, while API requires machinery:view. No tests executed.

## 66. Asset register PDF truncation and export visibility

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Asset register PDF truncation | AssetsListPage renders the current asset store page; store default is 10 and API caps at 100. No all-page retrieval. | Fetch all filtered pages or use a dedicated export endpoint; test >100 assets and compare export count to server total. |
| P1 | Read-only export visibility | PDF button is nested under canCreate('assets') although the explicit export permission is reports:generatePdf. | Allow assets:view + reports:generatePdf to export without assets:create, or document a deliberate policy. |

Evidence: A8 frontend consumer/transport reconciliation §49. No tests executed.

## 67. Contractor profile financial child-list truncation

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Advances/claims/payments profile tabs | Each selected-contractor tab requests pageSize=100 once; APIs return paginated results and can accept up to 200, but caller does not traverse pages. | Implement page traversal or label first-page/recent subset; test 101+ rows and cross-contractor ID scope. |

Evidence: A8 frontend consumer/transport reconciliation §50. API routes retain distinct view permissions and contractor-derived scope. No tests executed.

## 68. Asset usage-log PDF population mismatch

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Asset-log PDF completeness/reconciliation | PDF receives current assetLogs page (default 10; API max 100) and separate broader stats; no all-page retrieval. Asset filter selector also fetches only first 100 assets. | Define export population, fetch all pages for full reports, align stats to filtered rows or label separately; test 101+ logs and >100 assets. |

Evidence: A8 frontend consumer/transport reconciliation §51. Blob URL completion remains unverified. No tests executed.

## 69. Employee and contractor report-tab export source dependencies

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P0 | Employee report PDF salary data | Employee summary PDF consumes `financialSummary([])`, the all-employee bulk financial-summary endpoint with the salary permission/scope gap already recorded in §§39/44. | Resolve API salary authorization and employee scope before enabling this PDF path. |
| P1 | Employee roster PDF | ACTIVE/ALL picker uses unbounded employee list route with no visible row-scope predicate; PDF is only as safe/complete as that response. | Scope and bound/paginate picker; apply salary-safe projection server-side. |
| P1 | Contractor machinery PDF | Dynamic PDF consumes timesheet/fuel arrays requested at pageSize=500 but capped at 100 by the APIs; no page traversal. | Fetch all filtered pages or explicitly label first-page subset; test >100 rows. |

Evidence: A8 frontend consumer/transport reconciliation §53. No tests executed.

## 70. Employee PDF wallet permission mismatch

| Priority | Domain | Confirmed source-level issue / missing evidence | Required resolution |
|---|---|---|---|
| P1 | Selected employee PDF wallet dependency | PDF action is shown based on reports:generatePdf but always fetches employee wallet; endpoint requires cashAdvance:view. | Gate wallet-dependent section/fetch or require combined permission; test reports-only denial and no unauthorized wallet request. |

Evidence: A8 frontend consumer/transport reconciliation §54. No tests executed.
