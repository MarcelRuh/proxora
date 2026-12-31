#!/bin/sh
# Run as postgres with an empty environment and only the dump on stdin.
# Use a private socket and a fresh cluster. Never connect to the live server.
set -eu
umask 077
work=$(mktemp -d)
cleanup() {
  if [ -f "$work/data/postmaster.pid" ]; then
    pg_ctl -D "$work/data" -m immediate -w stop >/dev/null || return 1
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
export PGHOST="$work" PGUSER=postgres PGDATABASE=postgres
initdb -D "$work/data" -E UTF8 --locale=C --auth-local=trust --auth-host=reject </dev/null >/dev/null
pg_ctl -D "$work/data" -l "$work/log" -o "-c listen_addresses='' -k $work -c shared_buffers=16MB" -w start </dev/null >/dev/null
pg_restore --exit-on-error --no-owner --no-acl -d postgres
psql -X -v ON_ERROR_STOP=1 -c 'SELECT 1 FROM public."User" LIMIT 0; SELECT 1 FROM public."Host" LIMIT 0; SELECT 1 FROM public."AuditLog" LIMIT 0;' >/dev/null
