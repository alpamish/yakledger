# A8 Phase A Evidence — Endpoint-to-Test Coverage Crosswalk: Approvals, Asset Logs, Cash/Contractor Finance, Fuel and Maintenance

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Status:** **SOURCE-TO-TEST CATALOGUE CROSSWALK PREPARED; TEST EXECUTION NOT VERIFIED**  
**Authorization:** A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.

## 1. Purpose and evidence rules

This crosswalk connects the targeted source findings to concrete route families and the existing A8 adversarial test catalogue. It distinguishes four different states:

- **Source inspected:** a route/service file was fetched and its current source reviewed.
- **Test scenario catalogued:** an acceptance scenario exists in the A8 adversarial test-gap matrix.
- **Test implementation verified:** an exact test file and test case were inspected and shown to exercise the scenario.
- **Test executed:** a run on a named code commit produced a recorded result.

Only the first two states are established by this crosswalk for the newly reviewed route groups, except where an earlier artifact explicitly records an existing test. A scenario ID in a planning document is not proof of an implemented test. No test was run for this crosswalk.

## 2. Endpoint-to-test matrix

| Domain / endpoint family | Source evidence | Existing A8 test IDs | Coverage disposition |
|---|---|---|---|
| Generic approval queue GET | `src/app/api/approvals/route.ts` — blob `b4931c37827b772b82c559a8b318b678d1de5847`; one approval permission gates a combined multi-entity queue; entity filter exists, but per-entity record scope is not visible in reviewed queries | New `SEC-APP-01` | Scenario catalogued here; exact test implementation and execution not verified |
| Single approval POST | `src/app/api/approvals/[entity]/[id]/route.ts` — blob `4c57b2cef901f840f632c64d063b99501c3ca217`; entity permission checked, generic target loaded/updated by ID; claims delegate to separate service | New `SEC-APP-02`, `WF-APP-01` | Entity permission positive control recorded; record-scope and workflow transition test implementation/execution not verified |
| Bulk approval POST | `src/app/api/approvals/bulk/route.ts` — blob `ac182bcf262e08977d540bde8a3c2194fea5f8b5`; permission checked per item; target lookup/update by ID; per-item partial success contract | New `SEC-APP-03`, `TX-APP-01` | Partial-result semantics must be explicit; no evidence here of cross-scope tests being implemented or run |
| Asset-log GET/POST | `src/app/api/asset-logs/route.ts` — blob `ebb428f18db2648988be23acc67d8a79d036bc0d`; list scope present; create accepts asset/operator IDs without visible scoped pair validation; audit is separate | Existing `SEC-AS-01`, `SEC-AS-02`, `TX-AS-01`; new `SEC-AS-07` | Scenarios catalogued; implementation/execution not verified |
| Cash advance create / employee-wallet funding paths | Cash-advance create and employee wallet transfer paths identified in the Phase A source review; employee-wallet routes are detailed in [approvals/transfers/financial reads review](./phase-a8-approvals-transfers-and-financial-reads-review.md) | New `SEC-CASH-01`, `SEC-CASH-02`, `TX-CASH-01` | Exact cash-advance handler/test-file inventory remains to be pinned; no test implementation/execution claim |
| Contractor advance/payment create and allocation | Contractor financial create/update paths reviewed in the targeted financial pass; related claim/advance/payment test scenarios are in the adversarial matrix | Existing `SEC-CF-04`, `SEC-CF-05`, `SEC-CF-06`, `SEC-CF-08`, `TX-CF-01`, `TX-CF-02`; new `SEC-CF-09` | Existing catalogue covers contract mismatch, wallet access, idempotency and posting concurrency; payment target/project/beneficiary relationship coverage is expanded here. Implementation/execution not verified |
| Fuel usage single create | `src/app/api/fuel-usage/route.ts` — blob `395de3a3b1b39f5953393d6ba02dc7060ad135d9`; list scope present; create has transactional stock/settlement/usage flow but lacks visible scoped validation of all related IDs | Existing `SEC-FU-01`, `SEC-FU-04`, `TX-FU-01` | Scenario catalogue exists; test implementation/execution not verified |
| Fuel usage bulk create | Bulk fuel-usage route included in source review; every row and reference requires validation; bulk semantics must be explicit | Existing `SEC-FU-02`, `SEC-FU-06`, `TX-FU-01` | Scenario catalogue exists; exact bulk handler/test mapping remains to be pinned; execution not verified |
| Fuel-container permission / read surfaces | Fuel-container permission and global access policy reviewed; master-data visibility must not imply custody or project-operation authority | Existing `SEC-FU-03`, `SEC-FU-05`; new `SEC-FC-01` | Policy decision and live-balance exposure tests remain open; implementation/execution not verified |
| Maintenance create and status mutation | `src/app/api/maintenance/route.ts` — blob `d57c038fd90eb084fbc4f1e04d0cc1f78f82f85e`; GET scoped; POST resolves asset parent; maintenance row, asset status and audit effects are not consistently atomic | Existing `TX-AS-01`; new `SEC-MNT-01`, `TX-MNT-01`, `TX-MNT-02` | Existing generic audit test scenario is broad; dedicated failure-injection cases catalogued here; implementation/execution not verified |
| Payment authorization create/update/revoke | Payment-authorization lifecycle routes were included in targeted review; visible audit coverage was not established | Existing `TX-CF-01`; new `SEC-PAYAUTH-01`, `TX-PAYAUTH-01`, `TX-PAYAUTH-02` | Dedicated lifecycle audit and actor-attribution scenarios catalogued; exact route/test mapping and execution remain open |
| User directory / permission administration | User directory and permission-administration route families reviewed; policy requires separate directory-read and grant-management authority | Existing permission/project-scope catalogue; new `SEC-PERM-02`, `AUD-PERM-01` | Exact endpoint/test inventory and execution remain open |

## 3. Additional acceptance cases added by this crosswalk

| ID | Scenario | Required result |
|---|---|---|
| SEC-APP-01 | Actor has approval permission for only one entity type and queries the combined queue | Queue returns only entity types the actor is authorized to view and approve; no unrelated entity metadata |
| SEC-APP-02 | Single approve/reject submits a valid ID from another company/project or outside record scope | Deny; no status, audit, wallet or financial side effect |
| SEC-APP-03 | Bulk approval mixes authorized and unauthorized IDs across entity types | Each item is independently authorized; response accurately reports partial results; no unauthorized mutation |
| WF-APP-01 | User has entity action permission but lacks workflow authority or maker-checker separation | Deny transition; pending record unchanged |
| TX-APP-01 | Failure occurs during one bulk item after earlier items were processed | Behavior matches documented per-item partial-success contract; no item reports success without its state/audit effects |
| SEC-AS-07 | Asset-log create combines an in-scope asset with a foreign, inactive or unrelated operator | Deny before log/audit write |
| SEC-CASH-01 | Cash advance uses employee and wallet from different companies or caller scopes | Deny before cash transaction, advance, balance or audit write |
| SEC-CASH-02 | Cash advance uses a valid employee but a wallet the caller cannot manage or that is inactive | Deny; no ledger or balance change |
| TX-CASH-01 | Cash advance fails between financial posting and audit/allocation write | Transaction rolls back all related financial and audit effects |
| SEC-CF-09 | Contractor advance/payment uses a valid contract but mismatched project, beneficiary, payment target or wallet | Deny before expense, allocation, payment, wallet or ledger mutation |
| SEC-FC-01 | Global fuel-container permission is used to read live stock/custody or perform project usage without the relevant domain scope | Deny or return only explicitly approved static reference metadata |
| SEC-MNT-01 | Maintenance create/update references an asset outside caller scope or changes an unrelated asset status | Deny; no maintenance or asset state mutation |
| TX-MNT-01 | Maintenance row commits but asset status or audit write fails | Entire state transition rolls back or a formally approved transactional outbox preserves the audit obligation |
| TX-MNT-02 | Maintenance audit is written but maintenance mutation fails | No false success audit; transaction rolls back |
| SEC-PAYAUTH-01 | Payment authorization is created/updated with mismatched payment, beneficiary, contract, project or wallet | Deny before authorization mutation |
| TX-PAYAUTH-01 | Payment authorization create/update/revoke occurs | Durable actor-attributed audit event is recorded atomically with the lifecycle mutation |
| TX-PAYAUTH-02 | Two concurrent requests approve/revoke or update the same authorization | One valid state transition wins; the other conflicts; audit history is consistent |
| SEC-PERM-02 | Directory-view user lists or changes role/permission grants without manage authority | Deny; no grant disclosure or mutation |
| AUD-PERM-01 | Permission grant/revoke succeeds | Audit records actor, subject, company, permission, prior/new value and timestamp; revocation takes effect according to session policy |

## 4. Existing catalogue overlap and deduplication

Do not create duplicate test cases where an existing ID already covers the same behavior:
- Asset-log parent/operator authorization and audit atomicity overlap `SEC-AS-01`, `SEC-AS-02` and `TX-AS-01`.
- Fuel usage and container scope overlap `SEC-FU-01` through `SEC-FU-06` and `TX-FU-01`.
- Contractor advance/payment relationships overlap `SEC-CF-04` through `SEC-CF-08` and `TX-CF-01`/`TX-CF-02`.
- Maintenance audit behavior overlaps the broad asset audit scenario `TX-AS-01`, but dedicated failure injection remains useful to verify both mutation-before-audit and audit-before-mutation failure modes.

The new IDs add missing specificity; they do not imply test code exists.

## 5. Required next verification steps

1. Pin the exact route and service file paths for cash-advance creation, contractor advance/payment authorization lifecycle and user-directory/permission administration.
2. Inspect the corresponding test files and map each test function to the catalogue IDs above. Mark each as implemented, partial, missing or obsolete.
3. Inspect whether existing test fixtures cover two companies and multiple projects, and whether they assert zero database side effects after denial.
4. Check bulk approval tests against the actual per-item partial-success API contract; do not silently change it to all-or-nothing without a compatibility decision.
5. Add missing tests only in an explicitly authorized implementation phase. This crosswalk does not authorize code or test changes.
6. Execute targeted and full suites only on the dedicated isolated test database, then record exact commit SHA, command, run ID and result.
7. Keep same-code-head CI separate from documentation commit status.

## 6. Evidence limitations and phase boundary

- This is a source-to-test planning crosswalk, not proof that tests exist or pass.
- Existing A8 test IDs are catalogue entries unless a separate artifact explicitly records implementation/execution.
- No runtime code, tests, migrations, workflows, databases or production data were changed or executed.
- No Phase B migration or implementation was performed or authorized.

**Disposition:** the test-coverage planning crosswalk is prepared. Exact test-file inventory and test-function mapping remain the next Phase A evidence task. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
