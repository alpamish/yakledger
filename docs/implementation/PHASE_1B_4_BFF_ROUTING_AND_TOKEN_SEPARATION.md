# Phase 1B.4 — BFF Route Boundary and Token Separation

**Status:** IMPLEMENTED AND VALIDATED — latest frontend CI passed  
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

Latest integrated frontend validation passed: [run 47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115), including application/test typechecks and the full Vitest suite.

## Remaining security work

This change only addresses BFF path classification and token separation. It does not prove all legacy routes have consistent authorization or all Rust operational routes enforce project scope.



## Implementation update — 2026-12-07

The BFF routing table now includes the migrated Rust modules: accounts, assets, claims, company, contractors, expenses, inventory, journals, payments, payroll, procurement, projects, reports, wallets, and the existing auth/employee/settings modules. Segment-boundary matching remains in place, so adding a prefix does not reintroduce lookalike route matching.

The BFF also preserves the separate Rust access/refresh cookies and the legacy JWT boundary:
- Rust opaque access and refresh credentials are forwarded only to Rust.
- Refresh credentials are forwarded only for Rust refresh and logout operations.
- Legacy JWTs are forwarded only to legacy Next.js endpoints after HS256 verification.
- Legacy JWTs are issued only for explicitly linked identities whose Prisma role matches the canonical Rust role.

Latest frontend validation: [run 47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115) passed application typecheck, test typecheck, and full Vitest.

This update closes the previously pending frontend validation for Phase 1B.4. It does not certify every legacy API route or close Phase 1B as a whole.
