# Phase 1D — Backup, Recovery, and Deployment Readiness Audit

| Field | Value |
|---|---|
| Branch | `phase1c/financial-data-integrity` (audit baseline) |
| Scope | Backup, restore, disaster recovery, release/deployment operations |
| Safety | No production database access, writes, restores, or deployment |
| Runtime constraint | Native services and PostgreSQL tools only; no Docker/container dependency |
| Status | Backup/recovery code and CI validation implemented; production operations remain gated by explicit recovery-policy decisions |

## 1. Purpose and boundaries

Phase 1D follows financial-integrity closure. It must make both active database paths recoverable, prove restores on isolated copies, and document a safe deployment/rollback procedure. It is not permission to deploy, change production secrets, restore a live database, or merge PR #1.

YakLedger currently has two database tracks that must not be conflated:

1. **Legacy Next.js / Prisma SQLite** — `prisma/schema.prisma`, `DATABASE_URL=file:...`, with the existing admin backup API and `scripts/backup.ts`.
2. **Rust backend PostgreSQL** — `backend` SQLx migrations and API, with PostgreSQL connection configuration and shell backup/restore scripts. The separate Prisma PostgreSQL schema uses `PG_DATABASE_URL` / `PG_DIRECT_URL`.

The backup policy and evidence must identify which store is being protected. A successful SQLite backup is not evidence that the Rust PostgreSQL database is backed up.

## 2. Existing implementation inventory

> This section records the pre-implementation baseline and its findings. Remediation and current evidence are recorded in §7; do not interpret the historical gap list below as the current branch state.

### 2.1 SQLite backup path

- `src/lib/backup.ts` uses better-sqlite3's online backup API, gzip, SHA-256 manifest, SQLite integrity and foreign-key checks, atomic file renames, and tiered retention.
- `src/app/api/backup/route.ts` restricts operations to admins and requires password re-authentication for API restore.
- `scripts/backup.ts` supports create/list/restore and an interactive destructive-operation confirmation.
- Tests exist in `tests/lib/backup.test.ts` and `tests/api/backup.test.ts`.

Confirmed gaps:
- `PostgresBackupSource` is a stub, but `getBackupSource` routes to it whenever `DATABASE_URL` begins with `postgres`. The common backup API/CLI therefore cannot back up the Rust PostgreSQL database.
- Restore does not verify the manifest SHA-256 against the decompressed database before restore.
- Restore accepts an existing arbitrary path, rather than restricting a supplied backup name to the configured backup directory.
- The retention filename parser expects a hyphen after the day, while generated filenames use an underscore. Daily/weekly/monthly tier classification therefore does not work as intended.
- The manifest row-count inventory is a legacy allowlist and does not cover newer tables. SQLite integrity checks still cover the database file, but the manifest's row-count evidence is incomplete.
- CLI restore password re-authentication is optional. With `--yes`, a restore can proceed without the optional password check.
- Restore verifies the staged database, but a failed post-swap reconnect or failed live verification does not automatically restore the guard backup.
- The configured uploader is local-only; no offsite copy is implemented. The local backup directory is gitignored, but filesystem permissions and encryption policy are not enforced by the engine.
- The backup implementation reads the entire SQLite database into memory to gzip/hash it; large-database behavior needs a streaming or measured-size decision.

### 2.2 PostgreSQL backup path

- `backend/scripts/db-backup.sh` creates a timestamped plain-SQL `pg_dump`.
- `backend/scripts/db-restore.sh` prefers a scratch database, but falls back to scratch schemas if `createdb` is unavailable.
- `backend/scripts/db-restore-drill.sh` attempts a restore drill and compares a hardcoded table list by row count.

Confirmed gaps:
- Connection details are parsed manually from `DATABASE_URL`; query parameters, percent-encoded credentials, and IPv6 hosts are not handled robustly.
- The scratch-schema fallback remaps SQL with `sed`, writes to a hardcoded `/tmp/opencode` path, and runs `psql` with `ON_ERROR_STOP=0`. It can continue after restore errors and is not a trustworthy recovery path.
- The restore drill uses a fixed table list that omits new financial tables, including employee-advance allocations, employee loans/repayments, attendance records, and payroll-payment allocations.
- The drill treats source-table query errors as "not present" and skips them, which can turn permission/query failures into false confidence.
- Row counts alone do not prove schema, constraints, journal integrity, financial balances, or application readiness.
- PostgreSQL dumps have no checksum manifest, encryption, retention rotation, or automated schedule.
- The scripts do not provide a measured and repeatable RPO/RTO result.
- `backend/BUILD.md` refers to copying `.env.example`, but no tracked `backend/.env.example` was found in the branch tree.

### 2.3 Deployment and runtime readiness

- Rust exposes `/health`, `/health/live`, and `/health/ready`; readiness checks PostgreSQL connectivity.
- Rust CI installs native PostgreSQL, applies SQLx migrations, and tests against an isolated database.
- There is no verified deployment runbook tying backup verification, migration preflight, release, readiness, rollback, and post-release reconciliation together.
- No Docker/container workflow will be introduced. Deployment documentation must target native service processes and systemd-compatible operations, while keeping secrets out of repository files and process arguments.

## 3. Risk priorities

| Priority | Finding | Required response |
|---|---|---|
| Critical | PostgreSQL backup is not implemented in the shared backup engine | Provide an explicit, tested PostgreSQL backup path; never route a PostgreSQL URL into SQLite verification |
| Critical | PostgreSQL schema fallback can ignore restore errors | Remove the fallback; fail closed if isolated scratch-database restore cannot be performed |
| High | Restore input path and manifest integrity are not enforced by SQLite restore | Restrict paths to the backup directory and verify checksum before any swap |
| High | Restore drill has incomplete table coverage and fail-open skips | Discover tables dynamically; fail on every query/restore error; verify constraints and financial invariants |
| High | Guard backup is not used for automatic rollback after a failed swap/reconnect | Make restore state transitions explicit and test failure paths |
| High | CLI restore can skip password re-authentication | Require explicit operator re-authentication for destructive restore |
| Medium | SQLite retention tier parsing is inconsistent with generated filenames | Fix classification and test tier rotation |
| Medium | No offsite/encryption/backup schedule policy | Define a provider-neutral policy and document required operator configuration before production use |
| Medium | No deployment/release runbook | Document preflight, backup gate, migration, health checks, rollback, and reconciliation |

## 4. Implementation checkpoints

| Checkpoint | Scope | Completion evidence |
|---|---|---|
| 1D.1 | Backup/recovery/deployment audit and data-store boundary | This audit; explicit SQLite vs PostgreSQL ownership |
| 1D.2 | PostgreSQL backup format and secure backup script | Verified dump, checksum/manifest, safe permissions, explicit failure behavior |
| 1D.3 | PostgreSQL restore helper | Restore only to a unique scratch database; no schema fallback; fail-fast restore; cleanup on all exits |
| 1D.4 | PostgreSQL restore drill | Dynamic schema/table coverage, row counts and financial invariants, migration/constraint verification, repeatable elapsed-time report |
| 1D.5 | SQLite backup/restore hardening | Checksum/path/password/rollback/retention tests; restore guard remains recoverable |
| 1D.6 | Backup operations and deployment runbook | Scheduling guidance, retention policy, offsite/encryption decision, environment checklist, release and rollback steps |
| 1D.7 | Integrated validation and closure | Native PostgreSQL CI restore drill + frontend backup tests; no production actions |

## 5. Safety and implementation decisions

- Use only disposable CI databases and temporary local fixtures for restore tests.
- A restore command used in CI must refuse the configured source database and must target a uniquely named scratch database.
- Do not use the schema-remapping fallback as a substitute for a real PostgreSQL restore.
- Do not add Docker, containers, or a containerized database.
- Do not put secrets in tracked files, shell command arguments, logs, or generated manifests.
- Do not schedule production backups, upload offsite data, change systemd services, or perform production restores without an explicit operator deployment window.
- Keep SQLite and PostgreSQL backup artifacts clearly typed and separately verifiable.
- Do not claim RPO/RTO compliance until targets are explicitly agreed and measured by repeated restore drills.

## 6. Exit decision

**The Phase 1D implementation and CI restore-validation path are complete at source level.** This is not authorization to deploy or restore production. Operational disaster-recovery readiness remains conditional on selecting encrypted offsite storage and key recovery, agreeing measurable RPO/RTO targets, installing the reviewed systemd templates in an approved maintenance window, and performing representative production-sized drills. No production database was accessed or changed.

## 7. Implementation progress (2026-12-07)

- **1D.1 — audit and database ownership boundary: complete.** SQLite/Prisma and PostgreSQL/SQLx remain separate backup targets. The Next.js backup engine rejects PostgreSQL URLs rather than routing them into SQLite verification. The native deployment runbook and environment examples document separate connection variables and backup ownership.
- **1D.2 — PostgreSQL backup: implemented.** backend/scripts/db-backup.sh creates a custom-format pg_dump, validates the archive with pg_restore --list, writes a SHA-256/size/version manifest, publishes files atomically, uses mode-0700 backup directories and mode-0600 artifacts, and applies configurable retention (30 days by default). pg-connection-env.sh parses percent-encoded URI credentials and SSL parameters, writes credentials to a private temporary libpq passfile rather than command arguments, supports the source and scratch database names, and cleans up temporary credentials.
- **1D.3 — PostgreSQL restore: implemented.** db-restore.sh accepts only backup files and manifests inside the configured backup directory, verifies manifest type/name/database/size/SHA-256 before database creation, and restores only to a unique scratch database. It uses pg_restore --exit-on-error --single-transaction; the unsafe schema-remapping fallback is removed. Restore failures clean up the scratch database; successful scratch databases are retained for the caller to inspect and drop.
- **1D.4 — PostgreSQL restore drill: implemented.** db-restore-drill.sh discovers all application schemas and base tables, compares every table row count, constraints (including validation state), indexes, and the full SQLx migration history (version, description, checksum, success, execution time, and installation timestamp). It compares financial invariants, including posted journal header balance and journal-line totals, payroll net/paid bounds, contractor claims, supplier invoices, advance/loan bounds, and fixed-asset depreciation. It reports backup size and measured drill duration without claiming an RTO. The drill also proves that tampered-checksum archives and backup paths outside the configured directory are rejected.
- **1D.5 — SQLite backup/restore hardening: implemented.** The SQLite path verifies manifest checksum and sizes before touching the live database, confines restore inputs and manifests to the configured backup directory, requires administrator re-authentication in both CLI and API flows, creates a guard backup, reconnects and verifies after swap, and attempts guard rollback on post-swap failure. Retention tier parsing and safe minimum-retention behavior are corrected. Tests cover checksum tampering, path traversal, guard rollback, guard artifact preservation, and the PostgreSQL-URL rejection boundary.
- **1D.6 — backup operations and deployment runbook: documented; operator choices remain open.** Native systemd templates exist for the Rust API and separate daily SQLite/PostgreSQL backup timers. The runbook covers protected environment files, backup gates, migration execution at API startup, readiness checks, application rollback, and scratch-only recovery. The timers are examples and have not been installed or enabled. No encrypted offsite provider or key-escrow design has been selected; RPO/RTO values remain intentionally unspecified.
- **1D.7 — integrated validation: passed.** Rust CI [47872167928](https://github.com/alpamish/yakledger/actions/runs/47872167928) passed workspace compilation, native PostgreSQL setup, isolated SQLx migration application, the full Rust workspace test suite, and the PostgreSQL backup/restore drill. Frontend CI [47872167667](https://github.com/alpamish/yakledger/actions/runs/47872167667) passed application and test typechecks plus the full Vitest suite. Both successful runs validated commit 8346ac5c3408be03fbb0f5e5ff9a9720b14fca86.

### Remaining operational gates

1. Choose an encrypted offsite backup destination, separate credentials, retention, and key escrow/recovery. Local-only backups are not disaster recovery.
2. Agree business RPO/RTO targets and measure them with repeated drills using representative production-sized data.
3. Review and install the systemd templates only during an approved deployment window; do not enable the sample timers automatically.
4. Before any production recovery, approve the window, stop writers, verify the backup and scratch restore, take a final guard backup, and follow a separately reviewed live-restore procedure.
5. Inspect historical rows covered by Phase 1C NOT VALID constraints before validating them. Historical reconciliation as_of snapshots remain unsupported until event history exists.

**Safety status:** no production backup, restore, migration, deployment, service restart, timer activation, or PR merge was performed. PR #1 remains open and draft.