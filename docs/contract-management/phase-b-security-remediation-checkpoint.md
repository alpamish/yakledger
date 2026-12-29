# Phase B security remediation checkpoint

Date: 2026-12-13

## Branch / review

- Implementation branch: `phase-b/security-remediation`
- Draft PR: https://github.com/alpamish/yakledger/pull/2
- Base: `phase2a/contractor-contract-management`
- The implementation branch compares ahead of the base with 0 commits behind; use the PR head for the live commit identifier.
- No merge, production database access, migration execution, or deployment was performed.

## Implemented

- Employee roster and financial-summary scope; employee bulk actions preflight every ID and reject mixed-access batches atomically. Assignment and salary-history writes require scoped parent employees; leave approval binds the child ID to the URL employee. Reimbursement list/payment scopes employee and selected expenses, and company-wallet reimbursement checks user and employee wallet assignment.
- Machinery supply resource scoping for issue/replay/list/detail/installation/reversal/consumption/settlement operations.
- Claim-bound settlement detach and atomic stock/supply/settlement/claim/audit reversal.
- Inventory view/issue permission checks for machinery supply issue; inactive inventory items and warehouses are rejected.
- Pagination for installation history and pending settlements.
- Employee wallet transfer resource checks, atomic ledger/balance/audit updates, forced-transfer approval permission, and database-scoped account list.
- Asset-log parent validation and atomic audit; asset-log statistics now fail closed and use aggregate queries.
- Fuel transaction and fuel usage create/update routes validate asset/container/contractor/machinery/linked-expense parent scopes; when both contractor and machinery are supplied, their assignment must match. Fuel usage list/detail reads also scope related records. Existing fuel settlements block contractor/machinery reassignment to avoid stale claim ownership. Fuel transaction updates commit fuel/usage/settlement/audit changes atomically.
- Payroll export query scoping, cursor-batched streaming, and CSV formula neutralization. Payroll allocations, audit, payment history/mutations, and deletion resolve the payroll through employee scope; payroll adjustment create/delete validate the related employee scope. Company-wallet payroll payments validate active status, employee assignment, and acting-user wallet access.
- Employee, machinery, contractor, asset, and expense uploads now write to private runtime storage outside Next.js `public/`.
- Upload-serving route reads only from the private storage root after authentication and record-level authorization; there is no `public/uploads` fallback.
- Private storage defaults to `var/uploads`, supports `YAKLEDGER_UPLOAD_DIR`, rejects storage roots overlapping `public/`, validates path segments, checks real paths, and rejects symlink-based reads/writes outside the private root.
- Single/bulk expense creation and expense updates validate referenced employees/contractors and active company-wallet access. Asset create/update validates assigned-employee scope; asset purchase wallet references are checked.
- Project-cost summary applies employee scope before salary accrual/details and contractor scope before exposing machinery contractor names/payment aggregates.
- Record-access grant listing is scoped and owner/admin-only. Sharing/revocation are owner/admin-only (delegated editors cannot re-share); inactive recipients are rejected; grant/revoke plus audit are transactional.
- BFF refresh no longer returns the legacy compatibility JWT in JSON; it remains in the HttpOnly cookie. Same-origin API calls retry expired cookie sessions without a JS-readable token.
- Public settings GET now exposes only company branding/contact fields unless the caller has `settings:view`; tax ID and signup configuration are not included in the unauthenticated projection.
- Company logos are separated into intentionally public `public/company-logos`; new uploads reject SVG and re-encode raster images as PNG. Legacy `/uploads/logo-*` URLs redirect to sanitized PNG names, and the migration tool rasterizes old root-level logo images before copying them.
- Production standalone build removes copied `.next/standalone/public/uploads`; `.gitignore` excludes private and legacy upload directories.
- Added a copy-only legacy migration script (dry-run by default; `--apply` copies missing files, detects conflicts, skips symlinks, and never deletes sources) and deployment instructions.
- Project-cost summary regression coverage now asserts that employees outside the caller's employee scope are absent from salary details. Employee bulk-action tests cover foreign-ID rejection, no partial mutation, scoped success, and audit creation. Record-access API tests cover out-of-scope grant listing, owner sharing, non-owner revocation denial, and audited owner revocation. BFF refresh route/client tests assert the compatibility JWT is never present in JSON and cookie-only refresh retries legacy same-origin API calls.
- Settings projection tests cover public-safe fields and full settings for authorized viewers.
- Regression tests updated for private employee/asset paths and authenticated upload serving; private storage containment and symlink-escape tests added, including an explicit assertion that the authenticated route never falls back to a matching legacy file under `public/uploads`. Company-logo tests verify SVG rejection and raster-to-PNG re-encoding.

- Employee wallet ledger now merges cash transactions, expenses and incoming/outgoing transfers in SQL, computes the running balance with a window function, applies filters and paginates in the database. Both employee-wallet ledger views now request server pages; aggregate summary cards use grouped/sum queries. Service and API regression tests cover page bounds, filtered counts, summary totals, and running-balance continuity across pages.

## Open blockers

- Tests, typecheck, lint, production build, and browser acceptance have not been executed in a local checkout in this session.
- No GitHub Actions run or commit status has been confirmed for the latest head.
- The Git tree still contains three tracked files under `public/uploads`, including two machinery ID images. Runtime legacy files may also exist. The migration script has not been run. Back up, copy, verify, and remove legacy files from every publicly served location before declaring the P0 static-file bypass closed.
- The production build is configured to remove `.next/standalone/public/uploads`, but that command has not been executed or inspected in a generated standalone artifact.
- Next.js development mode still statically serves the source `public/` directory; do not expose a development server publicly and remove legacy files from the runtime public directory.
- Legacy asset files and stored URL references still need reconciliation after migration.
- The Prisma schema currently has no Company/tenant model or companyId fields. Inventory items and warehouses are therefore shared within this single-database deployment, and projectId is a free-form string (there is no Project model/FK). Record-access grantee eligibility cannot yet be checked against canonical company/project membership from the legacy schema. Do not claim cross-company tenant isolation; multi-company support requires a separate schema and authorization design before it is enabled.
- Other previously identified P1 frontend pagination/export and report-consumer gaps remain to be verified and closed.

## Gate

Keep PR #2 draft. Do not merge until the legacy upload exposure is removed and directly verified, and tests, typechecks, CI, production build, and browser acceptance are verified. No production files are to be deleted by the migration script; source cleanup is an explicit deployment operation after backup and verification.

- Related-person PII minimization: asset list responses now hide assigned-employee details unless the caller can access that employee; expense list responses independently scope paid-to employee and contractor details; asset-log list responses hide operator details outside the caller's employee scope. These are response-layer protections; add/execute regression tests and inspect other report/detail consumers before treating the broader PII audit as complete.

## Latest checkpoint update

- Latest implementation head: `b5dad937f073d33fe3a1eec3a2703e106cb75d60`.
- Three additional API list responses now redact related employee/contractor details unless the actor has access to those related records.
- PR #2 remains open and draft; compare is 245 commits ahead / 0 behind, 89 changed files.
- Latest head has no GitHub Actions workflow runs and no combined commit statuses. This is not a passing CI result.
- Local test/typecheck/lint/build/browser verification remains unexecuted. Public upload exposure remains P0 and open.


## Latest checkpoint update — 2026-12-13

- Additional related-person exposure was found in asset and asset-log detail responses, beyond the previously corrected list endpoints.
- Asset detail now redacts assigned employees and nested asset-log operators unless the caller has employee access. Asset update responses apply the same assignee redaction.
- Asset-log detail, update, and approval responses now redact operators outside the caller's employee scope.
- Asset-log PUT now validates a replacement operator against employee access scope before writing; inaccessible employee IDs return 404 without changing the log.
- Added `tests/api/asset-related-person-scope.test.ts` for asset detail redaction, asset-log detail redaction, and rejection of an out-of-scope operator assignment.
- The record-access model map was compared against all 75 Prisma models: all 15 configured model delegates exist. This is a static name check only; it does not replace TypeScript/runtime tests.
- Latest implementation head before this checkpoint-document update: `3842a7a75232e3e8db9ec01535ea59b83ffb6bb2`.
- Verification remains outstanding: no local test/typecheck/lint/build/browser run; no GitHub Actions run or combined status for the checked head. The P0 `public/uploads` exposure and multi-company schema limitation remain open.


## Nested asset relationship scope — 2026-12-13

- Asset detail now applies independent access scopes to nested maintenance records, asset logs, and fuel transactions; filtered relation counts use the same scopes.
- Asset list relation counts are filtered by maintenance, asset-log, and fuel-transaction access scopes instead of counting all child records.
- Asset-log list/detail and mutation responses now redact linked asset metadata unless the caller can access the asset. Operator redaction remains in place.
- Expanded `tests/api/asset-related-person-scope.test.ts` to cover child-log filtering and redaction of an inaccessible linked asset.
- Latest implementation head before this documentation update: `e7b0092dc4737b64167b423113362248cfc14e0a`.
- No automated tests, typecheck, lint, build, or browser suite has been run. Filtered Prisma relation counts and the new regression cases still require execution in a local checkout or working CI.
- Direct GitHub tree inspection reconfirmed public legacy uploads remain: one logo PNG and two machinery ID images. They have not been deleted or migrated. This remains a P0 blocker.


## Expense detail and nested asset expense scope — 2026-12-13

- Expense detail now independently scopes paid-by/paid-to employees and paid-by/paid-to contractors, redacting every inaccessible relation.
- Added `tests/api/expenses-related-person-scope.test.ts` to verify all four related-person fields are redacted for a caller without access to those records.
- Asset list responses now scope nested expenses to the caller's expense visibility and apply approval-aware list scopes to nested expense and asset-log data.
- Asset detail uses the approval-aware asset-log list scope for nested logs; maintenance and fuel transaction relations remain independently scoped.
- Latest implementation head before this documentation update: `7d0c1766425ce80165ed0fba8125ce4a8f670659`.
- Automated verification remains outstanding. The latest code includes Prisma filtered relation counts and new detail-endpoint tests that must be run before these changes can be considered verified.


## Payroll wallet assignment authorization — 2026-12-13

- Review found that payroll-line PATCH accepted a new `walletId` without checking whether the wallet was active, assigned to the payroll employee (or globally available), and accessible to the acting user.
- The route now validates those conditions before calling the payroll update service; inaccessible wallets return 404 and are not written.
- Added `tests/api/payroll-wallet-scope.test.ts` to reject a wallet assigned exclusively to an employee outside the manager's employee scope.
- The existing payroll payment route already checks employee assignment and acting-user wallet access before recording payments.
- Latest implementation commit before this documentation update: `31dd35bad17f8096b23befd894d95b5986775d6e`.
- New and existing regression tests have not been executed; cleanup behavior and all Prisma relations still need test-run verification.


## HR nested-write scope remediation — 2026-12-13

- A continued review found that employee contract, document, and leave creation endpoints had permission gates but did not independently verify that the path employee was within the actor's employee access scope.
- Contract and document creation now re-check the employee inside the same database transaction as the child record and audit-event writes. Out-of-scope or missing employees return 404 without creating either record.
- Leave creation now performs the same scoped parent check inside its write transaction and returns 404 without creating a leave row when the employee is inaccessible.
- Existing assignment and salary-history create paths were rechecked; both already validate employee scope before writing.
- Added manager-scope regression coverage to `tests/api/hr-endpoints.test.ts` for contract, document, and leave creation. The test grants the required permissions temporarily and restores any pre-existing manager permission state afterward.
- Latest implementation head before this checkpoint-document update: `31db01ab5c0537df89c77a462981cc6e982032ec`.
- Tests/typecheck/lint/build remain unexecuted. These changes require execution in a local checkout or functioning CI before they can be marked verified.


## Reimbursement atomicity and ledger pagination — 2026-12-13

- Review found reimbursement authorization was checked before the service transaction, while the service re-read expense IDs globally and marked reimbursements with unconditional updates. Concurrent requests could both observe an unpaid expense before either transaction committed.
- `recordReimbursement` now receives the employee and expense Prisma access predicates from the route and revalidates both inside the write transaction.
- Expense eligibility is read inside that transaction. Each reimbursement claim uses a conditional update requiring the expense still be APPROVED and `reimbursedAt IS NULL`; if another request has already claimed it, the transaction throws and rolls back the cash transaction, wallet debit, accounting entries, and audit rows.
- Added a repeat-payment regression case in `tests/api/reimbursements.test.ts`; updated the foreign-expense expectation to the route's 404 non-disclosure behavior.
- Reviewed employee wallet ledger pagination: it already uses a SQL UNION ALL across event sources and a window SUM over the complete ordered ledger before applying filters and page limits. The running-balance semantics are preserved, so no rewrite was needed.
- Reviewed machinery supply detail, installation, pending settlement, and consumption queries; the returned supply/installation/settlement rows are anchored to recipient-scoped supply or machinery/contractor IDs. No new code change was made in this pass.
- Latest implementation head before this documentation update: `60c732fbf86d085301fe744984c7d7402be059f9`.
- Reimbursement, HR, asset, and payroll regression suites remain unexecuted; no typecheck/build/browser verification is available yet.



## Scoped mutation and audit atomicity — 2026-12-13

- Continued review found two mutations where the resource was preflighted under access scope, but the subsequent write and audit were separate operations: asset deletion and contractor profile update.
- Asset deletion now rechecks the asset under the actor's access scope inside the write transaction, then deletes the asset and writes its audit event in that same transaction. Missing or out-of-scope assets return 404 without a delete.
- Contractor profile update now rechecks the contractor under the actor's access scope inside the write transaction, then updates the profile and writes its audit event atomically. Missing or out-of-scope contractors return 404 without a mutation.
- These changes close the gap where a successful data mutation could be committed while its audit write failed, and reduce the preflight-to-write authorization race.
- Regression tests have not yet been added or executed for these two paths. Typecheck, lint, test suites, production build, and browser acceptance remain unverified.
- Latest implementation head: `e989fff2c7fe903ffd7ff9898edd53c62f47074d`. PR #2 remains open and draft; compare is 280 commits ahead / 0 behind, 98 changed files. The latest head has no GitHub Actions runs and no combined commit statuses.


### Mutation-scope regression coverage — 2026-12-13

- Extended `tests/api/assets-assignment-scope.test.ts` with an accessible asset deletion case asserting the asset is removed and exactly one DELETE audit event is recorded.
- Added `tests/api/contractor-update-scope.test.ts` asserting a caller with the edit permission still cannot update a contractor outside its record scope, and that neither the record nor its audit history changes.
- Both test files now preserve any pre-existing direct permission grant instead of blindly deleting it during cleanup.
- These tests are committed but have not been executed. They verify the endpoint outcomes; they do not simulate an audit-store failure inside the transaction.


### Related-record delete/audit atomicity — 2026-12-13

- The same split delete/audit pattern was present in asset-log and maintenance-record deletion.
- Both DELETE handlers now re-resolve the record under the actor's access scope inside a database transaction, then commit deletion and its audit event together. Missing or out-of-scope records return 404 without deletion.
- Extended `tests/api/asset-related-person-scope.test.ts` to assert accessible asset-log deletion and its audit event. Test permission cleanup now restores pre-existing direct grants.
- Maintenance DELETE has not yet received a dedicated regression test. None of the newly added tests have been executed.


### Payroll mutation audit atomicity — 2026-12-13

- Review of the payroll-line PATCH service found that the line/accounting/allocation mutation committed in one transaction, while its `LINE_EDITED` payroll audit event was written afterward. The audit write now uses the same transaction client, so a failed audit insert rolls back the payroll-line mutation.
- Added `tests/api/payroll-line-audit-atomicity.test.ts` to assert a successful payroll-line update creates its audit event.
- Payroll adjustment deletion also previously deleted the adjustment and wrote employee/payroll audit records as separate operations. It now rechecks that the adjustment is still unposted inside a transaction, conditionally deletes it, and writes both audit records atomically. Subsequent payroll recalculation remains a separate follow-up operation.
- These tests have not been executed. The adjustment deletion route's existing scope preflight remains in place; deeper transaction-level actor-scope binding and broader payroll concurrency verification remain open.


### Payroll carry-forward repricing audit atomicity — 2026-12-13

- A further review found the partially paid payroll carry-forward repricing path updated payroll/line figures and wrote its `RECALCULATED` audit event separately.
- The payroll and line update now share a transaction with the audit insert. An audit failure therefore rolls back the repriced figures.
- The preceding payroll payment's own payment records, wallet deduction, accounting entries, employee audit and payroll audit were already in the payment transaction; this closes the separate audit gap in the later-payroll repricing path.
- No dedicated repricing regression test has been added yet. Tests, typecheck and build remain unexecuted.


## Continued transaction-integrity pass — 2026-12-13

- Maintenance-record PUT previously performed its scoped lookup before the write, then updated by ID and wrote its audit event separately. It now rechecks the maintenance record under the actor's access scope inside the write transaction and commits the update plus audit event atomically.
- Added `tests/api/maintenance-atomicity.test.ts` covering successful maintenance update/audit and maintenance delete/audit. These tests are added but have not been executed.
- Payroll company-wallet payment authorization previously relied on route preflight for employee assignment and acting-user wallet access. Added `companyWalletService.hasPayrollPaymentAccess`, which revalidates active status, employee assignment, and user assignment (with the existing ADMIN/MANAGER role policy) through the same transaction client used for the wallet debit.
- `recordPayrollPayment` now invokes that check inside its write transaction; the route passes the actor role. Added a regression test for rejecting a wallet assigned to another employee. Tests remain unexecuted.
- This closes the identified preflight-to-write authorization gap for payroll wallet payments. It does not yet solve concurrent payroll-payment allocation races: two simultaneous payments can still calculate against stale payroll totals before entering their transactions. That requires conditional/locked payroll-row allocation and dedicated concurrency tests.
- Broader review of contractor claim settlement confirmed apply/unapply operations already revalidate settlement resource access and claim binding inside their transaction and commit deduction, settlement state, claim totals, and audit together. No code change was needed in that path.
- Verification remains outstanding: no local test, typecheck, lint, build, browser acceptance, GitHub Actions run, or combined status is claimed. P0 public legacy uploads and the single-company schema limitation remain open.


## Payroll payment concurrency hardening — 2026-12-13

- Payroll payments now acquire a per-employee database write lock before re-reading the open payroll queue. The lock is an atomic no-op UPDATE against the employee row, supported by both the primary SQLite schema and the optional PostgreSQL schema; this avoids PostgreSQL-only `FOR UPDATE` syntax.
- After acquiring the lock, the service re-reads open payrolls and recalculates the proposed allocation. It compares payroll IDs, shares, and the underlying paid/net-pay snapshots with the pre-transaction calculation. If another payment changed the queue, the stale attempt is rejected with a retryable conflict instead of posting against stale totals.
- The payment route maps this stale-allocation conflict to HTTP 409.
- Added a concurrent full-settlement regression test to `tests/api/payroll-wallet-scope.test.ts`; it asserts that two simultaneous full-pay attempts cannot both post and that the ledger/payment total matches the single accepted settlement. The test is not executed.
- Important remaining race: the post-payment carry-forward repricing (`repriceLaterPayrolls`) still runs after the payment transaction releases the employee lock. A subsequent payment can begin before repricing finishes. To fully close this, repricing must be made transaction-aware and run before releasing the same employee lock, or use a durable per-employee payment mutex spanning both posting and repricing. Do not mark payroll concurrency fully closed yet.
- Verification remains pending: no tests, typecheck, lint, build, browser acceptance, or CI workflow run has been performed.
## Employee wallet transfer concurrency — 2026-12-13

- Employee-to-company-wallet transfers now acquire the employee-row write lock before checking spendable balance, then recompute the balance from the approved ledger inside the same transaction. Concurrent requests can no longer both rely on the same cached EmployeeCashAccount.currentBalance.
- The employee RETURN row, company-wallet credit, recomputed employee balance, and audit event remain in the same transaction.
- The endpoint now returns HTTP 409 for insufficient-balance or retryable database-lock/serialization conflicts, and 404 for inaccessible/missing employee or wallet resources.
- Added a concurrent-transfer regression test: two competing transfers against one balance must produce exactly one accepted transfer, one RETURN row, the expected employee balance, and one company-wallet credit. The test is committed but has not been executed.
- This is code-level hardening only. No test, typecheck, lint, build, CI, or browser verification is claimed. SQLite lock-contention behavior and PostgreSQL row-lock behavior still require execution against their respective schemas.
- Follow-up review found a second lost-update window when different employees credited the same company wallet. The shared `company-wallet.service` ledger-write helper now locks the wallet row before inserting a transaction and recomputing the stored balance.
- Added regression coverage for two different employees crediting one wallet concurrently; the test retries only recognized SQLite/PostgreSQL lock conflicts and then verifies the two credits, both employee balances, and the company-wallet ledger/stored balance agree. Existing insufficient-balance route coverage now expects HTTP 409.
- The shared-wallet and employee-wallet concurrency tests are committed but unexecuted; they still require SQLite and optional PostgreSQL test runs.
## Employee cash transactions and company-wallet debit concurrency — 2026-12-13

- `createAdvance`, `createReturn`, and `createAdjustment` now resolve employee access and recheck it inside the write transaction. Each serializes against the employee row, creates the account/transaction, recalculates approved balances where applicable, and writes the audit event in the same transaction. An out-of-scope employee cannot receive a cash transaction or trigger account creation.
- Cash advance payment from a company wallet now revalidates that the wallet is active, available to the target employee (or unassigned), and accessible to the acting user when the advance is actually paid, including the later approval path.
- Company-wallet expense, payroll, and advance debit paths now lock the wallet before reading the authoritative ledger balance. Company-wallet transfers likewise lock the source wallet and check its ledger balance rather than trusting the cached balance. The shared ledger writer continues to lock before inserting and recomputing the stored balance.
- The cash transaction POST route maps inaccessible employee/wallet resources to 404, invalid amount/missing-wallet inputs to 400, and insufficient-balance/database lock conflicts to 409.
- Added scope regression coverage for ADVANCE, RETURN, and ADJUSTMENT creation; added restricted employee-wallet advance coverage; added a concurrent company-wallet debit regression test. Existing pending-advance fixtures now create employees owned by the acting user. Tests remain unexecuted.
- Remaining: `updateAdvance` still needs transaction-time access revalidation and balance/audit atomicity review; cash transaction DELETE still needs its scope recheck inside the delete transaction. Payroll carry-forward repricing remains outside the employee payment lock and is not closed by this pass.
- No tests, typecheck, lint, build, CI, or browser acceptance have been run. No cross-company isolation claim is made.
- Follow-up cash-advance mutation hardening: `updateAdvance` now resolves cash-transaction access, rechecks the scoped record and stale snapshot inside the transaction, locks the employee row, and commits the update, approved-balance recomputation, and audit event together. The route returns explicit 404/409/400 responses for missing, stale/locked, and invalid requests.
- Cash transaction DELETE now rechecks record scope and the paid-advance immutability guard inside the transaction, locks the employee row, deletes with a scoped conditional operation, and recomputes approved employee balance before commit. Audit, deletion, and derived balance now roll back together. Added a regression test for deleting an approved return and reconciling its employee balance/audit.
- Payroll carry-forward repricing remains the separate unresolved concurrency issue. The cash transaction tests and service tests are committed but not executed.
- Cash-advance update/delete ordering was tightened further: each transaction now acquires the employee lock before re-reading the scoped cash record and its mutable approval/payment state. This avoids using a pre-lock snapshot after waiting behind another employee-ledger mutation.
- Generic approval handling for cash transactions now applies record scope, acquires the employee lock before re-reading and approving the pending transaction, and passes the in-transaction record to wallet effects. This serializes approval with cash advance updates/deletes and employee wallet mutations. Restricted/inaccessible wallets map to 404; insufficient/inactive wallet funding conflicts map to 409.
- Added a regression test proving a user with approval permission still cannot approve a cash transaction outside their record scope; approval status and paidAt must remain unchanged.

## Payroll carry-forward repricing reconciliation — 2026-12-29

- The earlier claim that `recordPayrollPayment` ran `repriceLaterPayrolls`
  after releasing the employee payment lock was stale for the current branch:
  the payment path already locked the employee row and repriced inside the
  payment transaction. The remaining unclosed paths were approval
  precomputation before lock, non-transactional `updatePayrollLine` /
  `refreshPayrollAttendance` / `recalculatePayroll`, unserialized
  generation/deletion/adjustment writes, and potential duplicate repricing.
- Phase 1 hardening now serializes all of those payroll mutations under the
  employee lock with in-transaction carry-forward repricing, wallet
  recomputation, rollback and idempotency behavior. See
  `docs/implementation/PAYROLL_CARRY_FORWARD_REPRICING_CONCURRENCY.md` for the
  changes, tests and PG verification evidence. This supersedes the old
  "repricing runs outside the payment lock" note above.
