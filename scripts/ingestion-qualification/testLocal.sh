#!/usr/bin/env bash
# Run from the API checkout. Only reviewed migration files from the given Git revision are read.
set -euo pipefail
umask 077
database="${1:?Pass the local database repository path and its reviewed commit SHA}"
commit="${2:?Pass the full database commit SHA}"
[[ "$commit" =~ ^[a-f0-9]{40}$ ]] && [[ "$(git -C "$database" rev-parse --verify "$commit^{commit}")" = "$commit" ]] || exit 2
pg_bin="${PG_BINDIR:-$(dirname "$(command -v initdb)")}"
root="$(mktemp -d /tmp/recoup-ingestion-XXXXXXXX)"
cleanup() {
  if [[ -f "$root/data/postmaster.pid" ]]; then
    "$pg_bin/pg_ctl" -D "$root/data" -m immediate -w stop >/dev/null || return 1
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))' >"$root/password"
# Unix socket for the catalog. Only the existing destination test uses password-protected loopback.
env -i LC_ALL=C PATH="$PATH" "$pg_bin/initdb" --no-sync --no-locale -E UTF8 --wal-segsize=1 \
  -D "$root/data" -U ingestion_fixture --auth-local=trust --auth-host=scram-sha-256 \
  --pwfile="$root/password" >"$root/init.log"
# Another process may claim the loopback port between probing it and PostgreSQL binding it.
for attempt in 1 2 3; do
  port="$(node -e 'const s=require("node:net").createServer(); s.listen(0,"127.0.0.1",()=>{console.log(s.address().port); s.close()})')"
  log="$root/server-$attempt.log"
  if env -i LC_ALL=C PATH="$PATH" "$pg_bin/pg_ctl" -D "$root/data" -l "$log" -w \
    -o "-k $root -p $port -h 127.0.0.1 -c shared_buffers=8MB -c max_connections=12 -c min_wal_size=2MB -c max_wal_size=16MB" start >/dev/null; then
    break
  fi
  if [[ "$attempt" == 3 || -f "$root/data/postmaster.pid" ]] || ! grep -q 'could not bind .*Address already in use' "$log"; then
    tail -5 "$log" >&2
    exit 1
  fi
done
sql() {
  env -i LC_ALL=C PATH="$PATH" "$pg_bin/psql" -X -w -q -v ON_ERROR_STOP=1 -h "$root" -p "$port" -U ingestion_fixture -d postgres
}
sql <<'SQL'
CREATE DATABASE ingestion_test;
CREATE ROLE service_role BYPASSRLS;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE TABLE public.accounts(id uuid PRIMARY KEY);
CREATE TABLE public.account_organization_ids(account_id uuid REFERENCES public.accounts, organization_id uuid REFERENCES public.accounts);
CREATE TABLE public.sites(id uuid PRIMARY KEY);
GRANT USAGE ON SCHEMA public TO service_role, anon, authenticated;
SQL
for migration in 20260929010000_site_activity.sql 20261110010000_ingestion_catalog.sql 20261110010100_ingestion_catalog_page_budget.sql; do
  git -C "$database" show "$commit:supabase/migrations/$migration" | sql
done
"$pg_bin/pg_ctl" --version
echo "Local synthetic ingestion, database commit $commit"
env -i LC_ALL=C PATH="$PATH" HOME="$root" TMPDIR="$root" CI=1 NEXT_TELEMETRY_DISABLED=1 \
  PGUSER=ingestion_fixture INGESTION_CATALOG_TEST_SOCKET="$root" INGESTION_CATALOG_TEST_PORT="$port" \
  INGESTION_TEST_DATABASE_URL="postgresql://ingestion_fixture:$(cat "$root/password")@127.0.0.1:$port/ingestion_test" \
  node node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1 --no-file-parallelism \
  lib/ingestion/__tests__/catalog.integration.test.ts lib/ingestion/__tests__/postgres.integration.test.ts \
  scripts/ingestion-qualification/localRecovery.test.mjs
