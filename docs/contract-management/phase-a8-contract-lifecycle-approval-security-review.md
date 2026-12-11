# Phase A8 — contractor contract, rate and variation authorization review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/contracts/route.ts` | `d151bb6cd6cfd53a0601ccd2156abaaa118a2393` |
| `src/app/api/contracts/[id]/route.ts` | `5d5f139f5928de72cbf6bcbdd4af67c4b82eae20` |
| `src/app/api/contracts/[id]/rates/route.ts` | `fe3531ced64cc49e7bbb0cb85fd4146d939084ae` |
| `src/app/api/contracts/[id]/rates/[rateId]/route.ts` | `8775f07fafdb59b82efed99b3e00f54eb4321391` |
| `src/app/api/contracts/[id]/variations/route.ts` | `a44332d1e25030c03cae074ea9960d9ea8aa50d2` |
| `src/app/api/contracts/[id]/variations/[variationId]/route.ts` | `5d4cecd00ddebdae361764c94a714b45b5e8fef8` |
| `src/lib/validation/contract.ts` | `5a8174a2c4c07cf4043b312a34501386f17c7e1d` |
| `tests/api/contracts.test.ts` | `04be08ebd8b51cb9634b43449d3ee6f569f30bd2` |
| `tests/api/contract-types-schedule.test.ts` | `ee32d80b207cdc69f271a56461212c618736b170` |

## 2. Positive controls to preserve

- Contract list/detail/create/update/delete use contract scope; create also resolves contractor under contractor scope.
- Contract creation is transactional with audit and schedule creation for approver-created active scheduled contracts.
- Contract edit is transactional with audit and schedule synchronization; contracts with completed/terminated status are frozen from further edits.
- Contract deletion is limited to scoped DRAFT contracts with no recorded timesheets; audit is in the delete transaction.
- Rate and variation routes resolve parent contract under contract scope and bind child IDs to the URL contract ID.
- Contract rate create/update/delete is transactional with audit; rates are effective-dated and historical rows are preserved when used by timesheets.
- Variation create is transactional with audit; approve/reject applies value/rate change and audit in one transaction.
- Existing tests cover contract creation/numbering, contractor scope, rate approval, effective dates, rate snapshots, variation approval/rejection, schedule generation and billed-period protection.

## 3. Confirmed residual findings

### P0 — contract status transitions bypass contracts:approve

- `updateContractSchema` explicitly accepts any CONTRACT_STATUSES value, including ACTIVE, SUSPENDED, COMPLETED and TERMINATED.
- PUT /api/contracts/[id] requires only contracts:edit. It does not separately check contracts:approve before accepting a status change.
- A non-approver with contracts:edit can therefore activate a DRAFT/SUSPENDED contract or terminate/complete an ACTIVE contract, bypassing the approval permission used by contract creation and variation decisions.
- Existing contract tests cover permission to create and approve variations but do not test non-approver contract status changes.
- Separate content edits from lifecycle transitions; enforce an explicit transition matrix and contracts:approve for approval/activation/termination/completion transitions as required by policy.

### P0 — variation approval can be applied more than once under concurrency

- Route reads variation.status === PENDING before entering transaction.
- Transaction updates variation by ID without conditional `where: { id, status: PENDING }` or checking affected row count, then applies contract value increment and optional rate insertion.
- Two concurrent approval requests can both pass the pre-read and both increment contract value/create rate rows before one observes the other state, depending on isolation/locking. A conditional state transition/unique posting marker is required.
- Add concurrent approve/approve and approve/reject race tests; exactly one decision may apply.

### P1 — pending variation can be approved after contract is completed/terminated

- Variation create rejects completed/terminated contracts, but variation approval route checks only that the parent contract exists in scope. It does not reject when contract.status is COMPLETED or TERMINATED.
- A pending variation can therefore change value and rates after contract closure unless an independent database invariant prevents it.
- Enforce eligible contract status at approval time inside the same transaction.

### P1 — contract rate delete and usage check are separate

- Rate delete checks timesheet count before transaction, then deletes rate inside transaction. A concurrent timesheet may snapshot/reference the rate between count and delete.
- Keep rate history immutable; use FK restrict as final guard and recheck usage transactionally/lock rate row before delete.

### P1 — contract child reads rely on parent scope but are not separately filtered

- Contract detail includes rates, variations and scheduleItems through parent relation after scoped contract lookup. This is usually valid if the child foreign key and tenant ownership are enforced; verify composite tenant/project constraints in the final multi-company schema.
- Rates and variations list routes similarly scope parent then query children by contractId. Preserve parent-child binding and add schema-level tenant consistency for final multi-tenant architecture.

### P2 — contract projectName is free-form

- Contract projectName is free-form text, not a relational project reference. This weakens project-level authorization and reporting joins.
- The final ERP should use a company-scoped projectId FK and validate contractor/contract/project ownership; keep legacy project-string profiling as migration evidence only.

## 4. Existing tests inspected (not run)

- `contracts.test.ts` covers contract numbering, date validation, contractor scope, create permission, rate approval/effective dates, variation approval/rejection and deletion rules.
- `contract-types-schedule.test.ts` covers schedule generation, lease/machinery/BUILDING contract behavior, claims and schedule billing.
- Test names do not show coverage for contracts:edit user activating/terminating contract without contracts:approve, concurrent variation decisions, variation approval after contract closure, or rate-delete/timesheet insertion race.
- Tests were inspected by name, not executed.

## 5. Required Phase B remediation and verification (not authorized)

1. Split contract content updates from lifecycle transitions; enforce contracts:approve and an explicit allowed-transition matrix.
2. Make variation decision a conditional transactional state transition (PENDING → APPROVED/REJECTED) and apply financial effects only when exactly one row is claimed.
3. Reject variation approval on COMPLETED/TERMINATED contracts inside transaction.
4. Protect rate deletion against concurrent timesheet references with transaction-level locking/conditional deletion and FK constraints.
5. Replace free-form projectName with relational projectId in final ERP and enforce same-company project constraints.
6. Add non-approver status, concurrent variation, closed-contract variation and rate-delete race tests.

## 6. Evidence boundary

- Listed route/schema/test files were fetched and inspected; test names were reviewed, tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
