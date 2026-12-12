#!/usr/bin/env bash
# Build a throwaway database from the migrations + seed and run the SQL tests.
# Works against any Postgres 15+ (PGHOST/PGPORT/PGUSER); uses the Supabase shim
# when the target is not a Supabase stack.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${TEST_DB:-greenthread_test}"

dropdb --if-exists "$DB" >/dev/null
createdb "$DB"
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f supabase/tests/shim/supabase_shim.sql
for f in supabase/migrations/*.sql; do
  psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$f"
done
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f supabase/seed.sql
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f supabase/seed_tariffs.sql

status=0
for t in supabase/tests/database/[0-9][0-9]_*.sql; do
  [[ "$(basename "$t")" == 00_* ]] && continue
  if ! psql -q -X -o /dev/null -v ON_ERROR_STOP=1 -d "$DB" -f supabase/tests/database/00_fixtures.sql -f "$t"; then
    echo "FAILED: $t"; status=1
  fi
done
[[ "${KEEP_DB:-}" == "1" ]] || dropdb "$DB"
exit $status
