#!/bin/sh
# Shared apply script (host CLI + in-app updater container).
# Env: PROXORA_INSTALL_DIR, PROXORA_REPO, PROXORA_BRANCH, PROXORA_RELEASE_TAG
# PROXORA_SKIP_COMPOSE=1 → sync files only
set -eu

INSTALL_DIR="${PROXORA_INSTALL_DIR:-/opt/proxora}"
REPO="${PROXORA_REPO:-MarcelRuh/proxora}"
BRANCH="${PROXORA_BRANCH:-main}"
RELEASE_TAG="${PROXORA_RELEASE_TAG:-}"
SKIP_COMPOSE="${PROXORA_SKIP_COMPOSE:-0}"
CLONE_URL="https://github.com/${REPO}.git"
PROGRESS_FILE="${INSTALL_DIR}/.proxora-update-progress"
LOCK_DIR="${INSTALL_DIR}/.proxora-update.lock"
COMPOSE_LOG_FILE="${INSTALL_DIR}/.proxora-update-compose.log"
SIGNAL_DIR="${PROXORA_UPDATE_SIGNAL_DIR:-}"
# Slow links / large layers: override with PROXORA_*_TIMEOUT_SEC if needed.
PULL_TIMEOUT_SEC="${PROXORA_PULL_TIMEOUT_SEC:-900}"
BUILD_TIMEOUT_SEC="${PROXORA_BUILD_TIMEOUT_SEC:-900}"
UP_TIMEOUT_SEC="${PROXORA_UP_TIMEOUT_SEC:-600}"

mirror_progress() {
  if [ -n "$SIGNAL_DIR" ] && [ -d "$SIGNAL_DIR" ] && [ -f "$PROGRESS_FILE" ]; then
    cp "$PROGRESS_FILE" "${SIGNAL_DIR}/.proxora-update-progress" 2>/dev/null || true
  fi
}

# True while $1 was touched within the last $2 seconds. A timestamp from the
# future (clock corrected after a reboot) counts as old. Same check as in
# update-watcher.sh.
touched_within() {
  touched="$(stat -c %Y "$1" 2>/dev/null)" || return 1
  age=$(($(date +%s) - touched))
  [ "$age" -lt "$2" ] && [ "$age" -gt "-$2" ]
}

# A running update refreshes its heartbeat every 15 s. The PID alone proves
# nothing: the host and the updater containers cannot see each other's processes,
# and every updater container starts this script with the same small PID.
update_lock_live() {
  if [ -f "${LOCK_DIR}/heartbeat" ]; then
    touched_within "${LOCK_DIR}/heartbeat" 120
    return
  fi
  # A second process can observe mkdir before the owner has written either file.
  if [ ! -s "${LOCK_DIR}/pid" ]; then
    touched_within "$LOCK_DIR" 120
    return
  fi
  # Written by a version without heartbeat.
  old_pid="$(tr -d '[:space:]' < "${LOCK_DIR}/pid" 2>/dev/null || true)"
  [ -n "$old_pid" ] && [ "$old_pid" != "$$" ] && kill -0 "$old_pid" 2>/dev/null \
    && touched_within "$LOCK_DIR" 3600
}

# Exclusive lock via mkdir.
acquire_update_lock() (
  # Serialize stale-lock takeover where flock is available. Drop the descriptor
  # before starting child processes. The heartbeat works across PID namespaces.
  if command -v flock >/dev/null 2>&1; then flock -n 9 || return 1; fi
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    if update_lock_live; then return 1; fi
    echo "==> Clearing stale update lock"
    rm -rf "$LOCK_DIR"
    mkdir "$LOCK_DIR" 2>/dev/null || return 1
  fi
  : > "${LOCK_DIR}/heartbeat"
  printf '%s\n' "$$" > "${LOCK_DIR}/pid"
) 9< "$INSTALL_DIR"
if ! acquire_update_lock; then
  # The progress files belong to the running update, so leave them alone.
  echo "ERROR: another Proxora update is already running (after a crash, retry in 2 minutes)" >&2
  exit 1
fi
# Ends with this script, even after kill -9, so an abandoned lock expires.
(while kill -0 "$$" 2>/dev/null && touch "${LOCK_DIR}/heartbeat"; do sleep 15; done) </dev/null >/dev/null 2>&1 &
HEARTBEAT_PID=$!
TMP=""
UPDATE_FINISHED=0
cmd_pid=""
watch_pid=""
up_attempted=0
mark_update_finished() { UPDATE_FINISHED=1; }
on_exit() {
  rc=$?
  trap '' HUP INT TERM
  # The lock covers both the driver and the process that is changing the stack.
  if [ -n "$watch_pid" ]; then
    kill "$watch_pid" 2>/dev/null || true
    wait "$watch_pid" 2>/dev/null || true
  fi
  if [ -n "$cmd_pid" ]; then
    if kill -0 "$cmd_pid" 2>/dev/null; then kill_tree "$cmd_pid"; fi
    wait "$cmd_pid" 2>/dev/null || true
  fi
  # Compose may have replaced the app before a different service failed.
  # Keep the error visible but avoid rolling back the app on the next manual up.
  if [ "$up_attempted" = 1 ]; then
    actual_image="$(docker inspect -f '{{.Config.Image}}' proxora 2>/dev/null || true)"
    if [ "$actual_image" = "$IMAGE_REF" ]; then
      pin_env_version || echo "ERROR: could not persist the deployed version" >&2
    fi
  fi
  if [ "$UPDATE_FINISHED" -ne 1 ]; then
    step="$(sed -n 's/^step=\(.*\)$/\1/p' "$PROGRESS_FILE" 2>/dev/null | head -1)"
    if [ "$step" != "done" ] && [ "$step" != "error" ]; then
      write_progress 0 error "Update aborted (exit ${rc})" || true
    fi
  fi
  kill "$HEARTBEAT_PID" 2>/dev/null || true
  rm -rf "$LOCK_DIR" ${TMP:+"$TMP"}
}
trap on_exit EXIT
# Without these, sh dies on a signal (closed SSH session, docker stop) and skips on_exit.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

rm -f "$PROGRESS_FILE"
# Drop leftover compose logs so the UI cannot reuse a previous "Healthy"/94% tail.
rm -f "$COMPOSE_LOG_FILE"
if [ -n "$SIGNAL_DIR" ] && [ -d "$SIGNAL_DIR" ]; then
  rm -f "${SIGNAL_DIR}/.proxora-update-progress"
  rm -f "${SIGNAL_DIR}/.proxora-update-compose.log"
fi

write_progress() {
  percent="$1"
  step="$2"
  detail="${3:-}"
  last=0
  if [ -f "$PROGRESS_FILE" ]; then
    parsed="$(sed -n 's/^percent=\([0-9][0-9]*\).*/\1/p' "$PROGRESS_FILE" | head -1)"
    if [ -n "${parsed:-}" ]; then last="$parsed"; fi
  fi
  if [ "$step" = "error" ]; then
    if [ "$last" -gt 0 ]; then percent="$last"; fi
  elif [ "$percent" -lt "$last" ]; then
    percent="$last"
  fi
  echo "==> [${percent}%] ${step}${detail:+ – $detail}"
  printf 'percent=%s\nstep=%s\ndetail=%s\n' "$percent" "$step" "$detail" > "$PROGRESS_FILE"
  mirror_progress
}

creep_pull() {
  elapsed="${1:-0}"
  last=0
  if [ -f "$PROGRESS_FILE" ]; then
    parsed="$(sed -n 's/^percent=\([0-9][0-9]*\).*/\1/p' "$PROGRESS_FILE" | head -1)"
    if [ -n "${parsed:-}" ]; then last="$parsed"; fi
  fi
  next=$((last + 1))
  if [ "$next" -lt 32 ]; then next=32; fi
  if [ "$next" -gt 74 ]; then next=74; fi
  if [ "$elapsed" -ge 60 ]; then
    write_progress "$next" pull "Still downloading layers (${elapsed}s)…"
  else
    write_progress "$next" pull "Pulling image"
  fi
}

file_size() {
  wc -c < "$1" 2>/dev/null | tr -d ' ' || echo 0
}

# Read only bytes appended after phase_start so earlier phases cannot fake progress
# (e.g. old "Container … Started" while a new pull is still running).
phase_log_tail() {
  logf="$1"
  start="$2"
  size="$(file_size "$logf")"
  if [ -z "$size" ] || [ "$size" -le "$start" ]; then
    printf ''
    return 0
  fi
  # Portable slice of new bytes, then keep a trailing window for matching.
  dd if="$logf" bs=1 skip="$start" 2>/dev/null | tail -c 16000 || true
}

kill_tree() {
  # Positional parameters are scoped to this recursive call, shell variables are global.
  if [ -z "$1" ]; then return 0; fi
  # Children first (compose plugin / docker pull). BusyBox/procps pgrep preferred.
  if command -v pgrep >/dev/null 2>&1; then
    for child in $(pgrep -P "$1" 2>/dev/null || true); do
      kill_tree "$child"
    done
  fi
  kill "$1" 2>/dev/null || true
  sleep 1
  kill -9 "$1" 2>/dev/null || true
}

wait_pid_timeout() {
  pid="$1"
  timeout_sec="$2"
  label="$3"
  elapsed=0
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$elapsed" -ge "$timeout_sec" ]; then
      echo "ERROR: ${label} timed out after ${timeout_sec}s" >&2
      kill_tree "$pid"
      wait "$pid" 2>/dev/null || true
      return 124
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  wait "$pid"
  return $?
}

# phase: pull | build | up | fullbuild — only that phase's markers update progress.
watch_compose_log() {
  pid="$1"
  logf="$2"
  phase="$3"
  start_size="$(file_size "$logf")"
  ticks=0
  while kill -0 "$pid" 2>/dev/null; do
    log="$(phase_log_tail "$logf" "$start_size")"
    case "$phase" in
      pull)
        case "$log" in
          *"Pulled"*|*"Downloaded newer image"*|*"Image is up to date"*)
            write_progress 76 pull "Image ready"
            ;;
          *)
            # Compose often prints little until layers finish; keep a heartbeat so
            # the UI does not look frozen at 74% on slow links.
            ticks=$((ticks + 1))
            if [ $((ticks % 3)) -eq 0 ]; then creep_pull "$ticks"; fi
            ;;
        esac
        ;;
      build)
        case "$log" in
          *"Built"*|*"naming to"*)
            write_progress 81 build "Sidecar built"
            ;;
          *"exporting to image"*)
            write_progress 80 build "Exporting sidecar"
            ;;
          *"Building"*|*"RUN "*|*"CACHED"*|*"load build"*)
            write_progress 79 build "Building WireGuard sidecar"
            ;;
        esac
        ;;
      up)
        case "$log" in
          *"Container proxora"*"Healthy"*)
            write_progress 94 startWeb "Container healthy"
            ;;
          *"Container proxora"*"Started"*)
            write_progress 90 startWeb "Container starting"
            ;;
          *"Container proxora"*"Recreated"*|*"Container proxora"*"Created"*)
            write_progress 86 startWeb "Container recreated"
            ;;
          *"Starting"*|*"Waiting"*|*"Healthy"*)
            write_progress 84 startWeb "Starting stack"
            ;;
        esac
        ;;
      fullbuild)
        case "$log" in
          *"Container proxora"*"Healthy"*) write_progress 94 startWeb "Container healthy" ;;
          *"Container proxora"*"Started"*) write_progress 90 startWeb "Container starting" ;;
          *"Image proxora Built"*|*"naming to"*"proxora"*) write_progress 80 buildWeb "Image built" ;;
          *"exporting to image"*) write_progress 72 export "Exporting image" ;;
          *"Compiled successfully"*) write_progress 64 buildWeb "Web compiled" ;;
          *"proxora Building"*|*" Building web"*|*" Building proxora"*) write_progress 42 buildWeb "Building image" ;;
        esac
        ;;
    esac
    sleep 1
  done
}

# Run a background command, watch phase-scoped progress, enforce timeout.
run_watched() {
  phase="$1"
  timeout_sec="$2"
  label="$3"
  shift 3
  case "$phase" in up|fullbuild) up_attempted=1 ;; esac
  "$@" >> "$TMP/compose.log" 2>&1 &
  cmd_pid=$!
  watch_compose_log "$cmd_pid" "$TMP/compose.log" "$phase" &
  watch_pid=$!
  cmd_rc=0
  wait_pid_timeout "$cmd_pid" "$timeout_sec" "$label" || cmd_rc=$?
  cmd_pid=""
  kill "$watch_pid" 2>/dev/null || true
  wait "$watch_pid" 2>/dev/null || true
  watch_pid=""
  return "$cmd_rc"
}

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "ERROR: missing command: $1" >&2; exit 1; }
}

valid_release_tag() {
  echo "$1" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+$'
}

pick_latest_semver() {
  awk '
    /^v?[0-9]+\.[0-9]+\.[0-9]+$/ {
      t = $0
      v = t
      sub(/^v/, "", v)
      n = split(v, a, ".")
      if (n < 3) next
      maj = a[1] + 0; min = a[2] + 0; pat = a[3] + 0
      if (best == "" || maj > bm || (maj == bm && min > bn) || (maj == bm && min == bn && pat > bp)) {
        bm = maj; bn = min; bp = pat; best = t
      }
    }
    END { if (best != "") print best }
  '
}

github_html_latest_tag() {
  wget -qS --spider -T 20 -U "proxora-self-update" \
    "https://github.com/${REPO}/releases/latest" 2>&1 \
    | tr -d '\r' \
    | sed -n 's/.*\/releases\/tag\/\([^[:space:]]*\).*/\1/p' \
    | head -1
}

github_git_latest_tag() {
  tags=""
  if command -v git >/dev/null 2>&1; then
    tags="$(git ls-remote --tags --refs "$CLONE_URL" 2>/dev/null | awk '{print $2}' | sed 's|refs/tags/||' || true)"
  fi
  if [ -z "$tags" ]; then
    tags="$(wget -qO- -T 20 --header='User-Agent: git/2.43.0' \
      "https://github.com/${REPO}.git/info/refs?service=git-upload-pack" 2>/dev/null \
      | tr -d '\000' | grep -oE 'refs/tags/v?[0-9]+\.[0-9]+\.[0-9]+' | sed 's|refs/tags/||' || true)"
  fi
  printf '%s\n' "$tags" | pick_latest_semver
}

github_api_latest_tag() {
  tok="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
  if [ -n "$tok" ]; then
    wget -qO- -T 20 \
      --header='User-Agent: proxora-self-update' \
      --header='Accept: application/vnd.github+json' \
      --header="Authorization: Bearer ${tok}" \
      "https://api.github.com/repos/${REPO}/releases/latest"
  else
    wget -qO- -T 20 --header='User-Agent: proxora-self-update' \
      "https://api.github.com/repos/${REPO}/releases/latest"
  fi 2>/dev/null | tr ',' '\n' | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -1
}

# Prefer an explicit pin from the UI/watcher, then the highest remote semver.
resolve_release_tag() {
  if valid_release_tag "$RELEASE_TAG"; then echo "$RELEASE_TAG"; return 0; fi
  if [ -n "$SIGNAL_DIR" ] && [ -f "${SIGNAL_DIR}/target" ]; then
    best="$(tr -d '[:space:]' < "${SIGNAL_DIR}/target")"
    if valid_release_tag "$best"; then echo "$best"; return 0; fi
  fi
  best="$(
    printf '%s\n' \
      "$(github_html_latest_tag || true)" \
      "$(github_git_latest_tag || true)" \
      | pick_latest_semver
  )"
  if valid_release_tag "$best"; then echo "$best"; return 0; fi
  best="$(github_api_latest_tag || true)"
  if valid_release_tag "$best"; then echo "$best"; return 0; fi
  return 1
}

echo "==> Proxora self-update"
echo " dir=${INSTALL_DIR} repo=${REPO} branch=${BRANCH} skip_compose=${SKIP_COMPOSE}"
write_progress 4 start "Update started"

need wget
need tar
if [ "$SKIP_COMPOSE" != "1" ]; then
  need docker
  docker compose version >/dev/null 2>&1 || { echo "ERROR: docker compose plugin required" >&2; exit 1; }
fi

RESOLVED="$(resolve_release_tag || true)"
if [ -n "$RESOLVED" ]; then
  RELEASE_TAG="$RESOLVED"
fi
if [ -z "$RELEASE_TAG" ]; then
  echo "ERROR: could not resolve latest GitHub release" >&2
  write_progress 0 error "Latest GitHub release not found"
  exit 1
fi
TARBALL_URL="https://github.com/${REPO}/archive/refs/tags/${RELEASE_TAG}.tar.gz"
echo " release=${RELEASE_TAG}"

if [ ! -f "${INSTALL_DIR}/docker-compose.yml" ]; then
  echo "ERROR: docker-compose.yml missing in ${INSTALL_DIR}" >&2
  exit 1
fi

disk_avail_kb() {
  df -Pk "$INSTALL_DIR" 2>/dev/null | awk 'NR==2 {print $4}'
}

# Remove old release tags except the versions passed as arguments.
prune_old_proxora_images() {
  keep_list=" $* "
  docker images ghcr.io/marcelruh/proxora --format '{{.Tag}}' 2>/dev/null | while read -r tag; do
    [ -z "$tag" ] && continue
    # Match release versions only. Leave latest, development and custom tags alone.
    echo "$tag" | grep -Eq '^[0-9]+[.][0-9]+[.][0-9]+$' || continue
    case "$keep_list" in
      *" ${tag} "*) continue ;;
    esac
    echo " removing ghcr.io/marcelruh/proxora:${tag}"
    docker rmi "ghcr.io/marcelruh/proxora:${tag}" >/dev/null 2>&1 || true
  done
}

free_docker_space() {
  percent="${1:-6}"
  keep_tag="${2:-}"
  # This Docker host can also run unrelated stacks. Never prune host-wide resources.
  write_progress "$percent" cleanup "Removing old Proxora images"
  running_tag="$(docker inspect proxora --format '{{.Config.Image}}' 2>/dev/null | sed -n 's|.*:||p' || true)"
  prune_old_proxora_images "$keep_tag" "$running_tag"
  avail="$(disk_avail_kb)"
  echo " disk available: ${avail:-?}K"
  # Keep the install disk small: require ~2.0G free after pruning old Proxora tags
  # (one app image ≈1.5G; pull reuses shared layers when possible).
  if [ "${avail:-0}" -lt 2097152 ]; then
    write_progress 0 error "Not enough disk space (${avail}K free, need 2G+). Check docker system df -v and free space before retrying."
    echo "ERROR: not enough disk space after cleanup (${avail}K free, need at least 2G). Check docker system df -v and free space before retrying." >&2
    exit 1
  fi
}

detect_lan_ip() {
  _ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }}')"
  if [ -z "$_ip" ] || [ "$_ip" = "127.0.0.1" ]; then
    _ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  fi
  printf '%s\n' "${_ip:-127.0.0.1}"
}

sync_app_url_if_localhost() {
  _file="$1"
  [ -f "$_file" ] || return 0
  _current="$(grep -E '^APP_URL=' "$_file" 2>/dev/null | head -1 | cut -d= -f2- || true)"
  case "$_current" in
    https://*) return 0 ;;
    *localhost*|*127.0.0.1*|http://:*) ;;
    "") ;;
    *) return 0 ;;
  esac
  # In-app updater runs inside Docker — do not overwrite with a container IP.
  if [ -f /.dockerenv ]; then
    return 0
  fi
  _ip="$(detect_lan_ip)"
  _port="$(grep -E '^PORT=' "$_file" 2>/dev/null | head -1 | cut -d= -f2- || true)"
  _port="${_port:-3000}"
  _url="http://${_ip}:${_port}"
  if grep -q '^APP_URL=' "$_file" 2>/dev/null; then
    sed -i "s|^APP_URL=.*|APP_URL=${_url}|" "$_file"
  else
    printf 'APP_URL=%s\n' "$_url" >> "$_file"
  fi
}

ensure_git() {
  command -v git >/dev/null 2>&1 && return 0
  if command -v apk >/dev/null 2>&1; then apk add --no-cache git >/dev/null 2>&1 || return 1; fi
  command -v git >/dev/null 2>&1
}

resolve_sha() {
  if command -v git >/dev/null 2>&1; then
    SHA="$(git ls-remote "$CLONE_URL" "refs/tags/${RELEASE_TAG}" | awk '{print $1}' | head -1 || true)"
    if [ -n "${SHA:-}" ]; then echo "$SHA"; return 0; fi
  fi
  SHA="$(wget -qO- --header='User-Agent: git/2.43.0' \
    "https://github.com/${REPO}.git/info/refs?service=git-upload-pack" \
    | tr -d '\000' | grep -oE "[0-9a-f]{40}[[:space:]]+refs/tags/${RELEASE_TAG}" | awk '{print $1}' | head -1 || true)"
  if [ -n "${SHA:-}" ]; then echo "$SHA"; return 0; fi
  echo "ERROR: could not resolve release ${RELEASE_TAG}" >&2
  exit 1
}

sync_via_git() {
  git config --global --add safe.directory "$INSTALL_DIR" >/dev/null 2>&1 || true
  git -C "$INSTALL_DIR" remote get-url origin >/dev/null 2>&1 || git -C "$INSTALL_DIR" remote add origin "$CLONE_URL" >/dev/null 2>&1 || true
  git -C "$INSTALL_DIR" remote set-url origin "$CLONE_URL" >/dev/null 2>&1 || true
  # set -e is off in here (called as a condition). Without the explicit returns a
  # failed fetch would leave the old source in place and still count as synced.
  git -C "$INSTALL_DIR" fetch --force --depth 1 origin "refs/tags/${RELEASE_TAG}:refs/tags/${RELEASE_TAG}" || return 1
  REMOTE="$(git -C "$INSTALL_DIR" rev-parse "${RELEASE_TAG}" 2>/dev/null || git -C "$INSTALL_DIR" rev-parse FETCH_HEAD)"
  if [ -z "${REMOTE:-}" ]; then
    echo "ERROR: fetch did not return a revision" >&2
    return 1
  fi
  echo "==> Local changes that will be overwritten (except .env / data / progress files):"
  git -C "$INSTALL_DIR" status --porcelain --untracked-files=no | grep -vE '^\s*\.env$|^\s*\.proxora-' || true
  git -C "$INSTALL_DIR" reset --hard "$REMOTE" || return 1
  # Remove leftover source only inside the folders of the release. Anything else in
  # the install folder (database dumps, override files) belongs to the operator.
  git -C "$INSTALL_DIR" ls-tree -d --name-only HEAD | while read -r dir; do
    git -C "$INSTALL_DIR" clean -fd -e .env -e data -- "$dir"
  done
  echo " git reset to $REMOTE ($RELEASE_TAG)"
}

sync_via_tarball() {
  echo "==> Downloading source tarball"
  wget -qO "$TMP/src.tgz" "$TARBALL_URL"
  tar -xzf "$TMP/src.tgz" -C "$TMP"
  SRC="$(find "$TMP" -maxdepth 1 -mindepth 1 -type d ! -name '.' | head -1)"
  echo "==> Syncing files (preserving .env, data/, .git)"
  cd "$SRC"
  tar cf - \
    --exclude='./.env' \
    --exclude='./data' \
    --exclude='./.proxora-revision' \
    --exclude='./.proxora-update-progress' \
    --exclude='./.git' \
    --exclude='./node_modules' \
    --exclude='./.next' \
    . | (cd "$INSTALL_DIR" && tar xf -)
}

TMP="$(mktemp -d)"

if [ "$SKIP_COMPOSE" != "1" ]; then
  free_docker_space 6 "${RELEASE_TAG#v}"
fi

echo "==> Resolving remote revision"
write_progress 8 resolve "Reading remote revision"
ensure_git || true
SHA="$(resolve_sha)"
echo " remote=$SHA"
write_progress 12 resolve "Remote revision resolved"

if [ -d "${INSTALL_DIR}/.git" ] && ensure_git && sync_via_git; then
  echo "==> Git sync complete"
  SHA="$(git -C "$INSTALL_DIR" rev-parse HEAD)"
  write_progress 22 sync "Source synced"
else
  write_progress 16 sync "Downloading source"
  sync_via_tarball
  write_progress 22 sync "Source synced"
fi

if [ "$SKIP_COMPOSE" = "1" ]; then
  printf '%s\n' "$SHA" > "${INSTALL_DIR}/.proxora-revision"
  if [ -n "$SIGNAL_DIR" ] && [ -d "$SIGNAL_DIR" ]; then
    printf '%s\n' "$SHA" > "${SIGNAL_DIR}/.proxora-revision"
  fi
  echo " wrote .proxora-revision"
  write_progress 100 "done" "Files updated"
  mark_update_finished
  echo "==> Done. Restart Proxora if it does not hot-reload."
  exit 0
fi

echo "==> Updating stack"
write_progress 26 cleanup "Freeing space before update"
free_docker_space 26 "${RELEASE_TAG#v}"
write_progress 28 build "Stack update starting"
cd "$INSTALL_DIR"
sync_app_url_if_localhost "${INSTALL_DIR}/.env"
VER="$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' package.json | head -1)"
# Compose reads the target version from this process. Persist only after up succeeds.
if [ -n "$VER" ]; then
  export PROXORA_VERSION="$VER"
fi
IMAGE_REF="ghcr.io/marcelruh/proxora:${VER:-latest}"
# Compose/BuildKit hijack fails through docker-socket-proxy (403). Prefer the unix socket.
if [ -S /var/run/docker.sock ]; then
  unset DOCKER_HOST
fi
export COMPOSE_BAKE=false
COMPOSE_FILE="docker-compose.yml"
if [ -f docker-compose.prod.yml ]; then COMPOSE_FILE="docker-compose.prod.yml"; fi
: > "$TMP/compose.log"
fail_compose() {
  reason="$1"
  cp "$TMP/compose.log" "$COMPOSE_LOG_FILE" 2>/dev/null || true
  if [ -n "$SIGNAL_DIR" ] && [ -d "$SIGNAL_DIR" ]; then
    cp "$TMP/compose.log" "${SIGNAL_DIR}/.proxora-update-compose.log" 2>/dev/null || true
  fi
  write_progress 0 error "$reason"
  mark_update_finished
  echo "ERROR: ${reason} (see ${COMPOSE_LOG_FILE})" >&2
  exit 1
}

pin_env_version() {
  if [ -z "$VER" ] || [ ! -f .env ]; then return 0; fi
  if grep -q '^PROXORA_VERSION=' .env; then
    sed -i "s|^PROXORA_VERSION=.*|PROXORA_VERSION=${VER}|" .env || return 1
  else
    printf 'PROXORA_VERSION=%s\n' "$VER" >> .env || return 1
  fi
  export PROXORA_VERSION="$VER"
}

image_present() {
  [ -n "$VER" ] && docker image inspect "$IMAGE_REF" >/dev/null 2>&1
}

ensure_wireguard_image() {
  if docker image inspect proxora-proxora-wireguard:latest >/dev/null 2>&1 \
    || docker image inspect proxora-proxora-wireguard >/dev/null 2>&1; then
    echo "==> WireGuard sidecar image already present" >> "$TMP/compose.log"
    write_progress 81 build "Sidecar present"
    return 0
  fi
  echo "==> Building WireGuard sidecar" >> "$TMP/compose.log"
  write_progress 80 build "Building WireGuard sidecar"
  set +e
  run_watched build "$BUILD_TIMEOUT_SEC" "WireGuard sidecar build" \
    docker compose -f "$COMPOSE_FILE" build proxora-wireguard
  BUILD_RC=$?
  set -e
  if [ "$BUILD_RC" -eq 124 ]; then
    fail_compose "WireGuard sidecar build timed out after ${BUILD_TIMEOUT_SEC}s"
  fi
  if [ "$BUILD_RC" -ne 0 ]; then
    fail_compose "WireGuard sidecar build failed"
  fi
}

if [ "${PROXORA_BUILD:-0}" = "1" ]; then
  set +e
  run_watched fullbuild "$UP_TIMEOUT_SEC" "compose up --build" \
    docker compose -f "$COMPOSE_FILE" up -d --build --remove-orphans
  COMPOSE_RC=$?
  set -e
else
  PULL_SCRIPT="${INSTALL_DIR}/scripts/docker-pull-progress.sh"
  chmod +x "$PULL_SCRIPT" 2>/dev/null || true
  write_progress 32 pull "Pulling image"
  set +e
  if [ -f "$PULL_SCRIPT" ]; then
    # Real layer progress → progress file; also tee into compose log.
    sh "$PULL_SCRIPT" "$IMAGE_REF" "$PROGRESS_FILE" >> "$TMP/compose.log" 2>&1 &
    cmd_pid=$!
    wait_pid_timeout "$cmd_pid" "$PULL_TIMEOUT_SEC" "image pull"
    PULL_RC=$?
    cmd_pid=""
  else
    run_watched pull "$PULL_TIMEOUT_SEC" "image pull" \
      docker compose --progress=plain -f "$COMPOSE_FILE" pull proxora
    PULL_RC=$?
  fi
  set -e
  if [ "$PULL_RC" -eq 124 ]; then
    fail_compose "Image pull timed out after ${PULL_TIMEOUT_SEC}s — check network to ghcr.io and retry"
  fi
  PULL_OK=0
  if [ "$PULL_RC" -eq 0 ] && image_present; then
    PULL_OK=1
  fi
  if [ "$PULL_OK" -ne 1 ] && grep -qi 'manifest unknown\|not found' "$TMP/compose.log" 2>/dev/null; then
    fail_compose "Image ${IMAGE_REF} is not on GHCR yet (CI still publishing). Wait a few minutes and retry."
  fi
  if [ "$PULL_OK" -eq 1 ]; then
    write_progress 78 pull "App image ready"
    ensure_wireguard_image
    write_progress 82 pull "Image ready"
    set +e
    run_watched up "$UP_TIMEOUT_SEC" "compose up" \
      docker compose -f "$COMPOSE_FILE" up -d --no-build --remove-orphans
    COMPOSE_RC=$?
    set -e
  else
    echo "==> Image pull failed (exit ${PULL_RC}), building locally" >> "$TMP/compose.log"
    write_progress 40 buildWeb "Pull failed — building locally"
    set +e
    run_watched fullbuild "$UP_TIMEOUT_SEC" "compose up --build" \
      docker compose -f "$COMPOSE_FILE" up -d --build --remove-orphans
    COMPOSE_RC=$?
    set -e
  fi
fi
cat "$TMP/compose.log" || true
cp "$TMP/compose.log" "$COMPOSE_LOG_FILE" 2>/dev/null || true
if [ -n "$SIGNAL_DIR" ] && [ -d "$SIGNAL_DIR" ]; then
  cp "$TMP/compose.log" "${SIGNAL_DIR}/.proxora-update-compose.log" 2>/dev/null || true
fi
if [ "${COMPOSE_RC:-1}" -eq 124 ]; then
  fail_compose "Stack start timed out after ${UP_TIMEOUT_SEC}s"
fi
if [ "${COMPOSE_RC:-1}" -ne 0 ]; then
  if grep -q 'unable to upgrade to tcp' "$TMP/compose.log"; then
    err="Docker-Socket-Proxy blockiert den Image-Build (403). Einmal auf dem Host: docker compose -f docker-compose.prod.yml up -d --build --remove-orphans"
  else
    err="$(grep -Ei 'ERROR|error:|failed|ELIFECYCLE|no space|forbidden|timed out' "$TMP/compose.log" | grep -viE 'COMPOSE_BAKE|better performances' | tail -1 | tr '\n' ' ' | cut -c1-180)"
  fi
  if [ -z "$err" ]; then
    err="$(tail -8 "$TMP/compose.log" | grep -viE 'COMPOSE_BAKE|better performances' | tr '\n' ' ' | cut -c1-180)"
  fi
  fail_compose "${err:-Compose rebuild failed}"
fi

pin_env_version
up_attempted=0
echo "==> Reattaching WireGuard to the new Proxora network"
if docker image inspect proxora-proxora-wireguard:latest >/dev/null 2>&1 \
  || docker image inspect proxora-proxora-wireguard >/dev/null 2>&1; then
  docker compose -f "$COMPOSE_FILE" up -d --no-build --no-deps --force-recreate proxora-wireguard >> "$TMP/compose.log" 2>&1 || true
else
  docker compose -f "$COMPOSE_FILE" up -d --build --no-deps --force-recreate proxora-wireguard >> "$TMP/compose.log" 2>&1 || true
fi

printf '%s\n' "$SHA" > "${INSTALL_DIR}/.proxora-revision"
if [ -n "$SIGNAL_DIR" ] && [ -d "$SIGNAL_DIR" ]; then
  printf '%s\n' "$SHA" > "${SIGNAL_DIR}/.proxora-revision"
fi
echo " wrote .proxora-revision"
write_progress 96 finalize "Revision saved"
# Remove obsolete release tags after successful startup.
if [ -n "${VER:-}" ]; then
  prune_old_proxora_images "$VER"
fi
write_progress 100 "done" "Update complete"
mark_update_finished
echo "==> Done. Proxora should come back shortly."
