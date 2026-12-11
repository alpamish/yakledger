# Phase A8 — contractor profile, nested resources and lifecycle security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: source review and documentation only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/contractors/route.ts` | `44f10136995397b6809670cd1076f5987b948724` |
| `src/app/api/contractors/[id]/route.ts` | `f7393a43013f6b12cb712c50956a841f6da6dc99` |
| `src/app/api/contractors/bulk-action/route.ts` | `56c8b98e4c8cbe6165c9e461709e73190b5795a3` |
| `src/app/api/contractors/[id]/bank-accounts/route.ts` | `5943e59ebaf47797801665d8fefb9895ba2c38a4` |
| `src/app/api/contractors/[id]/bank-accounts/[accountId]/route.ts` | `d70c7d12ea9f2bb64ea15e511f9ba87113b1e755` |
| `src/app/api/contractors/[id]/bank-accounts/[accountId]/verify/route.ts` | `145c82469202ed9fdcb260ce4f8113ca046b7423` |
| `src/app/api/contractors/[id]/compliance/route.ts` | `0b3b114e0f27c6b58a6a860136b309203c696d29` |
| `src/app/api/contractors/[id]/contacts/route.ts` | `da8e1efd3d9500bf660c00436ff7b0a1335fabc3` |
| `src/app/api/contractors/[id]/contacts/[contactId]/route.ts` | `88cd26ec334a6380bd1a0f356f9184b632e56adf` |
| `src/app/api/contractors/[id]/documents/route.ts` | `5e486517c04037f3032668a6370f2453d5e2e92a` |
| `src/app/api/contractors/[id]/documents/[docId]/route.ts` | `d4c6c1a60b4684e5de538f2afcb81144a15e5e60` |
| `src/app/api/contractors/[id]/ledger/route.ts` | `3cbfaaa97146191bbab9faf5ef622db5a04b7c5e` |
| `src/app/api/contractors/[id]/lifecycle/route.ts` | `a1c768c14c45182774d60bf811dbb4e6c3548cce` |
| `src/app/api/contractors/[id]/outstanding/route.ts` | `1f888b72ef20268f58fd8b94fb9ae89267981340` |
| `src/app/api/contractors/upload/route.ts` | `c4f5f68ad4c09c65004b7a7fe742a892d47a7d2c` |

## 2. Positive controls to preserve

- Contractor list and detail use contractor access scope; related expense, timesheet, fuel usage and machinery aggregates/lists use separate list/aggregate scopes.
- Contractor detail scopes machinery and machinery rates and filters related operational history.
- Contractor DELETE and bulk delete use archive-or-delete semantics and transactionally write audit; bulk activate/suspend are also transactional with audit.
- Bank account, contact and document nested routes first resolve the parent contractor under contractor scope.
- Bank account and contact/document child update/delete handlers also verify child.contractorId matches the URL contractor ID; this prevents cross-parent ID substitution in the inspected code.
- Bank account verification is separately gated by contractors:authorize.
- Contractor lifecycle route checks contractor scope and delegates to a lifecycle service; ledger/outstanding/compliance endpoints check scoped contractor existence before retrieving contractor-specific records.

## 3. Confirmed residual findings

### P1 — contractor profile update and nested-resource audit gaps

- Contractor PUT performs scoped precheck, then contractor.update, then auditLog.create as separate writes. Audit failure leaves the profile mutation committed without audit.
- Contact create/update/delete and contractor document create/update/delete have no visible audit event in the inspected route handlers.
- Bank account create/update/delete have no visible audit event. Verification writes the state change and audit in separate operations; audit failure leaves a verified/unverified bank account without its audit event.
- Define the required audit events for contact/document/bank-account CRUD and make each mutation + audit atomic or use a durable outbox.

### P0 — contractor ID upload accepts arbitrary contractorId without scoped parent lookup

- `POST /api/contractors/upload` selects contractors:edit whenever contractorId is supplied, but does not resolve that contractor under caller's contractor access scope.
- The supplied ID is used in the public filesystem path `public/uploads/contractors/{contractorId}/id/...` and the returned public URL.
- This repeats the previously documented upload-parent authorization gap: an editor can upload into a foreign contractor's path if the ID is known. Add scoped contractor lookup before any file write; bind upload to a contractor/document record and use private authenticated retrieval where required.

### P1 — ledger and aggregate service entry points rely on route prechecks

- Contractor ledger/outstanding/compliance routes first scope the contractor, then call services by contractor ID only. The current HTTP route protects these paths, but service functions do not receive actor scope. Keep service methods internal or provide scope-aware entry points to prevent direct callers from bypassing route checks.
- Contractor profile GET returns creator email/name/role/avatar and contractor identity/contact fields to anyone with contractors:view and contractor scope; confirm the role's intended PII disclosure level and minimize fields for read-only roles.

### P1 — nested child mutations have check/use separation

- Nested bank-account/contact/document handlers resolve parent scope and child-parent match, then mutate by child ID in a separate query. This is correct relationship validation at the route layer, but it is not a single scoped mutation predicate/transaction. Preserve the relationship check and consider transactional revalidation to close the TOCTOU window.
- Contractor document PUT accepts client-supplied fileUrl; ensure it can only reference approved private upload locations or an authorized document object, not arbitrary externally hosted content.

## 4. Existing tests inspected (not run)

- The previously inventoried tests include contractor scoping, contractor deletion and contractor compliance coverage.
- No tests were opened or executed in this focused nested-resource pass.
- Missing explicit evidence: cross-scope contractor upload, nested child ID from another contractor, audit failure for profile/contact/document/bank account, arbitrary document fileUrl, role-based PII field minimization and service-direct-call scope.

## 5. Required Phase B remediation and verification (not authorized)

1. Require scoped contractor resolution for contractor ID uploads before writing any bytes; secure uploaded ID files and bind them to the parent record.
2. Make contractor profile update + audit atomic.
3. Add and atomically persist audit events for contact, document and bank-account CRUD/verification.
4. Enforce nested child-parent relation in the same transaction/write predicate, not only in a pre-read.
5. Restrict document fileUrl to validated owned upload references.
6. Review PII returned to contractors:view roles and minimize exposed fields.
7. Make contractor ledger/outstanding/compliance services scope-aware or keep them behind enforced internal interfaces.

## 6. Evidence boundary

- Listed route files were fetched and inspected. Tests were not executed; nested-resource tests were not opened in this pass.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**
