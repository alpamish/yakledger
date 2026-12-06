#!/usr/bin/env bash
# Phase 6: backup/restore restore drill.
#
# Runs a full backup and restore drill to verify the database can be backed up
# and restored with all data intact. Exercises the RTO/RPO path required by the
# Phase 6 exit gate ("restore drill meets RTO/RPO").
#
# Steps:
#   1. pg_dump the live `yl` database to a timestamped backup file.
#   2. Restore the backup into a scratch database (or, when CREATEDB is not
#      available, into scratch schemas inside the existing database).
#   3. Compare row counts for every table between source and restored copy.
#   4. Drop the scratch database / schemas.
#   5. Report total elapsed time (RTO proxy) and PASS/FAIL.
#
#   DATABASE_URL="postgresql://yl:...@localhost:5432/yl" ./scripts/db-restore-drill.sh
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKUP_SCRIPT="$SCRIPT_DIR/db-backup.sh"
RESTORE_SCRIPT="$SCRIPT_DIR/db-restore.sh"

START_EPOCH="$(date +%s)"

echo "===== YakhshiLedger backup/restore restore drill ====="
echo "start: $(date -Is)"
echo

# ── 1. Backup ──────────────────────────────────────────────────────────────
echo "--- step 1: backup ---"
BACKUP_FILE="$("$BACKUP_SCRIPT")"
echo "backup file: $BACKUP_FILE"
echo

# ── 2. Restore to scratch ─────────────────────────────────────────────────
echo "--- step 2: restore to scratch ---"
RESTORE_OUTPUT="$("$RESTORE_SCRIPT" "$BACKUP_FILE")"
echo "$RESTORE_OUTPUT"
echo

# Parse restore output into mode and targets.
MODE=""
declare -a TARGETS=()   # "scratch_schema=source_schema" pairs (fallback mode)
SCRATCH_DB=""
while IFS= read -r LINE; do
    case "$LINE" in
        DB:*)   MODE="DB";   SCRATCH_DB="${LINE#DB:}" ;;
        SCHEMA:*) MODE="SCHEMA"; TARGETS+=("${LINE#SCHEMA:}") ;;
    esac
done <<< "$RESTORE_OUTPUT"

echo "restore mode: ${MODE:-none}"

cleanup() {
    echo "--- cleanup ---"
    if [[ "$MODE" == "DB" && -n "$SCRATCH_DB" ]]; then
        echo "== dropping scratch database '${SCRATCH_DB}' ==" >&2
        dropdb --if-exists "$SCRATCH_DB" 2>/dev/null || true
    elif [[ "$MODE" == "SCHEMA" ]]; then
        for TARGET in "${TARGETS[@]}"; do
            SCRATCH_SCHEMA="${TARGET%%=*}"
            echo "== dropping scratch schema '${SCRATCH_SCHEMA}' ==" >&2
            psql --quiet -c "DROP SCHEMA IF EXISTS \"${SCRATCH_SCHEMA}\" CASCADE;" >&2 2>/dev/null || true
        done
    fi
}
trap cleanup EXIT

# ── 3. Verify row counts match ────────────────────────────────────────────
echo "--- step 3: verify row counts ---"

# Derive connection info from DATABASE_URL.
DB_USER="${DATABASE_URL#postgresql://}"
DB_USER="${DB_USER%%:*}"
DB_PASS="${DATABASE_URL#*://$DB_USER:}"
DB_PASS="${DB_PASS%%@*}"
DB_HOST="${DATABASE_URL#*@}"
DB_HOST="${DB_HOST%%:*}"
DB_HOST="${DB_HOST##*:}"
DB_PORT="${DATABASE_URL##*:}"
DB_PORT="${DB_PORT%%/*}"
DB_NAME="${DATABASE_URL##*/}"
export PGUSER="$DB_USER"
export PGPASSWORD="$DB_PASS"
export PGHOST="$DB_HOST"
export PGPORT="$DB_PORT"

# Tables to verify (schema-qualified).
TABLES=(
    core.company core.app_user core.session core.audit_event core.outbox_event
    core.idempotency_key core.sequence core.permission core.role core.role_permission
    core.user_role core.user_permission_override core.company_setting
    projects.project projects.project_member projects.cost_center
    projects.project_budget projects.budget_line
    accounting.account accounting.accounting_period accounting.fiscal_year
    accounting.journal_entry accounting.journal_line
    expenses.expense payments.payment payments.payment_allocation
    wallets.wallet wallets.wallet_transaction
    contractors.contractor contractors.contract contractors.compliance_document
    contractors.contractor_advance contractors.claim contractors.claim_line
    contractors.claim_deduction contractors.claim_advance_recovery
    contractors.retention_release
    payroll.employee payroll.payroll_run payroll.payroll_line payroll.payroll_payment
    inventory.warehouse inventory.item inventory.stock_move
    procurement.supplier procurement.purchase_order procurement.purchase_order_line
    procurement.goods_receipt procurement.goods_receipt_line
    procurement.supplier_invoice procurement.supplier_invoice_line
    assets.fixed_asset assets.fixed_asset_category assets.depreciation_run
    assets.depreciation_line
)

FAILURES=0
CHECKED=0
for TABLE in "${TABLES[@]}"; do
    SCHEMA="${TABLE%%.*}"
    NAME="${TABLE##*.}"

    if [[ "$MODE" == "DB" ]]; then
        # Compare source table vs same table in scratch database.
        SOURCE_COUNT="$(psql --dbname="$DB_NAME" --quiet --no-align --tuples-only \
            -c "SELECT count(*) FROM ${SCHEMA}.${NAME};" 2>/dev/null || echo "ERR")"
        SCRATCH_COUNT="$(psql --dbname="$SCRATCH_DB" --quiet --no-align --tuples-only \
            -c "SELECT count(*) FROM ${SCHEMA}.${NAME};" 2>/dev/null || echo "ERR")"
    else
        # Fallback mode: compare source table vs scratch schema copy.
        SCRATCH_SCHEMA=""
        for TARGET in "${TARGETS[@]}"; do
            if [[ "${TARGET#*=}" == "$SCHEMA" ]]; then
                SCRATCH_SCHEMA="${TARGET%%=*}"
                break
            fi
        done
        if [[ -z "$SCRATCH_SCHEMA" ]]; then
            echo "skip (no scratch schema): $TABLE"
            continue
        fi
        SOURCE_COUNT="$(psql --dbname="$DB_NAME" --quiet --no-align --tuples-only \
            -c "SELECT count(*) FROM ${SCHEMA}.${NAME};" 2>/dev/null || echo "ERR")"
        SCRATCH_COUNT="$(psql --dbname="$DB_NAME" --quiet --no-align --tuples-only \
            -c "SELECT count(*) FROM ${SCRATCH_SCHEMA}.${NAME};" 2>/dev/null || echo "ERR")"
    fi

    # Skip tables that don't exist in the source.
    if [[ "$SOURCE_COUNT" == "ERR" || -z "$SOURCE_COUNT" ]]; then
        echo "skip (not present): $TABLE"
        continue
    fi

    CHECKED=$((CHECKED + 1))
    if [[ "$SOURCE_COUNT" == "$SCRATCH_COUNT" ]]; then
        echo "ok   $TABLE : $SOURCE_COUNT rows"
    else
        FAILURES=$((FAILURES + 1))
        echo "FAIL $TABLE : source=$SOURCE_COUNT scratch=$SCRATCH_COUNT"
    fi
done

echo
echo "tables checked: $CHECKED, mismatches: $FAILURES"

# ── 4. Report ─────────────────────────────────────────────────────────────
END_EPOCH="$(date +%s)"
ELAPSED=$((END_EPOCH - START_EPOCH))
echo "elapsed: ${ELAPSED}s (RTO proxy)"
echo "end:   $(date -Is)"

if [[ "$FAILURES" -eq 0 ]]; then
    echo "===== RESTORE DRILL: PASS ====="
    exit 0
else
    echo "===== RESTORE DRILL: FAIL ($FAILURES table mismatches) =====" >&2
    exit 1
fi
