# Phase 1A.2 — Reproducible Native Rust Build

**Status:** COMPLETE — native Rust workspace validation passed and `backend/Cargo.lock` is committed  
**Branch:** `phase1a/engineering-foundations`  
**Scope:** Native Rust tooling only. Docker, containers, Compose, and container services remain excluded.

## 1. Changes committed

1. Updated `backend/.gitignore` to stop ignoring `/Cargo.lock`.
2. Added `.github/workflows/rust-validation.yml`:
   - Pushes to `phase1a/**` when backend files or this workflow change.
   - Pull requests targeting `main-branch` with the same path filters.
   - Manual dispatch.
   - GitHub-hosted `ubuntu-latest` runner; no container/service definitions.
   - Stable Rust, lockfile generation, Cargo metadata, workspace check, and workspace tests.
3. Added workflow-side lockfile commit handling for the dedicated engineering branch.

## 2. Successful validation

- Successful Rust workflow: [run 47660040093](https://github.com/alpamish/yakledger/actions/runs/47660040093)
- Confirmed successful steps:
  - `cargo generate-lockfile`
  - `cargo metadata --format-version 1 --locked --no-deps`
  - `cargo check --workspace --locked`
  - `cargo test --workspace --locked`
  - Commit generated `backend/Cargo.lock`
  - Upload generated lockfile artifact
- Read-back verification confirms `backend/Cargo.lock` exists on this branch (76,763 bytes at inspection time).

The earlier run `47658678833` was an initial in-progress attempt and is not used as the completion evidence.

## 3. PostgreSQL integration-test caveat — addressed in Phase 1A.4

The original accounting integration tests skipped when PostgreSQL was absent or unreachable. The successful run above therefore established Rust build and workspace test success, but by itself did not prove that those database tests executed.

Phase 1A.4 now adds a native PostgreSQL CI setup, applies SQLx migrations, and sets `YL_TEST_DATABASE_REQUIRED=1` so the accounting integration tests fail instead of silently skipping when the database is unavailable. Its validation result is tracked separately in the Phase 1A.4 report.

## 4. Scope and limitations

- No Docker, containers, Compose, Kubernetes, or container CI were added.
- No production database was accessed.
- GitHub Actions performed the validation; no claim is made that these commands were run on the user's local machine.

**Phase 1A.2 is complete. Phase 1A remains in progress.**
