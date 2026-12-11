# A8 Phase A Evidence — Tenant-Safe Relationship Integrity Plan

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Status:** **DESIGN REVIEW ARTIFACT — NOT IMPLEMENTED OR RUNTIME-VERIFIED**  
**Authorization:** Phase B remains frozen. This document is a Phase A design/evidence artifact only. It does not authorize migration 0038, schema changes, application code, tests, data backfills, import, deployment or cutover.

## 1. Purpose and boundary

The A5 source audit and A8 permission/project-scope matrix identify a recurring risk: an entity can be individually company-scoped while its references still permit a cross-company or cross-project relationship. This plan converts that finding into a reviewable integrity design.

The goal is not to prescribe one giant migration. Each relationship must be reviewed against its actual parent/child schema, current data, write paths and legacy parity before implementation. No table or column is assumed to exist unless confirmed in the schema at the authorized implementation checkpoint.

## 2. Non-negotiable invariants

1. **Tenant identity is server-derived.** The authenticated active company membership determines the tenant. A request-body `company_id` is never authoritative.
2. **Every relationship is tenant-consistent.** A child and every tenant-owned parent in its ownership chain belong to the same company.
3. **Project scope is inherited, not client-selected.** A child linked to a project-bound parent cannot override that project's scope.
4. **Authorization is not delegated to foreign keys.** Database constraints protect relationship integrity; service authorization still checks identity, project membership, exact record access, action permission and workflow authority.
5. **Mutations are atomic and scoped.** The final INSERT/UPDATE/DELETE predicate or transaction must enforce the same company/parent scope checked during authorization. No unscoped update-by-ID after a scoped pre-read.
6. **Historical facts are preserved.** Posted financial/inventory facts are corrected by explicit reversal/adjustment, not silent reassignment or deletion.
7. **Unknown relationships fail closed.** Missing company, project, parent or source linkage is rejected unless the domain explicitly defines a safe nullable relationship.
8. **No identity merge by resemblance.** Names, phone numbers, addresses, tax identifiers or normalized text are not sufficient to merge tenant-owned identities.

## 3. Relationship inventory and target controls

| Relationship family | Required invariant | Database control candidate | Service-level control |
|---|---|---|---|
| Company → project → membership | Membership references a project in the same company and a valid user | Unique parent key plus composite FK where the schema permits | Resolve active company membership and exact project grant |
| Company → business partner → contractor/supplier role | Role/profile belongs to the same company as canonical partner; source profile remains traceable | Composite company/partner references and unique source-link constraints | Role-specific permission; do not merge legacy profiles automatically |
| Company → contract → party/line/variation | Contract and all parties/children share company; project-bound contract children inherit project | Composite parent keys for company + contract; party references tenant-safe | Verify contract's company/project and party membership on every operation |
| Contract → claim → claim lines/deductions/recoveries/retention | Claim's contract, contractor/partner, project and children form one consistent chain | Composite FKs for same-company references; unique idempotency/source keys | Re-resolve parent chain inside transaction; enforce lifecycle transition permission |
| Company/project → warehouse → stock movement | Warehouse, item, project/cost center and source document are mutually compatible | Composite tenant FKs; source link uniqueness where applicable | Validate movement action, warehouse access, project scope and source ownership |
| Company → operational asset/machinery → assignment/log/maintenance | Operational child belongs to asset and same company; project/contract assignment is valid | Composite FKs for asset/company and parent/child keys | Check custody/assignment authority and exact parent access |
| Company → supplier → PO → line → GRN → invoice → allocation | All procurement and settlement references share company and valid parent chain | Composite FKs and uniqueness on source/line links | Validate receiving, matching, approval and payment permissions separately |
| Company → wallet → transaction/transfer leg | Wallet, account, transaction and both transfer legs share company | Composite FKs; paired-leg and idempotency constraints | Treasury permission, source/target ownership, balanced atomic posting |
| Company → journal → line → project/cost center/source | Journal and dimensions are company-consistent; source references resolve to correct tenant | Composite FKs for dimensions where supported; unique posting source key | Posting permission; validate source and dimension compatibility before posting |
| Company/user → AI conversation → tool call → result | Conversation and messages are user/company-bound; tool result cannot exceed caller scope | Composite ownership keys where persistent records exist | Reuse caller's exact domain authorization; read-only and bounded results |

The table describes target controls, not verified current schema coverage.

## 4. Implementation sequence for a future authorized phase

### Step 1 — Build a schema-accurate relationship register
For each candidate relationship, record:
- exact migration/table/column names and current nullability;
- current primary/unique keys and foreign keys;
- company and project ownership source;
- all write paths, including legacy Next.js and Rust handlers;
- existing rows that violate the intended invariant;
- whether the relationship is mandatory, optional, historical or polymorphic.

Do not design composite keys from documentation alone. Confirm actual schema and query behavior first.

### Step 2 — Profile before constraining
Run read-only checks on a disposable, representative snapshot for:
- orphan parent references;
- cross-company references;
- cross-project parent/child mismatches;
- duplicate source links and idempotency keys;
- null tenant/parent values;
- inconsistent denormalized project/company columns.

Return counts and opaque row identifiers only in review artifacts. Do not auto-repair ambiguous rows. A populated sanitized source export is required where the current uploaded legacy snapshot is empty.

### Step 3 — Choose the narrowest integrity mechanism
Prefer, in order:
1. a direct FK when the parent key itself is globally unique and tenant consistency is guaranteed by schema;
2. a composite FK using a tenant-qualified unique parent key when cross-tenant references must be impossible;
3. transactional validation for project membership, workflow, polymorphic references or rules not expressible as an FK.

Do not add redundant company columns solely to satisfy a composite FK without documenting their source of truth and consistency strategy. Do not weaken existing NOT NULL or composite constraints to accommodate stale fixtures.

### Step 4 — Migrate safely
For each independently reviewable relationship group:
- add supporting unique keys/indexes;
- add constraints as NOT VALID only where PostgreSQL semantics and existing schema allow;
- profile and resolve invalid rows with explicit decisions;
- validate constraints after reconciliation;
- preserve stable IDs and all child-FK counts;
- rehearse forward migration and restore on isolated native PostgreSQL;
- never run a rehearsal against runtime or production databases.

### Step 5 — Enforce authorization at service boundaries
Every list, detail, search, count, export, aggregate, bulk operation and mutation must use the same tenant/project scope. Re-check ownership in the final write transaction. A database FK is not a substitute for permission checks.

### Step 6 — Prove behavior
For every relationship group, include:
- valid same-company/same-project positive case;
- cross-company parent rejection;
- cross-project child rejection;
- missing/forged parent rejection;
- stale or concurrently changed parent rejection;
- unauthorized action and workflow transition rejection;
- no-side-effect assertion after every denial;
- idempotent replay and concurrency tests for financial/inventory source records;
- migration preservation checks for IDs, child counts and posted facts.

## 5. Minimum adversarial test set

| ID | Test | Required assertion |
|---|---|---|
| REL-TENANT-001 | Company A child references Company B parent | Constraint or transactional validation rejects; no side effect |
| REL-TENANT-002 | Same-company child references wrong project parent | Denied unless explicit project relationship permits it |
| REL-TENANT-003 | Client supplies a different company/project after authorization pre-read | Final write rejects; no TOCTOU escape |
| REL-TENANT-004 | Child is created with a valid parent ID but forged tenant ID | Server derives tenant; forged value ignored or rejected |
| REL-TENANT-005 | Parent is archived/deactivated or relationship changes concurrently | Transaction applies documented lifecycle rule; no stale authorization |
| REL-TENANT-006 | Bulk request mixes authorized and unauthorized parents | Entire operation follows explicit all-or-nothing policy; no partial unauthorized writes |
| REL-TENANT-007 | Cross-tenant source-document link or duplicate source link | Rejected; source identity remains unique and traceable |
| REL-TENANT-008 | Scoped list but unscoped count/search/export/aggregate | All surfaces return the same authorized scope |
| REL-TENANT-009 | User has VIEW but attempts mutation or workflow transition | Denied; no row, journal, stock or audit side effect |
| REL-TENANT-010 | Retry/concurrent duplicate posting | Exactly one business effect; stable idempotency result |

Run these with at least two companies and two projects per company in an isolated native PostgreSQL test database. Assert both the response and database state.

## 6. Rollout and compatibility controls

- Keep legacy Prisma routes operational until method-level Rust parity and browser acceptance are proven.
- During any future dual-read/dual-write period, define one authoritative writer per domain and a reconciliation procedure; do not allow two independent stock or financial ledgers.
- Do not use free-text project names as final foreign keys.
- Keep company-wide master-data visibility distinct from project-scoped operational records.
- Preserve external contractor access behind an explicit external identity and contract/project grant boundary.
- Treat attachments as private objects; authorize upload, metadata, preview and download against the parent record every time.
- Keep AI tools read-only and subject to the same tenant/project/action checks as ordinary endpoints.

## 7. Current evidence status and blockers

| Evidence item | Current disposition |
|---|---|
| A5 Rust route authorization inventory | Source audit recorded; not a fresh runtime test |
| A3 legacy frontend/API reconciliation | Documentation committed; broad Rust parity remains incomplete |
| A8 permission/project-scope matrix | Source-reconciled; runtime adversarial matrix not executed |
| Migration 0038 / B1 Business Partner foundation | Pre-existing Phase B artifact; frozen; no new review execution authorized |
| Claims fixture failures against 0038-era schema | Documented in B1 CI review; remediation is Phase B code/test work and remains unauthorized |
| Populated legacy data profiling | Blocked by empty supplied `custom.db`; requires sanitized populated export |
| Composite FK coverage | Candidate controls identified; exact schema-by-schema implementation review remains future work |
| Production/restore proof | Operational requirements and production-sized drills remain open |

## 8. Explicit non-actions

This Phase A artifact does not:
- edit migrations, Rust/TypeScript code, tests or CI workflows;
- apply migration 0038 or any other migration;
- create or alter any database;
- backfill, merge or repair business identities;
- import legacy data;
- change permissions, deploy, merge or cut over any frontend;
- authorize Phase B.

## 9. Owner decisions required before A8 can be reconsidered

1. Confirm the disposition of the pre-existing B1 artifacts: retain frozen, isolate to another branch, or revert through a separately reviewed change.
2. Supply a sanitized populated legacy export if source-faithful AppSettings and project-string rehearsals are required.
3. Approve the tenant relationship policy and the handling of any historical orphan/cross-company rows after profiling.
4. Confirm the authoritative integration branch/code head for same-head Rust, frontend, browser and restore verification.
5. Keep A8 and Phase B on HOLD until these decisions and remaining A8 gates are resolved.

**Final status: Phase A evidence artifact prepared; A8 NOT APPROVED; Phase B FROZEN.**
