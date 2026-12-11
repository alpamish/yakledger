# A8 Phase A Evidence — Permission and Project-Scope Matrix

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Purpose:** complete the Phase A permission/project-scope evidence item without implementing Phase B.  
**Status:** **SOURCE-RECONCILED; RUNTIME MATRIX NOT YET EXECUTED**  
**Authorization:** Phase B remains frozen. This document does not authorize migrations, B1 changes, API/UI implementation, imports, deployment or cutover.

## 1. Executive result

The existing A5 source audit inventories all 17 Rust route modules and records their current company/project authorization patterns. The A3 reconciliation identifies legacy Next.js route families and child-resource authorization gaps. The A8 package correctly treats the exhaustive adversarial matrix as an implementation and runtime-verification gate.

This addendum consolidates those findings into an actionable matrix. It distinguishes:
- **Current source policy:** what the audited code is recorded as enforcing.
- **Target policy:** the fail-closed rule required by the ERP.
- **Evidence status:** source inventory versus runtime proof.

No new application code, schema, migration, test or database operation was performed for this matrix.

## 2. Authorization dimensions — never collapse these into one permission

Every request must independently satisfy all applicable dimensions:

1. **Identity and tenant:** authenticated active user, active company membership and canonical company ID.
2. **Project scope:** company-wide authority or explicit membership/grant for the exact project; never infer scope from a client-supplied project ID.
3. **Record authority:** access to the exact parent record and its company/project ownership.
4. **Action permission:** the exact verb/domain permission (view, create, edit, delete/archive, issue, receive, transfer, adjust, reverse, export, etc.).
5. **Workflow authority:** authority for the current state transition (submit, verify, finance-review, approve, post, pay, reverse); where required, actor must differ from creator/requester.

A successful check in one dimension does not imply any other dimension. A record-level VIEW grant must never become mutation scope. A broad domain permission must not bypass project or parent-record scope.

## 3. Domain policy matrix

| Domain / route family | Audited current Rust policy | Required target visibility | Required action/workflow separation | Status / residual gate |
|---|---|---|---|---|
| Company profile/settings | Company-keyed queries; explicit domain permissions | Active company members only; settings never cross company | View vs manage settings; sensitive setting changes audited | Source policy recorded; verify every settings child and legacy importer path |
| Projects and members | Company + project membership checks; creation/member management use distinct permissions | Project member sees only that project; company admin may administer projects | Project create/manage members/cost centers separately from project view | Source policy recorded; adversarial parent/member tests pending |
| Contractor / Business Partner master | Contractor master/compliance company-wide; contracts and advances carry project dimensions | Partner master company-wide only for authorized roles; contract/advance scoped to project and parent | Partner CRUD, compliance verification, contract management and financial actions separate | Current source has legacy contractor/supplier fragmentation; B1 frozen |
| Contracts / variations | Contract parent/project/company checks; contract foundation has one contractor/project | All parties, child lines, variations and claims must resolve to same company and valid project | Draft/edit, submit, approve variation, measure, certify and post are distinct | Multi-party/parent-child contract target not implemented; no Phase B/C work |
| Claims / retention / advances | Company, contract, project and cost-center validation; broad permission for several transitions | Project-scoped; child rows inherit scope from claim/contract and cannot override it | Create/edit, submit, verify, finance-review, post, release retention, recover advance and pay separately | Workflow permission separation and cross-project negative tests pending |
| Expenses | Company/project dimensions validated; list query filters project IDs in SQL | Project scope enforced in SQL for list and on every detail/mutation | Create, edit draft, submit, approve, post, reverse separate | Route source audit recorded; full cross-route tests pending |
| Journals / GL | Company filter and project filtering across journal lines; detail/reverse validates dimensions | Company finance role with project-aware row visibility; aggregate totals must use same scope | View, post, reverse, period close separately | Report/aggregate parity and cross-company composite FKs pending |
| Reports / reconciliation | Current audited endpoints require company-wide scope | Company-wide financial reports remain restricted unless explicitly designed project-scoped report is added | View/export separately; every enrichment query uses identical source scope | Project-scoped reports not exposed to scoped actors; do not broaden access |
| Inventory items/categories/UOM | Current Rust masters/warehouse/stock use company-wide policy | Company-wide inventory masters; project-specific warehouse use only under explicit policy | Item/warehouse manage distinct from receive, issue, transfer, adjust, approve and reverse | Legacy inventory routes have view/manage and nested-parent gaps; Rust movement coverage partial |
| Fixed assets | Rust asset/category/depreciation/disposal actions company-wide | Company-wide financial register; operational assignment/log/maintenance children inherit asset scope and project context | Register, assign, maintain, depreciate, dispose, reverse, attach/download separately | Operational asset scope and attachment parent authorization remain gaps |
| Payments | Company-wide scope; company-owned party/funding/target lookups | Payment and allocations company-wide only for treasury-authorized roles; target claim/invoice scope must match | Create, allocate, approve, pay, reverse separately; no cross-company target | Target/allocation permission distinctions and composite references pending |
| Payroll / HR | Employee, attendance, advance, loan and payroll company-wide | Company-wide HR/payroll policy; no project-scoped access unless separately approved | HR edit, payroll prepare, review, approve, post, pay and reverse separated | Project-scoped HR intentionally unavailable in current policy |
| Procurement | Supplier, PO, GRN and invoice company-wide; parent/line company checks | Company-wide procurement policy; all supplier/PO/GRN/invoice links same company | Supplier manage, PO create/approve, receive, invoice match, post, pay separated | Verify nested lines, receiving, duplicate and project dimensions |
| Wallets / treasury | Company-wide scope on list/detail/transactions/fund/reimburse/adjust/transfer/reverse | Company-wide treasury only under explicit role; legacy wallet grants must not be silently dropped | View, fund, reimburse, adjust, transfer, reverse separated; grant administration separate | Rust access-grant API and UI contract mismatch remain; wallet cutover blocked |
| AI assistant | `ai:chat`; conversation/message rows company- and user-bound; project tools delegate to domain checks | User-private history; every tool query reuses the exact caller's company/project/action authorization | Read-only query only; no AI writes, approvals, posting, exports or privilege escalation | Tool-level tenant tests and audit/result bounds pending |
| Health endpoints | No user permission | Public liveness/readiness only; never return business data or secrets | No business action | Acceptable only while responses remain operational metadata |
| Uploads / documents / attachments | Legacy audit identified parent-link and scoped download weaknesses | Private opaque object key; authorization on upload, metadata, preview and download against parent record | Upload, replace, view/download, delete/retention separately | Legacy upload must not be considered tenant-safe based on authentication alone |

## 4. Role-to-scope baseline

This is the required policy template for the product role catalogue. It deliberately does not invent role names or grant broad access to roles whose exact permission set has not been confirmed.

| Actor class | Company scope | Project scope | Record scope | Allowed baseline |
|---|---|---|---|---|
| Platform/technical operator | No implicit business-data access | None by default | None by default | Operational health/support only; audited break-glass access must be separately approved |
| Company owner / company administrator | Own company only | All projects in own company where explicitly granted | Own-company records | Company settings and membership administration; financial approval/posting only if separately granted |
| Company finance user | Own company only | Company-wide finance only where policy says so; otherwise explicit project grants | Finance records matching company and permitted project scope | Finance view/reconcile/post/reverse according to distinct permissions and workflow policy |
| Project manager | Own company only | Assigned projects only | Records whose project and parent chain are in assigned projects | Project operations; no automatic treasury, payroll, company settings or finance posting |
| Project accountant | Own company only | Assigned projects only unless a company-wide finance role is also granted | Project financial records and linked children | Project expense/claim preparation and review; posting/approval requires separate permission |
| Inventory/warehouse operator | Own company only | Company inventory masters; warehouse/project access per assignment | Exact warehouse, item and movement parent | Receive/issue/transfer/adjust only with matching action permission; no approval of own adjustment |
| HR/payroll user | Own company only | Company-wide HR policy unless a future scoped HR module is approved | Employee/payroll records | HR preparation and maintenance; payroll approval/post/pay separated |
| Read-only auditor | Own company only | Explicitly assigned projects or company-wide audit grant | Read-only records within scope | View/export only where export permission exists; no mutation or workflow transition |
| External contractor/subcontractor user | Own company only through an explicitly provisioned external identity boundary | Explicit contract/project relationship only | Own party, contract, claims and permitted documents | No access to other contractors, internal costs, company treasury, payroll or unrelated projects |

**Important:** these are policy defaults for review and implementation, not a claim that every role currently exists in code. Least privilege wins when a role mapping is absent or ambiguous.

## 5. Required nested-resource and relationship checks

Every child operation must re-resolve and validate the complete ownership tuple at the database boundary. At minimum:

- Company → project → project member.
- Company → contractor/partner → contract → contract party/line → claim → claim line/deduction/recovery/retention.
- Company → employee → attendance/advance/loan/payroll run/line.
- Company → warehouse → item → stock move/issue/return/transfer/adjustment.
- Company → fixed/operational asset → assignment/maintenance/log/attachment.
- Company → supplier → purchase order → PO line → GRN → invoice → payment allocation.
- Company → wallet → transaction/transfer leg → funding account.
- Company → journal → journal line → project/cost center/source record.
- Company/user → AI conversation/message → tool invocation → scoped query result.

Do not trust a child-supplied `company_id`, `project_id`, `parent_id`, `employee_id`, `operator_id`, `warehouse_id`, `wallet_id` or source-document ID without resolving it under the authenticated company and checking the entire relation tuple. Mutations must use predicates that include tenant/parent scope; a scoped pre-read followed by an unscoped update-by-ID is insufficient.

Composite company-safe foreign keys should be added where the schema supports them. Application predicates remain required for project membership and action policy; composite FKs do not replace authorization.

## 6. Mandatory negative/adversarial acceptance matrix

The following cases are release gates. Each must be exercised against isolated native PostgreSQL with two companies and at least two projects per company. Tests must assert both HTTP denial and no database side effect.

| ID | Attack / invalid request | Expected result |
|---|---|---|
| SEC-SCOPE-001 | User from Company A reads, lists, counts, searches or exports Company B records | Deny or return empty scoped result; no metadata leakage |
| SEC-SCOPE-002 | Company A user submits Company B project/parent/child ID in create or update | Deny; no row, journal, stock movement or audit side effect |
| SEC-SCOPE-003 | Project A member reads or mutates Project B record in same company | Deny unless separate explicit Project B membership exists |
| SEC-SCOPE-004 | User has project membership but lacks the requested action permission | Deny |
| SEC-SCOPE-005 | User has VIEW record grant and attempts update/delete/approve/post/reverse | Deny |
| SEC-SCOPE-006 | User has action permission but lacks access to the exact parent record | Deny |
| SEC-SCOPE-007 | Child row references parent in another company/project | Reject by composite FK and/or transactional validation |
| SEC-SCOPE-008 | Client changes company/project/parent ID between pre-read and mutation | Mutation predicate rejects; no TOCTOU scope escape |
| SEC-SCOPE-009 | List is scoped but detail/search/count/export/report aggregate is not | All result surfaces enforce same scope |
| SEC-SCOPE-010 | Bulk action contains a mix of in-scope and out-of-scope IDs | Entire batch fails atomically or processes only an explicitly documented safe subset; never silently broaden |
| SEC-SCOPE-011 | User with manage permission but not workflow authority approves/posts own restricted transaction | Deny; separation-of-duties rule enforced |
| SEC-SCOPE-012 | Creator attempts self-approval where maker/checker is required | Deny |
| SEC-SCOPE-013 | Revoked project membership or record grant is reused through stale token/session | Deny after policy-defined revocation propagation |
| SEC-SCOPE-014 | Nested upload/download uses a valid file ID but wrong parent/project | Deny; storage key remains private |
| SEC-SCOPE-015 | AI prompt asks to ignore scope, query another company/project, or expose hidden fields | Tool layer denies; no raw SQL or permission bypass |
| SEC-SCOPE-016 | AI user can chat but lacks domain permission for the requested data | Refuse data retrieval; conversation remains private |
| SEC-SCOPE-017 | User changes a source ID to another tenant's source during idempotent replay | Deny; idempotency key cannot cross tenant/source boundary |
| SEC-SCOPE-018 | Aggregate/report joins an in-scope parent to out-of-scope child data | Exclude/deny; totals reconcile only to authorized rows |

## 7. Known legacy defects carried forward

The A5/A3 source audits specifically identify these legacy risks; they are not fixed by this document:

1. Legacy `buildAccessScope` treats some record grants, including VIEW, as mutation scope. Separate read and manage scope builders.
2. Generic record-grant listing/revocation does not consistently enforce owner/manage authority.
3. Generic approval queue/action/bulk endpoints are not consistently company/project/record bound.
4. Nested child routes and bulk operations have parent/relationship gaps for timesheets, fuel, machinery supplies, asset logs, maintenance, payments and uploads.
5. Report enrichment and aggregates must apply the same scope as source records.
6. Several legacy mutations perform a scoped pre-read followed by a bare-ID write; recheck scope in the mutation predicate and transaction.
7. Asset-log create does not resolve both asset and operator under the same caller scope; meter end values are not checked against start values.
8. Asset update does not fully validate assigned employee against the same company/project tuple; physical deletes are inappropriate for posted financial/custody history.
9. Asset upload tests use a fake header-only PDF fixture; they do not prove content/signature validation or parent-authorized download.
10. Legacy inventory permission names are action-specific; preserve receive/issue/transfer/adjust/approve separation in the Rust target.

## 8. Current Rust restrictions that must remain fail-closed

The A5 audit records company-wide scope for assets, inventory, payments, payroll, procurement, wallets and financial reports. These are restrictions, not evidence of project-level support. Do not relax them simply to make project users see more screens.

- Inventory, treasury, payroll, procurement and finance reports remain company-wide until a domain-specific project-scoped policy and tests are approved.
- Company-wide master data visibility does not imply permission to mutate stock, post payments or approve financial workflows.
- Project membership does not imply access to all company financial data.
- The absence of a project-scoped route must not be papered over with a broad company-wide query.

## 9. Verification status and next required work

| Evidence item | Result |
|---|---|
| 17 Rust route-module policy inventory | Recorded in A5 source audit |
| Legacy route/client and nested-resource risk inventory | Recorded in A3 source reconciliation |
| Five independent authorization dimensions | Consolidated here |
| Domain policy matrix | Consolidated here from audited source findings |
| Role-to-scope target baseline | Proposed here; requires product/security owner confirmation |
| Parent/child relationship matrix | Defined here as target requirement |
| Adversarial negative test catalogue | Defined here; not executed |
| Composite tenant-safe FK coverage | Not proven complete; implementation review required |
| Same-head runtime integration/browser matrix | Not executed for this document |
| Legacy permission defect remediation | Not performed; Phase B frozen |

**Disposition:** the Phase A documentation/reconciliation item is now prepared. The exhaustive runtime permission matrix is **not complete** until each SEC-SCOPE case is implemented and executed against the target schema and routes on an authorized implementation phase. This distinction must remain in the A8 package.

## 10. Phase boundary

This addendum is documentation-only. It does not:
- modify Rust/Next.js runtime code, migrations, tests or CI;
- apply migration 0038 or inspect its effects on a database;
- implement B1 or B2–B7;
- modify production, test or legacy data;
- enable project-scoped access for currently company-wide domains;
- authorize imports, deployment, PR merge or frontend cutover.

**A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN pending explicit owner approval.**
