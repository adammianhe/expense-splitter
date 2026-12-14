#!/usr/bin/env bash
# LOCAL ONLY. Loads the rebuilt baseline schema and then every migration into
# the local Supabase stack started with `supabase start`.
#
#   scripts/local-db-setup.sh          baseline + all migrations
#   scripts/local-db-setup.sh --step1  baseline + only the additive migration
#
# It refuses any database URL that is not on localhost.
set -euo pipefail

DB_URL="${LOCAL_DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "Refusing to run against a non-local database: $DB_URL" >&2; exit 1 ;;
esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
run() { echo "-> $1"; psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$1" >/dev/null; }

if psql "$DB_URL" -Atc "select to_regclass('public.sessions') is not null" | grep -q t; then
  echo "public.sessions already exists. Run 'supabase db reset' first for a clean start." >&2
  exit 1
fi

run "$ROOT/supabase/local/baseline.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  case "$f" in *.down.sql) continue ;; esac
  if [ "${1:-}" = "--step1" ] && [[ "$f" == *enable_rls_and_lock_storage* ]]; then continue; fi
  run "$f"
done
echo "Local database ready."
