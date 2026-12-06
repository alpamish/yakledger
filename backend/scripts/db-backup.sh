#!/usr/bin/env bash
# Phase 6: database backup drill.
#
# Takes a logical backup of the YakhshiLedger PostgreSQL database (`pg_dump`
# plain SQL) into a timestamped file under `backend/var/backups/`.
#
#   DATABASE_URL="postgresql://yl:...@localhost:5432/yl" ./scripts/db-backup.sh
#
# Requires: pg_dump, psql (PostgreSQL client tools).
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-$(dirname "$0")/../var/backups}"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_FILE="${BACKUP_DIR}/yl-${TIMESTAMP}.sql"

mkdir -p "$BACKUP_DIR"

if [[ -z "${DATABASE_URL:-}" ]]; then
    echo "ERROR: DATABASE_URL is not set (source backend/.env or export it)." >&2
    exit 1
fi

# Derive the database name from the URL for pg_dump -d.
DB_NAME="${DATABASE_URL##*/}"

echo "== backing up database '${DB_NAME}' ==" >&2
pg_dump --dbname="$DATABASE_URL" --no-owner --no-privileges --verbose \
    --file="$BACKUP_FILE"

echo "== backup written ==" >&2
ls -lh "$BACKUP_FILE" >&2
echo "$BACKUP_FILE"
