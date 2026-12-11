# A8 Phase A Evidence — Endpoint-to-Test Coverage Crosswalk: Approvals, Asset Logs, Cash/Contractor Finance, Fuel and Maintenance

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Status:** **SOURCE-TO-TEST CATALOGUE CROSSWALK PREPARED; TEST EXECUTION NOT VERIFIED**  
**Authorization:** A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.

## 1. Purpose and evidence rules

This crosswalk connects the targeted source findings to concrete route families and the existing A8 adversarial test catalogue. It distinguishes four different states:

- **Source inspected:** a route/service file was fetched and its current source reviewed.
- **Test scenario catalogued:** an acceptance scenario exists in the A8 adversarial test-gap matrix.
- **Test implementation verified:** an exact test file and test case were inspected and shown to exercise the scenario.
- **Test executed:** a run on a named code commit produced a recorded result.

Only the first two states are established by this crosswalk for the newly reviewed route groups, except where an earlier artifact explicitly records an existing test. A scenario ID in a planning document is not proof of an implemented test. No test was run for this crosswalk.

## 2. Endpoint-to-test matrix

| Domain / endpoint family | Source evidence | Existing A8 test IDs | Coverage disposition |
|---|---|---|---|
| Generic approval queue GET | `src/app/api/approvals/route.ts` — blob `b4931c37827b772b82c559a8b318b678d1de5847`; one approval permission gates a combined multi-entity queue; entity filter exists, but per-entity record scope is not visible in reviewed queries | New `SEC-APP-01` | Scenario catalogued here; exact test implementation and execution not verified |
| Single approval POST | `src/app/api/approvals/[entity]/[id]/route.ts` — blob `4c57b2cef901f840f632c64d063b99501c3ca217`; entity permission checked, generic target loaded/updated by ID; claims delegate to separate service | New `SEC-APP-02`, `WF-APP-01` | Entity permission positive control recorded; record-scope and workflow transition test implementation/execution not verified |
| Bulk approval POST | `src/app/api/approvals/bulk/route.ts` — blob `ac182bcf262e08977d540bde8a3c2194fea5f8b5`; permission checked per item; target lookup/update by ID; per-item partial success contract | New `SEC-APP-03`, `TX-APP-01` | Partial-result semantics must be explicit; no evidence here of cross-scope tests being implemented or run |
| Asset-log GET/POST | `src/app/api/asset-logs/route.ts` — blob `ebb428f18db2648988be23acc67d8a79d036bc0d`; list scope present; create accepts asset/operator IDs without visible scoped pair validation; audit is separate | Existing `SEC-AS-01`, `SEC-AS-02`, `TX-AS-01`; new `SEC-AS-07` | Scenarios catalogued; implementation/execution not verified |
| Cash advance create / employee-wallet funding paths | Cash-advance create and employee wallet transfer paths identified in the Phase A source review; employee-wallet routes are detailed in [approvals/transfers/financial reads review](./phase-a8-approvals-transfers-and-financial-reads-review.md) | New `SEC-CASH-01`, `SEC-CASH-02`, `TX-CASH-01` | Exact cash-advance handler/test-file inventory remains to be pinned; no test implementation/execution claim |
| Contractor advance/payment create and allocation | Contractor financial create/update paths reviewed in the targeted financial pass; related claim/advance/payment test scenarios are in the adversarial matrix | Existing `SEC-CF-04`, `SEC-CF-05`, `SEC-CF-06`, `SEC-CF-08`, `TX-CF-01`, `TX-CF-02`; new `SEC-CF-09` | Existing catalogue covers contract mismatch, wallet access, idempotency and posting concurrency; payment target/project/beneficiary relationship coverage is expanded here. Implementation/execution not verified |
| Fuel usage single create | `src/app/api/fuel-usage/route.ts` — blob `395de3a3b1b39f5953393d6ba02dc7060ad135d9`; list scope present; create has transactional stock/settlement/usage flow but lacks visible scoped validation of all related IDs | Existing `SEC-FU-01`, `SEC-FU-04`, `TX-FU-01` | Scenario catalogue exists; test implementation/execution not verified |
| Fuel usage bulk create | Bulk fuel-usage route included in source review; every row and reference requires validation; bulk semantics must be explicit | Existing `SEC-FU-02`, `SEC-FU-06`, `TX-FU-01` | Scenario catalogue exists; exact bulk handler/test mapping remains to be pinned; execution not verified |
| Fuel-container permission / read surfaces | Fuel-container permission and global access policy reviewed; master-data visibility must not imply custody or project-operation authority | Existing `SEC-FU-03`, `SEC-FU-05`; new `SEC-FC-01` | Policy decision and live-balance exposure tests remain open; implementation/execution not verified |
| Maintenance create and status mutation | `src/app/api/maintenance/route.ts` — blob `d57c038fd90eb084fbc4f1e04d0cc1f78f82f85e`; GET scoped; POST resolves asset parent; maintenance row, asset status and audit effects are not consistently atomic | Existing `TX-AS-01`; new `SEC-MNT-01`, `TX-MNT-01`, `TX-MNT-02` | Existing generic audit test scenario is broad; dedicated failure-injection cases catalogued here; implementation/execution not verified |
| Payment authorization create/update/revoke | Payment-authorization lifecycle routes were included in targeted review; visible audit coverage was not established | Existing `TX-CF-01`; new `SEC-PAYAUTH-01`, `TX-PAYAUTH-01`, `TX-PAYAUTH-02` | Dedicated lifecycle audit and actor-attribution scenarios catalogued; exact route/test mapping and execution remain open |
| User directory / permission administration | User directory and permission-administration route families reviewed; policy requires separate directory-read and grant-management authority | Existing permission/project-scope catalogue; new `SEC-PERM-02`, `AUD-PERM-01` | Exact endpoint/test inventory and execution remain open |

## 3. Additional acceptance cases added by this crosswalk

| ID | Scenario | Required result |
|---|---|---|
| SEC-APP-01 | Actor has approval permission for only one entity type and queries the combined queue | Queue returns only entity types the actor is authorized to view and approve; no unrelated entity metadata |
| SEC-APP-02 | Single approve/reject submits a valid ID from another company/project or outside record scope | Deny; no status, audit, wallet or financial side effect |
| SEC-APP-03 | Bulk approval mixes authorized and unauthorized IDs across entity types | Each item is independently authorized; response accurately reports partial results; no unauthorized mutation |
| WF-APP-01 | User has entity action permission but lacks workflow authority or maker-checker separation | Deny transition; pending record unchanged |
| TX-APP-01 | Failure occurs during one bulk item after earlier items were processed | Behavior matches documented per-item partial-success contract; no item reports success without its state/audit effects |
| SEC-AS-07 | Asset-log create combines an in-scope asset with a foreign, inactive or unrelated operator | Deny before log/audit write |
| SEC-CASH-01 | Cash advance uses employee and wallet from different companies or caller scopes | Deny before cash transaction, advance, balance or audit write |
| SEC-CASH-02 | Cash advance uses a valid employee but a wallet the caller cannot manage or that is inactive | Deny; no ledger or balance change |
| TX-CASH-01 | Cash advance fails between financial posting and audit/allocation write | Transaction rolls back all related financial and audit effects |
| SEC-CF-09 | Contractor advance/payment uses a valid contract but mismatched project, beneficiary, payment target or wallet | Deny before expense, allocation, payment, wallet or ledger mutation |
| SEC-FC-01 | Global fuel-container permission is used to read live stock/custody or perform project usage without the relevant domain scope | Deny or return only explicitly approved static reference metadata |
| SEC-MNT-01 | Maintenance create/update references an asset outside caller scope or changes an unrelated asset status | Deny; no maintenance or asset state mutation |
| TX-MNT-01 | Maintenance row commits but asset status or audit write fails | Entire state transition rolls back or a formally approved transactional outbox preserves the audit obligation |
| TX-MNT-02 | Maintenance audit is written but maintenance mutation fails | No false success audit; transaction rolls back |
| SEC-PAYAUTH-01 | Payment authorization is created/updated with mismatched payment, beneficiary, contract, project or wallet | Deny before authorization mutation |
| TX-PAYAUTH-01 | Payment authorization create/update/revoke occurs | Durable actor-attributed audit event is recorded atomically with the lifecycle mutation |
| TX-PAYAUTH-02 | Two concurrent requests approve/revoke or update the same authorization | One valid state transition wins; the other conflicts; audit history is consistent |
| SEC-PERM-02 | Directory-view user lists or changes role/permission grants without manage authority | Deny; no grant disclosure or mutation |
| AUD-PERM-01 | Permission grant/revoke succeeds | Audit records actor, subject, company, permission, prior/new value and timestamp; revocation takes effect according to session policy |

## 4. Existing catalogue overlap and deduplication

Do not create duplicate test cases where an existing ID already covers the same behavior:
- Asset-log parent/operator authorization and audit atomicity overlap `SEC-AS-01`, `SEC-AS-02` and `TX-AS-01`.
- Fuel usage and container scope overlap `SEC-FU-01` through `SEC-FU-06` and `TX-FU-01`.
- Contractor advance/payment relationships overlap `SEC-CF-04` through `SEC-CF-08` and `TX-CF-01`/`TX-CF-02`.
- Maintenance audit behavior overlaps the broad asset audit scenario `TX-AS-01`, but dedicated failure injection remains useful to verify both mutation-before-audit and audit-before-mutation failure modes.

The new IDs add missing specificity; they do not imply test code exists.

## 5. Required next verification steps

1. Pin the exact route and service file paths for cash-advance creation, contractor advance/payment authorization lifecycle and user-directory/permission administration.
2. Inspect the corresponding test files and map each test function to the catalogue IDs above. Mark each as implemented, partial, missing or obsolete.
3. Inspect whether existing test fixtures cover two companies and multiple projects, and whether they assert zero database side effects after denial.
4. Check bulk approval tests against the actual per-item partial-success API contract; do not silently change it to all-or-nothing without a compatibility decision.
5. Add missing tests only in an explicitly authorized implementation phase. This crosswalk does not authorize code or test changes.
6. Execute targeted and full suites only on the dedicated isolated test database, then record exact commit SHA, command, run ID and result.
7. Keep same-code-head CI separate from documentation commit status.

## 6. Evidence limitations and phase boundary

- This is a source-to-test planning crosswalk, not proof that tests exist or pass.
- Existing A8 test IDs are catalogue entries unless a separate artifact explicitly records implementation/execution.
- No runtime code, tests, migrations, workflows, databases or production data were changed or executed.
- No Phase B migration or implementation was performed or authorized.

**Disposition:** the test-coverage planning crosswalk is prepared. Exact test-file inventory and test-function mapping remain the next Phase A evidence task. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Exact test-file inventory and implementation-level coverage review

The following test files were enumerated from the branch's `tests/api` and `tests/services` directories and fetched for source inspection. This section upgrades the earlier scenario-only crosswalk with actual test-function names. It still does not claim execution.

### 7.1 Approval queue and bulk actions

**Files inspected**
- `tests/api/approvals-list.test.ts` — blob `76c52096b0a7f66b67d6619bb224807705d790bf`.
- `tests/api/approvals-bulk.test.ts` — blob `1d314adef47aaf25c2cce221e830fa7c3e0c6f4b`.
- `tests/api/loans.test.ts` — blob `df087e434bd03e1f13bd1a4a17bbfbb0f1dd3b71` (approval pipeline coverage).

**Verified test functions by description**
- Approval list: pagination/count, second page, page clamp, unauthenticated request.
- Bulk approval: empty input rejection, approve multiple fuel records, skip already-approved record, create one audit log per approved record.
- Loan approval pipeline: pending loan appears in queue, approve disburses, reject does not disburse.

**Coverage conclusion**
- Implemented: basic authentication, pagination, happy-path bulk approval, already-approved skip, audit creation, loan approval/rejection business flow.
- Missing from the inspected tests: queue isolation by entity permission, foreign company/project record denial, direct single approve/reject scope denial, mixed-scope bulk authorization, maker-checker/workflow authority denial, and injected transaction/audit failure.
- The current bulk test confirms a happy path and audit creation, not cross-scope partial-result correctness.

### 7.2 Cash advances and employee-wallet transfers

**Files inspected**
- `tests/api/cash-advance-edit.test.ts` — blob `3d8efe28d4fee17cb38e298c1aa91e7f82ac4ca4`.
- `tests/api/cash-advance-duedate.test.ts` — blob `182b340bfa3d7c5db13049c3d4c44eb3525e6f4d`.
- `tests/api/loans.test.ts` — blob `df087e434bd03e1f13bd1a4a17bbfbb0f1dd3b71`.
- `tests/services/employee-wallet-to-company.test.ts` — blob `eb456f6f2578f1a3037f1b72fae69ac220741b27`.

**Verified test functions by description**
- Cash-advance edit: payroll recalculation, paid-payroll adjustment, missing edit permission, due-date edit, approved-delete guard, pending delete, payment/accounting/company-wallet debit, paid-on-create behavior, missing wallet rejection, and no double-counted wallet balance.
- Due-date: stores/list due date, overdue alerts and settlement behavior, invalid date rejection.
- Loans: admin/manager issue behavior, pending approval, amount validation, repayment, over-repayment rejection, manager repayment pending, loan edit restrictions.
- Employee-wallet-to-company service: successful transfer, no employee wallet, insufficient balance, non-positive amount, inactive target wallet rollback.

**Coverage conclusion**
- Implemented: significant financial lifecycle and basic permission/validation coverage, including an inactive-wallet rollback case at service level.
- Missing from inspected tests: caller-scope denial for foreign employee IDs, employee/wallet cross-company relationship denial, caller access denial for a valid but unauthorized wallet, cash-advance audit failure rollback, and concurrency/idempotency for cash-advance create/payment.
- The service test constructs a single user/employee and wallet context; it does not establish multi-company isolation.

### 7.3 Contractor advances and payments

**File inspected**
- `tests/api/contractor-financials.test.ts` — blob `c8d069f74313e9e3ff15367d40dac63f880d5686`.

**Verified test functions by description**
- Claim creation from approved timesheets and rejection of unapproved/other-contract timesheets.
- Permission denial for claim creation.
- Claim deductions and state guards.
- Approval queue appearance, guarded workflow transitions, exactly-once liability posting, repeat approval rejection and concurrent double-approve protection.
- Advance disbursement, FIFO recovery, write-off permission.
- Payment cash-out, idempotent retry, allocation/outstanding guards, reversal, wallet deduction/refund, insufficient wallet balance rejection.
- Read-only watcher sees empty claim list and receives 404 for direct IDs.

**Coverage conclusion**
- Implemented: substantial contractor claim/advance/payment lifecycle, posting concurrency, idempotency and some visibility controls.
- Missing from inspected tests: create advance/payment with a foreign or mismatched contract/contractor/project; inaccessible or foreign wallet; mismatched beneficiary/payment target; cross-contract allocation policy; service-level direct invocation with foreign entity IDs. The watcher test is a positive access-control test for claim reads, not proof of all financial mutation scope.

### 7.4 Fuel usage and containers

**Files inspected**
- `tests/api/fuel.test.ts` — blob `a908db06f7ce9245de3ae7aa73f2b29aaa8571aa`.
- `tests/api/fuel-billing.test.ts` — blob `7fa3f56324da22e436207a371eee97b4589ef295`.

**Verified test functions by description**
- Fuel stock purchase/internal transfer, stock bounds, valid issue, quantity/cost update, mismatched container fuel type, overdraw rejection, usage detail read.
- Billable override snapshots, default price, non-billable behavior, settlement resynchronization, claim-lock protection, deletion/voiding rules.

**Coverage conclusion**
- Implemented: stock arithmetic, fuel-type consistency, insufficient-stock behavior, billable settlement lifecycle and claim-lock protections.
- Missing from inspected tests: foreign contractor/machinery/container/linked-expense scope denial, single/bulk usage cross-company references, update to foreign references, global fuel-container permission exposure policy, container custody/project isolation and audit-failure rollback.
- The inspected fuel tests validate domain and stock rules, not multi-company authorization.

### 7.5 Asset logs, maintenance and payment authorizations

**Directory inventory result**
- The enumerated `tests/api` directory contains `assets-upload.test.ts`, but no dedicated `asset-logs.test.ts` or `maintenance.test.ts`.
- The enumerated `tests/api` directory contains no dedicated `payment-authorizations.test.ts`.
- The upload test covers image/PDF upload, invalid type, size and authentication. It does not test asset-log operator binding or maintenance/audit atomicity.
- The maintenance and asset-log route source files were reviewed, but no matching dedicated test file was found in the inspected `tests/api` directory.

**Coverage conclusion**
- Missing from the inspected API test directory: asset-log parent/operator scope, asset-log audit failure, maintenance create/update scope, maintenance/asset-status/audit atomicity, payment-authorization lifecycle audit and concurrency.
- A similarly named test outside `tests/api` was not established by this directory inventory; repository-wide absence is therefore not claimed.

### 7.6 Test status summary

| Area | Test file exists in inspected directories? | Relevant behavior implemented | Critical gaps in inspected tests | Executed in this review? |
|---|---|---|---|---|
| Approval queue | Yes | Pagination, auth rejection, basic queue/loan approval | Entity isolation, foreign record scope, single-action scope, bulk cross-scope, maker-checker | No |
| Bulk approval | Yes | Happy path, already-approved skip, audit creation | Mixed-scope batch, per-item authorization denial, failure injection | No |
| Cash advances | Yes | Payroll integration, payment, edit permissions, due date, wallet rollback | Foreign employee/wallet scope, cross-company relation, audit rollback, concurrency | No |
| Contractor advances/payments | Yes | Claims, advances, payment, allocations, reversal, idempotency, concurrency | Foreign contract/project/wallet/beneficiary references and direct service scope | No |
| Fuel usage/containers | Yes | Stock, type, quantity, billing and settlement | Foreign related IDs, bulk scope, global permission, audit rollback | No |
| Asset logs | No dedicated file found in `tests/api` | Not established | Parent/operator scope and audit atomicity | No |
| Maintenance | No dedicated file found in `tests/api` | Not established | Parent scope and mutation/audit atomicity | No |
| Payment authorizations | No dedicated file found in `tests/api` | Not established | Lifecycle audit, actor attribution and concurrency | No |

**Important:** "file exists" means relevant test source was found and inspected, not that all acceptance requirements are implemented. No test commands were executed in this review. The test directory inventory is scoped to the inspected branch and directories.

## 8. Updated disposition

The endpoint-to-test crosswalk now includes exact test-file references and test descriptions for approvals, cash advances, contractor financials, fuel and related wallet services. It identifies substantive existing positive coverage as well as the critical authorization gaps.

The highest-priority missing test groups are:
1. Cross-company/project approval queue and single/bulk action denial.
2. Cash-advance employee/wallet relationship scope and audit rollback.
3. Contractor advance/payment contract, beneficiary and wallet scope.
4. Fuel single/bulk foreign-reference scope and global-container permission policy.
5. New dedicated asset-log, maintenance and payment-authorization API tests.

No runtime code, tests, migrations, workflows, databases or production data were changed or executed. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 9. Exact endpoint paths and adjacent scope-test evidence

The follow-up path inspection pinned these route families and their current source blob SHAs:

| Domain | Exact route | Blob SHA | Notes |
|---|---|---|---|
| Cash advances | `src/app/api/cash-transactions/route.ts` | `290a8c35c0abddb34d6f947d6f8f7e08c30e0757` | Advance create schema accepts `employeeId` and optional `walletId`; list uses cash-transaction scope. Create reference validation remains the specific review target. |
| Contractor advances | `src/app/api/contractor-advances/route.ts` | `24bb8eff599b793a035161b37d8cc79ddb8ab045` | Create schema accepts contractor, optional contract and wallet; list is contractor-scoped. Service relationship checks require verification. |
| Contractor payments | `src/app/api/contractor-payments/route.ts` | `262f9deab4e6c666084169f6422e7a47faf68c19` | Create schema accepts contractor, optional contract, wallet and authorizedBy actor; list is contractor-scoped. Service relationship checks require verification. |
| Payment authorizations | `src/app/api/payment-authorizations/route.ts` | `115058f403c959a89eaf04c8463880cc1f568464` | Create schema binds contractor/receiver/validity/maximum amount; no dedicated test file found in inspected `tests/api` directory. |
| Bulk fuel usage | `src/app/api/fuel-usage/bulk/route.ts` | `36112d93e3a572be19c72fafeb64f2142fae7cea` | Bulk schema shares one container ID across records; each record carries contractor and machinery IDs. Per-record relationship and caller-scope checks remain the target. |
| Fuel containers | `src/app/api/fuel-containers/route.ts` | `c3f7f75aa4e28614bb8a1e09f988b681bd4304a7` | GET permits either assets:view or content:fuel-containers; the content-reference branch uses a different asset/fuel-transaction scope path and needs explicit policy for live balance/custody exposure. |

Adjacent test files:
- `tests/api/visibility-scoping.test.ts` — blob `348779093bfbbf4bc040a265ecf8f6d9a5512a51`: verifies creator/role-scoped timesheet and fuel-usage reads, approval visibility rules, employee dashboards and employee financial-summary scope. It is useful positive read-scope coverage, but does not test the newly identified create-reference mismatches.
- `tests/api/contractors-scoping.test.ts` — blob `46f60e15d4bff2119299806fbc9933333ed3cdf3`: verifies contractor list scope, foreign ID filtering, bulk scope and action permissions. It is not a substitute for contract/wallet/beneficiary relationship validation in financial creation.
- `tests/api/contractor-financials.test.ts` remains the broad contractor claims/advances/payments workflow suite described in Section 7.3.

This confirms that relevant positive read-scope tests exist for fuel and contractor visibility, while the identified financial create-reference gaps remain untested in the inspected files.

## 10. Revised next test-inspection sequence

1. Inspect the full bodies of `tests/api/contractor-financials.test.ts` around advance creation, payment creation, wallet deduction and idempotency to determine whether any relationship-scope cases exist beyond the test names.
2. Inspect the full bodies of `tests/api/fuel.test.ts` and `tests/api/visibility-scoping.test.ts` to classify read-scope tests versus create/update relationship tests.
3. Inspect the full bodies of `tests/api/cash-advance-edit.test.ts` and `tests/api/loans.test.ts` for employee/wallet foreign-ID tests and transactional failure assertions.
4. Fetch `src/app/api/payment-authorizations/[id]/route.ts` and permission-administration route files to finish exact source/test mapping.
5. Record any uncovered API route groups as missing tests rather than assuming adjacent service tests cover them.

No test commands were run and no runtime code or test files were modified.


## 11. User directory, record grants and payment-authorization lifecycle

A final targeted path pass pinned these files:

| Route | Blob SHA | Current-source observation | Test evidence in inspected `tests/api` directory |
|---|---|---|---|
| `src/app/api/users/route.ts` | `a1732a4e479421d28a45abfd35ac8efc207f44e9` | GET requires `users:view`, then returns the user directory with each user's permission assignments. Legacy POST returns 410 and directs provisioning to canonical Rust/PostgreSQL admin endpoints. | No dedicated users-directory or permission-admin API test file found |
| `src/app/api/users/[userId]/route.ts` | `1e83a0f104cb356c378c28725ddc05ea9de4cc29` | Legacy PUT/DELETE are disabled with 410; user mutation is delegated to canonical Rust/PostgreSQL administration. | No dedicated test file found in inspected `tests/api` |
| `src/app/api/access/route.ts` | `926b70c2b766fdb5770cedcdc1f7188af3a04606` | GET requires `expenses:view` and queries record grants by entity/entityId without visible caller record-manage scope. POST requires `expenses:edit`, loads the target record by ID, then calls `canManageRecord`; it writes grant and audit as separate operations. | No dedicated record-access grant API test file found |
| `src/app/api/access/[id]/route.ts` | `3d6122aeb4bc0c8bcc696abac0b4a4f202a35c88` | DELETE requires `expenses:edit`, loads grant by ID, deletes by ID, then writes audit separately; no visible owner/manage check for the exact grant/record before deletion. | No dedicated record-access grant API test file found |
| `src/app/api/payment-authorizations/route.ts` | `115058f403c959a89eaf04c8463880cc1f568464` | GET scopes by contractor; POST requires `contractors:authorize`, resolves contractor under contractor scope and creates the authorization inside a transaction. No audit write was visible in the reviewed create handler. | No dedicated `payment-authorizations.test.ts` found in inspected `tests/api` |
| `src/app/api/payment-authorizations/[id]/route.ts` | `08f05b8883aa7f5600913f4e3b1f75597185173d` | PUT scopes the authorization lookup through contractor scope and rejects revoked records, then updates by ID. No audit write was visible in the reviewed update handler. | No dedicated `payment-authorizations.test.ts` found in inspected `tests/api` |

### 11.1 Refined security and test conclusions

- The legacy user mutation endpoints are intentionally disabled; do not propose re-enabling them. Their canonical Rust/PostgreSQL replacements need their own security/test evidence.
- User-directory visibility includes permission-assignment data. Confirm that `users:view` is intended to expose all users and grant details within the applicable company/tenant boundary; do not infer company scope from the legacy route.
- Record-grant GET must require authority to inspect grants on the exact target record. A broad `expenses:view` permission alone must not expose arbitrary grant/user relationships.
- Record-grant DELETE must revalidate the caller's authority to manage the exact record and grant, and mutation plus audit should be atomic or use an approved durable audit outbox.
- Record-grant POST has a positive `canManageRecord` check, but grant mutation and audit are separate writes; failure-injection coverage remains needed.
- Payment-authorization POST does perform a scoped contractor lookup and transaction-wrapped creation, a positive control to preserve. The missing visible audit event remains a separate finding.
- Payment-authorization PUT performs a scoped pre-read but updates by bare ID after that read; the update predicate should preserve scope/active-state concurrency protection, and the lifecycle change needs an audit event in the same transaction.

### 11.2 Additional acceptance cases

| ID | Scenario | Required result |
|---|---|---|
| SEC-USER-01 | User with `users:view` reads the directory across company boundaries | Return only users and permission details the actor is authorized to view |
| SEC-ACCESS-01 | User with `expenses:view` requests grants for a record they cannot access/manage | Deny or return no grant metadata |
| SEC-ACCESS-02 | User with `expenses:edit` attempts to revoke a grant on a record they do not manage | Deny; grant remains intact |
| SEC-ACCESS-03 | Caller changes grant/record ID between pre-read and delete | Scoped conditional delete rejects; no unauthorized mutation |
| TX-ACCESS-01 | Record-grant create/revoke succeeds but audit insertion fails | Grant mutation rolls back or durable audit outbox preserves the obligation |
| SEC-PAYAUTH-02 | Concurrent revoke/update races with payment authorization edit | Revoked authorization cannot be resurrected or modified through stale pre-read |
| AUD-PAYAUTH-01 | Payment authorization is created or updated | Audit includes actor, contractor, authorization ID, action and changed fields atomically |

No new user or record-grant test implementation was found in the inspected `tests/api` inventory. These scenarios are catalogue additions, not implemented tests.


## 12. Deeper assertions review: positive scope controls versus remaining gaps

A targeted scan of the full bodies of the already-fetched test files refined several conclusions:

### Positive controls confirmed in existing tests

- `tests/api/contractor-financials.test.ts` contains a watcher scenario proving an out-of-scope contractor claim/payment detail and ledger are not exposed by direct ID. It also tests payment idempotency, cash-wallet debit/reversal and concurrent exactly-once claim approval.
- `tests/api/visibility-scoping.test.ts` tests USER-scoped fuel-usage and timesheet reads, approval-status visibility, employee dashboards and direct-ID 404 for an employee financial summary outside scope.
- `tests/api/cash-advance-edit.test.ts` tests cash-advance edit permission, wallet debit/accounting effects, missing wallet rejection and no double-counted wallet balance.
- `tests/api/loans.test.ts` tests loan issue/approval/rejection/repayment behavior and over-repayment rejection.
- `tests/api/fuel.test.ts` tests container stock balances, no-negative-stock behavior, fuel-type mismatch rejection and usage detail retrieval.
- `tests/api/approvals-bulk.test.ts` verifies the happy path and an audit log for each approved fuel-usage record.

### Remaining gaps confirmed by inspected assertions

- The approval-list tests do not exercise entity-permission isolation or foreign record visibility.
- The bulk-approval tests do not submit mixed-scope records or verify unauthorized per-item denial.
- The contractor watcher test is a read/detail visibility control; it does not prove that a caller cannot create an advance/payment using a foreign contract, wallet, beneficiary or payment target.
- Cash-advance tests use the seeded employee and wallet; no foreign employee or cross-company wallet reference case was found.
- Fuel tests prove stock/type rules and visibility tests prove creator-scoped reads; neither proves that create/update rejects foreign contractor, machinery, container or linked-expense references.
- No inspected API test asserts asset-log asset/operator scope, maintenance/audit rollback, payment-authorization audit lifecycle, or record-grant list/revoke authority.

This preserves the distinction between positive existing controls and the missing negative tests; do not label an entire domain untested where meaningful adjacent coverage exists.
