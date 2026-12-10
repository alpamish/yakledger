#!/usr/bin/env bash
# Phase 1D: verified PostgreSQL custom-format backup.
#
# DATABASE_URL="postgresql://user:password@host:5432/database" ./scripts/db-backup.sh
#
# Produces a private, timestamped custom-format dump and SHA-256 JSON manifest.
# It never restores or writes to the source database.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=pg-connection-env.sh
source "$SCRIPT_DIR/pg-connection-env.sh"
load_pg_connection

TEMP_FILE=""
TEMP_MANIFEST=""
cleanup() {
    [[ -z "$TEMP_FILE" ]] || rm -f "$TEMP_FILE"
    [[ -z "$TEMP_MANIFEST" ]] || rm -f "$TEMP_MANIFEST"
    cleanup_pg_connection
}
trap cleanup EXIT

BACKUP_DIR="${BACKUP_DIR:-$SCRIPT_DIR/../var/backups/postgres}"
mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$(realpath -e "$BACKUP_DIR")"
chmod 700 "$BACKUP_DIR"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
if [[ ! "$RETENTION_DAYS" =~ ^[1-9][0-9]*$ ]]; then
    echo "ERROR: BACKUP_RETENTION_DAYS must be a positive integer." >&2
    exit 1
fi

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)-$$"
BACKUP_FILE="$BACKUP_DIR/yakledger-pg-$TIMESTAMP.dump"
TEMP_FILE="$BACKUP_FILE.part"
MANIFEST_FILE="$BACKUP_FILE.manifest.json"
TEMP_MANIFEST="$MANIFEST_FILE.part"

echo "== backing up PostgreSQL database '$PGDATABASE' ==" >&2
pg_dump \
    --host="$PGHOST" \
    --port="$PGPORT" \
    --username="$PGUSER" \
    --dbname="$PGDATABASE" \
    --format=custom \
    --compress=9 \
    --no-owner \
    --no-privileges \
    --lock-wait-timeout=30s \
    --file="$TEMP_FILE"

# Validate that pg_restore can read the archive before publishing it.
pg_restore --list "$TEMP_FILE" >/dev/null
CHECKSUM="$(sha256sum "$TEMP_FILE" | awk '{print $1}')"
SIZE_BYTES="$(stat -c '%s' "$TEMP_FILE")"
SERVER_VERSION="$(psql --no-psqlrc --dbname="$PGDATABASE" --set=ON_ERROR_STOP=1 --tuples-only --no-align --command='SHOW server_version')"
DUMP_VERSION="$(pg_dump --version)"

python3 - "$TEMP_MANIFEST" "$BACKUP_FILE" "$TIMESTAMP" "$PGDATABASE" "$CHECKSUM" "$SIZE_BYTES" "$SERVER_VERSION" "$DUMP_VERSION" <<'PY'
import json
import sys
from datetime import datetime, timezone

manifest_path, backup_file, timestamp, database, checksum, size, server_version, dump_version = sys.argv[1:]
manifest = {
    "format": "postgresql-custom",
    "kind": "postgres",
    "file": backup_file.split("/")[-1],
    "created_at": datetime.now(timezone.utc).isoformat(),
    "timestamp": timestamp,
    "database": database,
    "sha256": checksum,
    "size_bytes": int(size),
    "server_version": server_version.strip(),
    "pg_dump_version": dump_version.strip(),
}
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")
PY

chmod 600 "$TEMP_FILE" "$TEMP_MANIFEST"
mv "$TEMP_FILE" "$BACKUP_FILE"
mv "$TEMP_MANIFEST" "$MANIFEST_FILE"

ROTATED=0
while IFS= read -r -d '' old_backup; do
    rm -f "$old_backup" "$old_backup.manifest.json"
    ROTATED=$((ROTATED + 1))
done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'yakledger-pg-*.dump' -mtime "+$RETENTION_DAYS" -print0)

echo "== verified backup published (retention=$RETENTION_DAYS days, rotated=$ROTATED) ==" >&2
ls -lh "$BACKUP_FILE" "$MANIFEST_FILE" >&2
printf '%s\n' "$BACKUP_FILE"
