# Phase 1B.2 — Legacy JWT Secret Hardening

**Status:** IMPLEMENTED — frontend CI validation pending  
**Branch:** `phase1b/auth-security-audit`  
**Scope:** Remove the hard-coded JWT fallback, enforce minimum secret configuration, and keep Rust opaque sessions separate from legacy JWT verification.

## Changes

1. `src/lib/auth.ts`
   - Removed the repository-known `yakhshi-ledger-secret-key-2024` fallback.
   - Added lazy `JWT_SECRET` validation requiring at least 32 characters.
   - Signing and verification both use the same validated secret.
   - Verification is restricted to HS256, the algorithm used by the existing signer.
   - Missing or short configuration throws rather than silently using a known key.

2. `tests/lib/auth.test.ts`
   - Added coverage for missing and short secrets.
   - Added a regression test proving a token signed with the historical fallback is rejected.
   - Retained normal signing, tamper, malformed-token, password and header tests.

3. `vitest.config.ts`
   - Updated the disposable test environment's JWT secret to a value meeting the new minimum.

4. `src/app/api/bff/[...path]/route.ts`
   - Rust `yl_at` opaque session tokens are no longer passed to the legacy JWT verifier.
   - Rust routes forward the access cookie to Rust.
   - Legacy routes validate the separate `auth_token` cookie and forward it as Bearer auth only when valid.

5. `.github/workflows/frontend-validation.yml`
   - Enabled the existing native frontend validation workflow for `phase1b/**` branches.

## Commits

- `4216cd8` — remove JWT fallback and validate secret
- `a893d97` — add JWT hardening regression tests
- `603f3eb` — strengthen test-only JWT secret
- `2995e3e` — separate Rust session and legacy JWT handling in BFF
- `33475b9` — run frontend validation on Phase 1B branches

## Deployment and compatibility warning

Before deploying this change, configure a unique, high-entropy `JWT_SECRET` of at least 32 characters in the application environment. Do not use the historical fallback value.

Legacy JWTs signed with the historical fallback will no longer verify. Users may need to sign in again. This is intentional; retaining the known fallback as a compatibility key would preserve the vulnerability. Confirm the production secret configuration and plan the cutover before rollout.

Rust opaque session cookies remain a separate authentication mechanism and are not signed or verified with `JWT_SECRET`.

## Validation

The frontend GitHub Actions workflow was triggered for commit `33475b9`:
https://github.com/alpamish/yakledger/actions/runs/47675451062

At report creation, dependency installation was still running. This checkpoint must not be marked validated until Prisma generation, application typecheck, test typecheck and the Vitest suite all pass. No local machine commands were run.

## Out of scope

- Project-scope authorization across Rust operational routes.
- Rust session refresh/rotation and cookie lifecycle.
- BFF route-prefix segment-boundary matching.
- Production secret provisioning and actual deployment.
