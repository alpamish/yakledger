# Phase 1A.2 — Reproducible Native Rust Build

**Status:** Validation workflow created; first native CI run in progress  
**Branch:** `phase1a/engineering-foundations`  
**Scope:** Native Rust tooling only. Docker, containers, Compose, and container services are excluded.

## 1. Changes committed

1. Updated `backend/.gitignore` to stop ignoring `/Cargo.lock`. Rust application lockfiles can now be tracked.
2. Added `.github/workflows/rust-validation.yml`:
   - Runs on pushes to `phase1a/**` when backend files or this workflow change.
   - Runs for pull requests targeting `main-branch` when backend files or this workflow change.
   - Supports manual dispatch.
   - Uses GitHub-hosted `ubuntu-latest` directly; no container/service definitions.
   - Installs stable Rust, generates the workspace lockfile, runs Cargo metadata, workspace check, and workspace tests.
   - Uploads the generated lockfile as a short-lived artifact so it can be reviewed and committed after the build is validated.

## 2. First workflow execution

- Workflow: [Rust validation](https://github.com/alpamish/yakledger/actions/runs/47658678833)
- Run ID: `47658678833`
- Trigger: push to `phase1a/engineering-foundations`
- Observed status at report creation: `in_progress`
- Confirmed completed steps:
  - Checkout
  - Stable Rust toolchain installation
  - Toolchain version output
  - `cargo generate-lockfile`
  - `cargo metadata --format-version 1 --locked --no-deps`
- `cargo check --workspace --locked` had started and was still running.
- `cargo test --workspace --locked` and lockfile artifact upload had not started yet.

Therefore no build or test success is claimed in this report. The generated lockfile is not yet committed; it will be retrieved from the workflow artifact after successful completion, inspected, and committed.

## 3. Integration-test caveat

The accounting integration tests are designed to skip when no database URL is configured or when a configured database cannot be reached. They use transaction rollback for test isolation when PostgreSQL is available. The current native workflow does not provision PostgreSQL, because Docker and container services are out of scope. Consequently, a green `cargo test` run without a configured PostgreSQL URL would validate compilation and non-database tests, but would **not** prove that the accounting integration tests executed.

A separate native PostgreSQL test strategy is still required if CI is to execute those tests rather than report a skip.

## 4. Not yet done

- Wait for the first workflow to finish and inspect the actual check/test results.
- Retrieve and review the generated `backend/Cargo.lock` artifact, then commit it.
- Resolve any real compiler/test failures found by the run.
- Add frontend/Bun/TypeScript validation in a separate CI checkpoint.
- Define native PostgreSQL integration-test provisioning and make skipped integration tests visible in CI.

## 5. Next action

Resume by checking run `47658678833`. If successful, download and inspect the lockfile artifact and commit it. If failed, inspect the failing step and fix only evidenced issues. Do not mark Phase 1A.2 complete until the workflow result and lockfile are verified.

**Phase 1A remains in progress.** This is an interim execution record, not a completed build-validation certificate.
