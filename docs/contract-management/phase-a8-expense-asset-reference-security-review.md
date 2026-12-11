# Phase A8 — expense single/bulk parity and asset assignment security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/expenses/route.ts` | `4ceddfb96cf523e7d9e749b0c53c9078958d34dd` |
| `src/app/api/expenses/bulk/route.ts` | `f394ebc3dfcbb3d3d4c995bbf66534855188ee94` |
| `src/app/api/expenses/bulk-delete/route.ts` | `9b895e84ec37c6d1fb7f9f11814dd6f2e9f607b1` |
| `src/app/api/expenses/[id]/route.ts` | `540e0bb2470e88f40a6da8cb9fa963f5941a28e2` |
| `src/app/api/assets/route.ts` | `01d738bb21b1e23b936ed29f3b9aff5911bd6acb` |
| `src/app/api/assets/[id]/route.ts` | `b60fe560223dcccfc216e822e3602989ce0ae9d1` |
| `src/app/api/contractors/[id]/bank-accounts/route.ts` | `5943e59ebaf47797801665d8fefb9895ba2c38a4` |
| `src/app/api/contractors/[id]/contacts/route.ts` | `da8e1efd3d9500bf660c00436ff7b0a1335fabc3` |
| `src/app/api/contractors/[id]/documents/route.ts` | `5e486517c04037f3032668a6370f2453d5e2e92a` |

## 2. Positive controls to preserve

- Expense list and ID detail/edit/delete use expense scope.
- Expense bulk create validates referenced employees and paid-to contractors against their access scopes and checks company-wallet sharing access. It performs a batch wallet balance preflight and repeats authoritative deductions inside one transaction; audit rows and expense rows are atomic.
- Expense bulk delete filters selected IDs through expense scope, skips payroll-generated expenses, reverses company-wallet deductions, writes audit rows and deletes in one transaction; employee wallet recomputation follows.
- Expense update/delete routes protect payroll-generated salary expenses and coordinate wallet reversals/reconciliation.
- Asset list/detail/update/delete use asset scope. Asset create writes asset, audit and optional purchase expense in one transaction.
- Contractor bank-account/contact/document child routes resolve the contractor under contractor scope before reading or writing child records. Bank-account default changes and create are transaction-wrapped.
- Existing tests cover bulk employee scope, wallet accounting, payroll-generated expense guards and asset upload safety. Preserve these.

## 3. Residual findings

### Single expense POST lacks reference authorization

- Single `POST /api/expenses` requires expenses:create and validates payload shape, but does not visibly resolve paidById, paidToId, paidToContractorId, paidByContractorId under employee/contractor scope.
- If an approved expense supplies walletId, it calls `companyWalletService.deductForExpense` inside the transaction without a visible `hasUserAccess` check or wallets:manage permission. A user with expenses:create can attempt to deduct from a wallet they do not control.
- The bulk endpoint has stronger reference checks; single-create parity is a confirmed gap. Bring single create up to bulk's employee/contractor/wallet access validation, and include both paidToContractorId and paidByContractorId.
- Employee-wallet reconciliation after single create is best-effort and logged. Preserve this behavior but make failures observable/retryable.

### Bulk expense create incomplete reference set

- Bulk create collects and validates paidById/paidToId and paidToContractorId, but does not add paidByContractorId to the referenced contractor set. That optional field can therefore bypass contractor scope validation.
- Bulk create validates referenced company wallets using hasUserAccess; preserve this.
- Scope errors currently include inaccessible IDs in response. Consider returning generic not-found/forbidden without echoing IDs to reduce identifier disclosure.

### Asset assignment and wallet references

- Asset POST accepts assignedToId without visible employee scope resolution. It also accepts walletId for optional immediate purchase expense; the helper path should enforce company-wallet access, not rely only on expenses:create.
- Asset PUT resolves existing asset under asset scope but accepts assignedToId and writes it without visible employee scope validation. Validate assigned employee belongs to the same company/project as the asset.
- Asset PUT audit and asset update are separate writes; DELETE similarly deletes then audits. Wrap mutation and audit together; preserve scoped asset prechecks.
- Asset GET includes maintenance, logs and fuel transactions related to the asset. Verify these child records are tenant-consistent with the scoped asset through database relationship constraints.
- Asset creation's optional purchase expense is transaction-wrapped with the asset and audit. Preserve this atomicity.

### Contractor child resources

- Contractor bank-account/contact/document routes correctly scope parent contractor before child reads/writes. Bank account default updates are transaction-wrapped.
- Contact and document create are single child writes but do not write a separate audit event in the inspected route. Confirm whether the audit policy requires these changes to be recorded; bank account operations similarly need auditable history for financial account changes.
- Document metadata accepts arbitrary fileUrl; the upload security review already covers public file exposure. Validate that fileUrl is a server-generated private or approved location rather than an arbitrary external URL.

## 4. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/expenses-bulk.test.ts` | `0d5d8c8d364c551fe5c4edc71603415ee903a194` | Batch create, employee scope, wallet deductions, batch balance preflight, audit rows and invalid employee references. |
| `tests/api/expense-wallet-deduction.test.ts` | `6619d0bb988f86b649fd5e34748656540cbe5014` | Single expense company/employee wallet deduction, balance failure, update/delete reversals and payment method exclusivity. |
| `tests/api/expense-get.test.ts` | `1eb2cf49e688ef5361dd3cb9dfb30724c326fb57` | Detail read, missing row and permission denial. |
| `tests/api/expense-payroll-guard.test.ts` | `b5755e665174bb580abfb5afb0c6f80a9b35bfc3` | Payroll-generated expense edit/delete guards and bulk delete skip behavior. |
| `tests/api/expenses-contractors.test.ts` | `89f72cb2ab5321ea378b8a2eff6d2443b8f6a20e` | Expense create and contractor CRUD/recipient behavior. |

The inspected tests do not include single-expense POST foreign employee/contractor/wallet IDs, bulk paidByContractorId scope, or asset assignedToId cross-company/project cases. Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Add single-expense employee/contractor/wallet scope checks matching the bulk endpoint; validate both contractor reference fields.
2. Add bulk scope validation for paidByContractorId and avoid echoing inaccessible IDs.
3. Validate asset assignedToId on create/update and purchase wallet access.
4. Make asset update/delete plus audit atomic.
5. Define audit and private-file policy for contractor bank accounts, contacts and document metadata.
6. Add adversarial tests for single/bulk expense foreign IDs, unauthorized wallet deduction, asset assignment mismatch and audit failure; preserve existing accounting/reversal tests.

## 6. Evidence boundary

- Listed source/test files were fetched and inspected; tests were not executed.
- This pass supplements prior asset-upload, expense-scope and contractor child-resource audits. No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Asset dashboard and detail relation revalidation

Additional current-source evidence:

| Path | Blob SHA |
|---|---|
| `src/app/api/assets/dashboard/route.ts` | `f329d1bc16e504f050ebd2fcf877e2c0c8ae588c` |
| `src/app/api/assets/[id]/route.ts` | `b60fe560223dcccfc216e822e3602989ce0ae9d1` |
| `src/app/api/assets/route.ts` | `01d738bb21b1e23b936ed29f3b9aff5911bd6acb` |

Positive control: asset dashboard scopes asset counts/category/status/value, maintenance aggregates and fuel transaction stock/consumption independently; asset detail resolves asset under asset scope. Preserve this.

Residual confirmation: asset detail includes maintenanceRecords, assetLogs and fuelTransactions through the parent asset relation without separate child scopes. This is safe only if schema/service invariants guarantee every child belongs to that asset and asset/company/project ownership cannot diverge. The previously documented asset assignedToId scope gap and separate update/delete audit writes remain. No new code or tests were run.


## 8. Expense dashboard and update-reference current-source revalidation

Current source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/expenses/dashboard/route.ts` | `3f596f40bfb666c3301b3e7615f40ca99a4e6cfe` |
| `src/app/api/expenses/upload/route.ts` | `25c1277395b9c93494c3496e5b4a43c8fcd2c5cd` |
| `src/app/api/expenses/[id]/route.ts` | `540e0bb2470e88f40a6da8cb9fa963f5941a28e2` |

Positive control: expense dashboard uses aggregate and list scopes for counts, totals, categories, monthly trends and recent rows. Expense upload route requires expenses:create; public storage/MIME findings remain in the upload review.

Additional confirmed update gap:
- PUT resolves existing expense under expense scope and updates expense, audit and wallet ledger changes in one transaction. Preserve that atomicity and payroll-generated expense guard.
- It accepts replacement paidById, paidToId, paidToContractorId, paidByContractorId and walletId without visible employee/contractor scope or company-wallet access validation. Wallet deduction/reversal helpers are called with the supplied wallet ID but no hasUserAccess check is visible.
- Therefore foreign employee/contractor IDs and unauthorized wallet references can be introduced through update even if create is later hardened. Apply the same relationship validation to POST and PUT; validate wallet access and active status before any financial side effect.
- The scoped expense dashboard is positive evidence and should not be conflated with unscoped expense create/update references.

Tests were inspected, not executed. Existing expense wallet tests cover balance changes/reversals but no foreign reference IDs or wallet access on PUT.
