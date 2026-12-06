# Phase 1A.1 — Database Crate Reconciliation

**Status:** Source reconstruction committed; runtime/build verification pending  
**Branch:** `phase1a/engineering-foundations`  
**Scope:** Restore the missing Rust database infrastructure crate only. Docker remains explicitly out of scope.

## 1. Evidence and diagnosis

The workspace manifest declares `crates/db` as a member. Both `yl-api` and `yl-worker` depend on it by path. The API binary, seed binary, and worker import two public functions:

- `connect(database_url, max_connections)`
- `run_migrations(pool, migrations_path)`

The API and worker construct the migration directory from `CARGO_MANIFEST_DIR` and pass it to the database helper. The rest of the backend uses SQLx PostgreSQL pools/connections directly; there is no evidence that the missing crate should own business queries or transaction abstractions.

The repository tree did not contain `backend/crates/db`. GitHub's path-specific commit listing for `backend/crates/db` returned no commits, and the available repository branches did not provide a recoverable implementation. The backend build guide nevertheless describes a `db` crate providing pool and SQLx migration infrastructure.

## 2. Implemented

Restored the smallest crate consistent with the actual call sites:

- `backend/crates/db/Cargo.toml`: package name `yl-db`; uses workspace `anyhow`, `sqlx`, and `tracing`.
- `backend/crates/db/src/lib.rs`:
  - `connect` builds a SQLx PostgreSQL pool using the configured maximum connection count.
  - Rejects a zero connection limit before attempting to create a pool.
  - `run_migrations` loads SQLx migrations from the caller-provided filesystem path and applies them to the supplied pool.
  - Adds unit tests for positive and zero connection-limit validation.

No API, worker, accounting, migration SQL, schema, frontend, or business behavior was changed. Existing call sites were left intact.

## 3. Commit record

- Manifest: `dd315683e34cd841ea90fcb64785f20a4977d9f6`
- Library implementation: `ca3793263530afcda69595aa1089aa38286cf8c5`
- Test cleanup/refinement: `79c7129504a9fc3ddcb1457e6c44cfd61c028f33`

Both restored files were fetched back from the target branch after writing. The manifest package name and the library exports match the existing workspace/dependency declarations and observed call sites.

## 4. Verification status and limitations

**Verified by source inspection / GitHub read-back:**
- Workspace member path now has a manifest and Rust library source.
- Package name matches the `yl-db` dependencies.
- SQLx is a workspace dependency with PostgreSQL and migration features enabled.
- The public function signatures match the API, seed, and worker call sites.
- Migration paths resolve to `backend/migrations` from the API and worker manifest directories.

**Not executed:**
- `cargo metadata`
- `cargo check --workspace`
- `cargo test --workspace`
- A live PostgreSQL connection or migration run
- Any frontend/Bun/TypeScript checks

The GitHub repository connector can inspect and commit source but does not provide a local Cargo/PostgreSQL execution environment. Therefore this checkpoint is a source-level repair, not a successful build or runtime certification.

## 5. Remaining engineering-foundation blockers

- `backend/Cargo.lock` is absent from the inspected branch tree and `backend/.gitignore` explicitly ignores `/Cargo.lock`. For a deployable Rust application workspace, lockfile generation and tracking should be addressed in the next checkpoint.
- No checked-in GitHub Actions workflow was found during Checkpoint 1. CI should be added after the workspace can be validated.
- Native PostgreSQL test provisioning and safe test-database isolation still need a documented, non-Docker workflow.

## 6. Next checkpoint — 1A.2

Establish reproducible native Rust dependency/build validation:
1. Correct the Cargo lockfile ignore policy and generate/commit the workspace lockfile using a real Cargo environment.
2. Run `cargo metadata --locked`, `cargo check --workspace --locked`, and `cargo test --workspace --locked`.
3. Fix only errors proven by those runs; do not make speculative API or migration changes.
4. Record toolchain versions and exact command results.
5. Then add native GitHub Actions CI for Rust and the existing Bun/TypeScript project checks, without Docker or container services.

**Phase 1A remains in progress.** This checkpoint does not establish production readiness.
