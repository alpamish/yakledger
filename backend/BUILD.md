# YakhshiLedger Backend — Build & Run

## Status

The Rust workspace builds cleanly and the Phase 1–3 backend is running end-to-end:

- `core` — config, RFC 9457 errors, money minor units, auth/sessions, audit, idempotency
- `db` — pool, transactions, SQLx migrations
- `domain` — journal commands and shared enums
- `accounting` — chart of accounts, role mappings, periods, posting engine, reversals, statements
- `api` — Axum HTTP API (auth, company, projects, cost centers, budgets, accounts, periods, journals, expenses, payments, reports)
- `worker` — background placeholder (outbox consumer next)

Migrations: `0001_core.sql`, `0002_projects.sql`, `0003_accounting.sql`, `0004_payments.sql`, `0005_expenses.sql`.

## Database

The active development database is the system PostgreSQL 16 cluster on
`localhost:5432` (`yl` role, `yl` database). All migrations and the smoke test
were verified against it.

Create the role and database with your system superuser if starting from scratch:

```sql
CREATE ROLE yl LOGIN PASSWORD '<password>';
CREATE DATABASE yl OWNER yl;
```

Then copy `backend/.env.example` to `backend/.env` and set a real
`DATABASE_URL`. `YL_ENV` and `DATABASE_URL` are required; startup no longer
silently selects a fallback database. Development binds to loopback by default.

### Fallback — private cluster (no sudo)

If the system cluster is unavailable, a private cluster can run as your user on
port `55432`:

```bash
export PATH=/usr/lib/postgresql/16/bin:$PATH
initdb -D /tmp/ylpg -U yl --auth=trust --encoding=UTF8
pg_ctl -D /tmp/ylpg -l /tmp/ylpg.log -o "-p 55432 -k /tmp" start
createdb -h /tmp -p 55432 -U yl yl
```

Then set `DATABASE_URL="postgresql://yl@127.0.0.1:55432/yl"`.

### Migrations

Migrations run automatically at API/worker/seed startup. They are also applied
by hand with:

```bash
sqlx migrate run --source migrations   # if sqlx-cli is installed
```

The `core` schema is created by `0001_core.sql`; the other module schemas are
created by their own migrations.

## Backup and restore verification

The Rust backend uses PostgreSQL. Do not use the Next.js SQLite backup CLI for
this database.

Create a PostgreSQL custom-format backup and checksum manifest:

```bash
cd backend
set -a
source .env   # protected, shell-compatible file; never put credentials in shell history
set +a
scripts/db-backup.sh
```

The default destination is `backend/var/backups/postgres/` (mode 0700; dump
and manifest files mode 0600). Override it with `BACKUP_DIR`; set
`BACKUP_RETENTION_DAYS` (default 30) to bound local retention. The script
validates the custom archive and writes a SHA-256 manifest. Backup artifacts
are gitignored.

Restore verification is intentionally scratch-only. It requires permission to
create a temporary database and never restores over the configured source:

```bash
cd backend
set -a
source .env
set +a
scripts/db-restore-drill.sh
```

The drill creates a backup, restores it into a unique scratch database,
compares all base-table row counts, schema/constraint/index inventories, checks key financial
invariants and SQLx migration history, then drops the scratch database. The
backup archive is retained. If scratch database creation or any verification
step fails, the drill fails closed; there is no schema-remapping fallback.

For a manual restore inspection, run `scripts/db-restore.sh <backup-name-or-path>`.
It prints `DB:<scratch-name>` on success and deliberately leaves that scratch
database available for inspection. Drop it with `dropdb <scratch-name>` when
finished. Never pass a production target to this helper: it has no live-restore
mode. Production recovery remains a separately approved operator procedure.

## Run

```bash
cd backend
cp .env.example .env        # adjust DATABASE_URL
cargo build
cargo run -p yl-api --bin seed   # company, admin, permissions, CoA, periods, demo project
cargo run -p yl-api               # API on :8080
```

Seed defaults (override with env vars):

| Variable | Default |
|---|---|
| `YL_SEED_EMAIL` | `admin@yakhsilger.local` |
| `YL_SEED_PASSWORD` | `admin123` (development only) |
| `YL_COMPANY_CODE` | `YL` |
| `YL_COMPANY_NAME` | `Yakhshi Ledger` |

The seed is idempotent. It creates the ADMIN role with the full permission
catalog, the v1 chart of accounts, role→account defaults, the current and next
fiscal years with monthly periods, a `CC-001` cost center, and `PRJ-001`.

## Smoke test

```bash
curl -s http://127.0.0.1:8080/health
curl -s -c /tmp/yl.cookies -H 'Content-Type: application/json' \
  -d '{"email":"admin@yakhsilger.local","password":"admin123"}' \
  http://127.0.0.1:8080/api/v1/auth/login
curl -s -b /tmp/yl.cookies http://127.0.0.1:8080/api/v1/auth/me
curl -s -b /tmp/yl.cookies http://127.0.0.1:8080/api/v1/accounts
curl -s -b /tmp/yl.cookies 'http://127.0.0.1:8080/api/v1/reports/trial-balance?from=2026-11-01&to=2026-11-30'
```

Verified in the smoke test: login → me → expense posting (`Dr 5002 / Cr 2002`)
→ payment posting (`Dr 2002 / Cr 1001`) → trial balance (balanced 300,000 /
300,000) → income statement → balance sheet (balanced) → project P&L →
manual journal → reversal → period close rejects posting with 409.

## API surface (Phase 1–3)

Auth: `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`

Company: `GET /company`

Projects: `GET|POST /projects`, `GET|PATCH /projects/{id}`,
`GET|POST /cost-centers`,
`GET|POST /projects/{id}/budgets`, `GET /projects/{id}/budgets/{budget_id}`,
`POST /projects/{id}/budgets/{budget_id}/approve`

Accounting: `GET|POST /accounts`, `GET /account-roles`,
`GET|POST /fiscal-years`, `GET /periods`, `POST /periods/{id}/status`,
`GET|POST /journals`, `GET /journals/{id}`, `POST /journals/{id}/reverse`

Expenses: `GET|POST /expenses`, `GET /expenses/{id}`,
`POST /expenses/{id}/reverse`

Payments: `GET|POST /payments`, `GET /payments/{id}`,
`POST /payments/{id}/reverse`

Reports: `GET /reports/trial-balance`, `/reports/income-statement`,
`/reports/balance-sheet`, `/reports/project-pnl`, `/reports/general-ledger`

All `/api/v1` routes are cookie-authenticated (`yl_at`) and permission-checked.
Money is `i64` minor units. Posted journals and lines are immutable at the
database level; corrections are reversals.

## CORS

Credentials cannot be combined with `*`. Development defaults allow
`http://localhost:3000` and `http://127.0.0.1:3000`. Production requires an
explicit comma-separated `YL_CORS_ORIGINS` list containing HTTPS origins only;
wildcards, paths, and missing production origins fail startup.

## Next.js BFF

The HttpOnly-cookie authentication layer is implemented in Next.js and typechecks:

- `src/app/api/bff/auth/login/route.ts`
- `src/app/api/bff/auth/me/route.ts`
- `src/app/api/bff/auth/logout/route.ts`
- `src/app/api/bff/[...path]/route.ts`
- `src/lib/bff-auth.ts`

Typecheck: `bunx tsc -p tsconfig.json --noEmit`

## Remaining warnings

None. `cargo build` is clean.
