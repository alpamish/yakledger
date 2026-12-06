# Phase 1B.4 — BFF Route Boundary and Token Separation

**Status:** IMPLEMENTED — frontend CI pending  
**Branch:** `phase1b/auth-security-audit`

## Changes

- Rust opaque access sessions (`yl_at`) are forwarded only to Rust and are no longer passed to the legacy JWT verifier.
- Legacy Next.js API routes receive a Bearer token only when the separate `auth_token` JWT validates.
- Added `matchesRoutePrefix` to require exact route equality or a slash segment boundary.
- BFF Rust-prefix selection now uses segment-aware matching. Lookalike paths such as `/expenses-archive` are no longer routed as `/expenses`.
- Added tests for exact prefix, nested path, lookalike prefix rejection and missing leading slash normalization.

## Commits

- `2995e3e` — separate Rust session and legacy JWT handling
- `120cef5` — add segment-aware prefix matcher
- `f0159d4` — apply segment-aware matcher in BFF
- `cd2144b` — add route-boundary tests

## Validation

Frontend validation was triggered on this branch after the change:
https://github.com/alpamish/yakledger/actions/runs/47676748772

Do not close this checkpoint until the workflow passes all typechecks and Vitest.

## Remaining security work

This change only addresses BFF path classification and token separation. It does not prove all legacy routes have consistent authorization or all Rust operational routes enforce project scope.
