# Phase 1B.3 — Project Membership Snapshot Fail-Closed

**Status:** IMPLEMENTED AND VALIDATED — native Rust/PostgreSQL CI passed  
**Branch:** `phase1b/auth-security-audit`

## Changes

- Removed `.unwrap_or_default()` from the project membership query during Rust session validation.
- Membership lookup errors now propagate as authentication/session-validation errors instead of silently constructing an empty project scope.
- The membership query now joins the project table and constrains membership to the authenticated user's company.
- Added unit tests for explicit project allow/deny behavior and empty-scope denial.
- Enabled the native PostgreSQL Rust validation workflow on `phase1b/**` branches.

## Commits

- `0d62edc` — fail closed on membership lookup errors and constrain company
- `643d265` — add project-scope semantics tests
- `deb3482` — enable Rust CI on Phase 1B branches

## Validation

The latest integrated Rust workflow [47763969322](https://github.com/alpamish/yakledger/actions/runs/47763969322) passed workspace checks, native PostgreSQL setup, SQLx migrations, and the full Rust workspace/integration test suite. Frontend validation also passed in [47766751115](https://github.com/alpamish/yakledger/actions/runs/47766751115).

## Scope limitation

This checkpoint hardens construction of the authenticated project-membership snapshot. It does **not** yet prove that every business route filters list queries and authorizes every direct-ID read/write. Those route-level controls were completed in Phase 1B.5 and are documented in `PHASE_1B_5_RUST_PROJECT_SCOPE_ROUTE_AUDIT.md`.

No local machine commands or production database operations were performed.
