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

# Accept zero-padded decimal input. Bound the digit count before shell arithmetic.
decimal() {
  case "$1" in
    ""|*[!0-9]*|??????????*) return 1 ;;
  esac
  printf '%s\n' "$1" | sed -e 's/^0*//' -e 's/^$/0/'
}

if ! BACKUP_HOUR="$(decimal "$BACKUP_HOUR")" || [ "$BACKUP_HOUR" -gt 23 ]; then
  log "invalid BACKUP_HOUR, using 3"
  BACKUP_HOUR=3
fi
if ! BACKUP_CHECK_INTERVAL="$(decimal "$BACKUP_CHECK_INTERVAL")" || [ "$BACKUP_CHECK_INTERVAL" -lt 1 ]; then
  log "invalid BACKUP_CHECK_INTERVAL, using 3600"
  BACKUP_CHECK_INTERVAL=3600
fi

list_dumps() {
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'proxora-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].dump'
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
    [ -s "$tmp" ] && pg_restore --list "$tmp" >/dev/null &&
    [ ! -d "$final" ] && mv -f "$tmp" "$final"; then
    log "wrote $(basename "$final") ($(du -h "$final" | cut -f1))"
    return 0
  fi
  rm -f "$tmp"
  log "dump FAILED, retrying in ${BACKUP_CHECK_INTERVAL}s"
  return 1
}

prune() {
  # Only discard abandoned temporary files after a successful backup.
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'proxora-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].dump.partial' -mtime +1 -exec rm -f {} \;
  if ! keep="$(decimal "$BACKUP_KEEP")" || [ "$keep" -lt 1 ]; then
    log "invalid BACKUP_KEEP, keeping all dumps"
    return 0
  fi
  list_dumps | sort -r | tail -n +"$((keep + 1))" |
    while IFS= read -r old; do
      rm -f "$old" && log "removed $(basename "$old")"
    done
}

status_dir="${BACKUP_STATUS_DIR:-}"
if [ "${1:-}" = "--health" ]; then
  [ -n "$status_dir" ] || exit 1
  for kind in backup restore; do
    [ ! -e "$status_dir/$kind-failed" ] || exit 1
    stamp=$(stat -c %Y "$status_dir/$kind-ok") || exit 1
    [ "$(($(date +%s) - stamp))" -lt 108000 ] || exit 1
  done
  exit 0
fi

check_daily() {
  if due; then
    # The first start can race schema creation. Do not retain an empty
    # cluster as today's successful backup.
    if [ -n "$status_dir" ] && [ -z "$(latest_dump)" ]; then
      attempts=0
      until psql -X -v ON_ERROR_STOP=1 -c 'SELECT 1 FROM public."AuditLog" LIMIT 0' >/dev/null 2>&1; do
        attempts=$((attempts + 1))
        if [ "$attempts" -ge 30 ]; then
          log "initial schema unavailable, deferring first dump"
          touch "$status_dir/backup-failed"
          return 1
        fi
        sleep 2
      done
    fi
    if ! dump; then
      [ -z "$status_dir" ] || touch "$status_dir/backup-failed"
      return 1
    fi
    if [ -z "$status_dir" ]; then
      prune
      return
    fi
    rm -f "$status_dir/backup-failed" || return 1
  fi
  [ -n "$status_dir" ] || return 0
  archive=$(latest_dump)
  [ -s "$archive" ] || return 1
  touch -r "$archive" "$status_dir/backup-ok" || return 1
  if [ -n "$(find "$status_dir" -name restore-ok -newer "$archive" -print)" ] && [ ! -e "$status_dir/restore-failed" ]; then
    return 0
  fi
  if timeout 900 su-exec postgres env -i PATH="$PATH" sh "$(dirname "$SELF")/verify-daily.sh" < "$archive"; then
    touch "$status_dir/restore-ok" && rm -f "$status_dir/restore-failed" || return 1
    log "restore verified for $(basename "$archive")"
    prune
  else
    touch "$status_dir/restore-failed"
    log "restore FAILED; keeping all dumps"
    return 1
  fi
}

mkdir -p "$BACKUP_DIR" || exit 1
while true; do
  result=0
  check_daily || result=1
  [ "${1:-}" = "--once" ] && exit "$result"
  sleep "$BACKUP_CHECK_INTERVAL"
  if sh -n "$SELF" 2>/dev/null; then
    exec sh "$SELF"
  fi
  log "script on disk is unreadable or invalid, keeping the running version"
done
