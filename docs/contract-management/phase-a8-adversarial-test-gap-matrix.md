# Phase A8 — adversarial test-gap and acceptance matrix

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Branch: `phase2a/contractor-contract-management`  
Evidence basis: current Phase A8 source-review artifacts; source code and tests inspected, not executed.  
Disposition: planning/evidence only; A8 HOLD / Phase B FROZEN.

## 1. Purpose

This matrix converts confirmed P0/P1 source findings into explicit regression-test requirements. It is a test design artifact, not test implementation or execution. The tests must run against isolated native PostgreSQL, with disposable companies/projects/users and real authorization mappings. Do not use production data or runtime database fallbacks.

## 2. P0 security isolation tests

| ID | Domain | Test setup / adversarial action | Required result |
|---|---|---|---|
| SEC-APP-01 | Approval queue | User has only expenses:approve; create pending records in another company/project for payroll, attendance, cash, loan, fuel and claims. Query combined queue and each entity filter. | Only authorized entity types and in-scope records appear; counts and pagination totals exclude foreign rows. |
| SEC-APP-02 | Approval action | Approver submits foreign entity/id to single approve/reject route. | 404/403 with no state, audit or wallet mutation. |
| SEC-APP-03 | Bulk approval | Mix in-scope and foreign IDs in bulk payload. | Only authorized records mutate; foreign IDs are skipped/hidden; per-record outcomes are auditable; no side effects for rejected rows. |
| SEC-EMP-01 | Employee directory | Limited user calls employee picker/list in lite and full modes with employees:view or content:employees. | Both modes return only authorized employees; PII and salary remain permission-filtered. |
| SEC-EMP-02 | Employee bulk action | Submit one in-scope and one foreign employee ID for activate/deactivate/delete. | Foreign row unchanged; action/audit is atomic and records exact affected IDs. |
| SEC-EXP-01 | Single expense | Create expense with foreign paidById, paidToId, paidToContractorId, paidByContractorId and company walletId. | Reject entire request before any expense, wallet or audit mutation. |
| SEC-EXP-02 | Bulk expense | Include foreign paidByContractorId and wallet references in one batch. | Entire batch follows documented atomicity policy; no foreign reference accepted; inaccessible IDs are not disclosed. |
| SEC-FUEL-01 | Fuel usage single | Create usage with foreign contractorId, machineryId, containerId and linkedExpenseId. | Reject before stock, fuel ledger, usage, settlement or audit mutation. |
| SEC-FUEL-02 | Fuel usage bulk | Mixed authorized/foreign contractor and machinery IDs with foreign container. | Reject batch atomically; stock balances and ledgers unchanged. |
| SEC-INV-01 | Inventory reads | Project-limited user queries catalog, stock, card, adjustment, alert and valuation endpoints for foreign company/project. | No foreign rows, balances, counts or aggregates leak. |
| SEC-INV-02 | Inventory writes | Attempt receipt/issue/transfer/adjustment using foreign item, warehouse, destination warehouse and project IDs. | Reject before ledger/balance mutation; same-company/project constraints hold. |
| SEC-CASH-01 | Employee cash | Create advance/return/adjustment using foreign employeeId; attempt company-wallet payment with unauthorized walletId. | Reject before cash transaction, account balance, wallet and audit mutation. |
| SEC-CTR-01 | Contractor advance/payment | Use visible contractor with foreign contractId, walletId or authorizedById; also try a payment authorization for another contractor. | Reject before expense/payment/advance/ledger/wallet mutation. |
| SEC-CTR-02 | Idempotency | Reuse an Idempotency-Key across two contractors/companies with different payloads. | No cross-contractor replay; response is bound to same authorized actor/tenant/contractor and original request fingerprint. |
| SEC-CLAIM-01 | Claims/settlements | Create claim with foreign contract/timesheet/schedule IDs; apply same-contractor but cross-project supply settlement; delete settlement through mismatched claim URL. | Reject each mismatch; claim posting/settlement/ledger/advance state unchanged. |
| SEC-PAY-01 | Payroll | Attempt foreign payroll ID, line ID under a different URL payroll, foreign employee, project allocation and global reconciliation. | Reject or exclude foreign records; line must belong to URL payroll; only authorized payroll set reconciles. |
| SEC-ATT-01 | Attendance/timesheets | Create/bulk attendance for foreign employee; read day roster; create/approve timesheet with foreign contract/rate/machinery IDs. | Foreign employee and relationship IDs rejected; roster and approvals are scope-filtered. |
| SEC-UP-01 | Uploads | Upload employee/contractor/machinery identity file using foreign parent ID; request stored binary through public catch-all. | Parent scope and edit permission required; identity files are private and unauthorized retrieval is denied. |
| SEC-USER-01 | User administration | Company admin lists users and changes permission override for a user in another company; attempt self-grant of privileged code. | Target user must be in admin scope; delegation ceiling enforced; every change is audited. |

## 3. P1 transactionality and integrity tests

| ID | Domain | Failure injection | Required result |
|---|---|---|---|
| TX-AUD-01 | Asset logs | Force audit insert failure after create/update/delete attempt. | Parent mutation rolls back; no unaudited asset log remains. |
| TX-AUD-02 | Maintenance | Fail asset status update or audit during maintenance create; fail audit on update/delete. | Maintenance record, asset status and audit commit or roll back as one unit. |
| TX-AUD-03 | Fuel usage | Fail audit after stock/usage/settlement creation. | Stock issue, usage, settlement and audit are atomic. |
| TX-AUD-04 | Cash transactions | Fail audit after approved advance creation and wallet payment. | Cash transaction, wallet posting and audit roll back together. |
| TX-AUD-05 | Payment authorization | Fail audit during create/update/revoke. | Authorization mutation and audit are atomic; revocation cannot commit without audit. |
| TX-WAL-01 | Contractor advances/payments | Fail wallet deduction, ledger posting or audit. | Expense, payment/advance, wallet, ledger and audit roll back together. |
| TX-APP-01 | Approval | Race two approvals for same record; fail wallet side effect. | Exactly one transition and side-effect posting; failure rolls back status/audit/wallet consistently. |
| TX-CLAIM-01 | Claim/supply settlement | Concurrent apply/unapply/reverse and replay same operation. | Exactly-once posting/reversal; no duplicate ledger or recovery; parent-child relationship remains valid. |
| TX-PAY-01 | Payroll | Concurrent approval/payment/expense reconciliation. | No double deduction or double posting; dry-run is non-mutating; replay is idempotent. |
| TX-SYNC-01 | Rust/Prisma permission sync | Fail one side of permission update and fail compensation. | Durable reconciliation record and visible status; no silent partial success. |

## 4. P1 privacy, lifecycle and policy tests

| ID | Domain | Required scenario | Required result |
|---|---|---|---|
| PRIV-01 | Fuel container selector | User has content:fuel-containers but is not global inventory admin. | Access follows explicit documented global-reference policy; otherwise scope-filtered. |
| PRIV-02 | User/leave-type catalogs | User from company A queries users and leave types for company B. | Behavior matches explicit platform-global vs company-owned policy; no accidental global disclosure. |
| LIFE-01 | Maintenance | Change service type to/from REPAIR and delete maintenance record. | Asset status follows documented lifecycle transitions and is transactionally consistent. |
| LIFE-02 | Contractor advances | Edit/write-off a foreign advance through direct service call after route precheck. | Service revalidates tenant/contractor relationship in transaction. |
| LIFE-03 | Payment allocations | Delete allocation ID belonging to a different payment; allocate foreign claim. | Reject mismatch; payment and claim balances unchanged. |
| LIFE-04 | Employee upload | Existing employee ID upload using create-only permission. | Denied; edit permission and scoped employee lookup required. |
| LIFE-05 | Asset assignment | Create/update asset with employee from another company/project. | Reject; assignment remains same-company/project. |
| LIFE-06 | Bulk fuel billing | Bulk billable usage with price override and subsequent claim lock/reversal. | Either explicit rejection (if unsupported) or same immutable settlement snapshot lifecycle as single create. |

## 5. Required evidence for each test

Every test group must record:
1. Exact code commit SHA and migration set.
2. Isolated PostgreSQL database identity and proof that runtime/production DB was not used.
3. Company/project/user fixture identities (synthetic only) and permission matrix.
4. Before/after row counts and ledger/wallet/balance invariants.
5. Expected HTTP response and audit event.
6. Test command, run URL/logs, exit status and cleanup evidence.
7. Any skipped test and its reason; no skipped test may be counted as passing.

## 6. Execution boundary

This matrix is for Phase B planning only. It does not authorize writing or executing these tests. Phase B remains frozen pending explicit A8 approval. No code, tests, migrations, workflows, databases or data were changed; no tests or CI were run.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Machinery-supply service-specific test additions

| ID | Scenario | Required result |
|---|---|---|
| SEC-SUP-01 | User with machinerySupplies:view lists supply ledger, detail, installations, pending settlements and consumption report across companies/projects. | Only caller-authorized company/project rows, labels and aggregates appear. |
| SEC-SUP-02 | Issue supply using foreign itemId, warehouseId, machineryId, contractorId or mismatched projectId. | Reject before stock balance, stock ledger, supply or settlement mutation. |
| SEC-SUP-03 | Replay idempotency key from another actor/company/tenant. | No cross-tenant supply disclosure or replay; key binding prevents resource substitution. |
| SEC-SUP-04 | Apply same-contractor settlement to claim in another project/company. | Reject even when contractor IDs match; settlement and claim remain unchanged. |
| SEC-SUP-05 | Direct service call to reverse/install/remove settlement without route scope precheck. | Service requires authorized actor/scope context; foreign supply/claim IDs are denied. |
| TX-SUP-01 | Force failure after stock ledger reversal but before supply/settlement finalization. | No split state: either all reversal lifecycle state commits, or durable compensation/retry state makes pending recovery explicit and prevents duplicate reversal. |
| TX-SUP-02 | Race two supply reversals and concurrent settlement apply/unapply. | Exactly one valid state transition; stock and settlement/claim totals remain consistent. |

These are planning requirements only; no test implementation or execution is authorized while Phase B remains frozen.


## 8. Machinery nested-service test additions

| ID | Scenario | Required result |
|---|---|---|
| SEC-MACH-01 | Transfer scoped machine to contractor/contract from another company/project. | Reject before assignment history or machinery pointer changes. |
| SEC-MACH-02 | Update assignment with contractId belonging to another contractor/project. | Reject; assignment and assignedContractorId history remain unchanged. |
| SEC-MACH-03 | Create/update daily log with foreign or unrelated contractId. | Reject; log and meter review flags unchanged. |
| SEC-MACH-04 | Call assignment, daily-log and downtime service methods directly with foreign IDs and no route precheck. | Service enforces actor/scope and parent-child relationship itself. |
| SEC-MACH-05 | Submit child ID belonging to a different machine under a valid URL machine. | 404/403; no child mutation. |
| TX-MACH-01 | Force downtime audit failure on create/update/delete. | Either no mutation commits or audit is not required by a documented policy; no silent partial audit state. |
| TX-MACH-02 | Race assignment transfer with assignment close/update and daily-log/downtime mutation. | Parent pointer/history and child rows remain consistent; stale authorization cannot mutate foreign records. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 9. Contractor-claim service test additions

| ID | Scenario | Required result |
|---|---|---|
| SEC-CLAIM-02 | Create claim with contractId from another company/project; include timesheet IDs not visible to caller. | Reject before claim/line/schedule/audit writes. |
| SEC-CLAIM-03 | Create manual claim with schedule item from foreign contract or project. | Reject; schedule item remains unclaimed. |
| SEC-CLAIM-04 | Invoke claim lifecycle service directly with foreign claimId. | Service requires actor scope and denies unauthorized submit/verify/review/reject/void/post/reverse/retention release. |
| SEC-CLAIM-05 | Detach settlement using URL claim A but settlement attached to claim B (same contractor and different project). | Reject; settlement and both claims remain unchanged. |
| SEC-CLAIM-06 | Apply settlement from another project under same contractor to a claim. | Reject based on company/project source relationship, not merely contractor equality. |
| TX-CLAIM-02 | Race timesheet/schedule claim creation and retry the same claim payload. | Prevent duplicate billing/claim lines and duplicate schedule consumption. |
| TX-CLAIM-03 | Concurrent settlement apply/unapply, claim post/reverse and advance recovery. | Preserve postedAt exactly-once, FIFO recovery, ledger sign conventions and settlement/claim state invariants. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 10. Employee nested payroll and assignment tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-EMP-03 | Limited user reads `/employees/{foreignEmployeeId}/payroll`. | 404/403; no payroll lines or wallet data disclosed. |
| SEC-EMP-04 | POST payroll action with URL employee A and payrollId belonging to employee B. | Reject; B's payroll status, allocations and accounting remain unchanged. |
| SEC-EMP-05 | Call approvePayroll/revertPayroll service directly with payroll outside actor scope. | Service denies; no approval, reversal, allocation or ledger mutation. |
| SEC-EMP-06 | Create employee project assignment for foreign employee or project from another company. | Reject before assignment/audit write. |
| SEC-EMP-07 | Call employee financial summary/statement service with foreign employee ID directly. | Service requires scope context and denies; no financial rows or balances returned. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 11. Project-cost report isolation tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-PC-01 | Company/project-limited user queries project-cost summary while other companies have active/inactive employees with salaries and paid salary expenses. | Only authorized employees and salary accrual/payment totals appear; no foreign IDs/names/salaries. |
| SEC-PC-02 | User has broader timesheet visibility than machinery visibility; create approved timesheets for both visible and foreign machinery. | Contractor-level machinery totals include only timesheets whose machinery IDs are in the scoped machinery set. |
| SEC-PC-03 | Compare root project-cost report and summary across the same scope. | Every expense/fuel/machinery/salary dimension reconciles to the same authorized company/project population. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 12. Contractor detail and lifecycle service tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-CTR-03 | Directly invoke user-facing compliance/ledger/outstanding service methods with contractor ID outside actor scope. | Deny or require trusted internal context; no contractor data returned. |
| TX-CTR-01 | Force audit insert failure after contractor profile update. | Contractor update rolls back with audit. |
| TX-CTR-02 | Race suspend, blacklist and reactivate against the same contractor. | Exactly one valid state transition from the expected prior status; no stale overwrite; audit matches final transition. |
| TX-CTR-03 | Race contractor detail update/delete/archive with lifecycle/payment action. | Revalidate status/scope inside transaction; financial/history guards remain intact. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 13. Timesheet scope and audit tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-TS-01 | User with timesheets:approve submits foreign timesheet ID to approve endpoint. | 404/403; no approval state or payroll recalculation changes. |
| SEC-TS-02 | Create single/bulk timesheets with foreign contractorId, machineryId or contractId, including mismatched contractor-contract-machine relationships. | Reject entire request before timesheet/rate snapshot/audit writes. |
| SEC-TS-03 | Update in-scope timesheet to foreign contractor/machinery/contract IDs. | Reject; original row and rate snapshot remain unchanged. |
| TX-TS-01 | Fail bulk audit after bulk timesheet creation; fail audit on update/delete. | Timesheet mutations and audit commit/roll back atomically. |
| TX-TS-02 | Race timesheet approval with edit/delete and claim creation. | Approved snapshot and claim eligibility remain consistent; no duplicate or stale posting. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 14. Attendance employee roster and create tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-ATT-02 | Create attendance for foreign employee with no attendance row for that date. | Reject before attendance row or payroll recalculation. |
| SEC-ATT-03 | Bulk create attendance for foreign employee with no existing attendance row. | Reject the unauthorized row/batch according to atomicity policy; no foreign attendance created. |
| SEC-ATT-04 | Call day roster as a project-limited user while other companies have active/inactive employees. | Only authorized employees, schedules and attendance states appear; totals exclude foreign employees. |
| SEC-ATT-05 | Bulk attendance contains a mix of in-scope new rows and foreign new rows. | Enforce explicit all-or-nothing or partial-result policy; never create out-of-scope rows. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 15. Loan isolation and repayment transaction tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-LOAN-01 | Create loan for employee outside caller scope. | Reject before loan/cash/wallet/audit writes. |
| SEC-LOAN-02 | PATCH or repay loan belonging to foreign employee. | 404/403; loan, cash transaction and wallet unchanged. |
| SEC-LOAN-03 | Approve a LOAN_REPAYMENT cash transaction whose employeeId differs from linked loan.employeeId. | Reject; no loan balance or wallet mutation. |
| TX-LOAN-01 | Inject failure after repayment cash transaction insert but before loan balance update. | All repayment, loan balance/status, wallet and audit writes roll back together. |
| TX-LOAN-02 | Inject wallet recompute/audit failure during approved and pending loan creation. | No silent partial lifecycle; committed state has durable retry/audit status or full rollback. |
| TX-LOAN-03 | Concurrent repayments against same loan balance. | Conditional balance update prevents over-repayment and duplicate posting. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 16. Company-wallet assignment and tenant tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-WAL-01 | User with wallets:view requests `?employeeId` for employee outside their scope. | 404/403 or empty scoped result; no foreign wallet balances/assignment data. |
| SEC-WAL-02 | Non-admin user accesses wallet with employeeIds restricted but no walletUser rows. | Access follows explicit employee/user assignment policy; no accidental universal access. |
| SEC-WAL-03 | Wallet manager creates/updates wallet with employeeIds/userIds from another company. | Reject before relation replacement; existing assignments remain intact. |
| SEC-WAL-04 | User lists wallet transactions or transfers from/to wallet assigned to another company/employee group. | Deny based on consistent wallet access and company ownership. |
| TX-WAL-01 | Fail one wallet assignment relation insert during update. | Old assignment set is preserved; no partial replacement. |
| SEC-WAL-05 | Attempt transfer between wallets owned by different companies. | Reject unless explicit intercompany transaction policy is invoked. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 17. Employee-wallet transfer authorization and atomicity tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-EW-01 | Transfer between employee A in caller scope and employee B outside scope. | Reject before account creation, transfer row or balance change. |
| SEC-EW-02 | Transfer cash from foreign employee to company wallet without caller wallet access. | Deny; employee balance and company wallet unchanged. |
| SEC-EW-03 | Transfer to inactive company wallet. | Reject unless explicit reactivation/override policy applies. |
| SEC-EW-04 | Use force=true as a role without explicit force-transfer authority. | Deny; no overdraft. |
| TX-EW-01 | Fail audit or destination wallet credit after employee cash return is prepared. | Cash return, company wallet credit, employee balance and audit commit/roll back atomically. |
| TX-EW-02 | Concurrent employee-to-employee transfers against same balance. | Conditional balance update prevents overdraft and duplicate transfer. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 18. Fuel-transaction reference and settlement tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-FUEL-03 | Create purchase/transfer/issue using foreign asset, source container, destination container, contractor or machinery IDs. | Reject before stock, fuel transaction, usage, settlement, expense or audit mutation. |
| SEC-FUEL-04 | Update in-scope fuel transaction to foreign container/contractor/machinery/asset. | Reject; transaction, usage and settlement snapshots remain unchanged. |
| SEC-FUEL-05 | Query stock with foreign containerId. | 404/403; no foreign container metadata or stock balance. |
| SEC-FUEL-06 | Create purchase expense with walletId the caller cannot access or wallet inactive. | Reject before purchase expense/wallet mutation. |
| TX-FUEL-01 | Fail settlement sync after source transaction/usage update. | Source, usage and settlement remain consistent; atomic rollback or durable retry state. |
| TX-FUEL-02 | Fail audit after fuel purchase/issue/transfer transaction. | Mutation and audit are atomic or durable outbox records audit obligation. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 19. Employee financial nested-write tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-EMP-08 | Reimburse approved expenses for employee outside caller scope. | 404/403; no reimbursement cash transaction, expense marker, accounting or wallet mutation. |
| SEC-EMP-09 | Reimburse in-scope employee expense from wallet outside caller access or inactive wallet. | Deny; no wallet deduction or reimbursement record. |
| SEC-EMP-10 | Create salary-history change for foreign employeeId. | Deny before salary history, base salary or employee audit mutation. |
| SEC-EMP-11 | Upload employee contract/document using foreign employeeId. | Deny before file write; no public file URL. |
| SEC-EMP-12 | Approve leaveId belonging to employee B through employee A URL. | Reject; leave state and audit remain unchanged. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 20. Payroll nested-route isolation tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-PAY-02 | PATCH payroll URL A with lineId belonging to payroll B. | Reject; no line, payroll total or audit mutation. |
| SEC-PAY-03 | GET/POST allocations, audit or payments for foreign payroll ID. | 404/403; no foreign payroll, employee, payment or audit details. |
| SEC-PAY-04 | Delete foreign payroll or adjustment ID using payroll manage permission. | Reject; payroll/adjustment and accounting unchanged. |
| SEC-PAY-05 | Bulk approve payload includes foreign-company DRAFT payroll IDs. | Only in-scope payrolls approved; foreign IDs excluded and not disclosed. |
| SEC-PAY-06 | Query period-expenses with foreign employeeId. | 404/403 or empty scoped result; no foreign expense totals/counts. |
| SEC-PAY-07 | Run reconcile-payments with no IDs and with mixed in-scope/foreign payrollIds. | Reconcile only authorized employee/payroll set; dry-run and actual modes share same scope. |
| TX-PAY-02 | Concurrent bulk approval, payment posting and reconciliation for same payroll. | Exactly-once settlement; no double salary expense, cash transaction or wallet deduction. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 21. Record-access grant authorization tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-ACL-01 | Caller with expenses:view queries grant list for foreign employee/contractor/payroll/asset IDs. | 404/403; no grant metadata or user PII disclosed. |
| SEC-ACL-02 | Record owner grants access to user outside record company/project. | Reject unless recipient has valid membership in same authorized tenant/project. |
| SEC-ACL-03 | Non-owner with expenses:edit but no grant-management authority revokes arbitrary grant ID. | Deny; grant remains active. |
| SEC-ACL-04 | Revoke grant on foreign entity through ID enumeration. | Deny; no cross-tenant grant mutation. |
| TX-ACL-01 | Fail audit after grant upsert or revoke. | Grant and audit commit/roll back atomically. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 22. Settings and logo-upload tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-SET-01 | Unauthenticated caller GETs settings. | Only explicitly public company branding fields returned; tax ID/contact/admin flags withheld or endpoint protected. |
| SEC-SET-02 | Upload SVG with script payload, MIME/extension mismatch or spoofed image type. | Reject or sanitize/re-encode to safe raster; never serve active SVG from public uploads. |
| SEC-SET-03 | Settings admin updates company identity/tax/signup fields. | Actor, timestamp and changed-field audit receipt recorded. |
| TX-SET-01 | Fail settings audit after update. | Settings mutation and audit commit/roll back atomically. |
| LIFE-SET-01 | Replace logo repeatedly and abandon upload before settings update. | Orphaned files are cleaned; old logo lifecycle and cache invalidation are deterministic. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 23. Legacy sync failure and concurrency tests

| ID | Scenario | Required result |
|---|---|---|
| SYNC-01 | Force one row upsert failure in a batch. | Sync reports failure/partial state explicitly; watermark does not advance past unprocessed row. |
| SYNC-02 | Trigger updatedAt query failure for a table. | Sync fails closed; never silently switches to full-table export. |
| SYNC-03 | Run sync concurrently on two application instances. | Durable lock prevents overlapping syncs and duplicate/conflicting writes. |
| SYNC-04 | Simulate identity/permission ID conflicts and cross-company data. | Explicit mapping/conflict policy; no permission or identity overwrite without approved reconciliation. |
| SYNC-05 | Restart process during sync and retry. | Durable cursor/checkpoint resumes safely; completed rows are idempotent and failed rows are retried. |

Planning only; do not execute sync or run DB tests while Phase B remains frozen.


## 24. BFF token and compatibility reconciliation tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-BFF-01 | Refresh legacy-compatible session and inspect JSON/body. | No legacy JWT or access/refresh credential appears in JSON; credentials only in HttpOnly Set-Cookie. |
| SEC-BFF-02 | Attempt to use BFF refresh token on business/legacy upstream route. | Refresh credential is never forwarded outside Rust refresh/logout operations. |
| TX-BFF-01 | Rust user PATCH fails after legacy compatibility update; compensation also fails. | Durable reconciliation state and admin-visible repair status; no silent divergence. |
| TX-BFF-02 | Audit insert fails during BFF user compatibility update. | Mutation is rolled back or durable audit obligation recorded. |
| SEC-BFF-03 | Non-super-admin calls identity mapping/admin user/permission endpoints. | Rust canonical authorization denies; BFF origin check alone never grants access. |

Planning only; no tests were implemented or executed.


## 25. Legacy logout revocation tests

| ID | Scenario | Required result |
|---|---|---|
| AUTH-01 | Rust logout returns 500/503 or times out while legacy logout is called. | Client does not receive success unless revocation is confirmed; if local cookies are cleared, durable revocation retry/status is recorded. |
| AUTH-02 | Reuse access/refresh session after logout response. | Canonical Rust session is revoked or response explicitly reports incomplete logout; session cannot remain silently active. |
| AUTH-03 | Compare BFF logout and legacy logout failure behavior. | Both routes have documented, consistent revocation semantics; local cookie clearing does not mask server-side failure. |

Planning only; no tests were implemented or executed.


## 26. BFF legacy-fallback end-to-end auth tests

| ID | Scenario | Required result |
|---|---|---|
| AUTH-BFF-01 | Send valid Rust access cookie + legacy compatibility cookie to BFF path classified as legacy. | BFF-to-legacy request authenticates successfully while canonical Rust session, identity mapping, company and project constraints are enforced. |
| AUTH-BFF-02 | Send Authorization Bearer only through BFF fallback with missing/expired Rust access session. | Deny; bearer token alone never authenticates. |
| AUTH-BFF-03 | Project-limited Rust user calls legacy fallback path. | Deny by explicit legacy company-wide/project policy or route to Rust; never bypass scope. |
| AUTH-BFF-04 | Missing legacy cookie but valid Authorization Bearer and live Rust session. | Behavior follows one explicit trusted contract; no accidental cookie/header mismatch. |

Planning only; no tests were implemented or executed.


## 27. Expense update reference and wallet authorization tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-EXP-03 | Update scoped expense with foreign paidById/paidToId/paidToContractorId/paidByContractorId. | Reject before changing expense or wallet/employee balances. |
| SEC-EXP-04 | Update approved expense to unauthorized/inactive company wallet. | Reject; old wallet deduction remains correct and no new wallet is touched. |
| TX-EXP-01 | Inject failure during wallet reversal/deduction/audit on expense PUT. | Expense row, both wallet ledgers and audit roll back together. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 19. Contractor advance, claim, payment and authorization tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-CF-01 | Create claim using foreign contract ID. | Reject before claim/line/schedule/audit writes. |
| SEC-CF-02 | Create claim with a mix of approved timesheets from another contractor/project or a contract not visible to caller. | Reject all foreign references; no claim or timesheet reuse. |
| SEC-CF-03 | Create manual claim using foreign contract or schedule-item IDs. | Reject before claim/line/schedule linkage. |
| SEC-CF-04 | Create advance/payment with contractId belonging to another contractor. | Reject before expense, wallet, advance/payment and ledger writes. |
| SEC-CF-05 | Create advance/payment with walletId caller cannot access. | Deny before wallet/expense/ledger mutation. |
| SEC-CF-06 | Replay an Idempotency-Key belonging to a different contractor/payment. | Never return the unrelated payment; conflict or safe scoped replay only. |
| SEC-CF-07 | Call claim mutation service with foreign claim ID from a direct/internal caller. | Service-level scope/tenant policy rejects; route precheck is not the only barrier. |
| SEC-CF-08 | Allocate a contract-bound payment to claim on another contract for same contractor. | Enforce documented cross-contract allocation policy. |
| TX-CF-01 | Fail authorization audit during create/update/revoke or deduction-removal audit. | Mutation and audit commit/roll back atomically or durable outbox records obligation. |
| TX-CF-02 | Run two claim approval/post requests concurrently for same claim. | Exactly one liability posting, recovery set and postedAt transition. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 20. Contractor profile and nested-resource tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-CP-01 | Upload contractor ID image with a foreign contractorId. | 404/403 before filesystem write; no public foreign path created. |
| SEC-CP-02 | Update/delete contact, bank account or document using child ID from a different contractor than URL parent. | 404/403; foreign child unchanged. |
| SEC-CP-03 | Set contractor document fileUrl to an arbitrary external URL or another contractor's upload path. | Reject; only validated owned document references accepted. |
| SEC-CP-04 | contractors:view role requests contractor detail with restricted PII policy. | Return only fields authorized for that role. |
| TX-CP-01 | Inject audit failure during contractor profile update, contact/document/bank CRUD or bank verification. | Mutation and audit roll back together or durable outbox captures audit obligation. |
| TX-CP-02 | Race nested child reassignment/deletion with update under another parent URL. | Parent-child invariant enforced at write transaction; no cross-parent mutation. |
| SEC-CP-05 | Invoke contractor ledger/outstanding/compliance service from internal caller without route precheck. | Service boundary enforces scope or is inaccessible to untrusted callers. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 21. Fuel usage and container authorization tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-FU-01 | Create single fuel usage with foreign contractor, machinery, container or linkedExpense ID. | Reject before stock, fuel transaction, usage or settlement writes. |
| SEC-FU-02 | Bulk create with a foreign contractor/machinery ID or container outside asset scope. | Reject entire batch; no stock or usage mutation. |
| SEC-FU-03 | Caller with only content:fuel-containers requests fuel containers. | Return only approved static metadata, never global live stock balances or transaction totals. |
| SEC-FU-04 | Update in-scope usage to foreign contractor/machinery/expense reference. | Reject; usage, fuel transaction and settlement remain unchanged. |
| SEC-FU-05 | Summary usage rows include a machinery ID outside caller machinery scope. | Exclude foreign machinery metadata and grouped type totals. |
| TX-FU-01 | Inject audit failure during single create/update, bulk create or delete. | Mutation and audit are atomic or durable outbox records obligation; no false delete audit. |
| SEC-FU-06 | Bulk issue request attempts billable treatment if unsupported. | Explicitly reject or document non-billable behavior; never create inconsistent claimable stock issue. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 22. Contractor report and dashboard scope tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-CR-01 | Expense scope includes contractor IDs outside caller contractor scope; request contractor dashboard. | No foreign contractor names or portfolio amounts are returned unless dashboard policy explicitly grants global reporting. |
| SEC-CR-02 | Machinery scope includes machinery assigned to a contractor outside caller contractor scope. | Financial report excludes or redacts foreign contractor name/payment details consistently with policy. |
| SEC-CR-03 | Call report/ledger service directly with contractorId outside authorized scope. | Internal boundary prevents unauthorized direct invocation or service enforces scope. |
| VAL-CR-01 | Send invalid date strings, impossible dates, and from > to to all contractor report endpoints. | Consistent 400 validation; no silently broadened or malformed report. |
| SEC-CR-04 | User has narrower contractor visibility but broad timesheet/expense aggregates. | Contractor dashboard totals follow documented global-vs-portfolio scope consistently. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 23. Machinery lifecycle and assignment tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-MA-01 | Create or edit machinery with contractorId outside caller contractor scope. | Reject before machinery/assignment/pointer mutation. |
| SEC-MA-02 | Transfer in-scope machinery to foreign contractor or contract belonging to another contractor. | Reject; assignment history and assignedContractorId unchanged. |
| SEC-MA-03 | Update assignment contractId to unrelated contractor/project contract. | Reject; assignment history unchanged. |
| SEC-MA-04 | Create/update daily log with contractId unrelated to machine's assigned contractor/project. | Reject; no log mutation. |
| SEC-MA-05 | Use content:machinery-rates permission with foreign machinery ID. | Return only approved reference rates or deny; no private rate disclosure. |
| SEC-MA-06 | Upload driver ID image with foreign machineryId. | 404/403 before filesystem write; file not publicly retrievable. |
| SEC-MA-07 | Directly invoke assignment/log/downtime service with foreign child ID. | Service boundary denies or requires authorized scoped context. |
| TX-MA-01 | Inject audit failure during assignment/log/downtime mutation or bulk status update. | Mutation and audit atomic or durable outbox captures obligation. |
| TX-MA-02 | Race assignment child mutation with parent reassignment/authorization revocation. | Parent-child and tenant relationship revalidated in transaction. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 24. Asset and asset-log authorization tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-AS-01 | Create asset log with assetId outside caller asset scope. | Reject before log/audit write. |
| SEC-AS-02 | Create asset log with operatorId outside caller employee/user scope. | Reject; no foreign operator reference. |
| SEC-AS-03 | Create/update asset with assignedToId outside caller scope/company. | Reject; existing assignee remains unchanged. |
| SEC-AS-04 | Read scoped asset whose nested maintenance/log/fuel or expense rows include records outside caller child scopes. | Return only independently authorized child rows and expense fields. |
| SEC-AS-05 | Asset-log stats aggregate includes asset ID outside caller asset scope. | Exclude foreign asset name and totals. |
| SEC-AS-06 | Upload document to existing asset without asset edit permission or parent scope. | Deny before file write; sensitive file not public. |
| TX-AS-01 | Inject audit failure during asset update/delete or asset-log create/update/approve/delete. | Mutation and audit atomic or durable outbox captures audit obligation. |
| OBS-AS-01 | Fail one asset-log stats query. | Endpoint reports failure/partial status; does not silently report false zero. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 25. Inventory tenant, project and idempotency tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-INV-01 | User from Company A lists items, warehouses, stock, transactions, alerts or valuation while Company B has records. | Return only Company A records and totals. |
| SEC-INV-02 | Post receipt/issue/return/consumption using item and warehouse from different companies. | Reject before balance or ledger mutation. |
| SEC-INV-03 | Transfer stock between warehouses in different companies/projects. | Reject unless an explicit intercompany transfer workflow is used. |
| SEC-INV-04 | Set projectId from another company or unrelated to warehouse. | Reject; project reference must be relational and same-company. |
| SEC-INV-05 | Reconcile balances as Company A user with no explicit item/warehouse filters. | Recompute only Company A authorized ledger rows. |
| SEC-INV-06 | Replay idempotency key from Company B movement as Company A user. | Never return foreign transaction or transfer pair; safe tenant-bound replay only. |
| SEC-INV-07 | Create/update item with category/UOM from another company, or category with foreign parent. | Reject via service validation and composite FK. |
| TX-INV-01 | Concurrent cross-warehouse transfer and replay with same idempotency key. | Exactly one transfer pair; no cross-tenant leakage and both balances consistent. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 26. Expense reference, wallet and attachment tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-EX-01 | Single expense create with foreign paidById, paidToId, paidToContractorId or paidByContractorId. | Reject before expense, wallet, audit or ledger mutation. |
| SEC-EX-02 | Update scoped expense to employee/contractor references outside caller scope. | Reject; existing expense and wallet ledger remain unchanged. |
| SEC-EX-03 | Create/update expense using wallet caller cannot access or wallet inactive. | Deny before deduction/reversal; no wallet or expense mutation. |
| SEC-EX-04 | Bulk expense includes foreign paidByContractorId. | Reject entire batch before any expense creation. |
| SEC-EX-05 | Invoke asset/fuel purchase-expense helper with wallet outside caller's access. | Helper enforces wallet access or accepts a validated capability; no deduction. |
| SEC-EX-06 | Upload attachment with MIME/extension mismatch or attempt to retrieve another user's attachment. | Reject invalid content; private retrieval enforces expense authorization. |
| TX-EX-01 | Employee wallet projection rebuild fails after expense transaction commits. | Durable retry/outbox records pending recompute; user-visible state not silently stale. |
| VAL-EX-01 | Submit invalid expenseDate or impossible calendar date. | 400; no invalid Date persisted. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 27. Contract lifecycle and variation concurrency tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-CT-01 | User with contracts:edit but without contracts:approve sets DRAFT contract to ACTIVE. | Deny; contract remains DRAFT and schedule is not activated. |
| SEC-CT-02 | User with contracts:edit but without contracts:approve sets ACTIVE contract to TERMINATED/COMPLETED. | Deny unless an explicit non-approval transition is defined. |
| TX-CT-01 | Two concurrent requests approve the same PENDING variation. | Exactly one state transition and one contract value/rate effect. |
| TX-CT-02 | Concurrent approve and reject requests for the same PENDING variation. | Exactly one decision wins; losing request returns conflict; no partial effects. |
| SEC-CT-03 | Approve pending variation after parent contract is COMPLETED or TERMINATED. | Reject; contract value/rates remain unchanged. |
| TX-CT-03 | Delete contract rate while a timesheet concurrently snapshots that rate. | Either timesheet reference wins and delete is blocked, or delete wins and timesheet cannot reference it; no dangling reference. |
| VAL-CT-01 | Contract project is selected from a different company/project scope. | Reject through relational project FK and company scope. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 28. Project-cost report privacy and scope tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-PC-01 | User with projectCost:view but limited employee scope requests project-cost summary. | Only authorized employees and salary details appear; foreign/inactive employee PII is excluded per policy. |
| SEC-PC-02 | Timesheet scope includes contractor outside caller contractor scope. | Contractor name and per-contractor cost detail are redacted/excluded unless policy explicitly permits. |
| SEC-PC-03 | Expense/cash scope is broader than employee/contractor scope in project-cost main report. | Related entity names/details follow their own visibility rules. |
| VAL-PC-01 | Main project-cost endpoint receives invalid or reversed date window. | 400; no silently broadened or malformed report. |
| VAL-PC-02 | Project-cost summary salary accrual is displayed. | Clearly labeled cumulative-to-date basis or filtered by explicit reporting window. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 29. Payroll employee scope, wallet and concurrency tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-PR-01 | Generate payroll with explicit employeeIds including employee outside caller scope. | Reject foreign employee before payroll/loan/advance/audit mutation. |
| SEC-PR-02 | PATCH payroll URL /A with lineId belonging to payroll /B. | Reject; no payroll B mutation. |
| SEC-PR-03 | Delete payroll, view audit/payments/allocations or record payment for foreign employee payroll ID. | 404/403; no foreign payroll or payment metadata disclosed. |
| SEC-PR-04 | Bulk approve caller-supplied draft payroll ID outside employee scope. | Skip/deny; no approval/accounting/loan allocation. |
| SEC-PR-05 | Reconcile payroll payments with no IDs while caller has limited employee scope. | Reconcile only authorized employee payrolls; never global mutation. |
| SEC-PR-06 | Create/delete adjustment or request period expenses for foreign employee/adjustment. | Deny before financial read/write. |
| SEC-PR-07 | Generate/edit/pay payroll using company wallet outside caller access or inactive wallet. | Deny; no wallet deduction or payroll payment. |
| SEC-PR-08 | Set PayrollPayment evidenceUrl to arbitrary external URL or another employee's private file. | Reject; only authorized private evidence references accepted. |
| TX-PR-01 | Two concurrent approvals of same DRAFT payroll. | Exactly one approval/accounting accrual/advance and loan allocation. |
| TX-PR-02 | Two concurrent payments against same remaining payroll balance. | Conditional balance update prevents overpayment/duplicate cash, expense and accounting entries. |
| TX-PR-03 | Inject failure during payroll adjustment audit/recalculation. | Adjustment + employee audit + payroll audit/recalc state atomic or durable retry. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 30. Employee directory, salary permission and HR action tests

| ID | Scenario | Required result |
|---|---|---|
| SEC-EMP-01 | content:employees-only caller requests lite/full employee list with employees across companies/projects. | Only explicitly visible employee IDs returned; full PII restricted to authorized HR roles. |
| SEC-EMP-02 | Caller with employees:edit but without employees:salary:manage creates/updates employee salary. | Reject salary field while allowing other permitted profile fields. |
| SEC-EMP-03 | Bulk activate/deactivate/delete includes employee outside caller scope or financially linked employee. | Reject/skip foreign IDs and preserve financial-link deletion guard. |
| SEC-EMP-04 | Employee URL /A payroll POST supplies payrollId for employee /B. | Reject; no approval/revert of payroll B. |
| SEC-EMP-05 | Reimburse foreign employee or use wallet caller cannot access. | Deny before cash, wallet, expense, accounting or audit mutation. |
| SEC-EMP-06 | Create salary history or project assignment for employee outside caller scope. | Reject before salary/assignment/audit writes. |
| SEC-EMP-07 | User with employees:view but no employees:salary:view requests dashboard. | Salary totals/averages omitted or denied. |
| SEC-EMP-08 | Upload ID image to foreign employeeId or retrieve another employee's ID URL. | Deny before write; sensitive document retrieval is private and authorized. |
| TX-EMP-01 | Inject audit failure during employee profile update or bulk action. | Mutation and audit atomic or durable outbox captures audit obligation. |

Planning only; no test implementation or execution is authorized while Phase B remains frozen.


## 10. Employee directory, profile and HR action test additions

| ID | Scenario | Required result |
|---|---|---|
| SEC-EMP-03 | Create/update employee salary while caller has employees:create or employees:edit but lacks employees:salary:manage. | Salary mutation is denied; non-salary fields follow their own permission; response and audit do not disclose salary. |
| SEC-EMP-04 | Read/approve/revert payroll through `/employees/{id}/payroll` using a payrollId belonging to another employee or company. | Parent employee is resolved under caller scope and payrollId must belong to that URL employee; no foreign payroll read or transition. |
| SEC-EMP-05 | Reimburse expenses for a foreign employee or deduct from an unauthorized/inactive company wallet. | Reject before reimbursement flags, wallet, accounting or audit changes; service enforces actor/scope and wallet access in transaction. |
| SEC-EMP-06 | Create salary history or employee-project assignment against a foreign employee; assignment references an unrelated/foreign project. | Reject before write; employee and project relationship is company/project-valid; assignment audit is recorded. |
| SEC-EMP-07 | User has employees:view but lacks employees:salary:view and requests employee dashboard aggregates. | Salary totals and averages are omitted or separately permission-gated; no aggregate salary inference. |
| SEC-EMP-08 | Upload an identity document for a foreign employee or retrieve an employee ID image through a public URL. | Parent scope and edit permission are required; stored identity image is private and authenticated retrieval is enforced. |
| SEC-EMP-09 | Query employee lite/full picker list through employees:view or content:employees across company/project boundaries. | Both modes apply employee scope; full PII additionally requires explicit field permissions. |
| TX-EMP-01 | Force audit insertion failure after employee profile/salary update or bulk action. | Employee mutation and audit commit/rollback atomically; no unaudited profile or bulk state change. |
| SEC-EMP-10 | Bulk activate/deactivate/delete with mixed in-scope and foreign employee IDs, including an employee with financial links. | Foreign IDs remain unchanged; delete retains the single-delete financial-link guard; result/audit lists only authorized affected IDs. |

These cases extend SEC-EMP-01/02 and the existing employee coverage. Existing tests cover salary-field hiding on profile/list, bulk deactivation date behavior, statement calculations and upload type/size; they do not cover the adversarial cases above. Test source was inspected, not executed.


## 11. Reporting, dashboard and aggregate-scope test additions

| ID | Scenario | Required result |
|---|---|---|
| SEC-REP-01 | Project-cost summary is requested by a user whose employee scope excludes employees in another company/project. | Salary accrual, paid salary detail, employee names and aggregate totals include only authorized employees; salary permission is independently enforced. |
| SEC-REP-02 | Project-cost summary includes approved timesheets for machinery outside the caller's machinery scope but inside a broader timesheet scope. | Machinery-cost totals and contractor attribution are limited to the scoped machinery ID set; no out-of-scope machinery cost is inferred. |
| SEC-REP-03 | Contractor dashboard and machinery contractor-summary enrichment resolve contractor names from IDs returned by scoped aggregates. | Enrichment lookups apply contractor scope or a verified same-tenant invariant; foreign contractor names and metadata never leak. |
| SEC-REP-04 | Machinery-supply consumption report is invoked by a user with report permission but no scope over the referenced machinery/supply records. | Aggregate service receives and enforces actor scope; totals, item names and machinery labels exclude foreign records. |
| SEC-REP-05 | Dashboard/report aggregates are compared with the same caller's authorized detail rows across company/project boundaries. | Totals reconcile exactly to authorized rows; no count, trend, top-N, average or grouped label leaks foreign data. |

Existing positive controls include contractor portfolio reports using contractor scope, scoped contractor statement resolution, scoped contractor/machinery dashboards, scoped expenses dashboard aggregates, and restricted WATCHER tests. These cases target the specific remaining report enrichment and aggregate gaps; tests were inspected, not executed.


## 12. Frontend transport, BFF fallback and browser cutover acceptance

| ID | Scenario | Required result |
|---|---|---|
| SEC-FE-01 | A feature screen still calls a direct legacy `/api/*` path after its Rust BFF route is registered. | Test proves the mounted screen's actual request path and intended backend; no claim of Rust cutover based only on prefix registration. |
| SEC-FE-02 | Feature client is switched to `/api/bff/*` but its request method, query/body DTO, response envelope or error status differs from the legacy contract. | Adapter preserves documented UI contract or the screen is deliberately updated with browser tests; no silent data/permission downgrade. |
| SEC-FE-03 | BFF routes a legacy fallback request while stripping cookies and forwarding only Authorization, but legacy auth middleware reads cookies in production. | Full BFF-to-legacy integration test authenticates only when canonical Rust session, explicit identity mapping, company and project policy all pass; invalid or unmapped session is denied. |
| SEC-FE-04 | Legacy refresh response is inspected by browser JavaScript. | Access/refresh tokens never appear in JSON or browser-readable storage; only HttpOnly cookie behavior is accepted. |
| SEC-FE-05 | A mixed legacy/Rust screen performs a financial operation across both clients (e.g. cash advance/reimbursement/payroll plus wallet). | Both domains authorize source and destination, preserve amount units and ledger semantics, and rollback/compensate safely on partial failure. |
| SEC-FE-06 | Project-cost report, PDF/export or upload/download is requested with broad report permission but no scope to an underlying employee, machine, project or parent record. | Data request and generated output use identical authorized row scope; raw direct fetch and export paths cannot bypass service authorization. |
| SEC-FE-07 | User has access to a screen but lacks method-level permission for its nested tab/action. | Direct API call is denied regardless of hidden/disabled UI controls; no database, wallet, stock, audit or file side effect. |
| SEC-FE-08 | A feature is declared migrated based on a Rust route and unit tests while the mounted UI still calls legacy `/api/*`. | Cutover gate fails until the actual mounted page, nested tabs, hooks/stores and browser network path are verified against the BFF adapter. |
| TX-FE-01 | Mixed legacy/Rust mutation succeeds on one side but fails on the other (or times out and is retried). | No duplicate or orphan financial effect; transaction/outbox/idempotency or explicit reconciliation record makes outcome safe and observable. |
| WF-FE-01 | Browser acceptance covers project/settings pages but not a migrated domain's real list/create/approve/post/reverse/export workflow. | That domain remains not cut over; browser acceptance must exercise its actual UI and permission-denial cases. |

The matrix additions are acceptance planning, not implemented tests. They complement the route-specific SEC/TX/WF cases and do not imply a global BFF adapter should be added for every legacy prefix.
