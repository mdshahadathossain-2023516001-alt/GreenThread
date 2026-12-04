#!/usr/bin/env bash
# Rebuild packages/schema/src/database.types.ts from a fresh database built from the migrations.
# Uses PGHOST/PGPORT/PGUSER (and PGPASSWORD); needs pgvector installed on that server.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${TYPES_DB:-greenthread_types}"
PY="${PYTHON:-python3}"
dropdb --if-exists "$DB" >/dev/null
createdb "$DB"
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f supabase/tests/shim/supabase_shim.sql
for f in supabase/migrations/*.sql; do psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$f"; done
DATABASE_URL="postgresql://${PGUSER:-postgres}${PGPASSWORD:+:$PGPASSWORD}@${PGHOST:-127.0.0.1}:${PGPORT:-5432}/$DB" "$PY" scripts/gen_types.py
dropdb "$DB"
