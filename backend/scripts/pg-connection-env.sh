#!/usr/bin/env bash
# Shared PostgreSQL connection bootstrap for backup/restore scripts.
# Parses DATABASE_URL without putting the password in child-process arguments.
# Requires python3 and standard libpq client tools.
set -euo pipefail

load_pg_connection() {
    if [[ -z "${DATABASE_URL:-}" ]]; then
        echo "ERROR: DATABASE_URL is not set." >&2
        return 1
    fi

    local env_file pass_file
    if ! env_file="$(mktemp "${TMPDIR:-/tmp}/yakledger-pg-env.XXXXXX")"; then
        return 1
    fi
    if ! pass_file="$(mktemp "${TMPDIR:-/tmp}/yakledger-pgpass.XXXXXX")"; then
        rm -f "$env_file"
        return 1
    fi
    if ! chmod 600 "$env_file" "$pass_file"; then
        rm -f "$env_file" "$pass_file"
        return 1
    fi

    if ! python3 - "$env_file" "$pass_file" <<'PY'
import os
import shlex
import sys
from urllib.parse import parse_qs, unquote, urlsplit

url = os.environ["DATABASE_URL"]
env_path, pass_path = sys.argv[1:3]
parsed = urlsplit(url)
if parsed.scheme not in ("postgres", "postgresql"):
    raise SystemExit("DATABASE_URL must use postgres:// or postgresql://")

query = parse_qs(parsed.query)
host = parsed.hostname or query.get("host", [os.getenv("PGHOST", "localhost")])[0]
port = parsed.port or int(query.get("port", [os.getenv("PGPORT", "5432")])[0])
user = unquote(parsed.username or os.getenv("PGUSER", ""))
password = unquote(parsed.password or "")
database = unquote(query.get("dbname", [parsed.path.lstrip("/").split("/", 1)[0]])[-1])
if not user or not database:
    raise SystemExit("DATABASE_URL must include a username and database name")
if any("\n" in value or "\r" in value or "\t" in value for value in (host, user, database, password)):
    raise SystemExit("DATABASE_URL contains unsupported control characters")

def pgpass_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace(":", "\\:")

if password:
    with open(pass_path, "w", encoding="utf-8") as f:
        # The same credential is used for the source, maintenance, and unique
        # scratch databases created during restore verification.
        f.write(":".join(pgpass_escape(v) for v in (host, str(port), "*", user, password)) + "\n")
    os.chmod(pass_path, 0o600)
else:
    os.unlink(pass_path)
    pass_path = ""

settings = {
    "PGHOST": host,
    "PGPORT": str(port),
    "PGUSER": user,
    "PGDATABASE": database,
    "PGCONNECT_TIMEOUT": os.getenv("PGCONNECT_TIMEOUT", "10"),
    "PGAPPNAME": os.getenv("PGAPPNAME", "yakledger-backup"),
}
for key in ("sslmode", "sslrootcert", "sslcert", "sslkey", "application_name"):
    if key in query and query[key]:
        env_key = "PGAPPNAME" if key == "application_name" else "PG" + key.upper()
        settings[env_key] = query[key][0]
if pass_path:
    settings["PGPASSFILE"] = pass_path

with open(env_path, "w", encoding="utf-8") as f:
    for key, value in settings.items():
        f.write(f"export {key}={shlex.quote(value)}\n")
PY
    then
        rm -f "$env_file" "$pass_file"
        return 1
    fi

    # The generated file is private and contains only shell-escaped connection
    # settings plus the temporary passfile path; the password itself stays in
    # the mode-0600 passfile and never appears in process arguments.
    # shellcheck disable=SC1090
    source "$env_file"
    rm -f "$env_file"
    PG_PASSFILE_TEMP="$pass_file"
    export PG_PASSFILE_TEMP
}

cleanup_pg_connection() {
    if [[ -n "${PG_PASSFILE_TEMP:-}" && -f "$PG_PASSFILE_TEMP" ]]; then
        rm -f "$PG_PASSFILE_TEMP"
    fi
}
