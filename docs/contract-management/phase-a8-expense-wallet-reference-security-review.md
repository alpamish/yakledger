# Phase A8 — expense create/update, wallet references and attachment security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/expenses/route.ts` | `4ceddfb96cf523e7d9e749b0c53c9078958d34dd` |
| `src/app/api/expenses/[id]/route.ts` | `540e0bb2470e88f40a6da8cb9fa963f5941a28e2` |
| `src/app/api/expenses/bulk/route.ts` | `f394ebc3dfcbb3d3d4c995bbf66534855188ee94` |
| `src/app/api/expenses/bulk-delete/route.ts` | `9b895e84ec37c6d1fb7f9f11814dd6f2e9f607b1` |
| `src/app/api/expenses/dashboard/route.ts` | `3f596f40bfb666c3301b3e7615f40ca99a4e6cfe` |
| `src/app/api/expenses/upload/route.ts` | `25c1277395b9c93494c3496e5b4a43c8fcd2c5cd` |
| `src/services/purchase-expense.service.ts` | ``6e90a6895967380d84593cf713b73490d148a56a`` |
| `tests/api/expenses-contractors.test.ts` | `89f72cb2ab5321ea378b8a2eff6d2443b8f6a20e` |
| `tests/api/expenses-bulk.test.ts` | `0d5d8c8d364c551fe5c4edc71603415ee903a194` |
| `tests/api/expense-wallet-deduction.test.ts` | `6619d0bb988f86b649fd5e34748656540cbe5014` |
| `tests/api/expense-get.test.ts` | `1eb2cf49e688ef5361dd3cb9dfb30724c326fb57` |

## 2. Positive controls to preserve

- Expense list and detail use expense list/access scope.
- Expense create, update, delete and bulk delete group expense mutation, audit and company-wallet ledger changes in database transactions.
- Payroll-generated salary expenses cannot be edited/deleted directly; payroll must be reverted.
- Bulk create validates employee/contractor references under access scope and checks company-wallet user access; it batches audit and wallet deductions transactionally.
- Bulk delete filters selected IDs by expense scope and preserves payroll-linked rows.
- Expense dashboard applies aggregate and list scopes.
- Existing tests cover wallet deduction/reversal, bulk employee reference scope, contractor linkage, payroll guards and permission gates.

## 3. Confirmed residual findings

### P0 — single expense POST accepts unscoped employee, contractor and wallet references

- POST accepts paidById, paidToId, paidToContractorId, paidByContractorId and walletId, but unlike bulk create it does not resolve employee/contractor references under caller scope or call companyWalletService.hasUserAccess.
- Approved company-wallet deduction is invoked directly for caller-supplied walletId. Service balance validation is not equivalent to authorization.
- This allows a caller with expenses:create to attach expense to a foreign employee/contractor or attempt a deduction from a company wallet outside their sharing/access list.

### P0 — expense PUT accepts replacement references without scope/access validation

- PUT scopes the existing expense, but accepts replacement paidById/paidToId/paidToContractorId/paidByContractorId/walletId without validating the new employee/contractor scope or wallet access.
- The update transaction may reverse the old wallet and deduct the new wallet. This is financially atomic, but it is not authorization-safe unless the new wallet is checked before the transaction.
- Validate all effective references (including inherited existing values) and wallet active/access policy before mutating.

### P1 — bulk expense reference validation is incomplete

- Bulk create validates paidById and paidToId employees and paidToContractorId contractors, but does not include paidByContractorId in its referenced contractor set.
- Wallet access is checked, but the visible code does not explicitly validate wallet active status before the transaction; ensure the deduction service rejects inactive wallets.
- Scope prechecks occur before the write transaction. Revalidate tenant/relationship constraints in the transaction if assignments or access can change concurrently.
- Existing bulk tests cover foreign employees, not foreign contractors, paidByContractorId, inaccessible/inactive wallet and cross-company combinations.

### P1 — expense attachments are public and not bound to an expense

- Upload requires expenses:create but accepts no expense ID/draft token and writes original bytes to `public/uploads`, returning a public URL.
- It trusts declared MIME and original filename extension; there is no visible content signature validation or private authenticated download.
- This repeats the upload review finding; expense attachment should be private, content-validated, and linked to an authorized expense draft/record.

### P1 — purchase-expense helper bypasses wallet access check

- Shared `createPurchaseExpense` writes expense + audit and optionally calls companyWalletService.deductForExpense for walletId. It has no actor authorization context beyond user ID/role and does not call hasUserAccess.
- Asset/fuel purchase flows that invoke this helper can therefore attempt to use a wallet without route-level wallet access validation. The helper should accept authorized wallet context or enforce access inside the transaction.

### P1 — employee wallet reconciliation is best-effort after expense commit

- Single create/update/delete and bulk create/delete reconcile employee wallets outside the main transaction or swallow errors. This is a deliberate derived-balance model, but failures can leave wallet balances stale without durable retry state.
- Preserve expense + company-wallet ledger atomicity; make employee wallet projection recomputation durable/observable (outbox/job or deterministic rebuild) rather than silently best-effort.

### P2 — expense date parsing lacks strict validity checks

- Single create converts arbitrary timestamp/date strings to Date without rejecting invalid dates; update does likewise. Bulk has a helper with the same behavior.
- Add strict ISO/date parsing and reject invalid/reversed business periods consistently.

## 4. Existing tests inspected (not run)

- `expenses-contractors.test.ts`: expense create validation, admin approved expense, contractor recipient linkage.
- `expenses-bulk.test.ts`: bulk validation, employee wallet deductions, company wallet deduction, batch balance failure, rejects inaccessible/nonexistent employees.
- `expense-wallet-deduction.test.ts`: approved create/update/delete wallet accounting and mutually exclusive wallet modes.
- `expense-get.test.ts`: read authorization.
- Tests were inspected by name, not executed. Missing explicit coverage: single create/update foreign employee/contractor/wallet, paidByContractorId bulk scope, inaccessible/inactive wallet, helper direct-call wallet authorization, private attachment retrieval/content validation and projection retry.

## 5. Required Phase B remediation and verification (not authorized)

1. Reuse the bulk reference validation for single create/update and include both contractor directions and all employee IDs.
2. Enforce wallet hasUserAccess and active-state checks in expense route and shared purchase-expense service, inside the transaction.
3. Add paidByContractorId to bulk validation and test cross-company references.
4. Move expense attachments to private authenticated storage, validate content signatures, and bind upload to a scoped expense draft/record.
5. Make employee wallet projection reconciliation durable and observable without weakening company-wallet transaction atomicity.
6. Validate expense dates strictly.
7. Add adversarial single/bulk create/update and wallet/attachment tests.

## 6. Evidence boundary

- Listed route/service/test files were fetched and inspected; test names were reviewed, tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
