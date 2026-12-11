# Phase A8 — maintenance lifecycle and asset relationship review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/maintenance/route.ts` | `d57c038fd90eb084fbc4f1e04d0cc1f78f82f85e` |
| `src/app/api/maintenance/[id]/route.ts` | `4bd4a6b8449e8490297f9912acb355e03a4c9a3c` |

## 2. Positive controls to preserve

- Maintenance list/detail routes use maintenance access scope.
- Maintenance create verifies the referenced asset under caller asset scope before creating the record.
- Update/delete first resolve the maintenance record under maintenance scope.
- Maintenance service types and cost are schema-validated; negative costs are rejected.
- Repair creation updates asset status to UNDER_REPAIR.

## 3. Residual findings

- Maintenance POST creates the maintenance record, optionally updates the asset status, then writes audit as three independent writes. If the status update or audit fails, the record can be partially applied or unaudited.
- Maintenance PUT resolves the record under scope, then updates by ID and writes audit separately. DELETE similarly deletes by ID then writes audit separately. The scope precheck and mutation are not transactionally coupled and are vulnerable to time-of-check/time-of-use drift if relationship/permission state changes between them.
- PUT can change serviceType to REPAIR but does not visibly apply the same asset status transition as POST; clarify lifecycle semantics so status and maintenance history do not diverge.
- The inspected `tests/api` listing contained no dedicated maintenance API test file. Add cross-company asset/maintenance scope tests, status-transition tests and audit-failure rollback tests.

## 4. Required Phase B remediation and verification (not authorized)

1. Make maintenance create + asset status update + audit one transaction, revalidating asset scope inside it.
2. Make update/delete + audit atomic and revalidate scoped parent/record within transaction.
3. Define and implement status transitions when serviceType changes or maintenance is deleted.
4. Add API tests for foreign asset IDs, out-of-scope maintenance IDs, repair status transitions and audit rollback.

## 5. Evidence boundary

- Source files were fetched and inspected; tests were not found in the inspected API test directory and none were executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
