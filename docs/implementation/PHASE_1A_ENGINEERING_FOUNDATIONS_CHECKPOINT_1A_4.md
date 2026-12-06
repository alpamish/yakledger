# Phase 1A.4 — Required Native PostgreSQL Integration Tests

**Status:** IMPLEMENTED — validation rerun in progress  
**Branch:** `phase1a/engineering-foundations`  
**Scope:** Native PostgreSQL on the GitHub-hosted runner. No Docker, containers, Compose, or container services.

## 1. Problem addressed

The accounting integration tests previously returned successfully when PostgreSQL was missing or unreachable. That allowed `cargo test` to pass without executing the database-backed accounting tests.

## 2. Changes committed

1. Updated `backend/crates/accounting/tests/integration.rs`:
   - Added `YL_TEST_DATABASE_REQUIRED` enforcement.
   - When set to `1` or `true`, missing database configuration or a failed PostgreSQL connection now panics and fails the test rather than silently skipping.
   - Outside required mode, the existing developer-friendly skip behavior is preserved.
2. Added `backend/crates/db/src/bin/migrate.rs`:
   - Reads `DATABASE_URL`.
   - Uses the shared `yl_db::connect` and `yl_db::run_migrations` functions.
   - Applies the checked-in SQLx migrations from `backend/migrations`.
3. Added Tokio as a direct dependency of `yl-db` for the async migration command.
4. Updated `.github/workflows/rust-validation.yml`:
   - Installs PostgreSQL packages directly on the Ubuntu runner.
   - Starts the native PostgreSQL service.
   - Creates an isolated `yakledger_test` database.
   - Applies SQLx migrations through `cargo run -p yl-db --bin migrate --locked`.
   - Runs workspace tests with `YL_TEST_DATABASE_URL` and `YL_TEST_DATABASE_REQUIRED=1`.

## 3. Validation attempts

- First database-enabled attempt: [run 47674107251](https://github.com/alpamish/yakledger/actions/runs/47674107251)
  - Rust workspace check passed.
  - Native PostgreSQL installation and database creation passed.
  - Migration step failed because the workflow used the package name instead of the declared binary target name.
  - Corrected the workflow to invoke `--bin migrate`.
- Corrected validation attempt: [run 47674276296](https://github.com/alpamish/yakledger/actions/runs/47674276296)
  - At report creation, the run was still in progress at `cargo check --workspace --locked`.
  - Database migration and integration-test execution have not yet been confirmed.

## 4. Safety and scope

- The CI database is created on an ephemeral GitHub-hosted runner and is separate from any user or production database.
- Integration fixtures continue to use transaction rollback.
- The local developer behavior remains unchanged unless `YL_TEST_DATABASE_REQUIRED` is explicitly enabled.
- No Docker or container services were introduced.
- No production data was accessed.

## 5. Completion criteria

Do not mark this checkpoint complete until the corrected workflow confirms all of the following:
- Native PostgreSQL starts and the isolated test database is reachable.
- All backend SQLx migrations apply successfully.
- `cargo test --workspace --locked` succeeds with `YL_TEST_DATABASE_REQUIRED=1`, proving the accounting tests cannot silently skip.

**Phase 1A.4 is implemented but not yet validated. Phase 1A remains in progress.**
