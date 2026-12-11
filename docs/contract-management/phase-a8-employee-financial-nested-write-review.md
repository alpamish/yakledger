# Phase A8 — employee financial nested writes and contract upload revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/employees/[id]/reimbursements/route.ts` | `3c24e90b35a02c4604c84339075e4fe22ccf7927` |
| `src/app/api/employees/[id]/salary-history/route.ts` | `a091f0646bcd303569e9f015daef5755c2a6915e` |
| `src/app/api/employees/[id]/contracts/upload/route.ts` | `1d201fdb875a6a3d371dcb2fef04aea25d438f8b` |
| `src/app/api/employees/[id]/documents/upload/route.ts` | `f48b19803a608ac0a42c961958f2ae0690413c63` |
| `src/app/api/employees/[id]/leave/[leaveId]/route.ts` | `e13ff884e628fc9fe863e5b2a64090c421311a3f` |
| `src/services/reimbursement.service.ts` | `39c25420a9581c61a4d13fb3c0493c981f3edd6d` |
| `src/services/hr.service.ts` | `da4cc7de684826a9a8b8227d315dae37ecf2534d` |
| `tests/api/reimbursements.test.ts` | `c92bd6aa5296c394bc93b2205cb0d96d41421a69` |
| `tests/api/employee-salary-visibility.test.ts` | `9fae765573fef323c5e17740a7f2b40e1e96b7f8` |

## 2. Positive controls to preserve

- Reimbursement GET scopes the employee before listing employee-paid expenses.
- Reimbursement service verifies selected expenses belong to the target employee, are approved, positive and not already reimbursed.
- Reimbursement payment, cash transaction, company-wallet deductions, expense reimbursement markers, accounting entries and audit rows are written in one transaction.
- Salary-history GET scopes employee and requires employees:salary:view; salary change service updates salary history, employee base salary and employee audit event in one transaction.
- Leave approval mutation and employee audit event are in one transaction; preserve this atomicity.

## 3. Residual findings

### Reimbursement POST employee and wallet authorization

- Reimbursement POST requires expenses:approve but uses `db.employee.findUnique({id})` instead of employee scope. A caller can target a foreign employee's reimbursement endpoint.
- Reimbursement service verifies expenseIds belong to the supplied employeeId, but it does not know caller scope; this validates internal ownership, not caller authorization.
- For COMPANY_WALLET payment, the route passes walletId to the service. The service calls `companyWalletService.deductForExpense` inside the transaction but does not visibly call hasUserAccess or validate the wallet's active state. A user with expenses:approve can attempt to reimburse foreign employee expenses from a wallet they do not control.
- Existing tests cover GET scope and expense ownership mismatch, but do not test POST against foreign employee ID or unauthorized wallet.

### Salary-history POST lacks employee scope

- GET scopes employee; POST requires employees:salary:manage but directly calls createSalaryChange with URL employee ID and no scoped employee resolution.
- createSalaryChange loads employee and salary history by ID only; it accepts no actor scope. Its financial and audit writes are transactionally coupled, but caller authorization is absent at both route and service boundaries.

### Employee contract/document upload

- Contract upload and document upload both require role permissions but do not resolve URL employee ID under employee scope before writing a file.
- Both use saveEmployeeUpload, which writes files under public employee upload paths. Existing upload review records public binary serving and missing private parent authorization. Contract upload is an additional route in that same exposure class.
- For existing employee uploads, require employees:edit or a specific document/contract manage permission plus scoped employee lookup; private authenticated storage is required for identity and contract documents.

### Leave approval child-parent binding

- Leave PATCH uses a transaction for employeeLeave update plus audit, but updates by leaveId alone. It does not prove that leaveId belongs to URL employee id or that employee is in caller scope.
- Audit row is written against URL employee id, while the mutated leave may belong to another employee. This can create a misleading audit trail even though the writes are atomic.

## 4. Existing tests inspected (not run)

- `tests/api/reimbursements.test.ts` covers reimbursement listing, expense ownership mismatch, approval requirement, wallet required, permission denial and GET isolation for employees outside caller scope. It does not cover foreign employee POST or unauthorized wallet access.
- `tests/api/employee-salary-visibility.test.ts` covers salary visibility by role on list/detail; it does not cover salary-history POST target scope.
- Existing employee upload tests cover document uploads and role/type/size controls; they do not prove scoped employee ID on contract upload or private retrieval.
- No leave PATCH cross-employee URL/leaveId mismatch test was identified in the inspected API test listing.

Tests were inspected, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Apply employee scope to reimbursement POST and salary-history POST; pass actor scope to service entry points.
2. Validate reimbursement wallet access/active state and same-company ownership before deducting.
3. Scope employee before contract/document upload; move files to private authenticated storage and authorize downloads against parent employee.
4. Bind leaveId to URL employeeId and revalidate both in transaction; preserve audit atomicity.
5. Add foreign employee reimbursement, wallet access, salary history, contract upload and leave mismatch tests; add audit/rollback tests.

## 6. Evidence boundary

- Listed route/service/test files were fetched and inspected; tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
