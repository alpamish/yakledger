# Phase A8 — payment authorizations and company settings security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/payment-authorizations/route.ts` | `115058f403c959a89eaf04c8463880cc1f568464` |
| `src/app/api/payment-authorizations/[id]/route.ts` | `08f05b8883aa7f5600913f4e3b1f75597185173d` |
| `src/app/api/payment-authorizations/[id]/revoke/route.ts` | `abb18b607c246845ff1a4c51d01991071c2cf20c` |
| `src/app/api/settings/route.ts` | `acfac2bd4e7326043e85d2e93db3de7ac224e11a` |
| `src/app/api/settings/upload-logo/route.ts` | `84c1517f4f1d16dda3e0f99c5c86f0aa577e2bb4` |

## 2. Payment authorization positive controls

- Authorization list requires contractor view permission and applies contractor scope to count/list queries.
- Create requires contractors:authorize and resolves contractor under contractor scope before creation.
- Update and revoke require contractors:authorize and resolve authorization under contractor scope; revoked records cannot be edited or revoked again.
- Validity window is checked so validTo cannot precede validFrom.
- Contractor compliance tests cover receiver matching, max amount, authorization snapshots, idempotency, revocation history, expiry, role restrictions, scoped visibility and authorization filtering. Preserve these controls.

## 3. Payment authorization residual findings

- PUT authorization mutation is not wrapped with an audit event in the inspected route. Confirm whether an audit is required by the control policy and add it atomically with the update.
- Revoke writes authorization state and audit event as separate operations. A failure between them can leave a revoked authorization without its audit record. Wrap both in one transaction and re-check revoked state in the transaction.
- Both update and revoke perform scoped pre-check then mutate by ID; revalidate authorization/contractor scope within the transaction to avoid TOCTOU.
- The schema validates dates as strings but does not visibly reject invalid date strings before constructing Date objects; add strict ISO/date validation and boundary tests.
- Existing contractor compliance tests cover authorization creation, receiver/amount gates, revocation and scope-negative visibility. They do not show cross-company concurrent revoke/update or audit-failure atomicity cases in the inspected test names.

## 4. Company settings and logo upload

### Positive controls

- Settings PUT requires `settings:edit` and validates the company name/email and optional fields before upsert.
- Logo upload requires `settings:edit`, enforces a 5 MB limit and a declared MIME allowlist.
- Settings writes are a single upsert to the default AppSettings row.

### Gaps and questions

- Settings GET has no authentication or permission check and returns the full AppSettings record, including company tax ID, phone, address, email, website and signup configuration. Confirm which fields are intended public metadata; return a public-safe projection or require settings-view permission for sensitive configuration.
- Logo upload allows SVG and writes it to the public uploads directory. SVG can contain active content when served from the same origin; do not accept SVG as a public inline image without sanitization or safe content-disposition/origin isolation.
- Upload checks declared MIME and file size but does not inspect file signatures/content. The extension comes from the client-provided filename and is appended to a timestamp-based name. Use a server-selected safe extension based on verified bytes, reject mismatches and prevent active content.
- Logo upload writes the file but does not update AppSettings.companyLogo in this handler. Confirm intended caller workflow and ensure uploaded orphan files are cleaned up or linked transactionally.
- No settings or logo-upload test file was present in the inspected `tests/api` directory listing. Add public/private field tests, permission tests, SVG/script handling, MIME/signature mismatch, path/extension and orphan cleanup tests.

## 5. Required Phase B remediation and verification (not authorized)

1. Define public-safe AppSettings response fields; protect tax and administrative configuration.
2. Harden logo upload: reject SVG or sanitize/isolate it; inspect file signatures, generate extension/name server-side, and verify content.
3. Link logo upload to settings safely and clean orphaned files.
4. Make authorization revoke + audit atomic and revalidate scope in-transaction; add audit to authorization update if required.
5. Validate dates strictly and add concurrent update/revoke/audit failure tests.
6. Preserve contractor authorization scope, compliance gates, snapshots and idempotency.

## 6. Evidence boundary

- Listed source files were fetched and inspected; contractor compliance test was inspected for authorization coverage. Tests were not executed.
- No code, tests, migrations, workflows or databases were modified; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 7. Payment-authorization route current-source revalidation

Current source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/payment-authorizations/route.ts` | `115058f403c959a89eaf04c8463880cc1f568464` |
| `src/app/api/payment-authorizations/[id]/route.ts` | `08f05b8883aa7f5600913f4e3b1f75597185173d` |
| `src/app/api/payment-authorizations/[id]/revoke/route.ts` | `abb18b607c246845ff1a4c51d01991071c2cf20` |

Positive controls: GET applies contractor scope to both count and rows; POST checks contractor under caller scope before creating; PUT and revoke resolve authorization through contractor scope; revoked authorizations are immutable; payment creation snapshots authorization terms.

Confirmed audit gaps: create commits authorization without a visible audit event; PUT updates terms without a visible audit event; revoke updates revokedAt/revokedById and writes audit as separate operations, so revocation can commit without audit. PUT/revoke scope prechecks are outside the mutation and do not revalidate contractor scope inside a transaction. The inspected `tests/api` listing contained no dedicated payment-authorization API test file. No tests were executed.


## 8. Settings root and logo-upload current-source revalidation

Current source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/settings/route.ts` | `acfac2bd4e7326043e85d2e93db3de7ac224e11a` |
| `src/app/api/settings/upload-logo/route.ts` | `84c1517f4f1d16dda3e0f99c5c86f0aa577e2bb4` |

Confirmed:
- Settings GET has no authentication or permission check and returns the entire AppSettings row, including company address/contact/tax ID and allowSignup fields. Decide a deliberate public-safe projection versus protected admin endpoint.
- Settings PUT requires settings:edit but does not write an audit event in the inspected route.
- Logo upload requires settings:edit and enforces a 5 MB limit plus declared MIME allowlist, but allows SVG, trusts client file.type and file.name extension, and writes original bytes into public/uploads. A malicious SVG or MIME/extension mismatch can be served publicly.
- Logo upload does not update AppSettings itself; caller receives a public path and must persist it separately. Orphan cleanup/version replacement lifecycle is not visible.
- No dedicated settings/logo API test file was found in the inspected `tests/api` directory.

Tests were not executed. The earlier AppSettings importer rehearsal remains separate: uploaded `custom.db` contains no AppSettings rows, so populated source-faithful rehearsal remains blocked.
