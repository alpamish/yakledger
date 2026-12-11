# Phase A8 — fuel transactions, containers, machinery supplies, installations and settlements security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only source review; A8 HOLD / Phase B FROZEN.

## 1. Scope and evidence

This pass fetched and inspected the following current-source files. Blob SHAs are recorded exactly as returned by GitHub:

| Path | Blob SHA |
|---|---|
| `src/app/api/fuel-transactions/route.ts` | `1ddf6e8ca4abbe6ee6921ab5559346c6b3e9cc10` |
| `src/app/api/fuel-containers/route.ts` | `c3f7f75aa4e28614bb8a1e09f988b681bd4304a7` |
| `src/app/api/fuel-usage/route.ts` | `395de3a3b1b39f5953393d6ba02dc7060ad135d9` |
| `src/app/api/machinery/fuel-summary/route.ts` | `a7b69f837d2f50f356a9b53d61eaf0d8edb2b290` |
| `src/app/api/machinery/fuel-variance/route.ts` | `536ae53ebbe35a6f4e9701f9430d4cf95166cafe` |
| `src/app/api/machinery-supplies/route.ts` | `d67cb6604523b5b7c53067357dc49cda3768a3ee` |
| `src/app/api/machinery-supplies/[id]/route.ts` | `bd63efd603dc7230d167a97eb379afb834b2c267` |
| `src/app/api/machinery-supplies/installations/route.ts` | `2fcc65dedc85247d15cd3f183a5ca763b3e20778` |
| `src/app/api/machinery-supplies/settlements/route.ts` | `a823eab9503b143a1ab5450505d4f27d939e310c` |
| `src/services/machinery-supply.service.ts` | `2066dd3d74c2f9c0a1c8c57b146ff14ea25165d8` |
| `src/app/api/contractor-payments/route.ts` | `262f9deab4e6c666084169f6422e7a47faf68c19` |
| `src/app/api/contractor-payments/[id]/route.ts` | `f7817804ad31e8c8f74c837265de5382a8aceabd` |
| `src/services/contractor-payment.service.ts` | `f478e8dea0bb12c8458bf8025eedac968efc9178` |

The review was targeted at route and service authorization boundaries. It did not execute tests, inspect every nested action, or establish runtime exploitability.

## 2. Fuel transactions and fuel containers

### Positive controls to preserve

- Fuel transaction GET applies `buildAccessScope(user, "fuelTransaction")` to both list and count queries.
- Fuel container GET requires either asset-view or the explicit fuel-container content permission. For ordinary asset-view callers, it scopes the container asset query and separately scopes related fuel transactions.
- Fuel transaction creation is transaction-wrapped. ISSUE and TRANSFER check available container stock before posting; transfers require distinct source and destination IDs; the existing stock helper prevents negative stock.
- Fuel purchase expense creation checks the additional expense-create permission and validates purchase-only, positive cost and payment method conditions.
- Fuel issue charge snapshots and pending settlements are created in the same transaction as the source fuel transaction; the transaction is subsequently represented in FuelUsage where contractor issue data is supplied.
- Fuel summary and variance report routes require machinery-view permission and apply machinery scope; the summary also applies aggregate scopes to fuel usage and timesheets.

### Gaps and questions

- Fuel transaction POST accepts asset, source/destination container, contractor, machinery and wallet IDs from the request. The handler does not visibly resolve each referenced parent under the caller's company/project access scope before using those IDs. The stock helper and purchase-expense service need exact predicate review before finalizing whether any of these references are protected deeper in the call chain.
- The transfer handler checks that source and destination are present and different, but this route excerpt does not establish that both containers belong to the same authorized company/project or that both have compatible fuel type. Preserve stock sufficiency while adding explicit same-tenant/source-destination invariants.
- Fuel issue creation accepts contractor and machinery independently; the billable condition is based on both being present. No visible check establishes that the machinery is assigned to that contractor or that the pair is within the caller's project/company scope.
- Fuel container content-reference permission intentionally takes a broad branch: container asset query is not constrained by the ordinary asset scope, and fuel transaction scope becomes empty. Confirm that this permission is reserved for a trusted global content/admin role and cannot be granted as a normal project-scoped permission.
- Fuel transaction GET scopes the transaction row, but included related asset/container/contractor/machinery details should be covered by tenant-consistent foreign-key invariants, not assumed safe solely from the parent row scope.
- Fuel Usage POST (previously reviewed) atomically checks fuel type/stock and creates the linked issue, usage and settlement, but does not visibly resolve contractor, machinery, linked expense and container under caller scope. This remains a cross-domain relationship invariant.

## 3. Machinery supplies, installation records and settlements

### Positive controls to preserve

- Supply issue validates the recipient shape: exactly one of machinery or contractor is required.
- The supply issue is transaction-wrapped with stock issue, cost/billing snapshots, optional pending settlement and audit event.
- It blocks archived machinery/contractors, prohibits contractor deduction for company-owned machinery, requires a contractor for contractor-deductible issues, and prohibits charging non-billable items.
- Stock movement uses the shared stock-ledger service and carries an idempotency key; duplicate-key conflicts are converted to a conflict response.
- Reversal uses a linked stock reversal and creates a reversing supply record; it prevents reversal where a settlement is locked on a non-draft claim. Draft claim deduction removal and claim total recomputation are included in the bookkeeping transaction.
- Applying a settlement checks pending status, draft claim status and matching contractor ID. It creates the deduction and changes settlement status in one transaction.
- Recording an installation checks that the supply exists, is active and does not already have an installation record (unique one-to-one intent).

### Gaps and questions

- `issueMachinerySupply` loads machinery, contractor and inventory item with unscoped `findUnique` calls, and uses warehouse ID in the stock movement without visible caller/company/project scope. The route supplies user ID but no scope object to the service. Before issuing stock or creating a contractor deduction, all referenced entities must be proven to belong to the same authorized company/project and the machine's assigned contractor must match the charge recipient.
- Supply GET/list, detail, installation history, pending settlement list and consumption report services construct queries without a caller scope parameter. Their route handlers only check a broad permission. This creates a significant tenant/project data-isolation gap unless a separately verified global-permission policy applies.
- Installation creation is exposed only as a list GET in the fetched installation route; the service `recordInstallation` was inspected and accepts a supply ID, but its route/caller authorization path was not established in this pass. The service loads the supply by ID without scope and copies machine/item references. Confirm its actual caller and add scoped supply resolution before allowing installation.
- `applySettlementToClaim` and `removeSettlementFromClaim` accept settlement/claim IDs and load both by ID without caller scope. Contractor equality and draft-state checks are valuable business controls but do not establish company/project authorization.
- `reverseMachinerySupply` loads supply, settlement and claim by ID without a caller scope contract. Its two-phase orchestration (stock reversal followed by supply/settlement bookkeeping) needs concurrency and failure-recovery tests in addition to tenant scoping.
- `listInstallations` uses a `dueBefore` filter that includes any non-null `nextDueMeter` regardless of whether it is due; validate whether this is intentional due-preview behavior or a filter defect. This is a correctness issue, not an authorization conclusion.
- `listPendingSettlements` returns all pending settlements when no contractor filter is supplied, and its machinery-name enrichment query is also unscoped. A caller with the broad view permission can therefore receive cross-tenant settlement rows unless the permission is deliberately global.
- The route for supply detail returns `getSupply(id)` after a permission check, with no visible scoped parent lookup. Installation and settlement list routes similarly delegate to unscoped service functions.

## 4. Contractor payments — related control check

The contractor payment list and detail routes apply contractor scope. Payment creation also verifies that the contractor is visible before calling the service, and supports an idempotency key. The service atomically creates the expense, optional wallet deduction, payment, contractor ledger entry and audit record.

However:
- `recordPayment` re-fetches the contractor by ID without a scope argument. Contract ID and wallet ID are also passed into the service without visible same-company/project validation in the service.
- Payment allocation route scopes the payment through its contractor, but the service loads claims by ID and checks contractor equality and claim state only; caller project/company scope is not passed into the service.
- Payment allocation removal and reversal service methods load payment/allocation/claim rows by ID without a scope contract. Reversal has valuable compensating-ledger, wallet-credit and expense-reversal behavior that must be preserved.
- These are service-boundary authorization and tenant-integrity findings; the positive route-level contractor lookup and financial transactionality should not be discarded.

## 5. Required remediation and verification (Phase B only; not authorized here)

1. Add explicit company/project scope contracts to supply, settlement, installation and payment services; never rely on an unscoped route permission as proof of row access.
2. Validate item, warehouse, machine, contractor, asset, container, contract, wallet, expense, claim and settlement relationships under one tenant/project context before writes.
3. Enforce same-company/same-project relationship invariants at the database layer where feasible (composite foreign keys or equivalent constraints), with transactional validation for relationships that cannot be expressed as FKs.
4. Define whether content-reference permissions are truly global; restrict assignment of those permissions and test cross-company behavior.
5. Preserve stock non-negativity, idempotency, moving-average valuation, append-only reversals, settlement state transitions, claim draft locks, wallet/ledger atomicity and audit events.
6. Add adversarial tests for cross-company and cross-project IDs, mismatched machine/contractor pairs, foreign warehouse/container IDs, settlement-to-claim mismatch, duplicate replay, concurrent reversal/application, partial failure recovery, and unauthorized aggregate/report reads.
7. Test due-date/meter filtering and fuel transfer type consistency as separate correctness cases.

## 6. Evidence boundary and disposition

- The listed source files were fetched and inspected from the stated branch ref; the blob SHAs above identify the reviewed file contents.
- No test files were executed. No CI run was started or claimed.
- No runtime code, tests, migrations, workflows, database or production data were modified.
- This pass does not close the remaining fuel/supply/payment domain audit: route inventories, nested action handlers, stock/fuel helpers, settlement mutation endpoints, service callers and associated test coverage still require reconciliation.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Follow-up pass — nested actions, fuel stock helpers and test coverage

Additional current-source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/machinery-supplies/[id]/actions/route.ts` | `93cc0a78c4b89c65667deedc5cbbb6535ef315ac` |
| `src/app/api/fuel-transactions/[id]/route.ts` | `8d3d3afe85a6e54c71343db2952e10e117d30de9` |
| `src/app/api/fuel-transactions/stock/route.ts` | `7c6075b64dd444877fcb17612fc9a1f71fe9f892` |
| `src/app/api/fuel-transactions/financial-summary/route.ts` | `049fe1a2a3201e776d3eeead23f374148873e41e` |
| `src/app/api/fuel-transactions/avg-unit-price/route.ts` | `87aa83d83b7e1ea14db1d0777f6891e8de63b8df` |
| `src/app/api/contractor-payments/[id]/reverse/route.ts` | `b5f833d5d736bd5939563f133abcae5a20c684e0` |
| `src/app/api/contractor-payments/[id]/allocations/route.ts` | `8898897cf00fe8afca8cd534f859156f54f82264` |
| `src/lib/fuel-stock.ts` | `43e6cdd6b73475534e1d3b87f846a51797aa2534` |
| `src/services/machinery-charge.service.ts` | `7947c1be72f9b7da0d00fac83da79c9b60793d42` |

### Additional findings

- Supply `REVERSE` and `INSTALL` actions require the respective approve/create permissions, but call service methods with the URL supply ID and no scoped supply lookup. The installation service likewise loads the supply by ID only.
- Fuel transaction GET and DELETE correctly scope the existing transaction. PUT also scopes the original transaction, but does not visibly scope-check replacement asset/container/contractor/machinery IDs supplied in the update payload.
- Fuel transaction PUT commits the row and derived FuelUsage changes before calling `syncFuelSettlement` outside the transaction. If settlement synchronization rejects (for example, because the settlement has become locked), the source transaction may already have changed while the settlement has not. Move the re-sync into the same transaction and add a concurrent claim-application/edit test.
- `getContainerBalance`, `getContainerFuelType` and `ensureSufficientStock` query by container/transaction IDs without a tenant scope argument. These helpers protect arithmetic and fuel-type consistency, but do not establish caller authorization.
- The container-specific stock GET uses an unscoped `asset.findUnique` for the requested container ID. Its transaction rows are scoped, but the returned container metadata should be resolved under asset scope as well.
- The fuel financial-summary handler requires view permission but its source queries need a complete query-by-query scope audit; do not infer tenant isolation from permission checks alone.
- Contractor payment reverse and allocation routes positively scope the payment through its contractor before invoking services. The service methods still re-read payment/allocation/claim records by ID without receiving scope. The allocation service checks claim-to-payment contractor equality, which is a useful business invariant but not a company/project authorization substitute.
- The fuel settlement helper creates exactly one pending settlement per source fuel transaction and preserves integer minor-unit amounts. Settlement sync/void enforce applied/posted locks and should remain part of the same atomic source-record lifecycle.

### Existing tests inspected (not run)

| Test file | Blob SHA | Existing coverage observed | Material gaps in the inspected test names/content |
|---|---|---|---|
| `tests/api/fuel.test.ts` | `a908db06f7ce9245de3ae7aa73f2b29aaa8571aa` | Company/container balance across transfer; negative stock; same-container transfer rejection; fuel-type mismatch; total-cost update. | No explicit cross-company/project container IDs, foreign machinery/contractor references or scope-negative tests. |
| `tests/api/fuel-billing.test.ts` | `7fa3f56324da22e436207a371eee97b4589ef295` | Billing override snapshots; pending settlement repricing; applied-claim lock; settlement void/delete lifecycle. | No adversarial concurrent edit/apply/reverse or tenant/project isolation cases. |
| `tests/api/fuel-purchase-expense.test.ts` | `d2d3f64554be050a1882b677ed464b7aa15594b8` | Purchase-to-expense linkage, wallet deduction, unpaid purchase, expense permission and fuel usage linkage. | No foreign wallet/container/contractor/machinery/expense reference isolation cases. |
| `tests/api/machinery-supplies.test.ts` | `7f9ad670c68f3f88ab5a0271f6d2f4efb1d2f368` | Authentication/permission, payload validation, issue/list/detail, settlement apply/detach, installation, reversal and consumption report. | No cross-company/project IDs, service-boundary authorization, concurrent reversal/installation or unauthorized aggregate-read cases. |

The tests above were fetched and inspected, not executed. Their presence does not establish passing status.

### Revised disposition

The route/service/test pass is more complete, but it remains targeted. The fuel financial-summary route, all supply report/action call sites, mutation callers, tenant scoping tests and complete contractor payment service tests still need exact review. The service-level scope and transaction-boundary findings remain unresolved. No application code, test, migration, workflow or database was changed; no CI was run. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 8. Report and contractor-payment test reconciliation

The fuel financial-summary route was re-read in full. It scopes its fuel transaction dataset through `buildAccessScope(user, "fuelTransaction")` and its all-machinery enrichment through `buildAccessScope(user, "machinery")`. The average-unit-price route likewise scopes its purchase aggregation. These are positive controls; the earlier open query-by-query question for this specific financial-summary route is resolved at source level.

The machinery-supply consumption report route delegates to `supplyConsumptionReport`, whose service query aggregates all machinery supplies without a caller-scope parameter. This remains an aggregate data-isolation gap, not just a missing route-level detail check.

Additional tests inspected:

| Path | Blob SHA | Relevant observed coverage |
|---|---|---|
| `tests/api/contractor-financials.test.ts` | `c8d069f74313e9e3ff15367d40dac63f880d5686` | Contractor payment create, idempotency, allocations, reversal, wallet deduction/credit-back, insufficient wallet balance, and watcher out-of-scope 404 for payment detail. |
| `tests/api/contractor-compliance.test.ts` | `6f224c515cba1963c669b2a0f0df07ee876d57c1` | Payment authorization/compliance gates, idempotency and contractor out-of-scope visibility. |
| `tests/api/payroll-payment.test.ts` | `49da08c187b36b97e0c6bc46c857099f5cb90bcb` | Payroll approval separate from cash payment, partial payment lifecycle, overpayment/draft rejection, payment history and permission denial. |

Correction/qualification: contractor financials tests do include an out-of-scope watcher test for payment detail and contractor claims; this is a positive route-level scope regression test and must be preserved. It does not establish that all service entry points or allocation/reversal child IDs are tenant-safe under adversarial cross-project conditions. The machinery-supplies test file still has no explicit cross-company/project scope tests in the inspected cases.

No tests were executed. This follow-up resolves the fuel financial-summary scope question at source level but leaves the machinery-supply consumption report unscoped, and service-level scope/atomicity concerns open.


## 9. Machinery-supply route and service full-path revalidation

Additional current-source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/machinery-supplies/route.ts` | `d67cb6604523b5b7c53067357dc49cda3768a3ee` |
| `src/app/api/machinery-supplies/[id]/route.ts` | `bd63efd603dc7230d167a97eb379afb834b2c267` |
| `src/app/api/machinery-supplies/[id]/actions/route.ts` | `93cc0a78c4b89c65667deedc5cbbb6535ef315ac` |
| `src/app/api/machinery-supplies/installations/route.ts` | `2fcc65dedc85247d15cd3f183a5ca763b3e20778` |
| `src/app/api/machinery-supplies/settlements/route.ts` | `a823eab9503b143a1ab5450505d4f27d939e310c` |
| `src/app/api/machinery-supplies/reports/consumption/route.ts` | `5fa6a4cfa05f98033b9e0e0c3422ba752df9219b` |
| `src/services/machinery-supply.service.ts` | `2066dd3d74c2f9c0a1c8c57b146ff14ea25165d8` |
| `tests/api/machinery-supplies.test.ts` | `7f9ad670c68f3f88ab5a0271f6d2f4efb1d2f368` |

### Confirmed positive controls

- Supply issue uses a transaction for stock movement, supply row, optional pending settlement and audit.
- Stock issue carries an idempotency key; duplicate-key conflicts are translated to a conflict response.
- Company-owned machinery cannot be charged to a contractor; only billable items can be deducted.
- Settlement apply/unapply and installation creation are transaction-wrapped with audit; settlement apply requires a draft claim and matching contractor.
- Supply reversal has stock-ledger reversal and finalization phases, with guards against reversing an applied deduction on a non-draft claim.
- Existing API tests cover issue, detail, settlement list/apply/detach, installation, reversal, report aggregation and basic role gating.

### Confirmed residual findings

- All six route handlers require machinerySupplies permissions but pass no actor scope into the service. `listSupplies`, `getSupply`, `listInstallations`, `listPendingSettlements` and `supplyConsumptionReport` query without company/project predicates. The settlements endpoint optionally filters by caller-supplied contractorId but does not validate that contractor under caller scope.
- `issueMachinerySupply` loads machinery, contractor and inventory item by ID only; it reads balance by item/warehouse and accepts warehouseId/projectId without validating same-company/project relationships or actor scope. Direct-to-contractor sale and machinery-assigned-contractor relationship also need same-company/project integrity.
- Idempotency replay lookup returns an existing supply by stock transaction key before any actor/tenant relationship check. Replays must be bound to tenant, actor/request scope and the original resource.
- `reverseMachinerySupply` performs its initial supply/settlement/claim guards by ID only. It reverses stock in a separate service transaction, then finalizes supply/settlement/claim deduction in another transaction. A failure during finalization can leave stock reversed while supply state remains active; the operation needs an orchestrated atomic/compensating lifecycle with concurrency tests.
- `applySettlementToClaim` checks contractor equality but not company/project equality between settlement source and claim. `removeSettlementFromClaim` also loads settlement and claim by ID without scope context.
- `recordInstallation` loads supply by ID only; caller must be authorized for that supply/machinery/project. One-installation-per-supply uniqueness and transactional audit are positive controls.
- `listPendingSettlements` and `supplyConsumptionReport` expose cross-tenant aggregates and labels without scope. Fuel machine-name enrichment is also ID-only.
- Test names inspected do not include cross-company/project list, issue, installation, settlement, reversal, or aggregate isolation cases. Existing role-denial tests do not establish record-level scope.

Tests were inspected, not executed. The service and all route handlers listed above were fetched; no code, tests, migrations, workflows or databases were changed.


## 10. Fuel-transaction route-tree current-source revalidation

Current route tree contains list/create, detail update/delete, average unit price, financial summary and stock. Exact files:

| Path | Blob SHA |
|---|---|
| `src/app/api/fuel-transactions/route.ts` | `1ddf6e8ca4abbe6ee6921ab5559346c6b3e9cc10` |
| `src/app/api/fuel-transactions/[id]/route.ts` | `8d3d3afe85a6e54c71343db2952e10e117d30de9` |
| `src/app/api/fuel-transactions/avg-unit-price/route.ts` | `87aa83d83b7e1ea14db1d0777f6891e8de63b8df` |
| `src/app/api/fuel-transactions/financial-summary/route.ts` | `049fe1a2a3201e776d3eeead23f374148873e41e` |
| `src/app/api/fuel-transactions/stock/route.ts` | `7c6075b64dd444877fcb17612fc9a1f71fe9f892` |

### Positive controls

- Fuel transaction list/detail/update/delete use fuelTransaction scope; average unit price uses fuelTransaction scope.
- Financial summary scopes fuel transactions and separately scopes machinery list; stock overview scopes assets and fuel transactions.
- Create transaction groups fuel ledger, usage row, settlement creation and optional purchase expense in one transaction; negative stock is rejected.
- Delete transaction voids pending settlement, removes linked usage, deletes fuel transaction and writes audit in one transaction.
- Update transaction groups row and linked FuelUsage update in a transaction; applied/posted settlement lock behavior is preserved by settlement service.

### Residual findings

- Fuel transaction POST accepts assetId, containerId, destinationContainerId, contractorId and machineryId without visible asset/contractor/machinery scope or same-company/project relationship validation. Transfer checks source stock but does not establish destination container ownership/scope.
- Fuel transaction PUT scopes existing transaction but accepts replacement asset/container/destination/contractor/machinery IDs without scoped reference checks. It updates transaction and linked FuelUsage in a transaction, then calls `syncFuelSettlement` after commit; settlement sync failure can leave the committed source/usage out of sync with its pending settlement.
- Fuel transaction POST writes audit after its transaction; audit failure can leave stock/usage/settlement/purchase expense committed without audit.
- `GET /fuel-transactions/stock?containerId=...` loads the requested asset/container by ID only, without asset scope. The no-container overview correctly scopes active FUEL assets. Apply asset scope to the single-container branch too.
- `financial-summary` uses fuelTransaction scope for transactions and machinery scope for allMachinery. The grouped byMachinery output is derived from scoped fuel transactions and their included machinery relation; confirm that fuelTransaction and machinery scopes are compatible, or intersect issue machinery IDs with scoped machinery IDs before exposing names/totals.
- Optional createExpense/payNow accepts walletId through purchase-expense helper; ensure that helper enforces caller wallet access and active-wallet policy, not merely expenses:create.
- Tests inspected for fuel stock and billing cover stock math, type checks, settlement snapshots and claim locking; they do not cover foreign reference IDs, foreign containerId stock lookup, or settlement-sync failure after source update.

Tests were inspected, not executed.
