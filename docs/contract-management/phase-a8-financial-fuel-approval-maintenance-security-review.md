# A8 Phase A Evidence — Financial Operations, Approval Queue, Fuel Containers and Maintenance Security Review

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Purpose:** record the next targeted Phase A source-reconciliation pass without implementing or authorizing Phase B.  
**Status:** **SOURCE REVIEW RECORDED; RUNTIME VALIDATION NOT EXECUTED**  
**Authorization:** A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.

## 1. Review scope

This pass records the following reviewed areas:
- generic approval queue and approval actions, including individual and bulk operations;
- asset logs and related asset/operator references;
- cash advances, contractor advances and contractor payments;
- fuel usage, fuel containers and the global fuel-container permission;
- maintenance mutations and audit-event consistency;
- payment-authorization creation and update paths;
- user directory and permission-administration routes;
- mapping of the current top-level API route families to their Phase A8 evidence artifacts.

The findings below are source-level observations from the completed review. They are not runtime exploit demonstrations or proof that every route is vulnerable in every deployment.

## 2. Findings and required invariants

### 2.1 Approval queue and asset logs

- The combined approval queue does not visibly apply entity-specific record scope to each entity query. A permission to approve one entity type must not expose or authorize records of other types.
- Individual and bulk approval actions resolve target records by ID without visible per-record company/project/parent scope validation at the action boundary.
- Asset-log creation needs to resolve both the asset and operator under the same authenticated company and applicable project/record scope. A valid asset ID must not authorize an unrelated operator ID.
- Bulk approval must validate every selected entity independently and must not silently process cross-company, cross-project or otherwise out-of-scope IDs.

Required invariant: queue visibility, action permission, record authority and workflow authority are separate checks. Approval must re-resolve the target and its parent chain inside the mutation transaction.

### 2.2 Cash and contractor financial operations

- Cash-advance creation does not visibly scope-check the employee and wallet references together under the caller's company and authorization.
- Contractor advance and payment paths require stronger validation of the contract, contractor, project, wallet/funding source and payment target relationships.
- A caller-supplied wallet or contract ID must not be accepted solely because the referenced row exists.
- Financial mutations must preserve atomic posting, audit, allocation and balance effects; validation performed only in a prior read is insufficient if the write is later performed by bare ID.

Required invariant: validate the full company → project → employee/contractor → contract/advance/payment → wallet relationship tuple within the transaction, with explicit action and workflow permissions. Reject mismatched or inactive relationships without side effects.

### 2.3 Fuel usage and containers

- Single and bulk fuel-usage creation do not visibly validate all contractor, machinery and container references against the authenticated caller's company/project scope.
- Bulk requests must validate every row and every referenced parent; partial success is permitted only if the API contract explicitly defines it and guarantees safe per-row isolation.
- The global fuel-container permission requires an explicit policy: whether it grants company-wide container administration, which roles may receive it, and how operational container custody/usage remains project- and parent-scoped.
- A global permission must not become a bypass for contractor, machinery, fuel transaction or project scope.

Required invariant: fuel usage must bind the contractor, machine, container, fuel transaction/stock source and project consistently. Container master visibility and container custody/usage authority must be modeled separately.

### 2.4 Maintenance and payment authorizations

- Maintenance mutations and their audit events are not consistently atomic. A failed audit write must not leave an untraceable maintenance state change, and a failed mutation must not leave a success audit event.
- Payment-authorization creation and update paths lack visible corresponding audit events.
- Authorization records must bind the payment, company, project, beneficiary/contractor, wallet/funding source and requested amount; updates must preserve transition history and actor attribution.
- Approval/payment authority must remain distinct from creation/edit permission, including maker-checker requirements where applicable.

Required invariant: domain mutation, linked audit event and any related state transition are committed or rolled back together. Payment-authorization lifecycle changes must be auditable and idempotent where retries are possible.

### 2.5 User directory and permission administration

- User-directory and permission-administration routes were included in the review and mapped to the A8 route-family evidence register.
- The evidence package must preserve the distinction between user identity, company membership, project membership, role/permission assignment and record grants.
- Listing, granting, changing and revoking permissions require explicit owner/manage authority; a user's ability to view a directory must not imply authority to enumerate or mutate all grants.
- Permission changes should be attributable and auditable, with revocation behavior defined for existing sessions/tokens.

No new role semantics are inferred by this summary; exact grant policy remains subject to the permission/project-scope matrix and owner-approved role catalogue.

## 3. Route-family evidence mapping

The review mapped current top-level API route families to their supporting Phase A8 evidence. The mapping is an evidence index, not a claim of exhaustive endpoint parity or completed runtime coverage. Each route family should retain:
- source file/handler and service references;
- the parent/child ownership tuple;
- required company, project, record, action and workflow checks;
- linked tests and whether they were merely inspected or actually executed;
- status of any finding, remediation and same-head CI evidence.

The final route matrix should identify uncovered handlers explicitly rather than treating a route-family match as proof that every nested endpoint has been reviewed.

## 4. Consolidated acceptance cases

The following cases should be added to the existing SEC-SCOPE catalogue and executed only in an authorized implementation phase against isolated native PostgreSQL:

| ID | Scenario | Expected result |
|---|---|---|
| SEC-APPROVAL-01 | Queue actor has approval permission for entity A but not entity B | B records are neither exposed nor actionable |
| SEC-APPROVAL-02 | Single approval submits an out-of-company/project record ID | Denied; no state, audit or financial side effect |
| SEC-APPROVAL-03 | Bulk approval mixes valid and invalid record IDs | Atomic rejection or explicitly documented safe per-row behavior; no scope bypass |
| SEC-ASSETLOG-01 | Asset-log request combines an in-scope asset with an out-of-scope operator | Denied; no log or audit row |
| SEC-CASH-01 | Cash advance references an employee and wallet from different companies/scopes | Denied; no advance, ledger or audit side effect |
| SEC-CONTRACTORPAY-01 | Contractor payment/advance references a contract, project or wallet outside the caller's scope | Denied; no posting/allocation |
| SEC-FUEL-01 | Fuel usage references a foreign contractor, machine or container | Denied; no stock/custody/usage mutation |
| SEC-FUEL-02 | Global container permission is used to access an unauthorized project operation | Denied unless separate project/record/action checks pass |
| SEC-MAINT-01 | Maintenance state write succeeds but audit insert fails | Entire transaction rolls back |
| SEC-MAINT-02 | Maintenance write fails after audit preparation | Entire transaction rolls back; no false audit event |
| SEC-PAYAUTH-01 | Payment authorization is created or updated | Durable actor-attributed audit event exists in the same transaction |
| SEC-PERM-01 | Directory viewer attempts to enumerate/change/revoke grants without manage authority | Denied; no grant disclosure or mutation |

Every test must assert both the response and absence of unintended database side effects. Tests must use the dedicated isolated test database configuration and must never fall back to a runtime or production database.

## 5. Remediation order after authorization

1. Define the explicit policy for the global fuel-container permission and separate global master-data access from project/record operations.
2. Introduce shared scope resolvers for approval targets, asset/operator pairs, employee/wallet pairs, contractor/contract/wallet relationships and fuel usage references.
3. Revalidate ownership and authorization in the same transaction as each mutation; avoid bare-ID writes after a scoped pre-read.
4. Make maintenance mutation plus audit atomic and add transactional audit events for payment-authorization create/update/transition paths.
5. Add single and bulk adversarial tests for cross-company, cross-project, forged-parent, stale-membership and TOCTOU cases.
6. Reconcile the user-directory and permission-administration handlers against the five independent authorization dimensions.
7. Run targeted tests, full relevant Rust/legacy suites and same-code-head CI only after an explicit authorized implementation phase.

## 6. Evidence limitations and phase boundary

- This artifact records the completed targeted source review; it does not claim tests were executed.
- The exact route-family index is a navigation aid and does not prove every nested route, service method or report/export path is covered.
- No runtime code, migration, test, workflow, database or production data was changed or executed for this review.
- No remediation is applied by this document.
- Do not run migration 0038 or later migrations, extend B1, implement B2–B7, merge PRs, deploy, import data or cut over frontend consumers under this review.

**Disposition:** the source-review documentation for these areas is recorded. Runtime adversarial tests, policy decisions, remediation and same-head CI remain open. **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
