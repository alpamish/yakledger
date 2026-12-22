# Native deployment and recovery runbook

This is an operator template, not an instruction to deploy or modify a live
host. Review paths, service account, database endpoint, TLS proxy, retention,
and recovery targets before installation. No Docker/container service is used.

## 1. Database ownership

YakLedger has two separate stores while the Rust backend and legacy Prisma
payroll coexist:

| Process | Database | Connection variable | Backup mechanism |
|---|---|---|---|
| Next.js / Prisma legacy app | SQLite | `DATABASE_URL=file:...` in the Next.js environment | `bun scripts/backup.ts` |
| Next.js / Prisma PostgreSQL | PostgreSQL | `PG_DATABASE_URL` / `PG_DIRECT_URL` | `scripts/prisma-pg-backup.sh` (see `docs/implementation/POSTGRES_BACKUP_RESTORE_HARDENING.md`) |
| Rust API / SQLx | PostgreSQL | `DATABASE_URL=postgresql://...` in the backend environment | `backend/scripts/db-backup.sh` |

Do not reuse one process's `DATABASE_URL` for the other. The SQLite backup
engine deliberately rejects PostgreSQL URLs; the PostgreSQL scripts do not
operate on SQLite files. The Prisma PostgreSQL script targets
`prisma/schema.pg.prisma`; the Rust scripts target the SQLx migration schemas.

## 2. Required host layout

Example paths (adapt to the actual host):

- Application: `/opt/yakledger`
- Rust backend: `/opt/yakledger/backend`
- Secret environment files: `/etc/yakledger/backend.env` and
  `/etc/yakledger/next.env`, owned by the service account and mode 0600
- Backup state: `/var/lib/yakledger/backups/{postgres,sqlite}`
- Service account: `yakledger` (no interactive login)

Install native runtime dependencies: PostgreSQL client tools, Python 3, Bun
for the Next.js backup CLI, and the Rust release binary. Provision PostgreSQL
separately. No container runtime is required.

## 3. Environment files

Start from `backend/.env.example` for the Rust API, then set real values in
`/etc/yakledger/backend.env`. A production configuration must explicitly set:

- `YL_ENV=production`
- `DATABASE_URL` for PostgreSQL, stored only in the protected environment file
- `YL_BIND_ADDR=127.0.0.1:8080` (behind a local reverse proxy)
- `PUBLIC_BASE_URL=https://<public-host>`
- `YL_COOKIE_SECURE=true`
- `YL_CORS_ORIGINS=https://<frontend-origin>` (explicit HTTPS origins only)
- `YL_DB_MAX_CONNECTIONS` sized for the PostgreSQL pool and server limits

The Rust API fails startup when `YL_ENV` or `DATABASE_URL` is missing, when
the URL is not PostgreSQL, or when production HTTPS/cookie/CORS requirements
are not met. Do not place real credentials in `.env.example`, shell arguments,
unit files, repository files, or logs.

The Next.js environment file must contain its own SQLite `DATABASE_URL` and
any required Next.js secrets. It must not point at the Rust PostgreSQL URL
unless the Prisma PostgreSQL migration/cutover has been explicitly planned
and parity has been demonstrated.

## 4. Build and migration gate

Before a release:

1. Confirm the exact commit and branch to deploy.
2. Require green Rust/PostgreSQL and frontend CI.
3. Create a verified PostgreSQL backup and run
   `backend/scripts/db-restore-drill.sh` against an isolated source database.
4. Create and verify a SQLite backup with `bun scripts/backup.ts`.
5. Review pending SQLx and Prisma migrations. Do not assume a code rollback
   implies a safe schema rollback.
6. Ensure the current backup artifacts are copied to a separately protected
   location before a production migration. Offsite/encrypted replication is
   not implemented by this repository yet.

The Rust API applies SQLx migrations during startup. Therefore the
approved API service start/restart is also the migration execution point.
Review the exact pending migration files and obtain the backup/maintenance
window approval before restarting the production service. Do not run a second
manual migration command unless a separately reviewed operational procedure
requires it.

## 5. Native systemd templates

Templates live in `backend/deploy/systemd/`:

- `yakledger-api.service`
- `yakledger-postgres-backup.service` and `.timer`
- `yakledger-sqlite-backup.service` and `.timer`

They are examples only. Review the service user, install paths, Bun path,
environment files, filesystem permissions, and backup destinations before
copying them into `/etc/systemd/system`. The backup units use a private
systemd state directory under `/var/lib/yakledger` and a restrictive umask.

After installing approved units, an operator may run `systemctl daemon-reload`,
enable the API service, and enable the backup timers. This audit has not
installed or enabled any service or timer.

The backup timers are daily examples (SQLite at 01:00 host local time
as interpreted by systemd; PostgreSQL at 02:00 host local time). They are not an agreed RPO.
The PostgreSQL script retains 30 days by default; SQLite uses daily/weekly/
monthly tiers. Neither path currently encrypts or uploads backups off-host.
Do not treat local-only backups as a complete disaster-recovery strategy.

## 6. Health checks and release

The Rust API exposes:

- `GET /health` — process health
- `GET /health/live` — liveness
- `GET /health/ready` — readiness including PostgreSQL connectivity

After a controlled release, verify readiness through the local reverse proxy,
perform an authenticated read-only API check, inspect service logs, and run
the accounting trial-balance/reconciliation checks. Avoid using a destructive
write as a deployment smoke test.

TLS terminates at a separately managed reverse proxy. Keep the Rust API bound
to loopback unless a reviewed network design requires otherwise. Do not expose
the PostgreSQL port publicly.

## 7. Rollback and recovery

### Application rollback

1. Stop the affected service.
2. Restore the previously deployed application binary/release directory.
3. Restart and verify health/readiness.
4. Do not automatically reverse SQLx migrations. A migration must be
   explicitly assessed for backward compatibility.

### PostgreSQL recovery

The PostgreSQL restore helper only restores to a unique scratch database.
It has no live-restore mode. Before a production recovery, an operator must
verify the dump and manifest, perform a scratch restore, compare financial
invariants, stop application writers, take a final guard backup, and follow a
separately approved production restore procedure. This repository intentionally
does not automate the final destructive production-target step.

### SQLite recovery

The SQLite API/CLI restore validates the manifest and database before swap,
requires administrator re-authentication, takes a guard backup, reconnects,
and attempts guard rollback if post-swap verification/reconnect fails. The
operator must still stop writers and verify the selected backup before a
planned production restore.

## 8. Outstanding operational decisions

- Set explicit business RPO and RTO targets; current timer examples are not
  service-level commitments.
- Choose and configure an encrypted offsite backup destination with separate
  credentials and retention.
- Decide whether local and offsite backups require customer-managed encryption
  keys and define key escrow/recovery.
- Run repeated restore drills on representative production-sized data and
  record elapsed backup/restore time.
- Inspect historical rows covered by Phase 1C NOT VALID constraints before
  validating them.
- Define a controlled production restore approval and communication procedure.

No production database was accessed, changed, backed up, or restored while
preparing this runbook.
