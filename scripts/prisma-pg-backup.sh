#!/usr/bin/env bash
# Verified backup / scratch-only restore check for the Prisma PostgreSQL schema
# (prisma/schema.pg.prisma; PG_DATABASE_URL / PG_DIRECT_URL).
#
# Usage:
#   PG_DIRECT_URL="postgresql://user:password@host:5432/database" \
#     ./scripts/prisma-pg-backup.sh
#   PG_DIRECT_URL="..." ./scripts/prisma-pg-backup.sh --verify <backup-name-or-path>
#
# This script never restores over the live/source database. `--verify` creates a
# unique scratch database, restores the verified archive into it, compares table
# inventory and row counts against the source, and drops the scratch database on
# exit (set KEEP_SCRATCH=1 to keep it for inspection).
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PG_ENV_SCRIPT="$SCRIPT_DIR/../backend/scripts/pg-connection-env.sh"

if [[ ! -f "$PG_ENV_SCRIPT" ]]; then
    echo "ERROR: PostgreSQL connection helper not found: $PG_ENV_SCRIPT" >&2
    exit 1
fi

MODE="backup"
VERIFY_INPUT=""
if [[ $# -gt 0 ]]; then
    if [[ "$1" == "--verify" && $# -eq 2 ]]; then
        MODE="verify"
        VERIFY_INPUT="$2"
    else
        echo "usage: $0 [--verify <backup-name-or-path>]" >&2
        exit 2
    fi
fi

# pg-connection-env.sh reads DATABASE_URL; pin it to the direct Prisma
# PostgreSQL URL for this process only and never log the value.
if [[ -z "${PG_DIRECT_URL:-}" ]]; then
    echo "ERROR: PG_DIRECT_URL is required for Prisma PostgreSQL backups." >&2
    exit 1
fi
ORIGINAL_DATABASE_URL="${DATABASE_URL-}"
ORIGINAL_DATABASE_URL_SET=0
if [[ -n "${DATABASE_URL+x}" ]]; then
    ORIGINAL_DATABASE_URL_SET=1
fi
export DATABASE_URL="$PG_DIRECT_URL"
# shellcheck source=../backend/scripts/pg-connection-env.sh
source "$PG_ENV_SCRIPT"
load_pg_connection

SCRATCH_DB=""
KEEP_SCRATCH="${KEEP_SCRATCH:-0}"
TEMP_FILE=""
TEMP_MANIFEST=""

restore_database_url() {
    if [[ "$ORIGINAL_DATABASE_URL_SET" -eq 1 ]]; then
        export DATABASE_URL="$ORIGINAL_DATABASE_URL"
    else
        unset DATABASE_URL || true
    fi
}

cleanup() {
    if [[ "$MODE" == "verify" && "$KEEP_SCRATCH" -eq 0 && -n "$SCRATCH_DB" ]]; then
        dropdb --maintenance-db="$PGDATABASE" --if-exists "$SCRATCH_DB" >/dev/null 2>&1 || true
    fi
    [[ -z "$TEMP_FILE" ]] || rm -f "$TEMP_FILE"
    [[ -z "$TEMP_MANIFEST" ]] || rm -f "$TEMP_MANIFEST"
    cleanup_pg_connection
    restore_database_url
}
trap cleanup EXIT

BACKUP_DIR="${BACKUP_DIR:-$SCRIPT_DIR/../backups/prisma-postgres}"
mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$(realpath -e "$BACKUP_DIR")"
chmod 700 "$BACKUP_DIR"

table_inventory() {
    local database="$1"
    psql --no-psqlrc --dbname="$database" --set=ON_ERROR_STOP=1 \
        --tuples-only --no-align --field-separator=$'\t' --command="
        SELECT table_schema, table_name
        FROM information_schema.tables
        WHERE table_type = 'BASE TABLE'
          AND table_schema NOT IN ('pg_catalog', 'information_schema')
          AND table_schema NOT LIKE 'pg_toast%'
        ORDER BY 1, 2"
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
  AND table_schema NOT LIKE 'pg_toast%'
ORDER BY table_schema, table_name
\gexec
SQL
}

if [[ "$MODE" == "backup" ]]; then
    RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
    if [[ ! "$RETENTION_DAYS" =~ ^[1-9][0-9]*$ ]]; then
        echo "ERROR: BACKUP_RETENTION_DAYS must be a positive integer." >&2
        exit 1
    fi

    TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)-$$"
    BACKUP_FILE="$BACKUP_DIR/yakledger-prisma-pg-$TIMESTAMP.dump"
    TEMP_FILE="$BACKUP_FILE.part"
    MANIFEST_FILE="$BACKUP_FILE.manifest.json"
    TEMP_MANIFEST="$MANIFEST_FILE.part"

    echo "== backing up Prisma PostgreSQL database '$PGDATABASE' ==" >&2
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
    "profile": "prisma",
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
    TEMP_FILE=""
    TEMP_MANIFEST=""

    ROTATED=0
    while IFS= read -r -d '' old_backup; do
        rm -f "$old_backup" "$old_backup.manifest.json"
        ROTATED=$((ROTATED + 1))
    done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'yakledger-prisma-pg-*.dump' -mtime "+$RETENTION_DAYS" -print0)

    echo "== verified Prisma PostgreSQL backup published (retention=$RETENTION_DAYS days, rotated=$ROTATED) ==" >&2
    printf '%s\n' "$BACKUP_FILE"
    exit 0
fi

# ---------------------------------------------------------------------------
# --verify: restore only into a unique scratch database and compare counts.
# ---------------------------------------------------------------------------

if [[ "$VERIFY_INPUT" == /* ]]; then
    CANDIDATE="$VERIFY_INPUT"
else
    CANDIDATE="$BACKUP_DIR/$VERIFY_INPUT"
fi
if [[ ! -f "$CANDIDATE" ]]; then
    echo "ERROR: backup file not found: $CANDIDATE" >&2
    exit 1
fi
BACKUP_FILE="$(realpath -e "$CANDIDATE")"
case "$BACKUP_FILE" in
    "$BACKUP_DIR"/*) ;;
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
    "$BACKUP_DIR"/*) ;;
    *)
        echo "ERROR: backup manifest must remain inside BACKUP_DIR." >&2
        exit 1
        ;;
esac

python3 - "$BACKUP_FILE" "$MANIFEST_FILE" "$PGDATABASE" <<'PY'
import hashlib
import json
import os
import sys

backup_path, manifest_path, expected_database = sys.argv[1:4]
with open(manifest_path, encoding="utf-8") as f:
    manifest = json.load(f)
if (
    manifest.get("kind") != "postgres"
    or manifest.get("format") != "postgresql-custom"
    or manifest.get("profile") != "prisma"
):
    raise SystemExit("ERROR: manifest is not a Prisma PostgreSQL custom-format backup")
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

SCRATCH_DB="yl_prisma_restore_$(date -u +%Y%m%d%H%M%S)_${BASHPID}"
if [[ "$SCRATCH_DB" == "$PGDATABASE" ]]; then
    echo "ERROR: refusing to restore over the source database." >&2
    exit 1
fi

TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/yakledger-prisma-pg-verify.XXXXXX")"
cleanup_verify() {
    rm -rf "$TEMP_DIR"
    cleanup
}
trap cleanup_verify EXIT

echo "== creating isolated restore database '$SCRATCH_DB' ==" >&2
if ! createdb --maintenance-db="$PGDATABASE" --template=template0 "$SCRATCH_DB"; then
    echo "ERROR: cannot create a scratch database; verification fails closed." >&2
    exit 1
fi

echo "== restoring verified archive into scratch database ==" >&2
# Newer pg_dump clients (17+) emit `SET transaction_timeout = 0;` in the
# preamble, which older servers (e.g. PostgreSQL 16) reject. Stream the
# archive through psql and drop only that preamble statement; the first COPY
# block and everything after it is passed through untouched.
pg_restore \
    --no-owner \
    --no-privileges \
    --file=- \
    "$BACKUP_FILE" \
    | awk '
        BEGIN { in_data = 0 }
        /^COPY / { in_data = 1 }
        !in_data && $0 == "SET transaction_timeout = 0;" { next }
        { print }
    ' \
    | psql \
        --no-psqlrc \
        --dbname="$SCRATCH_DB" \
        --set=ON_ERROR_STOP=1 \
        --single-transaction \
        --quiet

IDENTITY_OK="$(psql --no-psqlrc --dbname="$SCRATCH_DB" --set=ON_ERROR_STOP=1 --tuples-only --no-align --command="SELECT CASE WHEN to_regclass('public.\"User\"') IS NOT NULL AND to_regclass('public.\"Contractor\"') IS NOT NULL THEN 1 ELSE 0 END")"
if [[ "$IDENTITY_OK" != "1" ]]; then
    echo "ERROR: restored database is missing required Prisma tables." >&2
    exit 1
fi

table_inventory "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.tables"
table_inventory "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.tables"
if ! diff -u "$TEMP_DIR/source.tables" "$TEMP_DIR/restored.tables"; then
    echo "ERROR: restored table inventory differs from source." >&2
    exit 1
fi

table_counts "$PGDATABASE" | LC_ALL=C sort > "$TEMP_DIR/source.counts"
table_counts "$SCRATCH_DB" | LC_ALL=C sort > "$TEMP_DIR/restored.counts"
if ! diff -u "$TEMP_DIR/source.counts" "$TEMP_DIR/restored.counts"; then
    echo "ERROR: restored table row counts differ from source." >&2
    exit 1
fi

TABLES_CHECKED="$(wc -l < "$TEMP_DIR/source.counts" | tr -d ' ')"
if [[ "$TABLES_CHECKED" -le 0 ]]; then
    echo "ERROR: restored database contains no application tables." >&2
    exit 1
fi

echo "RESTORE VERIFY PASS: $TABLES_CHECKED base tables match source row counts" >&2
if [[ "$KEEP_SCRATCH" -eq 1 ]]; then
    echo "scratch database retained: $SCRATCH_DB" >&2
    printf 'DB:%s\n' "$SCRATCH_DB"
fi
