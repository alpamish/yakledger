# Phase A8 — generic approvals current-source security revalidation

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/approvals/route.ts` | `b4931c37827b772b82c559a8b318b678d1de5847` |
| `src/app/api/approvals/[entity]/[id]/route.ts` | `4c57b2cef901f840f632c64d063b99501c3ca217` |
| `src/app/api/approvals/bulk/route.ts` | `ac182bcf262e08977d540bde8a3c2194fea5f8b5` |
| `src/lib/approvals.ts` | `96f4c86a22d17efe83ca81b1cbfa1e4f493ccb43` |
| `tests/api/contractor-financials.test.ts` | `c8d069f74313e9e3ff15367d40dac63f880d5686` |

## 2. Approval queue GET

The route requires any one of the configured approval permissions, then queries the nine configured entity collections: expenses, timesheets, fuel usage, cash transactions, transfers, attendance, asset logs, loans and contractor claims. The model queries filter by approval/business status but do not visibly apply entity-specific company/project access scope.

Consequences:
- Possession of one approval permission can expose queue rows for other entity types if the response is not constrained by the entity's own permission and row scope.
- The optional entity filter narrows which query is executed but does not add an entity-specific permission or data scope.
- Pagination is applied after loading up to `page * pageSize` rows for each entity, capped by `MAX_SKIP`; this is a separate resource/efficiency concern and should be evaluated during remediation.

## 3. Single and bulk approval mutations

Single approval:
- Validates entity against `APPROVAL_ENTITIES` and `ENTITY_CONFIG`.
- Requires the entity-specific configured permission.
- Special-cases contractor claims to the claim posting/rejection service.
- For other entities, loads the target with `findUnique({id})` and updates by ID inside a transaction; no visible caller company/project scope is passed to the lookup or service.
- Audit creation and configured wallet effects run inside the transaction. This transactionality is a positive control to preserve.
- Attendance approval triggers a best-effort payroll recalculation after the approval transaction; failure is logged and does not undo approval. This behavior should be retained but separately tested for reconciliation retry/visibility.

Bulk approval:
- Validates each entity and calls the entity-specific permission check per item.
- Loads each record by ID without visible row scope, then updates/audits/applies wallet effects transactionally.
- Processes items sequentially and records per-item errors; this partial-success contract should be explicit and preserved or intentionally redesigned.
- Contractor claims again use their specialized posting service.

## 4. Entity configuration and wallet effects

The configuration maps nine entities to models and permissions. Wallet effects include employee-wallet reconciliation, company-wallet deductions, cash-advance payment, loan approval and employee transfer balance recomputation. The helper accepts an optional transaction and correctly uses it for effects when supplied; this is a positive atomicity control.

The configuration/side-effect layer does not supply a caller scope contract. The record object loaded by the route is trusted by ID, and helper calls may load further records by ID. Tenant/project authorization must be established before side effects, not inferred from entity-specific permission alone.

## 5. Required remediation and tests (Phase B only; not authorized here)

1. Build an explicit per-entity approval policy that combines the entity permission with its company/project row scope.
2. Apply that policy to the queue query independently for each entity, and ensure an entity filter cannot expose rows outside the caller's permission/scope.
3. Use scoped `findFirst` lookups (or service methods receiving scope) for single and bulk mutations; keep claim posting specialized.
4. Bind all wallet/employee/asset/contractor references used by approval side effects to the same tenant/project context.
5. Preserve transactional audit and wallet effects; test no partial side effects on failure.
6. Add tests: user with only one approval permission cannot see other entity types; cross-company/project queue rows are absent; single and bulk approval of foreign IDs return not-found/skip without side effects; duplicate/concurrent approval posts financial effects exactly once; mixed valid/invalid bulk requests retain documented partial-success behavior; attendance recalculation failure is observable and retryable.

## 6. Evidence boundary

- The listed files were fetched and inspected; no tests were executed.
- The existing contractor financial test includes claim queue/approval lifecycle and concurrent exactly-once claim posting, but the inspected source does not establish adversarial scope tests for generic approval queue/mutation across all nine entities.
- No code, tests, migration, workflow or database was modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Approval test inventory follow-up

The current API test directory includes:
- `tests/api/approvals-list.test.ts` (blob `76c52096b0a7f66b67d6619bb224807705d790bf`): pagination, page clamping and unauthenticated/no-approval-permission rejection; no scope-negative or entity-permission isolation case in the inspected test names.
- `tests/api/approvals-bulk.test.ts` (blob `1d314adef47aaf25c2cce221e830fa7c3e0c6f4b`): empty payload, multi-record approval counts, already-approved skip and per-record audit; no foreign-company/project ID or per-entity permission-mix test in the inspected test names.
- `tests/api/contractor-financials.test.ts` includes claim queue/approval lifecycle and concurrent exactly-once claim posting, but does not close the generic nine-entity queue/mutation scope gap.

These test files were inspected, not executed. Add the per-entity permission and row-scope cases listed in Section 5 before treating generic approvals as tenant-safe.
