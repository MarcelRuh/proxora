#!/bin/sh
# Nightly PostgreSQL dump for the proxora-backup Compose service (postgres:16-alpine).
#
# - Checks every BACKUP_CHECK_INTERVAL seconds (default 1 h). Once the clock is past
#   BACKUP_HOUR and today's dump is missing, it writes /backups/proxora-YYYY-MM-DD.dump
#   (pg_dump custom format). A restart or a host that was off at BACKUP_HOUR therefore
#   still gets its dump; the very first start dumps immediately.
# - Keeps the newest BACKUP_KEEP dumps (default 7) and deletes older ones. Counting files
#   instead of comparing ages means a long downtime never wipes all backups.
# - Re-executes itself after every check, so script updates from a self-update apply
#   without restarting the container.
#
# Connection comes from the standard libpq variables (PGHOST, PGUSER, PGPASSWORD, PGDATABASE).
#
# Restore (stop the app first):
#   docker compose -f docker-compose.prod.yml stop proxora
#   docker compose -f docker-compose.prod.yml exec proxora-backup \
#     sh -c 'pg_restore --clean --if-exists --no-owner --no-privileges -d "$PGDATABASE" /backups/proxora-YYYY-MM-DD.dump'
#   docker compose -f docker-compose.prod.yml start proxora
set -u
umask 077

SELF="$0"
BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_HOUR="${BACKUP_HOUR:-3}"
BACKUP_KEEP="${BACKUP_KEEP:-7}"
BACKUP_CHECK_INTERVAL="${BACKUP_CHECK_INTERVAL:-3600}"

log() {
  echo "$(date '+%Y-%m-%dT%H:%M:%S%z') db-backup: $*"
}

list_dumps() {
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'proxora-*.dump'
}

latest_dump() {
  list_dumps | sort | tail -n 1
}

due() {
  [ -s "$BACKUP_DIR/proxora-$(date '+%Y-%m-%d').dump" ] && return 1
  # No dump at all yet: do not wait for the night.
  [ -z "$(latest_dump)" ] && return 0
  hour="$(date '+%H')"
  hour="${hour#0}"
  [ "${hour:-0}" -ge "$BACKUP_HOUR" ]
}

dump() {
  final="$BACKUP_DIR/proxora-$(date '+%Y-%m-%d').dump"
  tmp="$final.partial"
  rm -f "$tmp"
  if pg_dump --format=custom --no-owner --no-privileges --file="$tmp" &&
    pg_restore --list "$tmp" >/dev/null; then
    mv -f "$tmp" "$final"
    log "wrote $(basename "$final") ($(du -h "$final" | cut -f1))"
    return 0
  fi
  rm -f "$tmp"
  log "dump FAILED, retrying in ${BACKUP_CHECK_INTERVAL}s"
  return 1
}

prune() {
  rm -f "$BACKUP_DIR"/proxora-*.dump.partial
  list_dumps | sort -r | tail -n +"$((BACKUP_KEEP + 1))" |
    while IFS= read -r old; do
      rm -f "$old" && log "removed $(basename "$old")"
    done
}

mkdir -p "$BACKUP_DIR"
while true; do
  if due; then
    dump && prune
  fi
  sleep "$BACKUP_CHECK_INTERVAL"
  if sh -n "$SELF" 2>/dev/null; then
    exec sh "$SELF"
  fi
  log "script on disk is unreadable or invalid, keeping the running version"
done
