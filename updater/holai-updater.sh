#!/usr/bin/env bash
#
# holai host updater — the arm of the dashboard "Software updates" page.
#
# The core (Docker, read-only rootfs) stages an update request into
# <holai>/server/data/updates/request.json (flat KEY=VALUE); this script
# watches that directory and performs the actual swap:
#
#   update    → db snapshot is already staged by the core → tag the current
#               image as holai-core:rollback → pull the new image → recreate
#               the core container → health check → on failure AUTOMATIC
#               rollback (previous image + db snapshot restored)
#   rollback  → previous image + db snapshot → restart → report
#
# Modes:
#   ./holai-updater.sh run              foreground watch loop (Ctrl-C ends)
#   ./holai-updater.sh once             process one pending request, exit
#   ./holai-updater.sh install-service  systemd user service (Linux autostart)
#   ./holai-updater.sh status           print the current status file
#   ./holai-updater.sh update <v|latest>  console-driven update (snapshot + swap)
#   ./holai-updater.sh rollback [<v>]     roll back (default: the newest snapshot)
#
# Only docker CLI + bash required. Works for the docker compose deployment;
# bare-metal installations update with git pull + restart (docs/deployment.md).
# Piped installs (`bash <(curl …) update`) have no source location — the
# sources dir is found automatically (the running core container knows it);
# HOLOAI_DIR overrides, the default install folder ~/holai is the fallback.
set -uo pipefail

# when the script is downloaded to a temp folder, the running containers know
# the real install on this host. Two shapes:
#   core container  -> its /app/data/updates bind points at
#                      <sources>/server/data/updates
#   updater sidecar -> its sources bind points at <sources> (mounted /holai)
# The sidecar shape matters after a swap: the sidecar recreated the core, so
# the core's own bind source is the sidecar-internal path.
detect_install() {
  local name mounts m msrc mdest dir proj
  command -v docker >/dev/null 2>&1 || return 1
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    mounts=$(docker inspect "$name" --format '{{range .Mounts}}{{if .Source}}{{.Source}}|{{.Destination}}
{{end}}{{end}}' 2>/dev/null) || continue
    while IFS= read -r m; do
      [ -n "$m" ] || continue
      msrc=${m%%|*}; mdest=${m#*|}
      case "$mdest" in
        /app/data/updates) dir=$(dirname "$(dirname "$(dirname "$msrc")")") ;;
        /holai)            dir=$msrc ;;
        *) continue ;;
      esac
      dir="${dir//\\//}"
      if [ -f "$dir/docker-compose.yml" ]; then
        HOLAI_DIR="$dir"
        if [ "$mdest" = "/app/data/updates" ]; then
          DETECTED_CORE="$name"
        else
          proj=$(docker inspect "$name" --format '{{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null)
          DETECTED_CORE=$(docker ps --filter "label=com.docker.compose.project=$proj" \
            --filter 'label=com.docker.compose.service=core' --format '{{.Names}}' 2>/dev/null | head -n1)
          DETECTED_CORE=${DETECTED_CORE:-$name}
        fi
        return 0
      fi
    done <<< "$mounts"
  done < <(docker ps --format '{{.Names}}' 2>/dev/null)
  return 1
}

# resolve the sources dir: explicit env > the script's own location >
# the running core container > the default install folder
HOLAI_DIR=""
DETECTED_CORE=""
if [ -n "${HOLOAI_DIR:-}" ]; then
  HOLAI_DIR="$HOLOAI_DIR"
else
  HOLAI_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd)" || HOLAI_DIR=""
  [ -f "$HOLAI_DIR/docker-compose.yml" ] || HOLAI_DIR=""
fi
if [ -z "$HOLAI_DIR" ]; then detect_install || true; fi
if [ -z "$HOLAI_DIR" ]; then HOLAI_DIR="$HOME/holai"; fi
if [ ! -f "$HOLAI_DIR/docker-compose.yml" ]; then
  echo "› couldn't find the holai install folder (tried: $HOLAI_DIR) — set HOLOAI_DIR to the folder with docker-compose.yml" >&2
  exit 1
fi
UPD_DIR="$HOLAI_DIR/server/data/updates"
CORE_CONTAINER="${CORE_CONTAINER:-${DETECTED_CORE:-$(basename "$HOLAI_DIR")-core-1}}"

# the real HOST path of the sources — the compose binds must point at it even
# when this script runs inside the updater sidecar: there the sources live at
# /holai (container-internal), and a plain relative bind would make the
# daemon create EMPTY host dirs — the swapped core would silently lose its
# plugins and the update channel (HOLO_SRC is interpolated by docker-compose.yml)
HOST_SRC="$HOLAI_DIR"
if command -v docker >/dev/null 2>&1; then
  self_src=$(docker inspect "$HOSTNAME" --format '{{range .Mounts}}{{if eq .Destination "/holai"}}{{.Source}}{{end}}{{end}}' 2>/dev/null)
  if [ -n "$self_src" ]; then HOST_SRC="$self_src"; fi
fi
HOST_SRC="${HOST_SRC//\\//}"
if command -v cygpath >/dev/null 2>&1; then
  HOST_SRC=$(cygpath -m "$HOST_SRC" 2>/dev/null || echo "$HOST_SRC")
fi
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-240}"
POLL_SECONDS="${POLL_SECONDS:-10}"
REPO="${HOLO_REPO:-holai-org/holai}"
_COMPOSE_CMD=""

# a leaked COMPOSE_* env var (left over from another tool or session) would
# override the project's own .env and point the swap at the wrong files or
# project — compose reads the project .env itself, so drop the strays
unset COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PROJECT_NAME

mkdir -p "$UPD_DIR"

port() {
  local p
  p=$(grep -m1 '^PORT=' "$HOLAI_DIR/.env" 2>/dev/null | cut -d= -f2- | tr -d '[:space:]')
  echo "${p:-8080}"
}
base_url() { echo "http://localhost:$(port)"; }

core_volume() {
  docker inspect "$CORE_CONTAINER" --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' 2>/dev/null
}

compose() {
  # prefer the compose plugin; fall back to the standalone binary (older
  # Docker Desktop / distro packages ship one without the other)
  if [ -z "$_COMPOSE_CMD" ]; then
    if docker compose version >/dev/null 2>&1; then _COMPOSE_CMD="docker compose"
    elif command -v docker-compose >/dev/null 2>&1; then _COMPOSE_CMD="docker-compose"
    else echo "› neither 'docker compose' nor 'docker-compose' found — install Compose" >&2; return 1
    fi
  fi
  # an explicit single-file chain: some tools leave a stale COMPOSE_FILE env
  # var behind that overrides the project .env and points at the WRONG files;
  # the core service itself lives in docker-compose.yml only (the gpu/plugin
  # sidecars never touch it), so the swap stays correct on every setup
  COMPOSE_FILE="$HOLAI_DIR/docker-compose.yml" HOLO_SRC="$HOST_SRC" $_COMPOSE_CMD --project-directory "$HOLAI_DIR" "$@"
}

write_status() {
  # write_status KEY=VALUE... — atomic, flat, zero dependencies
  local tmp="$UPD_DIR/.status.env.tmp"
  : > "$tmp"
  local kv
  for kv in "$@"; do printf '%s\n' "$kv" >> "$tmp"; done
  printf 'AT=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$tmp"
  mv "$tmp" "$UPD_DIR/status.env"
}

health_ok() {
  # HOLO_HEALTH_URL: the compose sidecar reaches the core by service name
  # (its own localhost is not the host's)
  local base="${HOLO_HEALTH_URL:-$(base_url)}"
  local waited=0
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    local code
    code=$(curl -s -o /dev/null -w "%{http_code}" "$base/api/v1/health" 2>/dev/null || echo 000)
    case "$code" in 200|401|403) return 0 ;; esac
    sleep 3; waited=$((waited+3))
  done
  return 1
}

current_image() {
  docker inspect "$CORE_CONTAINER" --format '{{.Image}}' 2>/dev/null
}

tag_rollback() {
  local img
  img="$(current_image)"
  [ -n "$img" ] || return 0
  docker tag "$img" holai-core:rollback >/dev/null 2>&1 || true
}

restore_db() {
  local backup="$1"
  [ -n "$backup" ] && [ -f "$UPD_DIR/$backup" ] || return 0
  local vol
  vol="$(core_volume)"
  if [ -z "$vol" ]; then
    write_status STATE=failed ERROR="cannot find the core data volume for the db restore" "$@"
    return 1
  fi
  docker run --rm \
    -v "$vol:/data" \
    -v "$UPD_DIR:/upd:ro" \
    busybox sh -c "cp /upd/$backup /data/holai.db && rm -f /data/holai.db-wal /data/holai.db-shm" \
    || return 1
}

swap_to() {
  local image="$1"
  if [ -n "$image" ]; then
    CORE_IMAGE="$image" compose up -d --no-deps core
  else
    compose up -d --no-deps core
  fi
}

process_request() {
  local req="$UPD_DIR/request.json"
  [ -f "$req" ] || return 0
  # parse flat KEY=VALUE with plain grep — no jq/python needed
  local id action version image backup from
  id=$(grep -m1 '^ID=' "$req" | cut -d= -f2-)
  action=$(grep -m1 '^ACTION=' "$req" | cut -d= -f2-)
  version=$(grep -m1 '^VERSION=' "$req" | cut -d= -f2-)
  image=$(grep -m1 '^IMAGE=' "$req" | cut -d= -f2-)
  backup=$(grep -m1 '^BACKUP=' "$req" | cut -d= -f2-)
  from=$(grep -m1 '^FROM=' "$req" | cut -d= -f2-)
  echo "› update request: action=$action version=$version image=$image backup=$backup"

  if [ "$action" = "update" ]; then
    write_status ID="$id" STATE=running ACTION=update VERSION="$version" STEP=pull
    if [ -n "$image" ] && ! docker pull "$image"; then
      write_status ID="$id" STATE=failed ACTION=update VERSION="$version" ERROR="docker pull failed — the image is not published (or not public) yet, or the network is down"
      archive_request "$id"; return 1
    fi
    tag_rollback
    write_status ID="$id" STATE=running ACTION=update VERSION="$version" STEP=swap
    if ! swap_to "$image"; then
      write_status ID="$id" STATE=failed ACTION=update VERSION="$version" ERROR="container recreate failed"
      archive_request "$id"; return 1
    fi
    # the container WAS swapped — a later failure leaves something to roll back
    write_status ID="$id" STATE=running ACTION=update VERSION="$version" STEP=health SWAPPED=1
    if health_ok; then
      write_status ID="$id" STATE=done ACTION=update VERSION="$version" FROM="$from" TO="$version"
      echo "› update to $version done"
    else
      echo "› health check failed — rolling back to the previous image"
      write_status ID="$id" STATE=running ACTION=rollback VERSION="$version" STEP=swap REASON="health check failed"
      swap_to "holai-core:rollback"
      restore_db "$backup" || true
      health_ok || true
      write_status ID="$id" STATE=failed ACTION=update VERSION="$version" SWAPPED=1 ERROR="new version did not become healthy — rolled back to $from"
    fi
    archive_request "$id"

  elif [ "$action" = "rollback" ]; then
    write_status ID="$id" STATE=running ACTION=rollback VERSION="$version" STEP=swap
    if ! swap_to "$image"; then
      # the pinned version image may be gone locally — the rollback tag wins
      swap_to "holai-core:rollback" || true
    fi
    write_status ID="$id" STATE=running ACTION=rollback VERSION="$version" STEP=db
    restore_db "$backup" || true
    write_status ID="$id" STATE=running ACTION=rollback VERSION="$version" STEP=health SWAPPED=1
    if health_ok; then
      write_status ID="$id" STATE=done ACTION=rollback VERSION="$version" FROM="$from" TO="$version"
      echo "› rollback to $version done"
    else
      write_status ID="$id" STATE=failed ACTION=rollback VERSION="$version" ERROR="the core did not become healthy after the rollback — check docker compose logs core"
    fi
    archive_request "$id"
  else
    write_status STATE=failed ERROR="unknown action \"$action\" in request.json"
    archive_request "$id"
  fi
}

archive_request() {
  [ -f "$UPD_DIR/request.json" ] && mv "$UPD_DIR/request.json" "$UPD_DIR/request.done-$1" 2>/dev/null
}

# ---------------------------------------------------- console-driven update --
# `update <version|latest>` / `rollback [<version>]` stage the request THEM-
# SELVES (snapshot + request.json) and reuse the same swap machinery the
# dashboard flow goes through.

core_version() {
  # < /dev/null: exec -T still attaches the caller's stdin — an open pipe
  # would leave the exec waiting for EOF forever
  compose exec -T core node -p "require('/app/package.json').version" < /dev/null | tr -d '[:space:]'
}

resolve_version() {
  local v="$1"
  case "$v" in
    ""|latest)
      # the GitHub "latest" endpoint skips drafts AND prereleases
      curl -fsSL -H 'user-agent: holai-updater' "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null \
        | grep -m1 -oE '"tag_name": *"[^"]+"' | cut -d'"' -f4
      ;;
    *) echo "$v" ;;
  esac
}

# snapshot THROUGH the running core — the db.js backup API keeps the copy
# consistent even while the WAL is active (a plain host-side `cp` would not)
snapshot_via_core() {
  local backup="$1"
  compose exec -T core node -e "require('/app/src/core/db').snapshot('/app/data/updates/$backup')" < /dev/null
}

newest_snapshot() {
  ls -t "$UPD_DIR"/backup-*.db 2>/dev/null | head -n1
}

console_update() {
  local v
  v="$(resolve_version "${1:-latest}")"
  [ -n "$v" ] || { echo "› could not resolve the version — check the network and the repo ($REPO)"; exit 1; }
  local cur backup image
  cur="$(core_version)"; cur="${cur:-unknown}"
  backup="backup-$v.db"
  image="ghcr.io/$REPO/core:$v"
  echo "› snapshotting the database (rollback safety)…"
  if ! snapshot_via_core "$backup"; then
    echo "› snapshot failed — aborting, nothing was touched"
    exit 1
  fi
  cat > "$UPD_DIR/request.json" <<EOF
ID=console-$(date +%s)
ACTION=update
VERSION=$v
IMAGE=$image
BACKUP=$backup
FROM=$cur
REQUESTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF
  process_request
}

console_rollback() {
  local v="$1"
  if [ -z "$v" ]; then
    # default: roll back to the version of the newest existing snapshot
    local snap
    snap="$(newest_snapshot)"
    [ -n "$snap" ] || { echo "› no snapshot found — pass the version explicitly: rollback v0.1.0"; exit 1; }
    v="$(basename "$snap")"; v="${v#backup-}"; v="${v%.db}"
  fi
  local cur backup
  cur="$(core_version)"; cur="${cur:-unknown}"
  backup="backup-$v.db"
  cat > "$UPD_DIR/request.json" <<EOF
ID=console-$(date +%s)
ACTION=rollback
VERSION=$v
IMAGE=ghcr.io/$REPO/core:$v
BACKUP=$backup
FROM=$cur
REQUESTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF
  process_request
}

case "${1:-run}" in
  run)
    echo "holai updater watching $UPD_DIR (every ${POLL_SECONDS}s)"
    while :; do
      process_request
      sleep "$POLL_SECONDS"
    done
    ;;
  once)
    process_request
    ;;
  status)
    cat "$UPD_DIR/status.env" 2>/dev/null || echo "no status yet"
    ;;
  update)
    console_update "${2:-latest}"
    ;;
  rollback)
    console_rollback "${2:-}"
    ;;
  install-service)
    # systemd (Linux/RPi) gets a real user service; everything else gets an
    # honest how-to instead of a broken half-install
    if command -v systemctl >/dev/null 2>&1 && systemctl --user >/dev/null 2>&1; then
      local_svc="$HOME/.config/systemd/user/holai-updater.service"
      mkdir -p "$(dirname "$local_svc")"
      cat > "$local_svc" <<EOF
[Unit]
Description=holai host updater (dashboard-driven core updates)
[Service]
ExecStart=$(command -v bash || echo bash) "$HOLAI_DIR/updater/holai-updater.sh" run
Restart=on-failure
RestartSec=10
[Install]
WantedBy=default.target
EOF
      systemctl --user daemon-reload
      systemctl --user enable --now holai-updater.service
      echo "installed: $local_svc (loginctl enable-linger \$USER keeps it alive after logout)"
    elif [ "$(uname)" = "Darwin" ]; then
      cat <<EOF
macOS has no systemd — keep the watcher alive with launchd, e.g.:

  ~/Library/LaunchAgents/org.holai.updater.plist with
  ProgramArguments: bash "$HOLAI_DIR/updater/holai-updater.sh" run
  RunAtLoad: true, KeepAlive: true
  then: launchctl load ~/Library/LaunchAgents/org.holai.updater.plist

Or simply run 'bash updater/holai-updater.sh run' in a terminal while needed.
EOF
    else
      cat <<EOF
No systemd here (Windows?). Options:

  * Git Bash: run 'bash updater/holai-updater.sh run' in a terminal, or create
    a Windows Task Scheduler job (at logon) with:
      program: <path-to>\git-bash.exe  arguments: -c "bash $HOLAI_DIR/updater/holai-updater.sh run"
    Keep Docker Desktop running — the watcher needs the docker CLI.
  * The dashboard still shows every update; without the watcher you apply it
    manually: docker compose pull core && docker compose up -d core
EOF
    fi
    ;;
  *)
    echo "Usage: ./holai-updater.sh [run|once|status|install-service|update <v|latest>|rollback [<v>]]"
    exit 64
    ;;
esac
