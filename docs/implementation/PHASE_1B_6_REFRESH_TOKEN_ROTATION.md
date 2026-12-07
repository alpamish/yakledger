# Phase 1B.6 — Refresh-token rotation and session lifetime hardening

**Branch:** `phase1b/auth-security-audit`  
**Status:** Implemented and validated by Rust CI and frontend CI.  
**Scope:** YakLedger only. No YakAssist changes. No Docker or production deployment changes.

## Changes

### Independent access and refresh credentials

- Login and refresh now issue two independent 256-bit opaque tokens.
- `core.session.access_token_hash` stores the access-token digest.
- `core.session.token_hash` continues to store the refresh-token digest.
- Middleware validates only the configured access-cookie credential. A refresh token cannot be used as an access token, and vice versa.
- Access validation checks `access_expires_at`, session revocation, and active user status.
- The database enforces `access_expires_at <= expires_at`; configuration rejects an access lifetime longer than the refresh lifetime.

### Atomic refresh rotation

Refresh rotation is centralized in `yl_core::session::rotate_refresh_session`:

1. Resolve the immutable refresh family.
2. Acquire a PostgreSQL transaction-scoped advisory lock for that family.
3. Lock and re-check the presented refresh-session row.
4. Reject expired or disabled-user sessions.
5. If the token was already revoked, revoke every still-active session in the family and commit that reuse response.
6. Otherwise revoke the old row and insert the replacement access/refresh credentials in the same transaction.
7. Commit before returning the replacement cookies.

A failed replacement insert rolls back the old-token revocation. Concurrent requests are serialized; a second use of the same refresh token is treated as replay and revokes the family, including the first request's newly created child session.

### Cookie and BFF consistency

- Rust middleware reads `YL_SESSION_COOKIE` rather than a hard-coded `yl_at`.
- The Next.js BFF uses the same `YL_SESSION_COOKIE`, `YL_SESSION_TTL`, and `YL_REFRESH_TTL` configuration.
- The refresh cookie is scoped to `/api/bff`; the BFF forwards it only to Rust refresh and logout operations.
- The BFF preserves separate upstream `Set-Cookie` headers.
- Logout can revoke a session using the refresh credential even after the access cookie has expired.

### Database migrations

- `0017_session_access_expiry.sql`: adds and backfills server-side access expiry. Existing sessions receive a conservative maximum of 15 minutes from creation, capped by their refresh expiry.
- `0018_distinct_access_refresh_tokens.sql`: adds a separate access-token hash. Existing sessions retain their old token as both credentials until rotation or re-login.
- `0019_session_lifetime_invariant.sql`: enforces access expiry not later than refresh expiry.

## Regression coverage

The PostgreSQL integration suite `backend/crates/api/tests/session_expiry.rs` contains six database-backed tests:

1. Access and refresh credentials are distinct; only the access credential authenticates.
2. An expired access credential is rejected while the refresh session remains valid.
3. Disabling a user immediately invalidates their access credential.
4. Concurrent reuse produces one successful rotation, rejects the replay, and revokes the entire family.
5. Sequential refresh-token reuse revokes the entire family.
6. A replacement insert rejected by the access/refresh lifetime constraint rolls back the old-token revocation.

The suite uses the isolated PostgreSQL test database configured by Rust CI.

## Validation evidence

- Rust CI run **47685653996** passed, including workspace checks, PostgreSQL installation, isolated database creation, all SQLx migrations, and the full workspace test suite. The six auth integration tests all passed.
  - https://github.com/alpamish/yakledger/actions/runs/47685653996
- Frontend CI run **47684800838** passed application typecheck, test typecheck, and the full Vitest suite after the BFF cookie changes.
  - https://github.com/alpamish/yakledger/actions/runs/47766751115
- The final Rust CI run after the import-only cleanup also passed:
  - https://github.com/alpamish/yakledger/actions/runs/47763969322

## Deployment notes

- Set `YL_SESSION_COOKIE`, `YL_SESSION_TTL`, and `YL_REFRESH_TTL` consistently in both the Rust backend and Next.js server environment. If using the default cookie name, no custom value is required.
- Ensure `YL_SESSION_TTL <= YL_REFRESH_TTL`.
- Existing sessions are intentionally short-lived after migration. Existing refresh cookies from the previous `/api/v1/auth` path will not be sent to the new BFF path; affected users may need to sign in again.
- Configure secure cookies in production. No production secrets, environment variables, or deployment settings were changed by this checkpoint.

## Boundary

This completes the refresh-token rotation checkpoint. Phase 1B.5 project-scope route enforcement and database regression coverage are also closed under their documented fail-closed policy. Phase 1B as a whole is closed in the consolidated closure report. The branch `main-branch` remains untouched.



## Validation refresh — 2026-12-07

The latest integrated Rust CI run [47761811054](https://github.com/alpamish/yakledger/actions/runs/47761811054) passed the full workspace and PostgreSQL integration suite after the identity/permission bridge changes. The latest frontend CI run [47761962279](https://github.com/alpamish/yakledger/actions/runs/47761962279) passed application typecheck, test typecheck, and full Vitest after the BFF route/cookie updates.

The refresh-token design remains as documented above; no production environment or existing session data was changed.


## Final integrated validation — 2026-12-07

The latest integrated Rust run [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322) passed all six PostgreSQL-backed session-expiry/refresh-rotation tests, all SQLx migrations, and the complete Rust workspace test suite. The latest frontend run [47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115) passed the full Vitest suite and both TypeScript checks.
