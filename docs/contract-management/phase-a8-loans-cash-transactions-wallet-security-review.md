# Phase A8 — employee loans, cash transactions and wallet transfer security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/loans/route.ts` | `63bc0e8bb11b347dc541336c4158948e616db4b6` |
| `src/app/api/loans/[id]/route.ts` | `ce91ff184bef2152e87065ea3cedfb60a3a31688` |
| `src/app/api/loans/[id]/repayment/route.ts` | `37e72c9b94dba931b1403070df7723f7ccebb45f` |
| `src/app/api/cash-transactions/route.ts` | `290a8c35c0abddb34d6f947d6f8f7e08c30e0757` |
| `src/app/api/cash-transactions/[id]/route.ts` | `2cf9bc77a26b55ddd2ead510b73dba9a8b7a0744` |
| `src/app/api/employee-wallet/route.ts` | `d91ddcc9981c1048c9d3a3d743b98cbb1fc99dff` |
| `src/app/api/employee-wallet/ledger/[employeeId]/route.ts` | `c0a2c66598092b049c993567d2f9e1a44d33db85` |
| `src/app/api/employee-wallet/transfer/route.ts` | `bc8ed8418b8341a1d63ff373b8106b060c70cf6b` |
| `src/app/api/employee-wallet/transfer-to-wallet/route.ts` | `0ecc933b0d0203836d15ac93989ecd9ff9b83dd8` |
| `src/app/api/contractor-advances/route.ts` | `24bb8eff599b793a035161b37d8cc79ddb8ab045` |
| `src/app/api/contractor-advances/[id]/route.ts` | `ac0954411a07a2b6df2f93ff8ff510ac1ee7325b` |
| `src/app/api/contractor-advances/[id]/write-off/route.ts` | `01d3bc6bb54ed155416768637998e0369a4ce915` |
| `src/services/loan.service.ts` | `a2271fa495cb56e5da7d9e20983b2a716ac74d8e` |
| `src/services/wallet.service.ts` | `2bfd1c633452cdc3cb8978118d0677298d8c3f51` |

## 2. Positive controls to preserve

- Loan GET applies loan list scope. Cash transaction GET/list/detail/edit/delete use list/access scope.
- Employee-wallet list and ledger routes resolve the employee under caller employee scope before returning balances/ledger rows.
- Contractor advance list/create/detail/write-off routes apply contractor scope, including ID-based advance lookup.
- Loan approval through the generic approval pipeline uses the caller's transaction for disbursement, activation and wallet recomputation. Preserve this transaction boundary.
- Cash advance edit route scopes the existing cash transaction and protects paid-advance deletion. Cash advance edit service writes the row and audit event together; payroll recalculation is separately invoked and requires reconciliation tests.
- Employee-to-company-wallet transfer requires both cash-advance-create and wallets-manage permissions. The service creates the employee return and credits the company wallet inside one transaction, then recomputes the employee balance.
- Employee transfer creation rejects same-employee transfers and non-positive amounts. Transfer read list applies transfer scope.
- Contractor advance flows retain contractor scope and should not be weakened.

## 3. Residual findings

### Loan creation and mutation

- Loan POST requires cashAdvance:create but the service resolves employee with unscoped `findUnique`; no caller employee scope is passed. A caller may supply an employee ID outside their permitted company/project unless a separately enforced permission policy guarantees global access.
- Loan PATCH requires cashAdvance:edit but loads and updates the loan by ID without visible loan/employee scope.
- Manual repayment route requires cashAdvance:create but passes loan ID directly to `loanService.recordRepayment`; the service loads the loan by ID without scope.
- `recordRepayment` creates a cash transaction, then (for immediately approved repayment) updates loan balance and recomputes wallet as separate operations, not one transaction. A failure between writes can leave a repayment row without the matching loan balance effect or vice versa. Use one transaction and a guarded balance update/lock.
- Loan create service checks employee existence but not caller scope. When immediately approved, the loan/disbursement is transaction-wrapped, but the employee access decision must be made before entering that transaction and revalidated inside it.

### Cash transaction creation

- Cash transaction GET/list and ID-based GET/PATCH/DELETE are scoped. POST passes request-supplied employeeId and optional walletId to wallet service methods without a visible scoped employee/wallet resolution.
- `createAdvance`, `createReturn` and `createAdjustment` call `getOrCreateAccount(employeeId)` and write cash rows by ID without caller scope. Approved advance creation has atomic cash transaction/accounting/wallet effects; return/adjustment creation and subsequent recomputation/audit are split across writes.
- Cash transaction PATCH/DELETE pre-check the row under caller scope, then service/update/delete operations use the ID. Preserve the route check, but pass scope/employee parent identity into service methods and revalidate in the transaction.

### Employee-to-employee transfer

- Transfer POST validates that source and destination differ, but does not visibly resolve either employee under caller scope. `walletService.createTransfer` creates/gets both employee cash accounts and the transfer by ID without tenant scope; approved balance recomputations and audit are separate follow-up calls.
- Transfer GET applies transfer scope, but the creation side must prove both employee accounts belong to the same authorized company/project and that the caller may operate on both.

### Employee-to-company-wallet transfer

- The route checks both required permissions but does not visibly resolve employee or company wallet under caller scope. The service checks account and wallet existence by ID only. Transactionality is positive, but same-company/project and wallet ownership/authorization must be enforced before and inside the transaction.
- `force` intentionally bypasses employee balance sufficiency. Preserve this explicit business behavior while ensuring it cannot bypass authorization or tenant boundaries.

### Contractor advances

- Contractor advance list/create/detail/write-off routes visibly scope the contractor relationship; preserve this positive pattern. Service methods still require a review to confirm they cannot be called through another unscoped entry point.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/loans.test.ts` | `df087e434bd03e1f13bd1a4a17bbfbb0f1dd3b71` | Admin/Manager issue, approval/rejection, terms edit, paid-loan edit guard, manual repayment and pending repayment approval. |
| `tests/api/cash-advance-edit.test.ts` | `3d8efe28d4fee17cb38e298c1aa91e7f82ac4ca4` | Payroll recalculation/adjustment on advance edit, paid-advance delete guard, company-wallet payment and idempotent paid state. |
| `tests/api/cash-advance-duedate.test.ts` | `182b340bfa3d7c5db13049c3d4c44eb3525e6f4d` | Due-date storage, overdue warning and date validation. |
| `tests/api/transfer-to-wallet.test.ts` | `ab7bdcadfc5f1633a9af5e0532e3504899a887da` | Transfer, invalid amount, wallets:manage denial, insufficient-balance rejection and force behavior. |
| `tests/api/wallet-transactions.test.ts` | `aeb7b52c4e0684a1d7e2a09e61a63530405ffc8b` | Wallet transaction filters/pagination, view permission and authentication. |

The inspected test names do not include cross-company/project employee/loan/wallet IDs, loan repayment failure atomicity, or source/destination transfer scope-negative cases. These are required additions. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Add employee/loan scope contracts to loan create, edit and repayment service methods; resolve target employee and loan under the caller's scope.
2. Make manual repayment cash transaction, loan balance reduction, audit and wallet recomputation atomic with a concurrency-safe balance guard.
3. Validate employee and company wallet IDs under the same tenant/project before cash advance/return/adjustment and employee-to-wallet transfer.
4. Validate both source and destination employees under the same authorized company/project before employee transfer.
5. Keep route-level scopes and revalidate parent/child relations inside service transactions.
6. Preserve approved loan disbursement, wallet/company ledger transactionality, force-transfer semantics and contractor advance scopes.
7. Add cross-company/project ID tests and fault-injection/concurrent repayment tests for all paths.

## 6. Evidence boundary

- Source and test files listed were fetched and inspected; tests were not executed.
- This is a targeted review; contractor advance service call sites and every wallet-service public method still need a complete caller inventory.
- No application code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Company wallet and contractor advance service follow-up

Additional source evidence:

| Path | Blob SHA |
|---|---|
| `src/app/api/wallets/route.ts` | `dbd5e601a4cfad2e3ad690a5ac681a75dcd3e674` |
| `src/app/api/wallets/[id]/route.ts` | `11d114900c9fda2dcd1505bb594ebac800270c22` |
| `src/app/api/wallets/[id]/adjust/route.ts` | `885a9e417fced262c66dc0bbb97db55c201139fd` |
| `src/app/api/wallets/[id]/fund/route.ts` | `43a71240705a79021bc8c689b8ea7516fa8d2719` |
| `src/app/api/wallets/transactions/route.ts` | `80a774a101da9fd483ce43e387da63fcda67ceec` |
| `src/app/api/wallets/transfer/route.ts` | `ca313ea38a5313bed61d3d496221fc1606a9d46f` |
| `src/services/company-wallet.service.ts` | `01418a45a04c20ba1286928355abbb3b89772e71` |
| `src/services/contractor-advance.service.ts` | `5707878b9e2e31e9563fd19fd146783daf718438` |

### Company wallet positive controls

- Wallet detail, edit, deactivate, adjust, fund and transfer routes check `hasUserAccess`; transfer checks both source and destination wallet access.
- Wallet transaction list checks explicit wallet access, or derives allowed wallet IDs from `listForUser` before querying.
- Company-wallet balance changes and ledger rows are generally transaction-wrapped; deductions verify active state and sufficient balance from the ledger.
- Non-admin wallet visibility is based on user assignment or intentionally unassigned wallets; admins/managers have global access. This is a product policy and must remain explicit.

### Company wallet gaps

- Wallet create/update accepts employeeIds/userIds and service create/update writes assignments without resolving every employee/user under the caller's allowed company/project. Wallet manage permission plus wallet access does not prove the assignment targets are authorized.
- `GET /api/wallets?employeeId=...` calls `listActiveForEmployee` without first resolving the employee under caller scope. The method returns active wallets that are unassigned or assigned to that employee; a caller can query a foreign employee ID and receive the globally unassigned wallet list.
- Wallet list for admins/managers returns all wallets by policy; for other users, unassigned wallets are globally visible. Confirm that this is intended in a multi-company deployment or change it to company-scoped defaults.
- Service methods such as transfer/fund/adjust use wallet IDs without an explicit caller context. Route-level `hasUserAccess` is a positive control, but service entry points should accept and revalidate authorization where they can be called outside these routes.

### Contractor advance create/write-off gaps

- Contractor advance POST scopes the contractor before calling `createAdvance`, but the supplied optional contractId is not visibly checked to belong to that contractor and same company/project. Optional walletId is passed into the service, which deducts it without a route-level `wallets:manage`/wallet access check or wallet scope. The service's contractor lookup is unscoped, though route currently prechecks it.
- Contractor advance create is transaction-wrapped for expense, wallet deduction, advance row, contractor ledger entry and audit. Preserve this atomicity.
- Write-off route scopes the advance before calling service; service then re-reads the advance by ID inside the transaction without a scope contract. Preserve the route-level 404 and revalidate inside the service transaction.
- Contractor advance edit route scopes the advance and writes update plus audit in one transaction; this is a positive control.

### Additional test interpretation

The existing `tests/api/transfer-to-wallet.test.ts` and `tests/api/wallet-transactions.test.ts` cover basic permissions, balance rules and filters, not foreign employee/wallet ID access. The contractor financials tests cover advance disbursement, FIFO recovery and write-off, but do not cover cross-company contract/wallet IDs on advance creation. No dedicated company-wallet CRUD/assignment scope test file was found in the inspected `tests/api` listing.

No tests were run. This follow-up extends, but does not close, the wallet and contractor advance service caller inventory.
