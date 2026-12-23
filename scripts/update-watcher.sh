#!/bin/sh
# Sidecar: docker.sock on this helper only (not the app).
# Compose build needs HTTP hijack; docker-socket-proxy returns 403 for that.
# The Proxora app only writes an empty request file.
set -eu

INSTALL_DIR="${PROXORA_INSTALL_DIR:-/opt/proxora}"
SIGNAL_DIR="${PROXORA_UPDATE_SIGNAL_DIR:-/update-signal}"
REPO="${PROXORA_REPO:-MarcelRuh/proxora}"
BRANCH="${PROXORA_BRANCH:-main}"
UPDATER_NAME="proxora-self-updater"
UPDATER_IMAGE="${PROXORA_UPDATER_IMAGE:-docker:27.5.1-cli}"
SIGNAL_VOLUME="${PROXORA_SIGNAL_VOLUME:-proxora_update_signal}"
APPLY="${INSTALL_DIR}/scripts/self-update-apply.sh"
REQUEST="${SIGNAL_DIR}/request"
LOCK="${SIGNAL_DIR}/.proxora-update.lock"
APPLY_LOCK="${INSTALL_DIR}/.proxora-update.lock"
APP_NAME="${PROXORA_APP_CONTAINER:-proxora}"
WG_NAME="${PROXORA_WG_CONTAINER:-proxora-wireguard}"
WG_CHECK_EVERY="${PROXORA_WG_CHECK_INTERVAL:-30}"
SELF_SRC="${INSTALL_DIR}/scripts/update-watcher.sh"
SELF_SUM="$(md5sum "$0" 2>/dev/null | cut -d' ' -f1 || true)"

if ! echo "$REPO" | grep -Eq '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'; then
  echo "ERROR: invalid PROXORA_REPO" >&2
  exit 1
fi
if ! echo "$BRANCH" | grep -Eq '^[A-Za-z0-9._/-]+$'; then
  echo "ERROR: invalid PROXORA_BRANCH" >&2
  exit 1
fi

mkdir -p "$SIGNAL_DIR"
echo "==> Proxora update watcher"
echo " dir=${INSTALL_DIR} signal=${SIGNAL_DIR} repo=${REPO} branch=${BRANCH}"

updater_running() {
  docker ps --filter "name=^${UPDATER_NAME}$" --filter "status=running" --format "{{.Names}}" 2>/dev/null | grep -qx "$UPDATER_NAME"
}

# True while $1 was touched within the last $2 seconds. Same check as in
# self-update-apply.sh.
touched_within() {
  touched="$(stat -c %Y "$1" 2>/dev/null)" || return 1
  age=$(($(date +%s) - touched))
  [ "$age" -lt "$2" ] && [ "$age" -gt "-$2" ]
}

# A killed updater (reboot, OOM, docker kill) leaves its lock behind. Only a
# recent heartbeat counts; the next run of the apply script clears the lock.
apply_lock_live() {
  if [ -f "${APPLY_LOCK}/heartbeat" ]; then
    touched_within "${APPLY_LOCK}/heartbeat" 120
  else
    # Written by a version without heartbeat.
    touched_within "$APPLY_LOCK" 3600
  fi
}

apply_busy() {
  updater_running || apply_lock_live
}

# The app only shows a failed update once the progress file says so.
report_killed_update() {
  file="${SIGNAL_DIR}/.proxora-update-progress"
  [ -d "$APPLY_LOCK" ] && [ -f "$file" ] || return 0
  if grep -Eq '^step=(done|error)$' "$file"; then return 0; fi
  percent="$(sed -n 's/^percent=\([0-9][0-9]*\).*/\1/p' "$file" | head -1)"
  echo "==> Update was interrupted" >&2
  printf 'percent=%s\nstep=error\ndetail=%s\n' "${percent:-0}" "Update interrupted. Please start it again." > "$file"
}

sync_lock() {
  if apply_busy; then
    : > "$LOCK"
  else
    report_killed_update
    rm -f "$LOCK"
  fi
}

start_updater() {
  if [ ! -f "$APPLY" ]; then
    echo "ERROR: missing $APPLY" >&2
    return 1
  fi
  TAG=""
  if [ -f "${SIGNAL_DIR}/target" ]; then
    TAG="$(tr -d '[:space:]' < "${SIGNAL_DIR}/target")"
  fi
  docker rm -f "$UPDATER_NAME" >/dev/null 2>&1 || true
  docker run -d --init --name "$UPDATER_NAME" \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "${INSTALL_DIR}:${INSTALL_DIR}" \
    -v "${SIGNAL_VOLUME}:/update-signal" \
    -e "COMPOSE_BAKE=false" \
    -e "PROXORA_INSTALL_DIR=${INSTALL_DIR}" \
    -e "PROXORA_REPO=${REPO}" \
    -e "PROXORA_BRANCH=${BRANCH}" \
    -e "PROXORA_RELEASE_TAG=${TAG}" \
    -e "PROXORA_SKIP_COMPOSE=0" \
    -e "PROXORA_UPDATE_SIGNAL_DIR=/update-signal" \
    -e "GITHUB_TOKEN=${GITHUB_TOKEN:-}" \
    -e "GH_TOKEN=${GH_TOKEN:-}" \
    -w "$INSTALL_DIR" \
    --label proxora.update=self \
    "$UPDATER_IMAGE" sh "$APPLY"
}

# --- WireGuard sidecar watchdog -------------------------------------------
# proxora-wireguard joins the network namespace of the proxora container
# (network_mode: service:proxora). If proxora is recreated or restarted on its
# own (e.g. a manual "docker compose up -d proxora"), the sidecar stays in the
# old, dead namespace: no wg0 in the app, no handshake, federation down.
# Detect that and recreate only the sidecar.
ts_num() {
  # 2026-12-04T07:27:13.930199739Z -> 20261204072713
  echo "${1%%.*}" | tr -dc '0-9'
}

wg_stale() {
  app="$(docker inspect -f '{{.State.Running}} {{.Id}} {{.State.StartedAt}}' "$APP_NAME" 2>/dev/null)" || return 1
  wg="$(docker inspect -f '{{.State.Running}} {{.HostConfig.NetworkMode}} {{.State.StartedAt}}' "$WG_NAME" 2>/dev/null)" || return 1
  read -r app_running app_id app_time <<EOF
$app
EOF
  read -r wg_running wg_mode wg_time <<EOF
$wg
EOF
  [ "$app_running" = "true" ] && [ -n "$app_id" ] && [ "$wg_running" = "true" ] || return 1
  app_started="$(ts_num "$app_time")"
  wg_started="$(ts_num "$wg_time")"
  case "$wg_mode" in
    container:*) ;;
    *) return 1 ;;
  esac
  if [ "$wg_mode" != "container:${app_id}" ]; then
    echo "==> WireGuard is attached to an old Proxora container (${wg_mode#container:})"
    return 0
  fi
  if [ -n "$app_started" ] && [ -n "$wg_started" ] && [ "$app_started" -gt "$wg_started" ]; then
    echo "==> Proxora restarted after WireGuard (${app_started} > ${wg_started})"
    return 0
  fi
  return 1
}

reattach_wireguard() {
  project="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$WG_NAME" 2>/dev/null || true)"
  files="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$WG_NAME" 2>/dev/null || true)"
  workdir="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$WG_NAME" 2>/dev/null || true)"
  service="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$WG_NAME" 2>/dev/null || true)"
  [ -n "$workdir" ] || workdir="$INSTALL_DIR"
  [ -n "$service" ] || service="proxora-wireguard"
  if [ -z "$project" ] || [ -z "$files" ]; then
    echo "==> WireGuard container has no compose labels, restarting it" >&2
    docker restart "$WG_NAME" >/dev/null 2>&1 || true
    return
  fi
  set -- -p "$project" --project-directory "$workdir"
  old_ifs="$IFS"; IFS=','
  for f in $files; do
    set -- "$@" -f "$f"
  done
  IFS="$old_ifs"
  echo "==> Reattaching WireGuard to the current Proxora container"
  if ! (cd "$workdir" && docker compose "$@" up -d --no-build --no-deps --force-recreate "$service"); then
    echo "==> compose reattach failed, restarting $WG_NAME" >&2
    docker restart "$WG_NAME" >/dev/null 2>&1 || true
  fi
}

check_wireguard() {
  apply_busy && return 0
  if wg_stale; then
    reattach_wireguard
  fi
}

# Pick up a newer watcher after "git pull"/self-update. The script is
# bind-mounted as a single file, so the container keeps the old inode until it
# restarts; the install dir mount always shows the current version.
maybe_reload() {
  [ -n "$SELF_SUM" ] && [ -s "$SELF_SRC" ] || return 0
  apply_busy && return 0
  sum="$(md5sum "$SELF_SRC" 2>/dev/null | cut -d' ' -f1)" || return 0
  [ -n "$sum" ] && [ "$sum" != "$SELF_SUM" ] || return 0
  if sh -n "$SELF_SRC" 2>/dev/null; then
    echo "==> Watcher script changed, reloading"
    exec sh "$SELF_SRC"
  fi
  SELF_SUM="$sum"
}

sync_lock
tick=0

while true; do
  if [ -f "$REQUEST" ]; then
    if apply_busy; then
      echo "==> Update already running"
      rm -f "$REQUEST"
    else
      echo "==> Update requested"
      : > "$LOCK"
      if start_updater; then
        rm -f "$REQUEST"
      else
        echo "==> Failed to start updater" >&2
        rm -f "$LOCK"
      fi
    fi
  fi
  sync_lock
  tick=$((tick + 2))
  if [ "$tick" -ge "$WG_CHECK_EVERY" ]; then
    tick=0
    check_wireguard || true
    maybe_reload
  fi
  sleep 2
done
