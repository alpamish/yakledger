# Phase A8 — employee-wallet transfer and company-wallet bridge review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/employee-wallet/route.ts` | `d91ddcc9981c1048c9d3a3d743b98cbb1fc99dff` |
| `src/app/api/employee-wallet/ledger/[employeeId]/route.ts` | `c0a2c66598092b049c993567d2f9e1a44d33db85` |
| `src/app/api/employee-wallet/transfer/route.ts` | `bc8ed8418b8341a1d63ff373b8106b060c70cf6b` |
| `src/app/api/employee-wallet/transfer-to-wallet/route.ts` | `0ecc933b0d0203836d15ac93989ecd9ff9b83dd8` |
| `src/services/wallet.service.ts` | `2bfd1c633452cdc3cb8978118d0677298d8c3f51` |
| `tests/api/transfer-to-wallet.test.ts` | `ab7bdcadfc5f1633a9af5e0532e3504899a887da` |
| `tests/services/wallet.service.test.ts` | `d48d141e5054827c6c0f25297bbfc07548c4275b` |

## 2. Positive controls to preserve

- Employee-wallet root GET scopes an explicit employeeId and filters all-account listing by employee scope.
- Employee ledger GET resolves employee under employee scope before returning ledger.
- Transfer GET applies transfer list scope.
- Transfer-to-company-wallet groups cash return, company-wallet credit and employee balance recalculation in one database transaction.
- Existing tests cover transfer balance effects, insufficient balance and explicit force behavior.

## 3. Residual findings

### Employee-to-employee transfer POST lacks employee scope

- `POST /api/employee-wallet/transfer` requires cashAdvance:create but does not resolve fromEmployeeId or toEmployeeId under employee scope before calling createTransfer.
- `walletService.createTransfer` creates/gets both employee cash accounts by ID, creates transfer, recalculates balances and writes audit as separate operations. It does not receive an actor scope or verify both employees are visible to caller.
- The transfer row and account creation/balance recomputation are not one transaction; audit is also separate. A failure can leave partial transfer/account state.
- GET is scoped; preserve that positive control.

### Transfer-to-company-wallet bridge lacks employee and wallet access checks

- `POST /api/employee-wallet/transfer-to-wallet` requires cashAdvance:create and wallets:manage, but does not employee-scope employeeId or call companyWalletService.hasUserAccess(walletId,userId,role).
- `walletService.transferToCompanyWallet` loads employee cash account and company wallet by ID only. It does not verify wallet is active or caller is authorized for that wallet. A caller with the two permissions can attempt to transfer from a foreign employee's cash account into a wallet they cannot access.
- The force flag permits transfer above employee wallet balance; preserve only if an explicit privileged policy governs who may force and for which employee.
- Transaction groups cash return, company wallet credit and employee balance recompute, but audit is written after commit and can fail leaving unaudited transfer.

### Service-level actor scope

- Employee wallet getLedger/getAccountWithLedger/getFilteredLedger methods accept employeeId only; routes currently scope-check before calling. Keep them behind scoped entry points or pass actor scope for direct service callers.
- Transfer and transfer-to-wallet service methods need actor/scope and expected wallet ownership/active-state constraints at transaction boundary.

## 4. Existing tests inspected (not run)

- `tests/api/transfer-to-wallet.test.ts` covers successful transfer, invalid amount, wallets:manage permission denial, insufficient balance and force transfer. It does not cover foreign employeeId, wallet access denial, inactive wallet or audit failure.
- `tests/services/wallet.service.test.ts` covers employee wallet balance signs, advances/returns, transfers and deductions, not caller scope or transaction rollback.
- No dedicated employee-to-employee transfer API test was found in the inspected API test listing.

Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Scope-check both employee IDs on employee-to-employee transfer; validate same-company/project transfer policy.
2. Bind transfer row, both account/balance updates and audit in one transaction with conditional balance updates.
3. Scope-check employeeId and wallet access on transfer-to-company-wallet; require wallet active and caller hasUserAccess.
4. Restrict force transfers to an explicit privileged role/permission and audit the reason.
5. Move audit into transaction or durable outbox; add cross-company, unauthorized wallet, inactive wallet, force authorization and failure-injection tests.

## 6. Evidence boundary

- Listed route/service/test files were fetched and inspected; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
