# Phase 1A — Engineering Foundations: Checkpoint 1

**Repository:** `alpamish/yakledger`  
**Baseline branch:** `main-branch`  
**Working branch:** `phase1a/engineering-foundations`  
**Checkpoint:** 1 — repository/build reproducibility assessment  
**Scope:** native Bun/TypeScript and Rust workspace only  
**Explicit exclusion:** Docker, containers, Dockerfiles, Compose, Kubernetes and container CI  
**Execution:** GitHub source inspection only; no local commands, dependency installation, build, typecheck, tests or database operations were run.

---

## 1. Checkpoint result

Phase 1A has started. This checkpoint establishes the source-level engineering baseline and creates an isolated working branch for the remaining Phase 1A tasks.

**No application source was changed in this checkpoint.** The repository needs a small amount of structural reconciliation before safe build/test gates can be implemented.

The working branch was created from `main-branch`:

`phase1a/engineering-foundations`

The existing planning and Phase 0 audit branch remains separate.

---

## 2. Confirmed findings

### ENG-01 — Rust workspace references a database crate absent from the repository tree

**Priority:** P0 candidate — Rust workspace build blocker  
**Evidence:**
- `backend/Cargo.toml` declares workspace member `crates/db`.
- `backend/crates` contains `accounting`, `api`, `core`, `domain`, and `worker`; no `db` directory is present.
- `backend/crates/api/Cargo.toml` declares `yl-db = { path = "../db" }`.
- `backend/crates/worker/Cargo.toml` declares the same missing path dependency.
- `backend/BUILD.md` describes a `db` crate responsible for pool, transactions and SQLx migrations.

**Impact:** Cargo cannot resolve the declared workspace member/path dependency from the inspected repository tree. The BUILD.md statement that `cargo build` is clean is not consistent with the current checked-in tree as inspected.

**Required action before code changes:**
1. Inspect all tracked source and Git history/branches for the intended database crate implementation.
2. Determine whether it was accidentally omitted, renamed, or its functionality was moved into another crate.
3. Recover the intended implementation if source evidence exists; otherwise design the smallest explicit `yl-db` crate from actual call sites and migration ownership.
4. Do not remove the workspace member or API/worker dependencies merely to silence Cargo. They represent required database functionality.
5. Run `cargo metadata --no-deps`, then `cargo check --workspace`, followed by focused tests in a local environment once the crate is reconciled.

**Status:** Confirmed repository-tree inconsistency; runtime/build failure not executed in this checkpoint.

### ENG-02 — Rust Cargo.lock is excluded from version control

**Priority:** P1 — dependency reproducibility  
**Evidence:**
- `backend/.gitignore` contains `/Cargo.lock`.
- The inspected `backend` root has no committed `Cargo.lock`.
- The workspace builds executable binaries (`yl-api`, `yl-worker`), not only reusable published libraries.

**Impact:** Rust dependency resolution can drift between developer machines and CI, making builds less reproducible and potentially changing transitive dependencies without a reviewed commit.

**Required action:**
1. Remove the Cargo.lock ignore rule for this binary workspace.
2. Generate the lockfile using the agreed Rust toolchain after workspace structure is valid.
3. Commit `backend/Cargo.lock`.
4. Use `cargo build --locked` and `cargo test --locked` in the documented verification workflow.
5. Record the Rust toolchain version (prefer a committed `rust-toolchain.toml` only after choosing the supported version).

**Status:** Confirmed from tracked ignore/configuration and directory listing; no lockfile generation was run.

### ENG-03 — Application TypeScript typecheck is not a named package gate

**Priority:** P1 — quality gate gap  
**Evidence:**
- Root `package.json` defines `test:types` for `tests/tsconfig.json`, but no root application `typecheck` script.
- `tsconfig.json` has strict mode enabled and excludes `tests`.
- `next.config.ts` sets `typescript.ignoreBuildErrors: true`.
- `backend/BUILD.md` documents a manual `bunx tsc -p tsconfig.json --noEmit` command.

**Impact:** Application typechecking is not represented as a first-class standard command, and the Next.js production build is configured to ignore TypeScript build errors. A successful Next.js build therefore cannot be treated as evidence that application TypeScript is clean.

**Required action:**
1. Add a named script such as `typecheck: bunx tsc -p tsconfig.json --noEmit`.
2. Keep `test:types` separate because test files use a different TypeScript configuration.
3. Run the application typecheck and record all current errors before changing the build gate.
4. Fix errors in small, scoped groups; do not disable strict checks or widen exclusions to get a green result.
5. Only remove `ignoreBuildErrors` after the baseline is clean and verified.

**Status:** Confirmed configuration gap; typecheck was not executed.

### ENG-04 — Bun lockfile is present and should be retained

**Priority:** Positive baseline  
**Evidence:**
- Root `bun.lock` exists on `main-branch`.
- Root `package.json` declares the project dependencies.

**Decision:** Keep Bun as the frontend package manager and preserve the existing lockfile. Do not regenerate or replace it as part of this checkpoint. Use frozen-lockfile installation in the eventual documented clean-checkout workflow.

### ENG-05 — No checked-in GitHub Actions workflow was found in the inspected path

**Priority:** P1 — automation gap  
**Evidence:** The GitHub contents lookup for `.github/workflows` on `main-branch` returned not found.

**Impact:** There is no repository workflow evidence from this path that required frontend and Rust quality gates are automated. External CI may exist, so absence of a checked-in workflow does not prove no CI is configured elsewhere.

**Required action:** Add a minimal native-toolchain CI workflow after the commands and isolated database test contract are established. It should run Bun install/typecheck/tests/build and Rust formatting/check/tests using locked dependencies. No Docker build or container job is to be added.

**Status:** No checked-in workflow directory found at the inspected path; external CI not assessed.

---

## 3. Native development policy for this project

The Phase 1A implementation will use the following policy:

- Frontend package manager: Bun, using the committed `bun.lock`.
- Backend: Cargo workspace, with committed `Cargo.lock` and a documented Rust toolchain.
- Local development and CI use native Bun, Node-compatible tooling, Rust/Cargo and PostgreSQL where required.
- Database integration tests must use an explicitly configured disposable test database.
- No test may reset, migrate destructively, seed, or delete data from a production or ordinary developer database.
- CI must report skipped tests explicitly and fail when a required integration test is skipped.
- No Docker, container images, Dockerfiles, Compose, Kubernetes or container workflows are part of Phase 1A.

---

## 4. Phase 1A task sequence

| Task | Priority | Work | Acceptance evidence |
|---|---:|---|---|
| 1A.1 | P0 | Reconcile missing `yl-db` crate from actual source/call sites | Cargo workspace metadata and check resolve |
| 1A.2 | P1 | Commit Rust lockfile and pin/document toolchain | `cargo build --locked` succeeds |
| 1A.3 | P1 | Add application typecheck script and establish error baseline | Named typecheck command and recorded result |
| 1A.4 | P1 | Fix application type errors without weakening strictness | Typecheck passes |
| 1A.5 | P1 | Establish frontend test and test-typecheck gates | Vitest and test typecheck evidence |
| 1A.6 | P1 | Establish safe PostgreSQL integration-test configuration | Tests reject unsafe/missing DB target; isolated target verified |
| 1A.7 | P1 | Add native GitHub Actions checks | Workflow runs Bun and Cargo gates; no Docker |
| 1A.8 | P1 | Record clean baseline | Exact commit, tool versions, commands, pass/fail/skip results |

Tasks are sequential where dependencies require it. Do not create a workflow that claims a green baseline before its commands have been validated locally or in a controlled CI run.

---

## 5. Immediate next checkpoint: 1A.1 — database crate reconciliation

The next code checkpoint should be limited to the missing `yl-db` crate.

Before creating or modifying files:
1. Inspect the complete call sites for `yl_db` imports and APIs.
2. Inspect the migration files and startup migration invocation in API and worker.
3. Search repository history/branches for an earlier `crates/db` implementation.
4. Produce a minimal file-level plan that preserves transaction boundaries, pool configuration, migration source and error handling.
5. Implement only the required database crate or restore the correct source.
6. Run Cargo metadata/check and relevant tests when an execution environment is available.
7. Review the full diff and commit this task independently.

If source history reveals that the missing crate exists on another branch or commit, recover that exact implementation rather than re-creating it from assumptions.

---

## 6. Verification record and limitations

| Check | Result |
|---|---|
| GitHub source inspection | Completed |
| Rust workspace directory listing | Completed |
| Cargo manifest and path dependency review | Completed |
| Cargo metadata/build/tests | Not run |
| Bun lockfile presence | Confirmed |
| TypeScript typecheck | Not run |
| Vitest / test typecheck | Not run |
| PostgreSQL integration tests | Not run |
| GitHub Actions workflow execution | Not run |
| Docker/container work | Explicitly excluded |

The GitHub connector provides repository file access and commits; it does not provide a local shell in which to run Cargo, Bun, TypeScript or PostgreSQL commands. A source-only inspection must not be presented as a successful build/test result.

---

## 7. Checkpoint decision

**Phase 1A: IN PROGRESS.**

**Checkpoint 1: COMPLETE — native engineering baseline inspected and blockers recorded.**

**Next:** 1A.1 — reconcile the missing `yl-db` crate.

No application source files were modified. The working branch is isolated from `main-branch`. No Docker-related work is authorized or planned in this phase.
