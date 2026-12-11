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
