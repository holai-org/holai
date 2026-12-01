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
#
# Only docker CLI + bash required. Works for the docker compose deployment;
# bare-metal installations update with git pull + restart (docs/deployment.md).
set -uo pipefail

HOLAI_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UPD_DIR="$HOLAI_DIR/server/data/updates"
CORE_CONTAINER="${CORE_CONTAINER:-homelite-core-1}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-240}"
POLL_SECONDS="${POLL_SECONDS:-10}"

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
  $_COMPOSE_CMD --project-directory "$HOLAI_DIR" "$@"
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
  local waited=0
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    local code
    code=$(curl -s -o /dev/null -w "%{http_code}" "$(base_url)/api/v1/health" 2>/dev/null || echo 000)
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
      write_status ID="$id" STATE=failed ACTION=update VERSION="$version" ERROR="docker pull failed — image not published or network down"
      archive_request "$id"; return 1
    fi
    tag_rollback
    write_status ID="$id" STATE=running ACTION=update VERSION="$version" STEP=swap
    if ! swap_to "$image"; then
      write_status ID="$id" STATE=failed ACTION=update VERSION="$version" ERROR="container recreate failed"
      archive_request "$id"; return 1
    fi
    write_status ID="$id" STATE=running ACTION=update VERSION="$version" STEP=health
    if health_ok; then
      write_status ID="$id" STATE=done ACTION=update VERSION="$version" FROM="$from" TO="$version"
      echo "› update to $version done"
    else
      echo "› health check failed — rolling back to the previous image"
      write_status ID="$id" STATE=running ACTION=rollback VERSION="$version" STEP=swap REASON="health check failed"
      swap_to "holai-core:rollback"
      restore_db "$backup" || true
      health_ok || true
      write_status ID="$id" STATE=failed ACTION=update VERSION="$version" ERROR="new version did not become healthy — rolled back to $from"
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
    write_status ID="$id" STATE=running ACTION=rollback VERSION="$version" STEP=health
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
    echo "Usage: ./holai-updater.sh [run|once|status|install-service]"
    exit 64
    ;;
esac
