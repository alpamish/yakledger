# A8 Phase A Evidence — Legacy Security Findings and Remediation Disposition

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Status:** **SOURCE-RECONCILED; NO RUNTIME SECURITY TESTS EXECUTED IN THIS REVIEW**  
**Authorization:** Phase B remains frozen. This document is a Phase A evidence and prioritization artifact only. It does not authorize code, migration, test, workflow, database, import, deployment or cutover changes.

## 1. Executive result

The Phase A source audit already records concrete legacy Next.js authorization defects. This addendum groups them by the security boundary they violate and distinguishes positive controls from incomplete controls.

The most important conclusion is that a module permission or a nested URL is not sufficient authorization:
- a view-only record grant can be reused as mutation scope through the legacy `buildAccessScope` pattern;
- generic access-grant read/revoke routes do not consistently prove owner/manage authority;
- approval queue/action/bulk handlers can operate on records without applying caller record/project scope;
- multiple employee, payroll, attendance, loan, wallet and cash operations accept parent IDs without resolving those parents under caller scope;
- child-resource routes sometimes verify a parent but then fetch/update a child by its ID alone;
- entity-bound uploads accept caller-provided record IDs without proving access to the parent and may use those IDs in filesystem path construction;
- machinery-supply routes and reports have caller-scope and relationship-validation gaps.

These are legacy-source findings. The A3 reconciliation confirms that many affected screens still call direct legacy `/api/*` routes rather than Rust through the BFF. No broad cutover is safe until the defects are fixed or the affected paths are kept unavailable to roles that cannot be safely scoped.

## 2. Evidence basis and limits

Primary evidence is the Phase A initial implementation audit, particularly:
- Sections 36–38: nested inventory, machinery supply, contractor/contract and fuel workflow review.
- Sections 52 and 56–57: RecordAccess semantics, permission dependency expansion and generic approval endpoints.
- Sections 65–69: employee/payroll, expenses/attendance/loans, cash/wallet, upload, machinery child and asset relationship review.
- Sections 72–74: additional record grants, contractor documents, asset logs, fuel/supply and Rust authorization policy findings.
- Sections 75 and 120: SQL tenant-FK spot audit and 17-module Rust authorization inventory.
- A3 frontend/legacy reconciliation: direct legacy client paths and the BFF routing boundary.

This document consolidates findings already recorded in those source audits. It is not a fresh exhaustive re-fetch of every handler, does not claim every finding was independently reproduced in this turn, and does not establish that any fix or regression test has since landed. Historical source line references and commit context must be revalidated before an implementation change.

## 3. Prioritized legacy security findings

| Priority | Finding | Evidence in audit | Security consequence | Required target disposition |
|---|---|---|---|---|
| P0 | View-only RecordAccess grant can enter mutation scope | §52; `buildAccessScope` includes grants without filtering `accessType`; mutation routes reuse it | A read grant may become edit/delete/workflow authority when paired with a broad module permission | Split reference-read, record-read and record-manage scopes; mutation requires edit/manage authority plus exact action permission |
| P0 | Generic approval queue/action/bulk lacks consistent record/project scope | §57 | An approver permission may expose or mutate arbitrary IDs, including financial posting/wallet effects | Resolve each record under tenant/project/record scope; explicit company-wide approver policy; bulk all-or-nothing or documented safe subset |
| P0 | Employee/financial parent IDs are accepted without caller scope | §§65–67 | Unauthorized leave, assignment, contract, document, attendance, payroll, loan, advance or wallet side effects | Resolve employee, loan, wallet and both transfer endpoints under caller scope before service calls; validate same-company relationships |
| P0 | Access-grant list/revoke does not consistently verify owner/manage authority | §52 and §72 | Grant enumeration and unauthorized revocation | Resolve referenced record; require owner/admin or explicit grant-management authority; immediate revocation semantics |
| P1 | Nested child IDs are not bound to path parent | §§65, 69 | A caller scoped to parent A may address a child belonging to parent B | Use compound child+parent+tenant predicates for read/update/delete; assert mismatch produces no side effect |
| P1 | Machinery supply list/detail/actions/settlements insufficiently scoped | §36 | Cross-record disclosure, reversal/installation and settlement manipulation | Apply caller scope to list/count/aggregate/detail/action; validate warehouse/item/machine/contractor/project tuple |
| P1 | Upload handlers accept record IDs without scoped parent resolution | §68 and §65 | Unauthorized attachment to another record and possible path traversal/path escape | Authorize parent first; server-generated opaque storage key; canonical path containment; content/signature validation |
| P1 | Asset assignment/log/maintenance relationships incomplete | §§69, 72 | Cross-company employee/operator or mismatched asset/project/contract references | Resolve every linked record in same company/project; bind child to parent; reject invalid meter sequence |
| P1 | Expense, attendance, loan and cash/wallet creates may mutate out-of-scope employee/contractor/wallet | §§66–67 | Unauthorized financial and payroll effects despite valid module permission | Validate every referenced employee/contractor/wallet before side-effecting service call |
| P1 | Aggregate/report/enrichment scope may differ from source-row scope | §§36, 72 and A3 report inventory | Metadata or totals leak outside authorized scope; misleading financial totals | Scope before joins/grouping; same scope for rows, counts, exports and aggregates |
| P2 | Test coverage does not exercise the security contract | §§52, 65–69 and route-to-test inventory | Regressions can pass business-rule tests while authorization remains broken | Add adversarial negative tests with no-side-effect assertions; source inventory is not a substitute |
| P2 | Sparse composite tenant FKs leave relationship integrity dependent on services | §75 | Future/import/bulk/maintenance paths may create cross-company relationships | Schema-accurate composite FK plan plus transactional validation; preserve application authorization |

Priority describes security impact and order for a future authorized remediation; it is not a statement that a vulnerability is exploitable in every deployment configuration.

## 4. Positive controls that should be preserved

The source audit also records useful controls. Do not remove or weaken them while addressing the gaps:

1. Contractor and contract root/detail routes often resolve records through entity access scope before use.
2. Machinery parent routes generally resolve the parent machine; machinery rate child handlers use a stronger compound predicate including both rate ID and machinery ID.
3. Employee profile GET/PUT and several employee child GET routes resolve the parent employee before listing/reading children.
4. Attendance update/delete resolves the existing attendance row through attendance scope.
5. Several Rust domains bind queries to authenticated `company_id`; Rust expense list filters project scope in SQL; journals apply project scope across journal lines; claims validate company, contract, project and cost-center dimensions.
6. Rust AI conversation/message rows are company- and user-bound, and project tools delegate to domain authorization.
7. The Rust route inventory intentionally keeps inventory, payments, payroll, procurement, wallets and reports company-wide where project-scoped policy is not implemented. These restrictions must remain fail-closed.

These controls are bounded to the route families described in the audit; they do not prove system-wide tenant isolation.

## 5. Required remediation contract

A future authorized security implementation should follow this order:

### 5.1 Central authorization primitives
- Replace overloaded visibility helpers with explicit reference-read, record-read and record-manage scopes.
- Treat module/action permission, record authority, project scope, tenant membership and workflow authority as independent required checks.
- Never treat an empty query filter as unrestricted access by default.
- Ensure permission dependency expansion cannot silently widen record or tenant scope.

### 5.2 Parent/child and financial service boundaries
- Resolve the full parent chain before invoking a side-effecting service.
- Pass an authorization context or already-authorized immutable record identity into the service; do not let a service reload arbitrary IDs without scope.
- For child mutations, include both child ID and parent ID in the final database predicate.
- Validate both source and destination of transfers, including company and wallet ownership.
- Recheck scope in the transaction that performs the write to prevent stale-pre-read/TOCTOU escapes.

### 5.3 Approvals and workflow
- Define company-wide approver and project-assigned approver as explicit distinct policies.
- Scope queue counts and rows identically.
- Re-authorize each item in bulk operations and make partial-vs-atomic behavior explicit.
- Enforce maker/checker rules at the transition boundary, not only in the UI.
- Prevent duplicate posting through stable idempotency keys and transactional state transitions.

### 5.4 Uploads and documents
- Authorize the exact parent record before accepting upload, replacement, preview or download.
- Use server-generated opaque object keys and canonical root containment.
- Validate actual content signatures, not only declared MIME; cap byte size and decoded image dimensions/pixels.
- Keep identity and compliance documents private by default and audit access.

### 5.5 Tests and evidence
- For each denied request, assert HTTP denial and zero database side effects, including no journal, wallet, payroll, stock or audit mutation.
- Test two companies and at least two projects per company.
- Cover direct legacy routes as long as they remain active; BFF/Rust tests do not protect direct `/api/*` clients.
- Run integration and browser suites against isolated native PostgreSQL only, with explicit `YL_TEST_DATABASE_URL`.
- Capture exact commit SHA and workflow run IDs; a documentation commit is not a code verification.

## 6. Rust versus legacy boundary

The A3 audit records that several active frontend service clients call direct legacy `/api/*` paths. The BFF catch-all only applies to explicit `/api/bff/*` requests; it does not transparently intercept those direct paths.

Therefore:
- A Rust route having a matching prefix is not proof that the frontend uses it.
- A Rust endpoint passing a test does not remediate a still-active legacy handler.
- Do not rewrite global API_BASE or switch feature families wholesale.
- Keep each legacy family in place until method-level DTO, authorization, project scope, side-effect, idempotency, financial parity and browser evidence all pass.
- If a legacy defect cannot be safely remediated within the authorized phase, keep that operation restricted/disabled for affected roles rather than broadening access.

## 7. Security verification status

| Gate | Current evidence | Status |
|---|---|---|
| Legacy security finding inventory | A5 source audit §§36, 52, 56–57, 65–69, 72–75 | Source evidence consolidated |
| Positive controls inventory | A5 §§36, 65, 69, 120 | Source evidence recorded |
| Rust company/project policy | 17-module inventory §120 | Source audit only; not complete system certification |
| Legacy method-level regression matrix | Partial existing tests; identified gaps remain | Open |
| SEC-SCOPE and REL-TENANT adversarial tests | Catalogued in A8 matrix and relationship plan | Not executed |
| Upload signature/path-containment tests | Gaps documented | Not executed |
| Same-head security CI | No current code CI established by this documentation pass | Open |
| Remediation implementation | Requires authorization outside frozen Phase A | Not performed |

## 8. Explicit non-actions

This Phase A evidence artifact does not:
- change Next.js, Rust, Prisma, SQL or workflow code;
- modify permissions or disable/enable runtime endpoints;
- add or run tests;
- apply migration 0038 or any other migration;
- alter a database or uploaded file;
- import data, deploy, merge or cut over frontend routes;
- authorize Phase B.

**Disposition: security evidence consolidated; legacy security remediation and runtime proof remain open. A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. BFF catch-all, refresh, logout and admin-route current-source revalidation

Current source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/bff/[...path]/route.ts` | `42a1e693687ccca83f2d8b175a2cc4a5987732bd` |
| `src/app/api/bff/auth/refresh/route.ts` | `468e9603cf0f0b254fe11dda16e7737912fa5126` |
| `src/app/api/bff/auth/logout/route.ts` | `c32c94874768cbb3c5c469b58ddd9d66c1dfdf8c` |
| `src/app/api/bff/admin/identity-mappings/route.ts` | `9af6462c0fc9fe2b19e864ac6d5de8fc37bb17aa` |
| `src/app/api/bff/admin/users/route.ts` | `ca5ae731fab84b4f9237ad87fff405905b585368` |
| `src/app/api/bff/admin/users/[userId]/route.ts` | `03a65b8769fa81cc201ec162c3416d888bac0819` |
| `src/app/api/bff/admin/users/[userId]/permissions/route.ts` | `aa85676207aacf805ffd974ca3a1f5b86b5e1946` |

### Positive controls

- Catch-all routes Rust-known paths to Rust and forwards the opaque access cookie only to Rust; legacy JWT is forwarded only to legacy Next API paths.
- Refresh cookie is forwarded only to Rust refresh/logout endpoints; token cookies are HttpOnly and separate Set-Cookie headers are preserved.
- Identity mapping endpoint requires a canonical Rust session and is_super_admin; requires active users and matching email; explicit mapping only, no automatic email linking.
- BFF user PATCH fetches canonical company-scoped Rust user before touching legacy compatibility row; origin check and compensation are present.
- BFF logout returns 502/non-success when Rust logout request fails, while clearing local cookies. This differs from the older legacy logout route finding; do not conflate them.

### Confirmed residual findings

- Refresh route returns `token: legacyToken` in JSON when legacy compatibility is available, even though the token is also set as an HttpOnly cookie and comments state JavaScript should never see tokens. This defeats the intended HttpOnly-only boundary.
- BFF user PATCH mutates legacy Prisma compatibility profile before canonical Rust PATCH; compensation is best-effort and only logs/returns failure if rollback fails. There is no durable reconciliation record and no visible audit event for the legacy compatibility mutation.
- BFF identity mapping and user administration routes rely on Rust super-admin/company authorization. Their authorization must remain enforced server-side; BFF origin check is CSRF defense, not an authorization substitute.
- No dedicated BFF route test file was found in the inspected `tests/api` directory.

Tests were not executed. No authentication or admin operations were invoked.


## 8. Legacy BFF fallback authentication contract revalidation

Additional source files inspected:

| Path | Blob SHA |
|---|---|
| `src/lib/auth-middleware.ts` | `98077b0c1006d7135388be757a09b853a773f876` |
| `src/lib/auth.ts` | `c34ec8799603193e55123b9339fb54d300279332` |
| `src/lib/bff-routing.ts` | `4d6b825b580004005e95b28f88ec9f64a7a2a010` |
| `src/app/api/bff/[...path]/route.ts` | `42a1e693687ccca83f2d8b175a2cc4a5987732bd` |

Positive controls:
- Legacy Next middleware requires both a legacy JWT and a live canonical Rust session; it checks explicit legacy identity mapping, company, role, status, authVersion and email.
- In production, legacy routes fail closed unless canonical company matches YL_LEGACY_COMPANY_ID and projects_all is true; project-limited users must use Rust routes.
- Auth helper supports Authorization Bearer parsing for legacy tokens, but the production middleware currently reads the legacy token from request.cookies.

Confirmed BFF fallback contract mismatch:
- BFF catch-all strips the incoming Cookie header before proxying to legacy Next APIs and forwards the legacy JWT as Authorization: Bearer.
- `getAuthenticatedUser` uses `request.cookies.get(LEGACY_TOKEN_COOKIE)` in production and only calls `getTokenFromHeaders` in a test-only no-cookie-jar branch.
- A real NextRequest has a cookie jar even when no cookies were forwarded, so the production middleware does not read the forwarded Authorization header. Legacy fallback requests routed through BFF therefore appear unauthenticated and fail closed. This is a source-level routing/auth contract mismatch; it was not runtime-reproduced.
- Align the BFF and middleware contract without weakening live Rust-session validation (e.g. explicitly forward the legacy HttpOnly cookie to the trusted same-origin legacy upstream, or consume a validated Authorization header in production while still requiring Rust session + identity mapping).

This is a P0 functional migration blocker for any legacy endpoint that relies on getAuthenticatedUser through BFF fallback. Do not solve by accepting arbitrary Bearer tokens without canonical Rust validation.
