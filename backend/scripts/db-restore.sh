#!/usr/bin/env bash
# Phase 6: database restore helper.
#
# Restores a logical backup (produced by scripts/db-backup.sh) so it can be
# verified. Prefers a scratch PostgreSQL database (requires CREATEDB); falls
# back to restoring into scratch schemas inside the existing database when
# CREATEDB is not available (e.g. a non-superuser dev role).
#
#   DATABASE_URL="postgresql://yl:...@localhost:5432/yl" ./scripts/db-restore.sh \
#       /path/to/yl-20261123-100000.sql
#
# Outputs (one per line):
#   DB:<scratch-db-name>                        when a separate database was created
#   SCHEMA:<scratch-schema>=<source-schema>     for each schema restored in fallback mode
#
# Requires: pg_dump, psql, createdb (PostgreSQL client tools).
set -euo pipefail

if [[ $# -lt 1 ]]; then
    echo "usage: $0 <backup-file.sql>" >&2
    exit 1
fi

BACKUP_FILE="$1"
if [[ ! -f "$BACKUP_FILE" ]]; then
    echo "ERROR: backup file not found: $BACKUP_FILE" >&2
    exit 1
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
    echo "ERROR: DATABASE_URL is not set (source backend/.env or export it)." >&2
    exit 1
fi

# Parse connection details from DATABASE_URL:
#   postgresql://user:password@host:5432/dbname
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

# Preferred path: a scratch database (needs CREATEDB / superuser).
SCRATCH_DB="yl_restore_$(date +%Y%m%d%H%M%S)"
if createdb --host="$DB_HOST" --port="$PGPORT" --username="$DB_USER" "$SCRATCH_DB" 2>/dev/null; then
    echo "== restoring backup into scratch database '${SCRATCH_DB}' ==" >&2
    psql --host="$DB_HOST" --port="$PGPORT" --username="$DB_USER" --dbname="$SCRATCH_DB" \
        --variable=ON_ERROR_STOP=1 --quiet --file="$BACKUP_FILE" >&2
    echo "DB:${SCRATCH_DB}"
    exit 0
fi

# Fallback: restore each source schema into a scratch schema in the same DB.
echo "== createdb unavailable; using per-schema scratch-restore fallback ==" >&2
SCHEMAS="$(psql --host="$DB_HOST" --port="$PGPORT" --username="$DB_USER" --dbname="$DB_NAME" \
    --quiet --no-align --tuples-only \
    -c "SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname != 'information_schema' ORDER BY nspname;" 2>/dev/null)"

TS="$(date +%Y%m%d%H%M%S)"
for SCHEMA in $SCHEMAS; do
    SCRATCH_SCHEMA="scratch_${SCHEMA}_${TS}"
    psql --host="$DB_HOST" --port="$PGPORT" --username="$DB_USER" --dbname="$DB_NAME" \
        --quiet -c "CREATE SCHEMA IF NOT EXISTS \"${SCRATCH_SCHEMA}\";" >&2
    DUMP_FILE="/tmp/opencode/_restore_${SCHEMA}.sql"
    pg_dump --dbname="$DATABASE_URL" --no-owner --no-privileges --schema="$SCHEMA" \
        --file="$DUMP_FILE" >&2
    # Remap every "schema." reference to the scratch schema name.
    sed -E "s/\b${SCHEMA}\./${SCRATCH_SCHEMA}./g" "$DUMP_FILE" \
        | psql --host="$DB_HOST" --port="$PGPORT" --username="$DB_USER" --dbname="$DB_NAME" \
        --variable=ON_ERROR_STOP=0 --quiet >&2
    echo "SCHEMA:${SCRATCH_SCHEMA}=${SCHEMA}"
    rm -f "$DUMP_FILE"
done
