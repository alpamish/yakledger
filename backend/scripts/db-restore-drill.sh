#!/usr/bin/env bash
# Fail-closed PostgreSQL backup/restore drill.
#
# DATABASE_URL is the SOURCE database. This script creates a verified backup,
# restores it to a unique scratch database, compares schema/data/invariants,
# and drops the scratch database. It never restores over the source database.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_SCRIPT="$SCRIPT_DIR/db-backup.sh"
RESTORE_SCRIPT="$SCRIPT_DIR/db-restore.sh"
# shellcheck source=pg-connection-env.sh
source "$SCRIPT_DIR/pg-connection-env.sh"
load_pg_connection

START_EPOCH="$(date +%s)"
BACKUP_FILE=""
SCRATCH_DB=""
TEMP_DIR=""
TAMPERED_FILE=""

cleanup() {
    if [[ -n "$SCRATCH_DB" ]]; then
        dropdb --maintenance-db="$PGDATABASE" --if-exists "$SCRATCH_DB" >/dev/null 2>&1 || true
    fi
    if [[ -n "$TAMPERED_FILE" ]]; then
        rm -f "$TAMPERED_FILE" "$TAMPERED_FILE.manifest.json"
    fi
    if [[ -n "$TEMP_DIR" ]]; then
        rm -rf "$TEMP_DIR"
    fi
    cleanup_pg_connection
}
trap cleanup EXIT
TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/yakledger-restore-drill.XXXXXX")"

expect_restore_rejection() {
    local candidate="$1"
    local description="$2"
    local output scratch
    if output="$("$RESTORE_SCRIPT" "$candidate" 2>/dev/null)"; then
        scratch="${output#DB:}"
        if [[ -n "$scratch" && "$scratch" != "$output" ]]; then
            dropdb --maintenance-db="$PGDATABASE" --if-exists "$scratch" >/dev/null 2>&1 || true
        fi
        echo "ERROR: restore accepted $description." >&2
        return 1
    fi
    echo "$description: correctly rejected"
}

schema_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --command="
        SELECT schema_name
        FROM information_schema.schemata
        WHERE schema_name NOT IN ('pg_catalog', 'information_schema')
          AND schema_name NOT LIKE 'pg_toast%'
        ORDER BY schema_name"
}

constraint_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT n.nspname, c.conname, c.contype, c.convalidated, pg_get_constraintdef(c.oid)
        FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg_toast%'
        ORDER BY 1, 2"
}

index_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT schemaname, tablename, indexname, indexdef
        FROM pg_indexes
        WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
          AND schemaname NOT LIKE 'pg_toast%'
        ORDER BY 1, 2, 3"
}

enum_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT n.nspname, t.typname, e.enumsortorder, e.enumlabel
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg_toast%'
        ORDER BY 1, 2, 3"
}

trigger_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT trigger_schema, event_object_schema, event_object_table,
               trigger_name, event_manipulation, action_timing,
               action_orientation, action_statement
        FROM information_schema.triggers
        WHERE trigger_schema NOT IN ('pg_catalog', 'information_schema')
          AND trigger_schema NOT LIKE 'pg_toast%'
        ORDER BY 1, 2, 3, 4, 5"
}

extension_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT e.extname, e.extversion, n.nspname
        FROM pg_extension e
        JOIN pg_namespace n ON n.oid = e.extnamespace
        ORDER BY 1"
}

table_counts() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 --tuples-only --no-align --field-separator=$'\t' <<'SQL'
SELECT format(
    'SELECT %L, %L, count(*)::bigint FROM %I.%I',
    table_schema, table_name, table_schema, table_name
)
FROM information_schema.tables
WHERE table_type = 'BASE TABLE'
  AND table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY table_schema, table_name
\gexec
SQL
}

financial_invariants() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' <<'SQL'
SELECT 'unbalanced_posted_journals', count(*)::bigint
FROM accounting.journal_entry
WHERE status = 'POSTED' AND total_debit_minor <> total_credit_minor
UNION ALL
SELECT 'posted_journal_line_totals_mismatch', count(*)::bigint
FROM accounting.journal_entry e
LEFT JOIN (
    SELECT journal_id,
           COALESCE(SUM(debit_minor), 0) AS debit_total,
           COALESCE(SUM(credit_minor), 0) AS credit_total
    FROM accounting.journal_line
    GROUP BY journal_id
) l ON l.journal_id = e.id
WHERE e.status = 'POSTED'
  AND (
      COALESCE(l.debit_total, 0) <> e.total_debit_minor::numeric
      OR COALESCE(l.credit_total, 0) <> e.total_credit_minor::numeric
  )
UNION ALL
SELECT 'payroll_run_net_formula', count(*)::bigint
FROM payroll.payroll_run
WHERE net_minor <> gross_minor - advance_offset_minor - loan_offset_minor
UNION ALL
SELECT 'payroll_line_paid_over_net', count(*)::bigint
FROM payroll.payroll_line
WHERE paid_minor > net_payable_minor
UNION ALL
SELECT 'claim_paid_over_net', count(*)::bigint
FROM contractors.claim
WHERE paid_minor > net_minor
UNION ALL
SELECT 'supplier_invoice_paid_over_total', count(*)::bigint
FROM procurement.supplier_invoice
WHERE paid_minor > total_minor
UNION ALL
SELECT 'contractor_advance_recovery_out_of_range', count(*)::bigint
FROM contractors.contractor_advance
WHERE recovered_minor < 0 OR recovered_minor > amount_minor
UNION ALL
SELECT 'employee_advance_recovery_out_of_range', count(*)::bigint
FROM payroll.employee_advance
WHERE recovered_minor < 0 OR recovered_minor > amount_minor
UNION ALL
SELECT 'employee_loan_balance_out_of_range', count(*)::bigint
FROM payroll.employee_loan
WHERE balance_minor < 0 OR balance_minor > principal_minor
UNION ALL
SELECT 'asset_depreciation_over_depreciable', count(*)::bigint
FROM assets.fixed_asset
WHERE accumulated_depreciation_minor > cost_minor - salvage_minor
ORDER BY 1;
SQL
}

echo "===== YakLedger PostgreSQL backup/restore drill ====="
echo "source database: $PGDATABASE"
echo "started: $(date -u -Is)"
echo

echo "--- step 1: create and verify custom-format backup ---"
BACKUP_FILE="$("$BACKUP_SCRIPT")"
if [[ ! -s "$BACKUP_FILE" || ! -s "$BACKUP_FILE.manifest.json" ]]; then
    echo "ERROR: backup file or manifest was not produced." >&2
    exit 1
fi
echo "backup: $BACKUP_FILE"
echo

echo "--- step 2: prove checksum and path checks fail closed ---"
TAMPERED_FILE="${BACKUP_FILE}.tampered"
cp "$BACKUP_FILE" "$TAMPERED_FILE"
cp "$BACKUP_FILE.manifest.json" "$TAMPERED_FILE.manifest.json"
python3 - "$TAMPERED_FILE.manifest.json" "$(basename "$TAMPERED_FILE")" <<'PY'
import json
import sys

manifest_path, filename = sys.argv[1:]
with open(manifest_path, encoding="utf-8") as f:
    manifest = json.load(f)
manifest["file"] = filename
manifest["sha256"] = "0" * 64
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(manifest, f)
    f.write("\n")
PY
expect_restore_rejection "$TAMPERED_FILE" "a backup with a mismatched SHA-256"

OUTSIDE_FILE="$TEMP_DIR/$(basename "$BACKUP_FILE")"
cp "$BACKUP_FILE" "$OUTSIDE_FILE"
cp "$BACKUP_FILE.manifest.json" "$OUTSIDE_FILE.manifest.json"
expect_restore_rejection "$OUTSIDE_FILE" "a backup path outside BACKUP_DIR"
rm -f "$TAMPERED_FILE" "$TAMPERED_FILE.manifest.json"
TAMPERED_FILE=""
echo

echo "--- step 3: restore into an isolated scratch database ---"
RESTORE_OUTPUT="$("$RESTORE_SCRIPT" "$BACKUP_FILE")"
SCRATCH_DB="$(printf '%s\n' "$RESTORE_OUTPUT" | sed -n 's/^DB://p' | tail -n 1)"
if [[ -z "$SCRATCH_DB" ]]; then
    echo "ERROR: restore helper did not return a scratch database name." >&2
    exit 1
fi
echo "scratch database: $SCRATCH_DB"
echo

echo "--- step 4: compare schemas, enums, constraints, indexes, triggers, extensions, and table row counts ---"
schema_inventory "$PGDATABASE" > "$TEMP_DIR/source.schemas"
schema_inventory "$SCRATCH_DB" > "$TEMP_DIR/restored.schemas"
if ! diff -u "$TEMP_DIR/source.schemas" "$TEMP_DIR/restored.schemas"; then
    echo "ERROR: restored schema inventory differs from source." >&2
    exit 1
fi

enum_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.enums"
enum_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.enums"
if ! diff -u "$TEMP_DIR/source.enums" "$TEMP_DIR/restored.enums"; then
    echo "ERROR: restored PostgreSQL enum definitions differ from source." >&2
    exit 1
fi

trigger_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.triggers"
trigger_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.triggers"
if ! diff -u "$TEMP_DIR/source.triggers" "$TEMP_DIR/restored.triggers"; then
    echo "ERROR: restored database triggers differ from source." >&2
    exit 1
fi

extension_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.extensions"
extension_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.extensions"
if ! diff -u "$TEMP_DIR/source.extensions" "$TEMP_DIR/restored.extensions"; then
    echo "ERROR: restored PostgreSQL extensions differ from source." >&2
    exit 1
fi

constraint_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.constraints"
constraint_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.constraints"
if ! diff -u "$TEMP_DIR/source.constraints" "$TEMP_DIR/restored.constraints"; then
    echo "ERROR: restored database constraints differ from source." >&2
    exit 1
fi

index_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.indexes"
index_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.indexes"
if ! diff -u "$TEMP_DIR/source.indexes" "$TEMP_DIR/restored.indexes"; then
    echo "ERROR: restored database indexes differ from source." >&2
    exit 1
fi

table_counts "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.counts"
table_counts "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.counts"
if ! diff -u "$TEMP_DIR/source.counts" "$TEMP_DIR/restored.counts"; then
    echo "ERROR: restored table row counts differ from source." >&2
    exit 1
fi
TABLES_CHECKED="$(wc -l < "$TEMP_DIR/source.counts" | tr -d ' ')"
echo "verified base tables: $TABLES_CHECKED"
echo

echo "--- step 5: compare financial invariants ---"
financial_invariants "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.invariants"
financial_invariants "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.invariants"
if ! diff -u "$TEMP_DIR/source.invariants" "$TEMP_DIR/restored.invariants"; then
    echo "ERROR: financial invariant results differ after restore." >&2
    exit 1
fi
if awk -F '\t' '$2 != 0 { bad = 1; print "FAIL " $1 ": " $2 " violations" > "/dev/stderr" } END { exit bad ? 1 : 0 }' "$TEMP_DIR/source.invariants"; then
    echo "financial invariants: all clear"
else
    echo "ERROR: source database contains financial invariant violations." >&2
    exit 1
fi
echo

echo "--- step 6: compare SQLx migration history ---"
migration_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT version, description, encode(checksum, 'hex'), success,
               execution_time,
               to_char(installed_on AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US')
        FROM _sqlx_migrations
        ORDER BY version"
}

migration_inventory "$PGDATABASE" > "$TEMP_DIR/source.migrations"
migration_inventory "$SCRATCH_DB" > "$TEMP_DIR/restored.migrations"
if ! diff -u "$TEMP_DIR/source.migrations" "$TEMP_DIR/restored.migrations"; then
    echo "ERROR: SQLx migration history differs after restore." >&2
    exit 1
fi
MIGRATIONS_CHECKED="$(wc -l < "$TEMP_DIR/source.migrations" | tr -d ' ')"
echo "SQLx migrations verified: $MIGRATIONS_CHECKED"
echo

END_EPOCH="$(date +%s)"
ELAPSED=$((END_EPOCH - START_EPOCH))
BACKUP_BYTES="$(stat -c '%s' "$BACKUP_FILE")"
echo "backup bytes: $BACKUP_BYTES"
echo "elapsed seconds: $ELAPSED (measured restore-drill duration; not an RTO commitment)"
echo "finished: $(date -u -Is)"
echo "===== RESTORE DRILL: PASS ====="
\\t' --command="
        SELECT n.nspname, t.typname, e.enumsortorder, e.enumlabel
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg_toast%'
        ORDER BY 1, 2, 3"
}

trigger_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' <<'SQL'
SELECT format(
    'SELECT %L, %L, count(*)::bigint FROM %I.%I',
    table_schema, table_name, table_schema, table_name
)
FROM information_schema.tables
WHERE table_type = 'BASE TABLE'
  AND table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY table_schema, table_name
\gexec
SQL
}

financial_invariants() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' <<'SQL'
SELECT 'unbalanced_posted_journals', count(*)::bigint
FROM accounting.journal_entry
WHERE status = 'POSTED' AND total_debit_minor <> total_credit_minor
UNION ALL
SELECT 'posted_journal_line_totals_mismatch', count(*)::bigint
FROM accounting.journal_entry e
LEFT JOIN (
    SELECT journal_id,
           COALESCE(SUM(debit_minor), 0) AS debit_total,
           COALESCE(SUM(credit_minor), 0) AS credit_total
    FROM accounting.journal_line
    GROUP BY journal_id
) l ON l.journal_id = e.id
WHERE e.status = 'POSTED'
  AND (
      COALESCE(l.debit_total, 0) <> e.total_debit_minor::numeric
      OR COALESCE(l.credit_total, 0) <> e.total_credit_minor::numeric
  )
UNION ALL
SELECT 'payroll_run_net_formula', count(*)::bigint
FROM payroll.payroll_run
WHERE net_minor <> gross_minor - advance_offset_minor - loan_offset_minor
UNION ALL
SELECT 'payroll_line_paid_over_net', count(*)::bigint
FROM payroll.payroll_line
WHERE paid_minor > net_payable_minor
UNION ALL
SELECT 'claim_paid_over_net', count(*)::bigint
FROM contractors.claim
WHERE paid_minor > net_minor
UNION ALL
SELECT 'supplier_invoice_paid_over_total', count(*)::bigint
FROM procurement.supplier_invoice
WHERE paid_minor > total_minor
UNION ALL
SELECT 'contractor_advance_recovery_out_of_range', count(*)::bigint
FROM contractors.contractor_advance
WHERE recovered_minor < 0 OR recovered_minor > amount_minor
UNION ALL
SELECT 'employee_advance_recovery_out_of_range', count(*)::bigint
FROM payroll.employee_advance
WHERE recovered_minor < 0 OR recovered_minor > amount_minor
UNION ALL
SELECT 'employee_loan_balance_out_of_range', count(*)::bigint
FROM payroll.employee_loan
WHERE balance_minor < 0 OR balance_minor > principal_minor
UNION ALL
SELECT 'asset_depreciation_over_depreciable', count(*)::bigint
FROM assets.fixed_asset
WHERE accumulated_depreciation_minor > cost_minor - salvage_minor
ORDER BY 1;
SQL
}

echo "===== YakLedger PostgreSQL backup/restore drill ====="
echo "source database: $PGDATABASE"
echo "started: $(date -u -Is)"
echo

echo "--- step 1: create and verify custom-format backup ---"
BACKUP_FILE="$("$BACKUP_SCRIPT")"
if [[ ! -s "$BACKUP_FILE" || ! -s "$BACKUP_FILE.manifest.json" ]]; then
    echo "ERROR: backup file or manifest was not produced." >&2
    exit 1
fi
echo "backup: $BACKUP_FILE"
echo

echo "--- step 2: prove checksum and path checks fail closed ---"
TAMPERED_FILE="${BACKUP_FILE}.tampered"
cp "$BACKUP_FILE" "$TAMPERED_FILE"
cp "$BACKUP_FILE.manifest.json" "$TAMPERED_FILE.manifest.json"
python3 - "$TAMPERED_FILE.manifest.json" "$(basename "$TAMPERED_FILE")" <<'PY'
import json
import sys

manifest_path, filename = sys.argv[1:]
with open(manifest_path, encoding="utf-8") as f:
    manifest = json.load(f)
manifest["file"] = filename
manifest["sha256"] = "0" * 64
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(manifest, f)
    f.write("\n")
PY
expect_restore_rejection "$TAMPERED_FILE" "a backup with a mismatched SHA-256"

OUTSIDE_FILE="$TEMP_DIR/$(basename "$BACKUP_FILE")"
cp "$BACKUP_FILE" "$OUTSIDE_FILE"
cp "$BACKUP_FILE.manifest.json" "$OUTSIDE_FILE.manifest.json"
expect_restore_rejection "$OUTSIDE_FILE" "a backup path outside BACKUP_DIR"
rm -f "$TAMPERED_FILE" "$TAMPERED_FILE.manifest.json"
TAMPERED_FILE=""
echo

echo "--- step 3: restore into an isolated scratch database ---"
RESTORE_OUTPUT="$("$RESTORE_SCRIPT" "$BACKUP_FILE")"
SCRATCH_DB="$(printf '%s\n' "$RESTORE_OUTPUT" | sed -n 's/^DB://p' | tail -n 1)"
if [[ -z "$SCRATCH_DB" ]]; then
    echo "ERROR: restore helper did not return a scratch database name." >&2
    exit 1
fi
echo "scratch database: $SCRATCH_DB"
echo

echo "--- step 4: compare schemas, constraints, indexes, and table row counts ---"
schema_inventory "$PGDATABASE" > "$TEMP_DIR/source.schemas"
schema_inventory "$SCRATCH_DB" > "$TEMP_DIR/restored.schemas"
if ! diff -u "$TEMP_DIR/source.schemas" "$TEMP_DIR/restored.schemas"; then
    echo "ERROR: restored schema inventory differs from source." >&2
    exit 1
fi

constraint_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.constraints"
constraint_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.constraints"
if ! diff -u "$TEMP_DIR/source.constraints" "$TEMP_DIR/restored.constraints"; then
    echo "ERROR: restored database constraints differ from source." >&2
    exit 1
fi

index_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.indexes"
index_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.indexes"
if ! diff -u "$TEMP_DIR/source.indexes" "$TEMP_DIR/restored.indexes"; then
    echo "ERROR: restored database indexes differ from source." >&2
    exit 1
fi

table_counts "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.counts"
table_counts "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.counts"
if ! diff -u "$TEMP_DIR/source.counts" "$TEMP_DIR/restored.counts"; then
    echo "ERROR: restored table row counts differ from source." >&2
    exit 1
fi
TABLES_CHECKED="$(wc -l < "$TEMP_DIR/source.counts" | tr -d ' ')"
echo "verified base tables: $TABLES_CHECKED"
echo

echo "--- step 5: compare financial invariants ---"
financial_invariants "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.invariants"
financial_invariants "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.invariants"
if ! diff -u "$TEMP_DIR/source.invariants" "$TEMP_DIR/restored.invariants"; then
    echo "ERROR: financial invariant results differ after restore." >&2
    exit 1
fi
if awk -F '\t' '$2 != 0 { bad = 1; print "FAIL " $1 ": " $2 " violations" > "/dev/stderr" } END { exit bad ? 1 : 0 }' "$TEMP_DIR/source.invariants"; then
    echo "financial invariants: all clear"
else
    echo "ERROR: source database contains financial invariant violations." >&2
    exit 1
fi
echo

echo "--- step 6: compare SQLx migration history ---"
migration_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT version, description, encode(checksum, 'hex'), success,
               execution_time,
               to_char(installed_on AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US')
        FROM _sqlx_migrations
        ORDER BY version"
}

migration_inventory "$PGDATABASE" > "$TEMP_DIR/source.migrations"
migration_inventory "$SCRATCH_DB" > "$TEMP_DIR/restored.migrations"
if ! diff -u "$TEMP_DIR/source.migrations" "$TEMP_DIR/restored.migrations"; then
    echo "ERROR: SQLx migration history differs after restore." >&2
    exit 1
fi
MIGRATIONS_CHECKED="$(wc -l < "$TEMP_DIR/source.migrations" | tr -d ' ')"
echo "SQLx migrations verified: $MIGRATIONS_CHECKED"
echo

END_EPOCH="$(date +%s)"
ELAPSED=$((END_EPOCH - START_EPOCH))
BACKUP_BYTES="$(stat -c '%s' "$BACKUP_FILE")"
echo "backup bytes: $BACKUP_BYTES"
echo "elapsed seconds: $ELAPSED (measured restore-drill duration; not an RTO commitment)"
echo "finished: $(date -u -Is)"
echo "===== RESTORE DRILL: PASS ====="
\\t' --command="
        SELECT trigger_schema, event_object_schema, event_object_table,
               trigger_name, event_manipulation, action_timing,
               action_orientation, action_statement
        FROM information_schema.triggers
        WHERE trigger_schema NOT IN ('pg_catalog', 'information_schema')
          AND trigger_schema NOT LIKE 'pg_toast%'
        ORDER BY 1, 2, 3, 4, 5"
}

extension_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' <<'SQL'
SELECT format(
    'SELECT %L, %L, count(*)::bigint FROM %I.%I',
    table_schema, table_name, table_schema, table_name
)
FROM information_schema.tables
WHERE table_type = 'BASE TABLE'
  AND table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY table_schema, table_name
\gexec
SQL
}

financial_invariants() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' <<'SQL'
SELECT 'unbalanced_posted_journals', count(*)::bigint
FROM accounting.journal_entry
WHERE status = 'POSTED' AND total_debit_minor <> total_credit_minor
UNION ALL
SELECT 'posted_journal_line_totals_mismatch', count(*)::bigint
FROM accounting.journal_entry e
LEFT JOIN (
    SELECT journal_id,
           COALESCE(SUM(debit_minor), 0) AS debit_total,
           COALESCE(SUM(credit_minor), 0) AS credit_total
    FROM accounting.journal_line
    GROUP BY journal_id
) l ON l.journal_id = e.id
WHERE e.status = 'POSTED'
  AND (
      COALESCE(l.debit_total, 0) <> e.total_debit_minor::numeric
      OR COALESCE(l.credit_total, 0) <> e.total_credit_minor::numeric
  )
UNION ALL
SELECT 'payroll_run_net_formula', count(*)::bigint
FROM payroll.payroll_run
WHERE net_minor <> gross_minor - advance_offset_minor - loan_offset_minor
UNION ALL
SELECT 'payroll_line_paid_over_net', count(*)::bigint
FROM payroll.payroll_line
WHERE paid_minor > net_payable_minor
UNION ALL
SELECT 'claim_paid_over_net', count(*)::bigint
FROM contractors.claim
WHERE paid_minor > net_minor
UNION ALL
SELECT 'supplier_invoice_paid_over_total', count(*)::bigint
FROM procurement.supplier_invoice
WHERE paid_minor > total_minor
UNION ALL
SELECT 'contractor_advance_recovery_out_of_range', count(*)::bigint
FROM contractors.contractor_advance
WHERE recovered_minor < 0 OR recovered_minor > amount_minor
UNION ALL
SELECT 'employee_advance_recovery_out_of_range', count(*)::bigint
FROM payroll.employee_advance
WHERE recovered_minor < 0 OR recovered_minor > amount_minor
UNION ALL
SELECT 'employee_loan_balance_out_of_range', count(*)::bigint
FROM payroll.employee_loan
WHERE balance_minor < 0 OR balance_minor > principal_minor
UNION ALL
SELECT 'asset_depreciation_over_depreciable', count(*)::bigint
FROM assets.fixed_asset
WHERE accumulated_depreciation_minor > cost_minor - salvage_minor
ORDER BY 1;
SQL
}

echo "===== YakLedger PostgreSQL backup/restore drill ====="
echo "source database: $PGDATABASE"
echo "started: $(date -u -Is)"
echo

echo "--- step 1: create and verify custom-format backup ---"
BACKUP_FILE="$("$BACKUP_SCRIPT")"
if [[ ! -s "$BACKUP_FILE" || ! -s "$BACKUP_FILE.manifest.json" ]]; then
    echo "ERROR: backup file or manifest was not produced." >&2
    exit 1
fi
echo "backup: $BACKUP_FILE"
echo

echo "--- step 2: prove checksum and path checks fail closed ---"
TAMPERED_FILE="${BACKUP_FILE}.tampered"
cp "$BACKUP_FILE" "$TAMPERED_FILE"
cp "$BACKUP_FILE.manifest.json" "$TAMPERED_FILE.manifest.json"
python3 - "$TAMPERED_FILE.manifest.json" "$(basename "$TAMPERED_FILE")" <<'PY'
import json
import sys

manifest_path, filename = sys.argv[1:]
with open(manifest_path, encoding="utf-8") as f:
    manifest = json.load(f)
manifest["file"] = filename
manifest["sha256"] = "0" * 64
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(manifest, f)
    f.write("\n")
PY
expect_restore_rejection "$TAMPERED_FILE" "a backup with a mismatched SHA-256"

OUTSIDE_FILE="$TEMP_DIR/$(basename "$BACKUP_FILE")"
cp "$BACKUP_FILE" "$OUTSIDE_FILE"
cp "$BACKUP_FILE.manifest.json" "$OUTSIDE_FILE.manifest.json"
expect_restore_rejection "$OUTSIDE_FILE" "a backup path outside BACKUP_DIR"
rm -f "$TAMPERED_FILE" "$TAMPERED_FILE.manifest.json"
TAMPERED_FILE=""
echo

echo "--- step 3: restore into an isolated scratch database ---"
RESTORE_OUTPUT="$("$RESTORE_SCRIPT" "$BACKUP_FILE")"
SCRATCH_DB="$(printf '%s\n' "$RESTORE_OUTPUT" | sed -n 's/^DB://p' | tail -n 1)"
if [[ -z "$SCRATCH_DB" ]]; then
    echo "ERROR: restore helper did not return a scratch database name." >&2
    exit 1
fi
echo "scratch database: $SCRATCH_DB"
echo

echo "--- step 4: compare schemas, constraints, indexes, and table row counts ---"
schema_inventory "$PGDATABASE" > "$TEMP_DIR/source.schemas"
schema_inventory "$SCRATCH_DB" > "$TEMP_DIR/restored.schemas"
if ! diff -u "$TEMP_DIR/source.schemas" "$TEMP_DIR/restored.schemas"; then
    echo "ERROR: restored schema inventory differs from source." >&2
    exit 1
fi

constraint_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.constraints"
constraint_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.constraints"
if ! diff -u "$TEMP_DIR/source.constraints" "$TEMP_DIR/restored.constraints"; then
    echo "ERROR: restored database constraints differ from source." >&2
    exit 1
fi

index_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.indexes"
index_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.indexes"
if ! diff -u "$TEMP_DIR/source.indexes" "$TEMP_DIR/restored.indexes"; then
    echo "ERROR: restored database indexes differ from source." >&2
    exit 1
fi

table_counts "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.counts"
table_counts "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.counts"
if ! diff -u "$TEMP_DIR/source.counts" "$TEMP_DIR/restored.counts"; then
    echo "ERROR: restored table row counts differ from source." >&2
    exit 1
fi
TABLES_CHECKED="$(wc -l < "$TEMP_DIR/source.counts" | tr -d ' ')"
echo "verified base tables: $TABLES_CHECKED"
echo

echo "--- step 5: compare financial invariants ---"
financial_invariants "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.invariants"
financial_invariants "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.invariants"
if ! diff -u "$TEMP_DIR/source.invariants" "$TEMP_DIR/restored.invariants"; then
    echo "ERROR: financial invariant results differ after restore." >&2
    exit 1
fi
if awk -F '\t' '$2 != 0 { bad = 1; print "FAIL " $1 ": " $2 " violations" > "/dev/stderr" } END { exit bad ? 1 : 0 }' "$TEMP_DIR/source.invariants"; then
    echo "financial invariants: all clear"
else
    echo "ERROR: source database contains financial invariant violations." >&2
    exit 1
fi
echo

echo "--- step 6: compare SQLx migration history ---"
migration_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT version, description, encode(checksum, 'hex'), success,
               execution_time,
               to_char(installed_on AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US')
        FROM _sqlx_migrations
        ORDER BY version"
}

migration_inventory "$PGDATABASE" > "$TEMP_DIR/source.migrations"
migration_inventory "$SCRATCH_DB" > "$TEMP_DIR/restored.migrations"
if ! diff -u "$TEMP_DIR/source.migrations" "$TEMP_DIR/restored.migrations"; then
    echo "ERROR: SQLx migration history differs after restore." >&2
    exit 1
fi
MIGRATIONS_CHECKED="$(wc -l < "$TEMP_DIR/source.migrations" | tr -d ' ')"
echo "SQLx migrations verified: $MIGRATIONS_CHECKED"
echo

END_EPOCH="$(date +%s)"
ELAPSED=$((END_EPOCH - START_EPOCH))
BACKUP_BYTES="$(stat -c '%s' "$BACKUP_FILE")"
echo "backup bytes: $BACKUP_BYTES"
echo "elapsed seconds: $ELAPSED (measured restore-drill duration; not an RTO commitment)"
echo "finished: $(date -u -Is)"
echo "===== RESTORE DRILL: PASS ====="
\\t' --command="
        SELECT e.extname, e.extversion, n.nspname
        FROM pg_extension e
        JOIN pg_namespace n ON n.oid = e.extnamespace
        ORDER BY 1"
}

table_counts() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' <<'SQL'
SELECT format(
    'SELECT %L, %L, count(*)::bigint FROM %I.%I',
    table_schema, table_name, table_schema, table_name
)
FROM information_schema.tables
WHERE table_type = 'BASE TABLE'
  AND table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY table_schema, table_name
\gexec
SQL
}

financial_invariants() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' <<'SQL'
SELECT 'unbalanced_posted_journals', count(*)::bigint
FROM accounting.journal_entry
WHERE status = 'POSTED' AND total_debit_minor <> total_credit_minor
UNION ALL
SELECT 'posted_journal_line_totals_mismatch', count(*)::bigint
FROM accounting.journal_entry e
LEFT JOIN (
    SELECT journal_id,
           COALESCE(SUM(debit_minor), 0) AS debit_total,
           COALESCE(SUM(credit_minor), 0) AS credit_total
    FROM accounting.journal_line
    GROUP BY journal_id
) l ON l.journal_id = e.id
WHERE e.status = 'POSTED'
  AND (
      COALESCE(l.debit_total, 0) <> e.total_debit_minor::numeric
      OR COALESCE(l.credit_total, 0) <> e.total_credit_minor::numeric
  )
UNION ALL
SELECT 'payroll_run_net_formula', count(*)::bigint
FROM payroll.payroll_run
WHERE net_minor <> gross_minor - advance_offset_minor - loan_offset_minor
UNION ALL
SELECT 'payroll_line_paid_over_net', count(*)::bigint
FROM payroll.payroll_line
WHERE paid_minor > net_payable_minor
UNION ALL
SELECT 'claim_paid_over_net', count(*)::bigint
FROM contractors.claim
WHERE paid_minor > net_minor
UNION ALL
SELECT 'supplier_invoice_paid_over_total', count(*)::bigint
FROM procurement.supplier_invoice
WHERE paid_minor > total_minor
UNION ALL
SELECT 'contractor_advance_recovery_out_of_range', count(*)::bigint
FROM contractors.contractor_advance
WHERE recovered_minor < 0 OR recovered_minor > amount_minor
UNION ALL
SELECT 'employee_advance_recovery_out_of_range', count(*)::bigint
FROM payroll.employee_advance
WHERE recovered_minor < 0 OR recovered_minor > amount_minor
UNION ALL
SELECT 'employee_loan_balance_out_of_range', count(*)::bigint
FROM payroll.employee_loan
WHERE balance_minor < 0 OR balance_minor > principal_minor
UNION ALL
SELECT 'asset_depreciation_over_depreciable', count(*)::bigint
FROM assets.fixed_asset
WHERE accumulated_depreciation_minor > cost_minor - salvage_minor
ORDER BY 1;
SQL
}

echo "===== YakLedger PostgreSQL backup/restore drill ====="
echo "source database: $PGDATABASE"
echo "started: $(date -u -Is)"
echo

echo "--- step 1: create and verify custom-format backup ---"
BACKUP_FILE="$("$BACKUP_SCRIPT")"
if [[ ! -s "$BACKUP_FILE" || ! -s "$BACKUP_FILE.manifest.json" ]]; then
    echo "ERROR: backup file or manifest was not produced." >&2
    exit 1
fi
echo "backup: $BACKUP_FILE"
echo

echo "--- step 2: prove checksum and path checks fail closed ---"
TAMPERED_FILE="${BACKUP_FILE}.tampered"
cp "$BACKUP_FILE" "$TAMPERED_FILE"
cp "$BACKUP_FILE.manifest.json" "$TAMPERED_FILE.manifest.json"
python3 - "$TAMPERED_FILE.manifest.json" "$(basename "$TAMPERED_FILE")" <<'PY'
import json
import sys

manifest_path, filename = sys.argv[1:]
with open(manifest_path, encoding="utf-8") as f:
    manifest = json.load(f)
manifest["file"] = filename
manifest["sha256"] = "0" * 64
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(manifest, f)
    f.write("\n")
PY
expect_restore_rejection "$TAMPERED_FILE" "a backup with a mismatched SHA-256"

OUTSIDE_FILE="$TEMP_DIR/$(basename "$BACKUP_FILE")"
cp "$BACKUP_FILE" "$OUTSIDE_FILE"
cp "$BACKUP_FILE.manifest.json" "$OUTSIDE_FILE.manifest.json"
expect_restore_rejection "$OUTSIDE_FILE" "a backup path outside BACKUP_DIR"
rm -f "$TAMPERED_FILE" "$TAMPERED_FILE.manifest.json"
TAMPERED_FILE=""
echo

echo "--- step 3: restore into an isolated scratch database ---"
RESTORE_OUTPUT="$("$RESTORE_SCRIPT" "$BACKUP_FILE")"
SCRATCH_DB="$(printf '%s\n' "$RESTORE_OUTPUT" | sed -n 's/^DB://p' | tail -n 1)"
if [[ -z "$SCRATCH_DB" ]]; then
    echo "ERROR: restore helper did not return a scratch database name." >&2
    exit 1
fi
echo "scratch database: $SCRATCH_DB"
echo

echo "--- step 4: compare schemas, constraints, indexes, and table row counts ---"
schema_inventory "$PGDATABASE" > "$TEMP_DIR/source.schemas"
schema_inventory "$SCRATCH_DB" > "$TEMP_DIR/restored.schemas"
if ! diff -u "$TEMP_DIR/source.schemas" "$TEMP_DIR/restored.schemas"; then
    echo "ERROR: restored schema inventory differs from source." >&2
    exit 1
fi

constraint_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.constraints"
constraint_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.constraints"
if ! diff -u "$TEMP_DIR/source.constraints" "$TEMP_DIR/restored.constraints"; then
    echo "ERROR: restored database constraints differ from source." >&2
    exit 1
fi

index_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.indexes"
index_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.indexes"
if ! diff -u "$TEMP_DIR/source.indexes" "$TEMP_DIR/restored.indexes"; then
    echo "ERROR: restored database indexes differ from source." >&2
    exit 1
fi

table_counts "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.counts"
table_counts "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.counts"
if ! diff -u "$TEMP_DIR/source.counts" "$TEMP_DIR/restored.counts"; then
    echo "ERROR: restored table row counts differ from source." >&2
    exit 1
fi
TABLES_CHECKED="$(wc -l < "$TEMP_DIR/source.counts" | tr -d ' ')"
echo "verified base tables: $TABLES_CHECKED"
echo

echo "--- step 5: compare financial invariants ---"
financial_invariants "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.invariants"
financial_invariants "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.invariants"
if ! diff -u "$TEMP_DIR/source.invariants" "$TEMP_DIR/restored.invariants"; then
    echo "ERROR: financial invariant results differ after restore." >&2
    exit 1
fi
if awk -F '\t' '$2 != 0 { bad = 1; print "FAIL " $1 ": " $2 " violations" > "/dev/stderr" } END { exit bad ? 1 : 0 }' "$TEMP_DIR/source.invariants"; then
    echo "financial invariants: all clear"
else
    echo "ERROR: source database contains financial invariant violations." >&2
    exit 1
fi
echo

echo "--- step 6: compare SQLx migration history ---"
migration_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT version, description, encode(checksum, 'hex'), success,
               execution_time,
               to_char(installed_on AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US')
        FROM _sqlx_migrations
        ORDER BY version"
}

migration_inventory "$PGDATABASE" > "$TEMP_DIR/source.migrations"
migration_inventory "$SCRATCH_DB" > "$TEMP_DIR/restored.migrations"
if ! diff -u "$TEMP_DIR/source.migrations" "$TEMP_DIR/restored.migrations"; then
    echo "ERROR: SQLx migration history differs after restore." >&2
    exit 1
fi
MIGRATIONS_CHECKED="$(wc -l < "$TEMP_DIR/source.migrations" | tr -d ' ')"
echo "SQLx migrations verified: $MIGRATIONS_CHECKED"
echo

END_EPOCH="$(date +%s)"
ELAPSED=$((END_EPOCH - START_EPOCH))
BACKUP_BYTES="$(stat -c '%s' "$BACKUP_FILE")"
echo "backup bytes: $BACKUP_BYTES"
echo "elapsed seconds: $ELAPSED (measured restore-drill duration; not an RTO commitment)"
echo "finished: $(date -u -Is)"
echo "===== RESTORE DRILL: PASS ====="
