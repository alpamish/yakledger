#!/usr/bin/env bash
# Phase 1D: fail-closed PostgreSQL restore verifier.
#
# Restores ONLY into a new scratch database. This script intentionally has no
# live-database restore mode. The caller is responsible for dropping DB:<name>
# after validation.
#
# DATABASE_URL="postgresql://user:password@host:5432/database" ./scripts/db-restore.sh <backup-name-or-path>
set -euo pipefail
umask 077

if [[ $# -ne 1 ]]; then
    echo "usage: $0 <backup-name-or-path>" >&2
    exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=pg-connection-env.sh
source "$SCRIPT_DIR/pg-connection-env.sh"
load_pg_connection

SCRATCH_DB=""
KEEP_SCRATCH=0
cleanup() {
    if [[ "$KEEP_SCRATCH" -eq 0 && -n "$SCRATCH_DB" ]]; then
        dropdb --maintenance-db="$PGDATABASE" --if-exists "$SCRATCH_DB" >/dev/null 2>&1 || true
    fi
    cleanup_pg_connection
}
trap cleanup EXIT

BACKUP_DIR="${BACKUP_DIR:-$SCRIPT_DIR/../var/backups/postgres}"
if [[ ! -d "$BACKUP_DIR" ]]; then
    echo "ERROR: backup directory not found: $BACKUP_DIR" >&2
    exit 1
fi
BACKUP_DIR_REAL="$(realpath -e "$BACKUP_DIR")"

if [[ "$1" = /* ]]; then
    CANDIDATE="$1"
else
    CANDIDATE="$BACKUP_DIR_REAL/$1"
fi
if [[ ! -f "$CANDIDATE" ]]; then
    echo "ERROR: backup file not found: $CANDIDATE" >&2
    exit 1
fi
BACKUP_FILE="$(realpath -e "$CANDIDATE")"
case "$BACKUP_FILE" in
    "$BACKUP_DIR_REAL"/*) ;;
    *)
        echo "ERROR: restore input must be inside BACKUP_DIR." >&2
        exit 1
        ;;
esac

MANIFEST_FILE="$BACKUP_FILE.manifest.json"
if [[ ! -f "$MANIFEST_FILE" ]]; then
    echo "ERROR: backup manifest is missing: $MANIFEST_FILE" >&2
    exit 1
fi
MANIFEST_REAL="$(realpath -e "$MANIFEST_FILE")"
case "$MANIFEST_REAL" in
    "$BACKUP_DIR_REAL"/*) ;;
    *)
        echo "ERROR: backup manifest must remain inside BACKUP_DIR." >&2
        exit 1
        ;;
esac

# Validate manifest type, filename, byte size, and SHA-256 before creating a DB.
python3 - "$BACKUP_FILE" "$MANIFEST_FILE" "$PGDATABASE" <<'PY'
import hashlib
import json
import os
import sys

backup_path, manifest_path, expected_database = sys.argv[1:4]
with open(manifest_path, encoding="utf-8") as f:
    manifest = json.load(f)
if manifest.get("kind") != "postgres" or manifest.get("format") != "postgresql-custom":
    raise SystemExit("ERROR: manifest is not a PostgreSQL custom-format backup")
if manifest.get("file") != os.path.basename(backup_path):
    raise SystemExit("ERROR: manifest filename does not match backup")
if manifest.get("database") != expected_database:
    raise SystemExit("ERROR: backup manifest database does not match the configured source database")
if manifest.get("size_bytes") != os.path.getsize(backup_path):
    raise SystemExit("ERROR: backup size does not match manifest")
digest = hashlib.sha256()
with open(backup_path, "rb") as f:
    for chunk in iter(lambda: f.read(1024 * 1024), b""):
        digest.update(chunk)
if digest.hexdigest() != manifest.get("sha256"):
    raise SystemExit("ERROR: backup SHA-256 does not match manifest")
PY

pg_restore --list "$BACKUP_FILE" >/dev/null

SCRATCH_DB="yl_restore_$(date -u +%Y%m%d%H%M%S)_${BASHPID}"

echo "== creating isolated restore database '$SCRATCH_DB' ==" >&2
if ! createdb --maintenance-db="$PGDATABASE" --template=template0 "$SCRATCH_DB"; then
    echo "ERROR: cannot create a scratch database; restore drill fails closed (no schema fallback)." >&2
    exit 1
fi

echo "== restoring verified archive into scratch database ==" >&2
pg_restore \
    --dbname="$SCRATCH_DB" \
    --no-owner \
    --no-privileges \
    --exit-on-error \
    --single-transaction \
    "$BACKUP_FILE"

# Confirm this is a YakLedger PostgreSQL database and the restored catalog is queryable.
IDENTITY_OK="$(psql --no-psqlrc --dbname="$SCRATCH_DB" --set=ON_ERROR_STOP=1 --tuples-only --no-align --command="SELECT CASE WHEN to_regclass('core.company') IS NOT NULL AND to_regclass('accounting.journal_entry') IS NOT NULL THEN 1 ELSE 0 END")"
if [[ "$IDENTITY_OK" != "1" ]]; then
    echo "ERROR: restored database is missing required YakLedger schemas." >&2
    exit 1
fi

TABLE_COUNT="$(psql --no-psqlrc --dbname="$SCRATCH_DB" --set=ON_ERROR_STOP=1 --tuples-only --no-align --command="SELECT count(*) FROM information_schema.tables WHERE table_type='BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema')")"
if [[ "$TABLE_COUNT" -le 0 ]]; then
    echo "ERROR: restored database contains no application tables." >&2
    exit 1
fi

KEEP_SCRATCH=1
echo "== restore succeeded: $TABLE_COUNT base tables ==" >&2
printf 'DB:%s\n' "$SCRATCH_DB"
