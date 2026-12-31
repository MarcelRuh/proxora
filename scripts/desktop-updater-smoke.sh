#!/usr/bin/env bash
# After publishing: can an installed desktop client see and download the update?
# Reads the updater endpoint from tauri.conf.json without logging in, like the app does.
# Completeness and signatures are checked before publishing by scripts/verify-release.py.
# Usage: scripts/desktop-updater-smoke.sh [v2.7.10]   (without a tag: whatever is published)
# Env: UPDATER_ENDPOINT, SMOKE_ATTEMPTS (default 10), SMOKE_DELAY in seconds (default 15)
set -euo pipefail

expected="${1:-}"
expected="${expected#v}"
attempts="${SMOKE_ATTEMPTS:-10}"
delay="${SMOKE_DELAY:-15}"
config="$(dirname "$0")/../desktop/src-tauri/tauri.conf.json"

# Prints a Python expression over the JSON document `d` on stdin.
json() {
  python3 -c "import json, sys; d = json.load(sys.stdin); print($1)"
}

fetch() {
  curl --fail --silent --show-error --location --max-time 60 "$@"
}

endpoint="${UPDATER_ENDPOINT:-$(json 'd["plugins"]["updater"]["endpoints"][0]' <"$config")}"

# GitHub needs a moment until "latest" points to a release that was just published.
version=""
for ((try = 1; try <= attempts; try++)); do
  if manifest="$(fetch "$endpoint")" && version="$(json 'd["version"]' <<<"$manifest")"; then
    [[ -z "$expected" || "$version" == "$expected" ]] && break
  fi
  if ((try == attempts)); then
    echo "error: ${endpoint} offers '${version:-nothing}', expected '${expected:-any version}'" >&2
    exit 1
  fi
  sleep "$delay"
done
echo "ok: updater offers ${version}"

urls="$(json '"\n".join(sorted({p["url"] for p in d["platforms"].values()}))' <<<"$manifest")"
while IFS= read -r url; do
  fetch --range 0-0 --output /dev/null "$url"
  echo "ok: ${url##*/}"
done <<<"$urls"
