# Phase A8 — sync, authentication and backup endpoint security review

Date: 2026-12-11  
Repository: `alpamish/yakledger`  
Reviewed ref: `phase2a/contractor-contract-management`  
Disposition: documentation-only; A8 HOLD / Phase B FROZEN.

## 1. Exact source evidence

| Path | Blob SHA |
|---|---|
| `src/app/api/sync/route.ts` | `e520c99481efee27a35e39f2384af3c299431d7f` |
| `src/lib/sync.ts` | `6b3b3809fa7585db77fffb4c3bdb90f167f161d7` |
| `src/app/api/backup/route.ts` | `a145d80923e58a75eb4c8398a0caf1eeea3ce2af` |
| `src/lib/backup.ts` | `d590cebd8c4dad8549afb6d931fef68ac92f724a` |
| `src/app/api/auth/login/route.ts` | `410c51e79190ec0e43462db7c03f026e16074f94` |
| `src/app/api/auth/logout/route.ts` | `e65ae28ea0b6723a812444b5878e54a150ad458d` |
| `src/app/api/auth/me/route.ts` | `0e25db4b02d5e1ee2f435001dd009a8e50a9495a` |
| `src/app/api/auth/permissions/route.ts` | `8b1da72e8c0d81e1a47425b013cb465cb6da3896` |
| `src/app/api/auth/register/route.ts` | `640a8318a26839b85246f5223e7fda56de978837` |
| `src/lib/auth-middleware.ts` | `98077b0c1006d7135388be757a09b853a773f876` |
| `src/lib/bff-auth.ts` | `fe6b409a516d292484b90485bf3d4ef88588d2db` |

## 2. Sync endpoint and engine

### Positive controls

- GET and POST require `settings:edit`.
- Sync is skipped when the app is already using the remote database directly.
- A sync-in-progress guard rejects a second request within the same running process.
- Table order is explicit and parent tables precede dependent financial/activity tables.

### Findings

- The in-memory `syncInProgress` flag is process-local. Multiple Next.js instances or serverless workers can run sync concurrently; process restarts lose the lock and last-result state.
- The sync engine reads whole local tables (or all rows if the `updatedAt` query fails) and upserts them to Neon by ID. It does not apply company/project scope, tenant mapping or conflict policy. It can overwrite remote values with stale local rows.
- The table-level batch failure falls back to per-row upserts, but progress marks every table `done` even when row errors exist. The top-level result still returns `success: true` with nonzero errors.
- `skipped` is never incremented in the inspected implementation.
- It advances AppSettings.lastSyncTimestamp even when one or more rows failed, which can cause failed rows to be omitted from a subsequent incremental sync.
- This is a legacy SQLite-to-Neon path and should not be treated as a safe multi-tenant migration/synchronization mechanism. Keep it disabled or tightly constrained until the source/target authority and conflict policy are explicit.

## 3. Backup endpoint and engine

### Positive controls

- Backup endpoint uses a dedicated admin-only gate.
- Restore requires password reauthentication before touching live data.
- Backup engine explicitly rejects PostgreSQL URLs; it does not pretend to back up the Rust/PostgreSQL database.
- SQLite backup uses the online backup API, verifies integrity and foreign keys, compresses to private files, hashes the snapshot and writes a manifest.
- Restore validates the selected archive and manifest remain within the configured backup directory, verifies checksum/size/integrity before touching live data, creates a guard backup, swaps atomically and attempts guard rollback/reconnect on failure.
- Backup directory/file modes are restricted; retention preserves at least the newest full archive.

### Findings and operational limits

- The Next.js backup engine is SQLite-only. Production PostgreSQL backups must use the separately maintained Rust `pg_dump`/restore scripts; the API endpoint returns an explicit error for PostgreSQL. Ensure operator UI and runbooks make this distinction clear.
- Remote/offsite uploader currently supports only local storage; no remote provider is implemented. The DR readiness assessment already records offsite encrypted storage and key recovery as open.
- The route returns success after restore only if the backup library succeeds; however the API test set does not cover traversal/symlink, tampered manifest/checksum, corrupt database, guard rollback failure or reconnect failure.

## 4. Authentication and session positive controls

- Login proxies to canonical Rust and forwards HttpOnly access/refresh cookies. It only mints a legacy JWT when an explicit legacy user mapping exists and legacy user is active with matching email and role; it does not fall back to email matching.
- Legacy route middleware requires both a live Rust access session and a legacy JWT, validates identity mapping, role, email, status and authVersion, and fails closed if Rust is unavailable.
- In production, legacy routes are limited to the configured legacy company and users with company-wide project scope; project-scoped users must use Rust BFF routes.
- Legacy self-registration and profile/role/password mutation routes are disabled.
- Auth permissions endpoint requires an authenticated user and uses private cache headers.

### Authentication follow-up

- Logout attempts Rust session revocation but ignores upstream failure and still returns success after clearing browser cookies. If Rust is unreachable, server-side session revocation may not have occurred; surface/log a distinct revocation-pending state or provide a reliable retry/revoke mechanism.
- `auth/me` and login compatibility lookups fail closed for legacy mapping failures; preserve that behavior.
- Access/refresh cookies are HttpOnly, SameSite=Lax and Secure in production. Refresh cookie is scoped to `/api/bff`; confirm all refresh/logout proxy paths remain within this scope.

## 5. Existing tests inspected (not run)

| Path | Blob SHA | Observed coverage |
|---|---|---|
| `tests/api/backup.test.ts` | `c6cb5f3f99b39705f5dd2ab1eb732774af64616b` | Non-admin denial, missing/wrong password rejection, verified backup creation and successful restore of live SQLite DB. |

The inspected backup tests do not cover path traversal/symlink, tampered checksum/manifest, corrupt archive, rollback/reconnect failures or PostgreSQL endpoint behavior. No sync API test was present in the inspected `tests/api` directory. Auth tests were not located in this pass. No tests were executed.

## 6. Required Phase B remediation and verification (not authorized)

1. Disable legacy sync in production or require an explicit one-time maintenance mode, durable distributed lock, dry-run diff, tenant mapping and conflict policy.
2. Do not advance lastSyncTimestamp when any table/row failed; return failure status and per-table accurate states.
3. Keep SQLite backup separate from PostgreSQL backup; ensure UI labels the correct backend and direct operators to the native PG backup path.
4. Add backup restore adversarial tests for traversal/symlink, manifest tampering, corrupt archive, guard rollback and reconnect failures.
5. Make logout revocation failures observable and retryable; do not report server-side revocation success when Rust was unreachable.
6. Preserve live-session fail-closed legacy middleware and explicit identity mapping constraints.

## 7. Evidence boundary

- Listed source files and backup tests were fetched and inspected; tests were not executed.
- No runtime code, tests, migrations, workflows, databases or backups were changed; no CI was run.
- **A8 remains HOLD / NOT APPROVED. Phase B remains FROZEN.**


## 8. BFF routing, refresh and admin proxy follow-up

Additional exact source evidence:

| Path | Blob SHA |
|---|---|
| `src/app/api/bff/[...path]/route.ts` | `42a1e693687ccca83f2d8b175a2cc4a5987732bd` |
| `src/lib/bff-routing.ts` | `4d6b825b580004005e95b28f88ec9f64a7a2a010` |
| `src/app/api/bff/auth/refresh/route.ts` | `468e9603cf0f0b254fe11dda16e7737912fa5126` |
| `src/app/api/bff/auth/logout/route.ts` | `c32c94874768cbb3c5c469b58ddd9d66c1dfdf8c` |
| `src/app/api/bff/admin/identity-mappings/route.ts` | `9af6462c0fc9fe2b19e864ac6d5de8fc37bb17aa` |
| `src/app/api/bff/admin/users/route.ts` | `ca5ae731fab84b4f9237ad87fff405905b585368` |
| `src/app/api/bff/admin/users/[userId]/route.ts` | `03a65b8769fa81cc201ec162c3416d888bac0819` |

### Positive controls

- BFF catch-all uses an explicit Rust route-prefix allowlist with boundary-aware prefix matching; other routes go to the legacy Next API.
- Access cookie is forwarded only to Rust; refresh cookie is forwarded only to Rust refresh/logout. Legacy JWT is sent only to legacy routes.
- BFF forwards upstream Set-Cookie headers separately and uses manual redirect handling.
- Identity mapping administration requires a live Rust session and super-admin status. POST requires same-origin, explicit IDs, matching email, active users and role compatibility; no automatic email linking.
- Canonical BFF user create/update routes forward to Rust admin endpoints, validate same-origin for mutations and use strict input schemas. Legacy profile mutations are disabled.
- BFF logout returns upstream failure status (or 502) while clearing browser cookies. This is stronger than the legacy `/api/auth/logout` route, which always returns success after best-effort revocation; prefer the BFF behavior.

### Critical refresh response finding

- BFF refresh correctly rotates Rust cookies and conditionally mints a legacy compatibility JWT only after validating the Rust session and explicit legacy identity mapping.
- However, the JSON response includes `token: legacyToken`. This exposes the legacy JWT to browser JavaScript despite the stated HttpOnly-only token model and despite login keeping the token out of JSON. Remove the token field from JSON; keep the compatibility token only in its HttpOnly cookie. Add a regression test that asserts no token/JWT appears in refresh response bodies.
- When Rust refresh succeeds but legacy compatibility lookup fails, the response correctly keeps Rust session valid and clears legacy cookie. Preserve this behavior.

### Remaining questions

- The BFF catch-all forwards most request headers after filtering hop-by-hop/cookie/host/content-length headers. Review trusted forwarded headers and ensure upstream authorization/routing does not trust caller-supplied proxy metadata.
- Refresh rejects a mismatched Origin only when an Origin header is present; require explicit same-origin for browser cookie mutation or document a robust CSRF alternative.
- Admin user update performs legacy-first mutation then Rust update with compensation. If compensation fails it returns an explicit reconciliation-required error, but no durable reconciliation queue/status is written.
- BFF admin users GET relies on Rust admin endpoint authorization; retain Rust-side super-admin/company enforcement and test it rather than relying on proxy hiding.

### Test inventory

No dedicated BFF refresh/catch-all/admin proxy test file was identified in the inspected `tests/api` listing. Add refresh token non-disclosure, cookie forwarding, origin/CSRF, wrong-company admin user and legacy/Rust compensation failure tests.


## 7. Sync route and worker current-source revalidation

Current source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/sync/route.ts` | `e520c99481efee27a35e39f2384af3c299431d7f` |
| `src/lib/sync.ts` | `6b3b3809fa7585db77fffb4c3bdb90f167f161d7` |

Confirmed details:
- GET/POST require settings:edit, but the concurrency guard is a process-local boolean; it does not coordinate multiple server instances/restarts.
- Worker reads each table from local DB and upserts to Neon by primary key; no company/tenant mapping, conflict policy, source-of-truth direction or dry-run diff is applied.
- If a table query using updatedAt fails, worker falls back to an unfiltered findMany(), syncing the entire table.
- Individual row errors are accumulated, but table status is still "done"; overall SyncResult.success is always true after loop even when totalErrors > 0.
- lastSyncTimestamp advances after the loop even when row-level errors occurred, which can permanently skip failed rows on the next incremental run.
- skipped remains zero; row failures are reported as errors but the sync result is still successful.
- User, permission, role-permission, user-permission and audit-log tables are included in the bulk copy; no identity/permission conflict reconciliation is visible.
- No dedicated sync route/worker test file was found in the inspected API test directory.

This confirms the earlier P1 sync finding. No sync was executed and no DB was touched.


## 8. Legacy auth route-tree current-source revalidation

Current source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/auth/login/route.ts` | `410c51e79190ec0e43462db7c03f026e16074f94` |
| `src/app/api/auth/logout/route.ts` | `e65ae28ea0b6723a812444b5878e54a150ad458d` |
| `src/app/api/auth/me/route.ts` | `0e25db4b02d5e1ee2f435001dd009a8e50a9495a` |
| `src/app/api/auth/permissions/route.ts` | `8b1da72e8c0d81e1a47425b013cb465cb6da3896` |
| `src/app/api/auth/register/route.ts` | `640a8318a26839b85246f5223e7fda56de978837` |

Positive controls:
- Login delegates authentication to Rust and only issues legacy compatibility JWT in HttpOnly cookie after explicit mapping + email/role/status match.
- `auth/me` validates canonical Rust session and clears legacy token cookie if compatibility mapping is no longer valid.
- Legacy registration returns 410; identity creation remains in Rust/PostgreSQL.

Confirmed residual:
- Legacy `POST /api/auth/logout` calls Rust logout fire-and-forget, ignores non-2xx responses and network errors, clears local cookies and always returns `success: true`. A failed server-side revocation can leave the canonical session active while the client believes it logged out. This is distinct from the BFF logout route, which returns non-success when Rust logout fails.
- `auth/permissions` obtains effective permissions from the legacy permission store after getAuthenticatedUser; preserve live-session checks and ensure legacy permission cache cannot override canonical Rust permissions.
- No dedicated auth route tests were found in the inspected API test directory.

Tests were not executed.
