# Phase A8 — company wallet route and assignment-scope revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/wallets/route.ts` | `dbd5e601a4cfad2e3ad690a5ac681a75dcd3e674` |
| `src/app/api/wallets/[id]/route.ts` | `11d114900c9fda2dcd1505bb594ebac800270c22` |
| `src/app/api/wallets/[id]/adjust/route.ts` | `885a9e417fced262c66dc0bbb97db55c201139fd` |
| `src/app/api/wallets/[id]/fund/route.ts` | `43a71240705a79021bc8c689b8ea7516fa8d2719` |
| `src/app/api/wallets/transactions/route.ts` | `80a774a101da9fd483ce43e387da63fcda67ceec` |
| `src/app/api/wallets/transfer/route.ts` | `ca313ea38a5313bed61d3d496221fc1606a9d46f` |
| `src/services/company-wallet.service.ts` | `01418a45a04c20ba1286928355abbb3b89772e71` |
| `tests/services/company-wallet.test.ts` | `65760d0645988314cfcccb7439426261817e239c` |
| `tests/api/wallet-transactions.test.ts` | `aeb7b52c4e0684a1d7e2a09e61a63530405ffc8b` |

## 2. Positive controls to preserve

- Wallet detail, update, deactivate, adjust and fund routes call hasUserAccess before service mutation/read.
- Wallet transactions route checks access to a specified wallet or restricts list to wallet IDs returned by listForUser.
- Transfer route checks access to both source and destination wallet before transactional transfer.
- Company-wallet service uses ledger transactions as source of truth; funding, adjustment and transfer operations update transaction ledger and derived balance in a transaction.
- Existing tests cover balance derivation, funding, adjustment, transfer and insufficient-balance rejection.

## 3. Residual findings

### Employee-filtered wallet list bypasses employee authorization

- `GET /api/wallets?employeeId=...` requires wallets:view but directly calls `listActiveForEmployee(employeeId)`. No employee scope or caller-to-employee access check occurs.
- The service returns active wallets with no employee assignments or wallets assigned to the supplied employeeId. A caller can substitute another employeeId and retrieve wallet names, balances and assignment metadata.

### Wallet user access ignores employee assignment membership

- `listForUser` for non-admin users returns wallets assigned to that user OR wallets with no user assignments. It does not consider walletEmployee assignments.
- `hasUserAccess` likewise checks only walletUser rows; when there are no walletUser rows it grants access to any user, even if the wallet is assigned to a restricted employee set.
- Therefore walletEmployee assignment does not act as an access boundary for a non-admin user. Clarify whether employeeIds are merely payroll-routing metadata or an access-control boundary. If they are a boundary, incorporate employee visibility and assignment into list/get/transaction/fund/adjust/transfer checks.

### Wallet create/update accept unscoped employee and user assignments

- Wallet POST accepts employeeIds/userIds and service creates relations without verifying that those employees/users belong to the caller's authorized company or that the caller can administer them.
- Wallet PATCH accepts replacement employeeIds/userIds and rewrites all assignment relations transactionally, but does not validate target membership or company scope.
- A company-limited wallet manager could assign employees/users from another company if those IDs are known.

### Tenant model is not explicit

- Wallet and wallet-transaction service queries are global; schema/service does not visibly apply company/project scope. This may be intentional for a single-company wallet subsystem, but it must be an explicit policy before the final multi-company ERP.
- Transfer checks both wallet user-access gates but does not validate same-company ownership of the two wallets. If multi-company wallets are supported, a cross-company transfer must be prohibited or routed through an explicit intercompany ledger.

## 4. Existing tests inspected (not run)

- `tests/services/company-wallet.test.ts` covers create, initial balance, ledger-derived balance, transfer and insufficient-balance behavior. It has no wallet assignment/user-access tests.
- `tests/api/wallet-transactions.test.ts` covers pagination, filters and basic authorization. It does not test foreign employeeId query, employee-only wallet access, or cross-company wallet transfer.
- Related expense and employee-wallet tests cover deductions/settlement, not company wallet assignment authorization.

Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Decide whether walletEmployee assignment is a financial routing attribute or a user visibility boundary; document the intended semantics.
2. Scope-check employeeId on wallet list and all employeeIds/userIds on create/update.
3. Make listForUser/hasUserAccess consistent with walletEmployee and walletUser policy; do not treat absence of user assignments as universal access if employee restrictions exist.
4. Define wallet company ownership and validate same-company transfers; add intercompany transfer policy if needed.
5. Add cross-company employee/user assignment, employeeId enumeration, restricted wallet visibility, transaction, transfer and service-direct-call tests.

## 6. Evidence boundary

- Listed route/service/test files were fetched and inspected; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
