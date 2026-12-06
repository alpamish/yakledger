# Phase 0 — Backup, Recovery, Deployment, and Operational Reliability Audit (Checkpoint 8)

**Repository:** `alpamish/yakledger`  
**Audited application branch:** `main-branch`  
**Report branch:** `planning/master-development-plan`  
**Audit type:** Static source/configuration review  
**Execution:** No container build, deployment, backup, restore, migration, database connection, or test command was run.

## 1. Executive summary

YakLedger has meaningful operational groundwork, especially for the legacy SQLite deployment: an online SQLite snapshot implementation, compressed timestamped backups, manifests with SHA-256, integrity/foreign-key checks, retention rotation, a pre-restore guard backup, and a restore API restricted to administrators with password re-authentication.

The PostgreSQL/Rust operational path is materially less complete. The Rust backend build guide describes PostgreSQL as the active backend, and the Rust API and worker connect to PostgreSQL, but the shared TypeScript backup engine explicitly has no PostgreSQL implementation. The Rust worker's scheduled backup verification is a no-op placeholder. PostgreSQL backup and restore shell scripts exist, but their restore drill is not equivalent to a tested production recovery process.

The highest-priority findings are:

1. **P0 candidate — Docker build context excludes a required lockfile:** `.dockerignore` excludes `bun.lock`, while `Dockerfile` executes `COPY package.json bun.lock ./`. A standard Docker build using this context cannot copy the excluded lockfile.
2. **P1 — PostgreSQL backup is not implemented in the application backup engine:** `PostgresBackupSource.snapshotTo()` throws; `getBackupSource()` selects it whenever `DATABASE_URL` starts with `postgres`. The backup API and CLI therefore cannot produce PostgreSQL backups through this engine.
3. **P1 — No configured off-site backup or scheduled backup verification:** the uploader supports only local storage, and the Rust worker's backup verification job logs that no target is configured and skips. A host/disk loss can therefore destroy both the database and its local backups.
4. **P1 — PostgreSQL restore-drill fallback can report success despite SQL restore errors:** `db-restore.sh` uses `ON_ERROR_STOP=0` in its scratch-schema fallback and does not fail on individual restore SQL errors before printing a SCHEMA result.
5. **P1/P2 — Restore validation does not verify the recorded SHA-256 manifest:** the SQLite restore path decompresses and checks SQLite integrity/foreign keys, but does not compare the restored bytes against the manifest checksum.
6. **P1/P2 — Runtime deployment is incomplete for the hybrid stack:** the root Dockerfile builds and runs only the Next.js standalone application; it does not build/package the Rust API or worker. No checked-in Compose/Kubernetes/service deployment manifest or `.github` workflow directory was found in the inspected root.
7. **P2 — Production-safe defaults are not enforced consistently:** Rust config defaults `YL_COOKIE_SECURE` to false, uses a development PostgreSQL URL if `DATABASE_URL` is absent, and defaults public base URL to localhost. Next config has `typescript.ignoreBuildErrors: true`.
8. **P2 — Operational shutdown and health semantics need hardening:** the Rust worker aborts tasks immediately on Ctrl-C without waiting for graceful completion; the readiness endpoint returns a JSON body but does not set an unhealthy HTTP status when the database is unavailable.

This is a source audit, not proof that the deployment is currently exposed or that a restore has failed. Findings should be validated in a disposable environment before production changes.

## 2. Scope and evidence reviewed

### Root deployment and application
- `.dockerignore`
- `Dockerfile`
- `Caddyfile`
- `package.json`
- `next.config.ts`
- `src/lib/backup.ts`
- `scripts/backup.ts`
- `src/app/api/backup/route.ts`
- `scripts/db-integrity-check.ts`

### Rust/PostgreSQL backend
- `backend/BUILD.md`
- `backend/Cargo.toml`
- `backend/crates/api/src/main.rs`
- `backend/crates/api/src/app.rs`
- `backend/crates/api/src/routes/health.rs`
- `backend/crates/core/src/config.rs`
- `backend/crates/worker/src/main.rs`
- `backend/crates/worker/src/jobs.rs`
- `backend/scripts/db-backup.sh`
- `backend/scripts/db-restore.sh`
- `backend/scripts/db-restore-drill.sh`

The root GitHub contents listing did not contain a `.github` directory. Root listing also did not show a Docker Compose file or production orchestration manifest. This conclusion is limited to the inspected repository paths; deployment may be configured externally.

## 3. Findings

### OPS-01 — Docker build excludes the lockfile that the Dockerfile requires

**Severity:** P0 candidate — build/release blocker  
**Evidence:**
- `.dockerignore` contains `bun.lock`.
- `Dockerfile` contains `COPY package.json bun.lock ./` in both the `deps` and `builder` stages.

**Impact:** Docker removes ignored files from the build context. A normal `docker build` from the repository root cannot copy `bun.lock`, so the dependency stages are expected to fail with a missing source file. This was not build-tested.

**Required action:**
1. Stop excluding `bun.lock` from the Docker context, or deliberately change the Dockerfile to use a lockfile that is included.
2. Keep frozen-lockfile installation in CI and image builds.
3. Add a clean Docker build job to CI so the image is validated from a fresh checkout.

### OPS-02 — PostgreSQL backup is explicitly unimplemented in the application backup engine

**Severity:** P1 — PostgreSQL data protection gap  
**Evidence:**
- `src/lib/backup.ts` defines `PostgresBackupSource`, but `snapshotTo()` throws an error saying PostgreSQL backups are not implemented.
- `getBackupSource()` selects `PostgresBackupSource` whenever `DATABASE_URL` starts with `postgres`.
- `package.json` exposes `backup`, `backup:list`, and `backup:restore` scripts using `scripts/backup.ts`.
- `src/app/api/backup/route.ts` calls the same `createBackup`, `listBackups`, and `restoreBackup` engine.
- `backend/BUILD.md` describes PostgreSQL as the active Rust backend database.

**Impact:** When the application is configured for PostgreSQL, the shared backup API/CLI routes to a stub and fails to create a snapshot. The existence of the SQLite backup engine must not be interpreted as PostgreSQL backup coverage.

**Required action:**
1. Implement PostgreSQL backup/restore using a consistent `pg_dump`/restore workflow or a managed PostgreSQL backup service.
2. Use custom/directory format or another documented format appropriate for large databases and point-in-time recovery needs.
3. Include schema, data, sequences, extensions, roles/ownership policy, and migration metadata in the recovery design.
4. Make backup API/CLI behavior explicit by database type; fail visibly if a required backup target is not configured.
5. Add a clean-database restore test for the PostgreSQL path before describing it as supported.

### OPS-03 — Backups are local-only; off-site upload and worker verification are placeholders

**Severity:** P1 — disaster recovery  
**Evidence:**
- `createUploader()` in `src/lib/backup.ts` returns only `LocalUploader`; the configured `BACKUP_REMOTE` does not select an implemented remote provider.
- `LocalUploader` has no `upload` method, so the optional upload block does nothing.
- `backend/crates/worker/src/jobs.rs::run_backup_verification` logs that no backup target is configured and skips.
- The worker scheduler invokes backup verification periodically, but it does not create backups or verify a remote copy.
- `backend/scripts/db-backup.sh` writes a local SQL dump under `backend/var/backups`.

**Impact:** Backups stored on the same host or disk as the database do not protect against host loss, filesystem corruption, ransomware, or destructive operator error. A scheduled "verification" log message is not evidence that a backup exists or can be restored.

**Required action:**
1. Configure encrypted off-site storage in a separate account/region/failure domain.
2. Upload the backup and manifest, verify remote object size/checksum, and alert on missing/late backups.
3. Set a backup schedule with explicit RPO targets and retention tiers.
4. Keep at least one immutable or object-locked recovery copy.
5. Make the worker verify actual backup metadata and perform periodic restore verification rather than logging a placeholder.
6. Alert on backup failure, missing backup, checksum mismatch, and retention/remote upload failure.

### OPS-04 — PostgreSQL restore fallback can mask SQL restore failures

**Severity:** P1 — restore confidence gap  
**Evidence:**
- `backend/scripts/db-restore.sh` prefers a scratch database when `createdb` is permitted.
- If `createdb` is unavailable, it creates scratch schemas and pipes transformed SQL into `psql --variable=ON_ERROR_STOP=0`.
- The fallback then prints `SCHEMA:<scratch>=<source>` and exits successfully without checking the restore command's SQL errors.
- `backend/scripts/db-restore-drill.sh` interprets those SCHEMA lines as successful restore targets and compares row counts for a hard-coded table list.

**Impact:** In fallback mode, one or more failed DDL/data statements can be followed by a success-looking schema marker. Row-count checks over a selected table list do not prove that indexes, constraints, triggers, sequences, grants, functions, or all tables were restored correctly.

**Required action:**
1. Use `ON_ERROR_STOP=1` and fail immediately on any SQL restore error.
2. Capture and validate the restore process exit status before printing a successful target marker.
3. Prefer a separate disposable database for restore drills; if schema fallback is retained, validate every object type and dependencies.
4. Compare all table row counts plus schema/object definitions, sequences, constraints, indexes, and critical business totals.
5. Make cleanup trap-safe and ensure failed drills preserve logs and do not report PASS.

### OPS-05 — SQLite restore does not verify the stored SHA-256 manifest

**Severity:** P1/P2 — backup authenticity/integrity validation  
**Evidence:**
- `createBackup()` computes SHA-256 over the raw SQLite database and stores it in the manifest.
- `restoreBackup()` decompresses the selected gzip file and calls `verifyDatabase()` for SQLite integrity and foreign-key checks.
- The restore path does not load the backup manifest, compute SHA-256 for the restored bytes, or compare it to `manifest.sha256`.

**Impact:** SQLite structural checks catch many corruptions, but they do not establish that the selected backup matches the exact snapshot described by its manifest. The checksum is generated but not used as a restore acceptance condition.

**Required action:**
1. Resolve the manifest paired with the selected backup and validate its name, kind, size, and SHA-256.
2. Compute the checksum of the decompressed database and reject a mismatch before touching the live database.
3. Verify the manifest itself is protected against tampering (e.g. signed manifest or authenticated remote object metadata).
4. Add tests for truncated gzip, modified bytes, wrong manifest, missing manifest, and valid restore.

### OPS-06 — SQLite restore has an incomplete post-swap failure recovery path

**Severity:** P1/P2 — restore availability and recovery  
**Evidence:**
- `restoreBackup()` creates a guard backup and validates the decompressed candidate before swap.
- It calls `beforeSwap`, deletes existing `-wal` and `-shm` files, copies to a `.restore.part` path, and renames the candidate into place.
- It calls `afterSwap`, then returns `liveVerified`; it does not throw if that post-swap report has `ok: false`.
- If `afterSwap` fails, the function exits before returning a recovery instruction or automatically restoring the guard copy.
- The API route reconnects Prisma in `afterSwap`, but does not inspect `liveVerified.ok` before returning `success: true`.

**Impact:** A backup can pass pre-swap checks but still fail to become a usable live database due to filesystem, permission, reconnect, or runtime issues. The endpoint may return success with a failed live verification report, or an exception after swap can leave the app disconnected with the old database only preserved as a guard backup.

**Required action:**
1. Treat post-swap verification and reconnection as mandatory acceptance gates.
2. Return success only when both verification and application reconnection succeed.
3. On failure, preserve the failed candidate and provide a documented, automated rollback to the guard snapshot where safe.
4. Do not delete WAL/SHM or swap files until all app processes are stopped or all database connections are known to be closed.
5. Add a maintenance-mode/restore lock so no concurrent writes or second restore can race the swap.

### OPS-07 — Restore file selection is not constrained to the configured backup directory

**Severity:** P2 — administrative file-boundary hardening  
**Evidence:**
- The backup API requires an authenticated admin and password re-authentication for restore.
- The route passes `body.file` to `restoreBackup()`.
- `restoreBackup()` accepts the supplied string directly if `existsSync(backupFile)` is true; otherwise it joins it to the configured backup directory. It does not require the resolved path to remain inside that directory or require a manifest-listed backup.

**Impact:** A fully authorized administrator can select an arbitrary existing local file path as a restore source, rather than only a managed backup. This broadens the file-selection boundary unnecessarily and increases the impact of a compromised admin session.

**Required action:**
1. Accept only a backup identifier/name, never an arbitrary absolute path.
2. Resolve and canonicalize the candidate path and assert it remains inside `backupDir()`.
3. Require a matching manifest and supported backup kind.
4. Keep admin authorization and password re-authentication; log the actor, backup ID, reason, and outcome.

### OPS-08 — The PostgreSQL backup scripts are not yet a production-grade recovery service

**Severity:** P1/P2 — operational completeness  
**Evidence:**
- `db-backup.sh` runs a local plain-format `pg_dump` with no checksum manifest, compression, retention, remote upload, or backup verification step.
- `db-restore.sh` parses connection details from `DATABASE_URL` using shell string slicing rather than a robust URI parser; encoded credentials, IPv6, query parameters, or nonstandard connection options may not be handled correctly.
- The scratch-schema fallback writes temporary dumps to the fixed path `/tmp/opencode/_restore_<schema>.sql`, assumes that directory exists, and uses broad text substitution to remap schema names.
- The restore drill checks row counts for a predefined subset/list of tables; it does not compare all objects or verify a production-like application boot and financial workflows.

**Impact:** The scripts are useful development/verification tools, but should not be treated as a complete, reliable, secure production disaster-recovery mechanism.

**Required action:**
1. Prefer `pg_dump --format=custom` or managed PostgreSQL backups with WAL/PITR support.
2. Use robust connection handling without logging credentials; avoid hand-parsing arbitrary database URLs.
3. Use unique temporary directories with restrictive permissions and guaranteed cleanup.
4. Make restore fail on any SQL error and preserve a full restore log.
5. Add checksum, encryption, off-site copy, retention, and alerting.
6. Test restore into a fresh isolated PostgreSQL instance and run application-level verification, including trial balance, balance sheet, contractor balances, payroll totals, and inventory quantities.

### OPS-09 — Root Docker image does not package the Rust API or worker

**Severity:** P1/P2 — hybrid deployment gap  
**Evidence:**
- Root `Dockerfile` builds Next.js standalone output and runs `bun server.js`.
- It does not build any Rust workspace binary.
- The Rust API and worker are separate binaries described in `backend/BUILD.md`.
- No root Compose or orchestrator manifest was present in the inspected root listing to define the API/worker services, dependencies, health checks, and shared configuration.

**Impact:** The root Docker image alone deploys only the Next.js application. A production hybrid deployment also needs the Rust API and worker, a PostgreSQL service/managed database, correct service URLs, persistent storage where applicable, startup ordering, and independent health/restart policies.

**Required action:**
1. Define separate immutable images for Next.js, Rust API, and worker (or a deliberately designed multi-stage image with separate targets).
2. Define the complete deployment topology and secrets/configuration contract.
3. Add health checks, restart policies, resource limits, graceful shutdown, and explicit dependency readiness.
4. Keep database backups outside ephemeral container filesystems.

### OPS-10 — Production defaults can silently select insecure or incorrect configuration

**Severity:** P2 — production configuration hardening  
**Evidence:**
- `backend/crates/core/src/config.rs` defaults `DATABASE_URL` to `postgresql://yl:yl@localhost:5432/yl`.
- It defaults `PUBLIC_BASE_URL` to `http://localhost:8080`.
- `YL_COOKIE_SECURE` defaults to false unless explicitly set to `1` or `true`.
- The config validator checks for empty URL/zero TTL but does not require production-specific secure cookie, HTTPS public URL, or an explicit production database URL.
- `next.config.ts` sets `typescript.ignoreBuildErrors: true`.
- `Dockerfile` uses `oven/bun:latest`, not a pinned runtime image version.

**Impact:** A production deployment with incomplete environment injection can start with development-like settings. TypeScript errors can be ignored during a production build, and the mutable `latest` base image makes builds less reproducible.

**Required action:**
1. Require explicit production `DATABASE_URL`, `PUBLIC_BASE_URL`, and secure-cookie configuration.
2. Fail startup if production is configured with insecure cookie settings or a localhost public URL.
3. Remove `typescript.ignoreBuildErrors` after fixing the existing type errors; make typecheck a required CI gate.
4. Pin Bun/base image versions and keep dependency lockfiles in the Docker build context.
5. Keep secrets out of images, logs, repository files, and backup manifests.

### OPS-11 — Health checks and worker shutdown need production semantics

**Severity:** P2 — service orchestration reliability  
**Evidence:**
- `/health/live` always returns `{"status":"ok"}`, which is suitable as a liveness probe.
- `/health/ready` checks PostgreSQL but returns JSON without explicitly setting a non-2xx status when the database is unavailable.
- `/health` similarly reports a degraded JSON body but does not set a failure HTTP status.
- `backend/crates/worker/src/main.rs` aborts the outbox and scheduler tasks immediately after Ctrl-C instead of signalling cancellation and awaiting task completion.
- Worker comments explicitly state abort handles are not used for graceful shutdown.

**Impact:** Some orchestrators may treat a database-disconnected readiness endpoint as healthy if they rely on HTTP status. Abrupt worker cancellation can interrupt in-flight processing and complicate shutdown/restart behavior.

**Required action:**
1. Return 503 from readiness when required dependencies are unavailable; keep liveness independent of dependency checks.
2. Add shutdown signalling, stop claiming new jobs, allow in-flight transactions to complete within a deadline, then close the pool.
3. Expose worker health and queue age/poisoned-event metrics.
4. Configure orchestrator probes to use the correct liveness/readiness endpoints.

### OPS-12 — CI/deployment automation is not visible in the inspected repository

**Severity:** P2 — release assurance  
**Evidence:**
- Root `.github` directory lookup returned 404 on `main-branch`.
- No root deployment orchestration manifest appeared in the inspected root contents.
- `package.json` exposes build/lint/test/type scripts, but no checked-in workflow was found to enforce them.

**Impact:** A clean checkout may not automatically validate TypeScript, tests, Rust workspace compilation, Docker build, migration compatibility, or restore drills before release. Automation may exist externally, so this is a repository-evidence gap rather than proof that no CI runs anywhere.

**Required action:**
1. Add CI for frozen Bun install, lint, typecheck, unit/integration tests, Rust metadata/check/test, and Docker build.
2. Add disposable PostgreSQL migration and restore-drill jobs.
3. Add deployment gates for backup freshness and migration success.
4. Keep production secrets in the deployment platform's secret manager, not CI logs or committed files.

## 4. Positive foundations to preserve

- SQLite backup uses the database's online backup API rather than copying a live database file directly.
- SQLite backups are gzip-compressed and published using temporary files and rename operations.
- A manifest records SHA-256, sizes, creation time, database version, row counts, and reason.
- SQLite backup verification checks both `PRAGMA integrity_check` and `PRAGMA foreign_key_check`.
- Retention is configurable by daily, weekly, and monthly tiers.
- SQLite restore creates a pre-restore guard backup and verifies the candidate before swapping it into place.
- The admin backup API requires admin authorization; restore additionally requires password re-authentication.
- PostgreSQL backup and restore shell scripts and a restore-drill script are present.
- Rust API has separate liveness and readiness endpoints.
- Rust API and worker both run migrations at startup and fail startup if migration execution returns an error.
- The worker includes reconciliation verification and an outbox consumer structure.

These foundations are valuable, but they do not yet establish a tested production RPO/RTO.

## 5. Prioritized remediation order

| Priority | Work item | Reason |
|---|---|---|
| P0 candidate | Fix Docker lockfile exclusion | Likely prevents standard container build |
| P1 | Implement PostgreSQL backup and restore | Protects the Rust operational database |
| P1 | Add encrypted off-site backups and real verification | Protects against host/disk loss |
| P1 | Make PostgreSQL restore drills fail closed | Prevent false-positive recovery claims |
| P1 | Verify manifest checksum and post-swap SQLite recovery | Strengthens restore acceptance |
| P1/P2 | Define complete Next.js + Rust API + worker deployment | Ensures the hybrid app can run coherently |
| P2 | Enforce production configuration and pinned images | Reduces insecure/mutable deployment defaults |
| P2 | Improve readiness status and graceful worker shutdown | Reliable orchestration and recovery |
| P2 | Add CI/release gates | Prevent regressions and untested releases |

## 6. Recommended recovery standard

Before production use, define and test:

- **RPO (Recovery Point Objective):** maximum acceptable data loss, expressed in time.
- **RTO (Recovery Time Objective):** maximum acceptable time to restore service.
- Backup frequency and retention consistent with those objectives.
- Encrypted off-site copies in a separate failure domain.
- Immutable/audited restore points.
- A restore drill into a clean isolated PostgreSQL environment.
- Post-restore checks of schema/migration versions, critical table counts, financial balances, payroll totals, contractor liabilities, and stock balances.
- A documented operator runbook with stop-writes/maintenance mode, restore, verification, rollback, and service-resume steps.

Do not claim an RPO/RTO is met solely because a dump file was created or a row-count script completed.

## 7. Audit limitations

- Static review only; no Docker build, app build, CI run, PostgreSQL connection, backup, restore, or restore drill was executed.
- No production server, hosting provider, DNS/TLS termination, external scheduler, or cloud backup configuration was accessible through the repository.
- The absence of `.github` and root orchestration files is based on the GitHub contents listing for `main-branch`; external deployment automation may exist.
- Some backup concerns are conditional on the actual runtime database URL and deployment topology.
- The SQLite and PostgreSQL recovery paths are distinct; success of one must not be generalized to the other.
- No application source or production data was modified.

## 8. Checkpoint conclusion

**SQLite recovery groundwork exists; PostgreSQL disaster recovery and complete hybrid deployment are not yet demonstrated as production-ready.**

The next implementation work should begin with the Docker lockfile issue and an explicit deployment topology, then establish PostgreSQL backup/restore with off-site storage and a fail-closed restore drill. Only after those are proven should the project claim tested recovery objectives.
