#!/usr/bin/env bash
#
# holai (HomeLite ai) installer / manager / doctor / repair
#
#   bash <(curl -fsSL <repo>/setup.sh)   # or ./setup.sh in the sources
#
# Modes (chosen automatically, or by argument: setup | manage | doctor | repair):
#   - no installed instance → "setup": full questionary
#   - instance found        → menu: manage / doctor / repair
#   manage   — change the instance (voice models, …)
#   doctor   — health check to FIND problems
#   repair   — auto-FIX the common problems: missing/partial .env keys,
#              engine not running, containers missing/stopped, voices not
#              downloaded (data, users and settings are kept)
#
set -euo pipefail

REPO_URL="${HOLOAI_REPO:-https://github.com/holai-org/holai.git}"
PORT_DEFAULT="${HOLOAI_PORT:-8080}"
# every localhost call (port probe, doctor, core wait, admin login) must
# NEVER ride a system proxy — proxies answer 503 and lie about the port/core
export no_proxy="localhost,127.0.0.1,::1"
export NO_PROXY="localhost,127.0.0.1,::1"
# piped installs (`curl … | bash`) have no terminal on stdin — every question
# then falls back to its default, so the whole install runs hands-off
TTY_OK=0; [ -t 0 ] && TTY_OK=1

# ------------------------------------------------------------------- helpers --
banner() { echo; echo "=========================================================="; echo "  holai — HomeLite ai installer"; echo "=========================================================="; }
say()   { echo "› $*"; }
ask()   { local q="$1" d="${2:-}" a=""
  if [ "$TTY_OK" = 1 ]; then read -r -p "$q${d:+ [$d]}: " a || a=""; fi
  echo "${a:-$d}"; }
ask_yn() { local d="${2:-n}" a=""
  if [ "$TTY_OK" = 1 ]; then
    if [ "$d" = "y" ]; then read -r -p "$1 [Y/n]: " a || a=""; else read -r -p "$1 [y/N]: " a || a=""; fi
  fi
  a="${a:-$d}"; [[ "$a" =~ ^[Yy] ]]; }
env_value() { grep -m1 "^$1=" .env 2>/dev/null | cut -d= -f2- || true; }

SUDO=""; [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null && SUDO="sudo"

# ----------------------------------------------------------------- voices -----
# globals: VOICES (map) → choose_voices <prompt> sets VOICES_LIST
declare -A VOICES=(
  [1]="en_US-lessac-medium"      # English (US)
  [2]="en_GB-alan-medium"        # English (UK)
  [3]="es_ES-sharvard-medium"    # Spanish
  [4]="de_DE-thorsten-medium"    # German
  [5]="fr_FR-siwis-medium"       # French
  [6]="ru_RU-irina-medium"       # Russian
  [7]="pl_PL-darkman-medium"     # Polish
  [8]="it_IT-riccardo-medium"    # Italian
)
print_voices() { local k; for k in "${!VOICES[@]}"; do echo "  $k) ${VOICES[$k]}"; done; }
voice_howto() {
  echo "  More voices: https://huggingface.co/rhasspy/piper-voices (download the"
  echo "  <voice>.onnx AND <voice>.onnx.json files of a language/voice and put both"
  echo "  into ai-models/piper/ next to this script; the name without the .onnx"
  echo "  extension is the PIPER_VOICES entry in .env). Chosen voices here are"
  echo "  downloaded automatically at the first TTS start."
}
# choose_voices → VOICES_LIST (comma-separated), and VOICE_NAMES (array)
choose_voices() {
  local q="$1" d="${2:-}" k
  print_voices; echo; voice_howto
  VOICES_LIST=""; VOICE_NAMES=()
  local pick; pick=$(ask "$q" "$d")
  for k in $pick; do
    if [ -n "${VOICES[$k]:-}" ]; then VOICE_NAMES+=("${VOICES[$k]}"); else VOICE_NAMES+=("$k"); fi
  done
  for k in "${VOICE_NAMES[@]:-}"; do VOICES_LIST="${VOICES_LIST:+$VOICES_LIST,}$k"; done
  VOICES_LIST="${VOICES_LIST#,*}"
}

# wait_voices names… — restart tts + poll for each file in ai-models/piper
wait_voices() {
  local v waited
  say "Restarting the TTS container — it downloads missing voices on start…"
  docker info >/dev/null 2>&1 || { say "Docker is not running — start it, then run: docker compose up -d tts"; return 0; }
  docker compose up -d tts
  for v in "$@"; do
    waited=0
    while [ ! -f "ai-models/piper/$v.onnx" ] && [ "$waited" -lt 120 ]; do
      sleep 3; waited=$((waited+3))
    done
    if [ -f "ai-models/piper/$v.onnx" ]; then
      say "ready: ai-models/piper/$v.onnx ($(du -h "ai-models/piper/$v.onnx" | cut -f1))"
    else
      say "still not present after 2 min: $v — check: docker compose logs tts"
      say "(or download the files manually from https://huggingface.co/rhasspy/piper-voices into ai-models/piper/)"
    fi
  done
}

# ------------------------------------------------------------------ docker ----
# port_free → 0 when nothing answers on the given localhost port
port_free() {
  local code="000"
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://localhost:$1/" 2>/dev/null) || true
  [ -z "$code" ] && code="000"
  [ "$code" = "000" ]
}

ensure_docker() {
  if docker info >/dev/null 2>&1; then
    say "Docker is running."
  else
    if ask_yn "Docker is not running/installed. Install/start it for me?" N; then
      if [ "$(uname -s)" = "Darwin" ]; then
        if command -v brew >/dev/null 2>&1; then
          brew install --cask docker
        else
          say "Homebrew not found — opening the Docker Desktop download page."
          open "https://www.docker.com/products/docker-desktop/"
        fi
        say "Docker Desktop must be STARTED BY HAND once: click its whale icon"
        say "in Applications (or the dock) and wait until it shows running."
      else
        if command -v apt-get >/dev/null 2>&1; then
          $SUDO apt-get update -y && $SUDO apt-get install -y ca-certificates curl
        fi
        curl -fsSL https://get.docker.com | $SUDO sh
        $SUDO systemctl enable --now docker 2>/dev/null || $SUDO service docker start
        say "Hint: add your user to the docker group (sudo usermod -aG docker \$USER) and re-login for runs without sudo."
      fi
    fi
  fi

  # patient engine wait: install or start may still be settling
  while ! docker info >/dev/null 2>&1; do
    say "Waiting for the Docker engine (it can take 1-2 min)…"
    for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 2; done
    docker info >/dev/null 2>&1 && break
    echo
    say "IMPORTANT - how to start Docker:"
    if [ "$(uname -s)" = "Darwin" ]; then
      say "  1) Open Docker Desktop (whale icon in Applications / the dock)."
      say "  2) Wait until the whale icon becomes steady (status \"running\")."
    else
      say "  1) Start the docker service:  sudo systemctl start docker"
      say "  2) Check it runs:             sudo systemctl status docker"
    fi
    if ! ask_yn "Docker is still not running. Keep waiting (try again after starting it)?" y; then
      echo
      say "No problem. Start Docker (see above), wait until it is up, then re-run"
      say "this script — it will continue from here."
      exit 1
    fi
  done
  command -v docker >/dev/null || { echo "docker binary not found in PATH"; exit 1; }
  docker compose version >/dev/null 2>&1 || { echo "docker compose (v2 plugin) is required — update Docker."; exit 1; }
  say "Docker is ready."
}

# ------------------------------------------------------------------- stack ----
# stack_up → builds/starts with $PROFILES; retry on failure; offers to drop
# optional profile services when only they fail. Updates global PROFILES.
stack_up() {
  local rc tries=0
  say "Building/starting the stack (voice/STT models download on the first start)…"
  while :; do
    set +e
    docker compose --progress plain up -d --build $PROFILES 2>&1 | tail -n 5
    rc=${PIPESTATUS[0]}
    set -e
    [ "$rc" = "0" ] && break
    tries=$((tries+1))
    echo
    say "The compose build/bring-up FAILED. Most frequent causes:"
    say "  - a network hiccup while downloading a base image (\"TLS handshake timeout\""
    say "    from registry-1.docker.io) — simply retrying usually fixes it;"
    say "  - a broken Dockerfile/requirements — check the lines above this message."
    # a piped (non-interactive) install must not spin in a yes-loop
    if [ "$TTY_OK" = 0 ] && [ "$tries" -ge 2 ]; then
      say "Non-interactive mode: giving up after 2 attempts. Re-run the script later."
      exit 1
    fi
    if ! ask_yn "Retry the build now?" y; then
      if [ -n "$PROFILES" ] && ask_yn "Continue WITHOUT the profile service(s) (cameras detector / esphome builder) for now - the core does not need them?" y; then
        PROFILES=""
        continue
      fi
      say "No problem. Fix the cause (often just retrying later), then re-run this script."
      exit 1
    fi
  done
}

# ------------------------------------------------------------------ i18n -----
# Detect NVIDIA GPU + RAM and pick the default STT image / whisper model.
detect_hardware() {
  HW_RAM_MB=0; HW_GPU_NAME=""; HW_GPU_VRAM_MB=0
  if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
    HW_GPU_NAME=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n1 | tr -d '\r')
    HW_GPU_VRAM_MB=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | head -n1 | tr -d '\r ')
    HW_GPU_VRAM_MB=${HW_GPU_VRAM_MB:-0}
  fi
  if command -v free >/dev/null 2>&1; then
    HW_RAM_MB=$(free -m 2>/dev/null | awk '/^Mem:/ {print $2}')
  fi
  HW_RAM_MB=${HW_RAM_MB:-0}
  if [ "$HW_GPU_VRAM_MB" -ge 10000 ] 2>/dev/null; then
    STT_IMAGE="ghcr.io/speaches-ai/speaches:latest-cuda"; WHISPER_IDX=5
  elif [ "$HW_GPU_VRAM_MB" -ge 4000 ] 2>/dev/null; then
    STT_IMAGE="ghcr.io/speaches-ai/speaches:latest-cuda"; WHISPER_IDX=4
  elif [ "$HW_RAM_MB" -ge 8000 ] 2>/dev/null; then STT_IMAGE="ghcr.io/speaches-ai/speaches:latest-cpu"; WHISPER_IDX=3
  elif [ "$HW_RAM_MB" -ge 4000 ] 2>/dev/null; then STT_IMAGE="ghcr.io/speaches-ai/speaches:latest-cpu"; WHISPER_IDX=2
  else STT_IMAGE="ghcr.io/speaches-ai/speaches:latest-cpu"; WHISPER_IDX=3; fi   # unknown RAM -> safe small
  if [ -n "$HW_GPU_NAME" ]; then
    HW_SUMMARY="GPU ${HW_GPU_NAME} (${HW_GPU_VRAM_MB} MB VRAM) - CUDA image available"
  else
    [ "$HW_RAM_MB" -gt 0 ] && HW_SUMMARY="no NVIDIA GPU detected, ${HW_RAM_MB} MB RAM -> CPU STT" \
      || HW_SUMMARY="no NVIDIA GPU detected - CPU STT"
  fi
}

# ------------------------------------------------------------------- .env -----
# upsert_env KEY VALUE — set (not just append) a key, keeping .env tidy
upsert_env() {
  local key="$1" val="$2"
  if grep -q "^$key=" .env; then
    sed -i.bak -e "s|^$key=.*|$key=$val|" .env && rm -f .env.bak
  else
    echo "$key=$val" >> .env
  fi
}

# ensure_env_keys → fills MISSING keys in .env (never rotates present ones)
ensure_env_keys() {
  local jwt
  [ -f .env ] || touch .env
  jwt="$(env_value JWT_SECRET)"
  if [ -z "$jwt" ]; then
    if ask_yn "JWT_SECRET is missing in .env. Generate one? (WARNING: tokens are signed with it — existing logins and the cameras worker pairing must reconnect/restart: docker compose --profile cameras up -d)" y; then
      echo "JWT_SECRET=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" >> .env
      say "JWT_SECRET generated."
    else
      say "Continuing with the compose default 'holai-change-me-in-production' — CHANGE IT before going online!"
    fi
  fi
  for key in PIPER_VOICES WHISPER_MODEL; do
    if [ -z "$(env_value "$key")" ]; then
      echo "$key=" >> .env
      say "$key was missing — added empty (restart the matching container to let its defaults fill in)."
    fi
  done
}

# ----------------------------------------------------------------- doctor -----
doctor() {
  local fails=0 warns=0
  check() {
    local icon="PASS"
    case "$1" in warn) icon="WARN" ;; fail) icon="FAIL" ;; esac
    printf ' %-4s %-28s %s\n' "$icon" "$2" "$3"
  }
  if [ "${DOCTOR_QUIET:-0}" = "0" ]; then banner; say "Doctor: checking this instance"; echo; fi

  if docker info >/dev/null 2>&1; then
    check ok "docker engine" "running ($(docker --version 2>/dev/null | cut -d' ' -f3 | cut -d, -f1))"
  else
    check fail "docker engine" "not running/installed — start Docker Desktop or the docker service"
    fails=$((fails+1))
  fi

  [ -f docker-compose.yml ] && check ok "sources" "docker-compose.yml present" || { check fail "sources" "run this script inside the holai folder (docker-compose.yml missing)"; fails=$((fails+1)); }
  if [ -f .env ]; then
    check ok ".env file" "present"
    local jwt port voices whisper
    jwt="$(env_value JWT_SECRET)"; port="$(env_value PORT)"; port="${port:-$PORT_DEFAULT}"
    if [ -n "$jwt" ]; then
      if [ "$jwt" = "holai-change-me-in-production" ]; then
        check warn "JWT_SECRET" "still the compose default — keep it? regenerate in .env (invalidates sessions)"
        warns=$((warns+1))
      else
        check ok "JWT_SECRET" "set (${#jwt} chars)"
      fi
    else
      check fail "JWT_SECRET" "missing in .env — a random dev secret is used"
      fails=$((fails+1))
    fi
    voices="$(env_value PIPER_VOICES)"; whisper="$(env_value WHISPER_MODEL)"
    [ -n "$voices" ] && check ok "PIPER_VOICES" "$voices" || { check warn "PIPER_VOICES" "empty — the TTS container falls back to its default voice"; warns=$((warns+1)); }
    [ -n "$whisper" ] && check ok "WHISPER_MODEL" "$whisper" || { check warn "WHISPER_MODEL" "empty — stt-setup tries its own default"; warns=$((warns+1)); }
    local sttimg
    sttimg="$(env_value STT_IMAGE)"
    case "$sttimg" in
      *-cuda*)
        if docker info --format '{{.Runtimes}}' 2>/dev/null | grep -q nvidia; then
          check ok "STT image" "$sttimg + nvidia runtime (GPU speech)"
        else
          check warn "STT image" "$sttimg but the docker 'nvidia' runtime is missing (NVIDIA Container Toolkit / Docker Desktop GPU) — the STT container will fail; fix: STT_IMAGE=ghcr.io/speaches-ai/speaches:latest-cpu in .env"
          warns=$((warns+1))
        fi ;;
      *"latest-cpu"*)
        check ok "STT image" "$sttimg (CPU speech)"
        [ "$(nvidia-smi >/dev/null 2>&1; echo $?)" = 0 ] && { check warn "STT image" "an NVIDIA GPU IS present but the CPU STT image is selected — re-run ./setup.sh setup to enable GPU speech"; warns=$((warns+1)); } ;;
      *) check ok "STT image" "${sttimg:-default (CPU)}" ;;
    esac
    grep -q '^COMPOSE_FILE=.*docker-compose.gpu.yml' .env \
      && check ok "GPU compose file" "docker-compose.gpu.yml attached" \
      || check ok "GPU compose file" "not attached (CPU reservations)"

    # plugin compose autodiscovery: only plugins that are ENABLED in the
    # core need their sidecar compose merged into COMPOSE_FILE — a disabled
    # plugin's compose file is expected to be absent
    local pcomp cf missing_comp="" pname enabled_list="" core_ok=0
    if docker compose ps core >/dev/null 2>&1; then
      local raw
      raw=$(docker compose exec -T core node -e '(async()=>{try{const jwt=require("jsonwebtoken");const t=jwt.sign({sub:"doctor",username:"doctor",role:"admin",scopes:["*"]},process.env.JWT_SECRET,{expiresIn:"60s"});const r=await fetch("http://localhost:8080/api/v1/plugins",{headers:{authorization:"Bearer "+t}});const l=await r.json();const arr=Array.isArray(l)?l:(l.plugins||[]);console.log("OK:"+arr.filter(p=>p.enabled).map(p=>p.name).join(","))}catch(e){console.log("")}})()' 2>/dev/null) || raw=""
      case "$raw" in OK:*) enabled_list="${raw#OK:}" core_ok=1 ;; *) enabled_list="" core_ok=0 ;; esac
    else
      core_ok=0
    fi
    cf="$(env_value COMPOSE_FILE | tr ';:' '\n\n')"
    for pcomp in server/plugins/*/docker-compose.yml; do
      [ -e "$pcomp" ] || continue
      pname=$(basename "$(dirname "$pcomp")")
      case ",$enabled_list," in *",$pname,"*) ;; *) continue ;; esac
      echo "$cf" | grep -qx -- "$pcomp" || missing_comp="${missing_comp:+$missing_comp, }$pcomp"
    done
    if [ "$core_ok" = 0 ]; then
      check ok "plugin compose" "skipped (core not reachable)"
    elif [ -n "$missing_comp" ]; then
      check warn "plugin compose" "not merged into the stack: $missing_comp — add to COMPOSE_FILE in .env (or re-run setup)"; warns=$((warns+1))
    else
      check ok "plugin compose" "installed plugin compose files merged"
    fi
  else
    check fail ".env file" "missing — run repair (recreates the keys)"
    fails=$((fails+1))
  fi
  echo

  # containers
  if [ -f docker-compose.yml ]; then
    local svc missing=0
    for svc in core stt tts; do
      # --format: bare `ps` prints the table HEADER even with zero rows,
      # which made grep claim stopped containers were running
      if [ -n "$(docker compose ps --format '{{.Name}}' --status running "$svc" 2>/dev/null)" ]; then
        check ok "container $svc" "running"
      else
        check fail "container $svc" "not running — fixable with repair (docker compose up -d --build)"
        missing=$((missing+1)); fails=$((fails+1))
      fi
    done
    # optional profiles, no warnings when absent
    if [ -n "$(docker compose ps --format '{{.Name}}' esphome 2>/dev/null)" ]; then check ok "container esphome" "running (flash profile)"; fi
    if [ -n "$(docker compose ps --format '{{.Name}}' cameras-worker 2>/dev/null)" ]; then check ok "container cameras-worker" "running (cameras profile)"; fi
  fi
  echo

  # voice files vs PIPER_VOICES (with name-mismatch hints)
  if [ -f .env ]; then
    local voices v prefix hit
    voices="$(env_value PIPER_VOICES)"
    if [ -n "$voices" ] && [ -d ai-models/piper ]; then
      IFS=',' read -ra _vs <<< "$voices"
      for v in "${_vs[@]}"; do
        v="$(echo "$v" | tr -d ' ')"; [ -n "$v" ] || continue
        if [ -f "ai-models/piper/$v.onnx" ]; then
          check ok "voice $v" "$(du -h "ai-models/piper/$v.onnx" | cut -f1) in ai-models/piper/"
        else
          # e.g. env 'es_ES-sharvard-medium' but disk has 'es_ES-davefx-medium'
          prefix="$(echo "$v" | sed 's/-[^-]*$//;s/-[^-]*$//')"
          hit=$(cd ai-models/piper 2>/dev/null && ls 2>/dev/null | grep "^${prefix}" | head -n 1)
          if [ -n "$hit" ]; then
            check warn "voice $v" "ABSENT, but similar files exist: $hit — the .env voice id does not match the downloaded files; valid ids: https://huggingface.co/rhasspy/piper-voices"
          else
            check warn "voice $v" "not in ai-models/piper — the TTS container downloads it at start (id must exist on https://huggingface.co/rhasspy/piper-voices ), or copy <voice>.onnx + <voice>.onnx.json into ai-models/piper/ yourself"
          fi
          warns=$((warns+1))
        fi
      done
    fi
  fi
  echo

  # core HTTP answer
  local port url code
  port="$(env_value PORT)"; port="${port:-$PORT_DEFAULT}"
  url="http://localhost:$port"
  code=$(curl -s -o /dev/null -w "%{http_code}" "$url/api/v1/plugins" 2>/dev/null) || true
  [ -z "$code" ] && code="000"
  case "$code" in
    200|401) check ok "core HTTP" "$url/api/v1 answers (HTTP $code)" ;;
    000)     check fail "core HTTP" "$url does not answer — docker compose logs core"; fails=$((fails+1)) ;;
    *)       check warn "core HTTP" "$url/api/v1 answers with HTTP $code (usually OK while booting)"; warns=$((warns+1)) ;;
  esac

  if [ "${DOCTOR_QUIET:-0}" = "0" ]; then
    echo
    echo "----------------------------------------------------------"
    printf ' result: %s problem(s), %s warning(s)\n' "$fails" "$warns"
    echo "----------------------------------------------------------"
  fi
  return "$fails"
}

# ----------------------------------------------------------------- manage -----
manage() {
  local port
  port="$(env_value PORT)"; port="${port:-$PORT_DEFAULT}"
  banner
  say "Manage this instance (admin panel: http://localhost:$port/admin)"
  echo
  echo "  1) Download a new voice model (Piper TTS)"
  echo "  2) Run the health check (doctor)"
  echo "  3) Repair broken parts of the installation (containers, .env, voices)"
  echo "  4) Exit"
  local c
  c=$(ask "Choice" "1")
  [ "$c" = "2" ] && { DOCTOR_QUIET=0 doctor || true; return 0; }
  [ "$c" = "3" ] && { repair; return 0; }
  [ "$c" = "4" ] && { say "bye"; return 0; }

  # --- add / refresh voice models --------------------------------------------
  say "Piper voice models."
  echo "Available here (numbers) or free download via:"
  echo "  https://huggingface.co/rhasspy/piper-voices — download <voice>.onnx AND"
  echo "  <voice>.onnx.json into ai-models/piper/, use the name as voice id."
  choose_voices "Voices to ADD (comma/space separated; or a free voice id)" ""
  [ ${#VOICE_NAMES[@]} -eq 0 ] && { say "nothing selected — nothing to do"; return 0; }

  local current="$(env_value PIPER_VOICES)" v
  for v in "${VOICE_NAMES[@]}"; do
    case ",$current," in *",$v,"*) say "already in the list: $v" ;; *) current="${current:+$current,}$v" ;; esac
  done
  if grep -q '^PIPER_VOICES=' .env 2>/dev/null; then
    sed -i.bak -e "s|^PIPER_VOICES=.*|PIPER_VOICES=$current|" .env && rm -f .env.bak
  else
    echo "PIPER_VOICES=$current" >> .env
  fi
  say "PIPER_VOICES: $current"
  wait_voices "${VOICE_NAMES[@]}"
}

# ----------------------------------------------------------------- repair -----
# repair() — recreate the missing parts WITHOUT touching data (users/settings,
# plugin state, recordings/helpers) unless the missing part IS a secret
# (then the user confirms the session/token invalidation).
repair() {
  banner
  say "Repair: restoring the installation (users, settings and data are kept)"
  echo

  # 0) diagnose + print the table
  doctor || true
  echo

  # 1) docker engine
  ensure_docker

  # 2) .env keys (only MISSING ones; present values are NEVER rotated)
  echo
  ensure_env_keys

  # 3) containers (incl. choosing profiles again)
  echo
  say "Containers."
  if [ -n "$(docker compose ps --format '{{.Name}}' --status running core 2>/dev/null)" ]; then
    say "core/stt/tts are running."
  else
    PROFILES=""
    if ask_yn "Include the esphome compile service (profile flash)?" N; then PROFILES="--profile flash"; fi
    if ask_yn "Include the camera detector (profile cameras)?" N; then PROFILES="$PROFILES --profile cameras"; fi
    stack_up
  fi

  # 4) voices that .env lists but files are missing
  local voices v have=0 missing=""
  voices="$(env_value PIPER_VOICES)"
  if [ -n "$voices" ]; then
    IFS=',' read -ra _vs <<< "$voices"
    for v in "${_vs[@]}"; do
      v="$(echo "$v" | tr -d ' ')"; [ -n "$v" ] || continue
      [ -f "ai-models/piper/$v.onnx" ] || { missing="$missing $v"; have=1; }
    done
  fi
  if [ -n "$missing" ]; then
    echo
    say "Voice files missing for:$missing"
    if ask_yn "Re-download them now (restart the TTS container)?" y; then
      wait_voices $missing
    fi
  fi

  # 5) final check
  echo
  say "Re-checking…"
  doctor || true
  echo
  say "Repair finished. Re-run './setup.sh doctor' anytime; data/users were kept."
}

# ---------------------------------------------------------------- setup flow --
setup_flow() {
  if [ ! -f docker-compose.yml ]; then
    say "This script was run outside the holai sources — installing them."
    HOLO_DIR=$(ask "Install directory" "${HOLOAI_DIR:-$HOME/holai}")
    while [ -e "$HOLO_DIR" ] && [ -n "$(ls -A "$HOLO_DIR" 2>/dev/null)" ]; do
      say "$HOLO_DIR already exists and is not empty."
      if [ "$TTY_OK" = 1 ]; then
        HOLO_DIR=$(ask "Pick another install directory" "$HOLO_DIR-2")
      else
        say "Non-interactive mode: use it, install elsewhere (HOLOAI_DIR=<dir>) or run './setup.sh' inside the existing one to manage it."
        exit 1
      fi
    done
    if command -v git >/dev/null 2>&1; then
      git clone --depth 1 "$REPO_URL" "$HOLO_DIR"
    else
      say "git not found — falling back to the GitHub zipball"
      mkdir -p "$HOLO_DIR"
      curl -fsSL "${REPO_URL%.git}/archive/refs/heads/main.tar.gz" | tar -xz -C "$HOLO_DIR" --strip-components 1
    fi
    cd "$HOLO_DIR"
  fi
  say "Sources: $(pwd)"

  ensure_docker

  choose_voices "Voices (empty = default en_US)" ""
  [ ${#VOICE_NAMES[@]} -eq 0 ] && VOICE_NAMES=("en_US-lessac-medium")
  local v; PIPER_VOICES=""
  for v in "${VOICE_NAMES[@]}"; do PIPER_VOICES="${PIPER_VOICES:+$PIPER_VOICES,}$v"; done
  say "Piper voices: $PIPER_VOICES"

  echo
  detect_hardware
  say "Hardware detected: $HW_SUMMARY"
  say "Speech recognition (faster-whisper) model size — Enter takes the suggestion."
  declare -A WHISPER=( [1]="Systran/faster-whisper-tiny" [2]="Systran/faster-whisper-base" [3]="Systran/faster-whisper-small" [4]="Systran/faster-whisper-medium" [5]="Systran/faster-whisper-large-v3" )
  local k
  for k in 1 2 3 4 5; do
    [ "$k" = "$WHISPER_IDX" ] && echo "  $k) ${WHISPER[$k]}   <- suggested" || echo "  $k) ${WHISPER[$k]}"
  done
  WHISPER_MODEL="${WHISPER[$(ask "STT model (empty = suggested)" "$WHISPER_IDX")]}"
  if [ -n "${HOLOAI_STT:-}" ]; then
    STT_IMAGE="$HOLOAI_STT"
    say "STT image (HOLOAI_STT): $STT_IMAGE"
  elif [ -n "$HW_GPU_NAME" ]; then
    if ask_yn "Use the NVIDIA GPU for speech + optional LLM/cameras (recommended)" y; then
      say "GPU mode: $STT_IMAGE + docker-compose.gpu.yml (a larger CUDA image download)"
    else
      STT_IMAGE="ghcr.io/speaches-ai/speaches:latest-cpu"
      say "Staying on the CPU STT image."
    fi
  else
    say "STT image: $STT_IMAGE"
  fi
  say "STT model: $WHISPER_MODEL"

  # plugins: ALL DISABLED BY DEFAULT — enable only the chosen ones.
  PROFILES=""
  enable_plugins=""
  echo
  say "Install pre-built plugins? The admin panel needs setup afterwards"
  say "(Google Docs/Sheets accounts, cameras)."
  say "Available:"
  echo "  1) esphome   - ESP32 device provisioning"
  echo "  2) google_docs - store data in Google Documents/Spreadsheets"
  echo "  3) cameras   - RTSP camera detection (+ optional detector container)"
  echo "  4) ollama    - internal LLM: unanswered requests fall back to a local model (default qwen3:1.7b)"
  enable_plugins=""
  EPICK=$(ask "Numbers to install, empty = none (e.g. '1 3')" "")
  for k in $EPICK; do
    case "$k" in
      1) enable_plugins="$enable_plugins esphome" ;;
      2) enable_plugins="$enable_plugins google_docs" ;;
      3) enable_plugins="$enable_plugins cameras" ;;
      4) enable_plugins="$enable_plugins ollama" ;;
      esphome|google_docs|cameras|ollama) enable_plugins="$enable_plugins $k" ;;
    esac
  done
  OLLAMA_MODEL="qwen3:1.7b"
  if echo " $enable_plugins " | grep -q ' ollama '; then
    echo
    say "Ollama: which model answers the no-tool requests? (small = fast; ~1.4 GB download at start)"
    echo "  1) qwen3:1.7b   (default, balanced quality/speed)"
    echo "  2) gemma3:1b"
    echo "  3) llama3.2:1b"
    echo "  4) llama3.2:3b   (better quality, slower on CPU)"
    echo "  5) type a custom ollama tag"
    OPICK=$(ask "Choice" "1")
    case "$OPICK" in
      2) OLLAMA_MODEL="gemma3:1b" ;;
      3) OLLAMA_MODEL="llama3.2:1b" ;;
      4) OLLAMA_MODEL="llama3.2:3b" ;;
      5) OLLAMA_MODEL=$(ask "Ollama model tag" "qwen3:1.7b") ;;
      *) OLLAMA_MODEL="qwen3:1.7b" ;;
    esac
    say "Ollama default model: $OLLAMA_MODEL"
  fi
  if echo " $enable_plugins " | grep -q ' esphome '; then
    echo
    say "ESPHome: how should firmware compile?"
    echo "  1) Local compile service (profile \"flash\", ~ +2 GB extra download) - RECOMMENDED:"
    echo "     it compiles the plugin YAML configs for direct browser flashing"
    echo "  2) Web UI only - web.esphome.io cannot compile the YAML configs,"
    echo "     it only flashes ready-made .bin files from an external ESPHome dashboard"
    HOW=$(ask "Choice" "1")
    if [ "$HOW" = "2" ]; then say "Without the builder the 'Compile & flash' button stays disabled."; fi
    if [ "$HOW" = "1" ]; then PROFILES="$PROFILES --profile flash"; fi
  fi
  if echo " $enable_plugins " | grep -q ' cameras '; then
    if ask_yn "Install the camera detector for the cameras plugin (profile \"cameras\", YOLO model download)?" N; then
      PROFILES="$PROFILES --profile cameras"
    fi
  fi

  # admin password
  echo
  say "Admin password (login \"admin\")."
  echo "  1) Generate a strong one (recommended)"
  echo "  2) Keep the default admin/admin (change later in the dashboard)"
  echo "  3) I will type one"
  PPICK=$(ask "Choice" "1")
  ADMIN_PASS=""
  case "$PPICK" in
    2) : ;;
    3) ADMIN_PASS=$(ask "Password" "") ;;
    *) ADMIN_PASS=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | cut -c1-16) ;;
  esac

  # port + .env
  HOLO_PORT=$(ask "HTTP port" "$PORT_DEFAULT")
  # a busy port would only surface as a late compose failure — check now
  while ! port_free "$HOLO_PORT"; do
    say "Port $HOLO_PORT is already in use by another service (another holai instance? a web server?)."
    if [ "$TTY_OK" = 1 ]; then
      HOLO_PORT=$(ask "Pick another HTTP port" "$((HOLO_PORT + 1))")
    else
      say "Non-interactive mode: stop the other service or re-run with HOLOAI_PORT=<port>."
      exit 1
    fi
  done
  JWT_SECRET="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
  # pin the compose project name: the updater sidecar must target THIS
  # project (its own --project-directory would resolve a different name)
  upsert_env COMPOSE_PROJECT_NAME "$(basename "$HOLO_DIR")"
  if [ -f .env ] && grep -q '^JWT_SECRET=' .env; then
    say ".env already has a JWT_SECRET — keeping it (rotation would invalidate sessions)."
    sed -i.bak -e "s|^PORT=.*|PORT=$HOLO_PORT|; s|^PIPER_VOICES=.*|PIPER_VOICES=$PIPER_VOICES|; s|^WHISPER_MODEL=.*|WHISPER_MODEL=$WHISPER_MODEL|" .env && rm -f .env.bak
    upsert_env WHISPER_MODEL "$WHISPER_MODEL"
  else
    cat > .env <<EOF
PORT=$HOLO_PORT
JWT_SECRET=$JWT_SECRET
PIPER_VOICES=$PIPER_VOICES
WHISPER_MODEL=$WHISPER_MODEL
EOF
  fi
  upsert_env STT_IMAGE "$STT_IMAGE"
  local COMPOSE_FILES=""
  if [ "$HW_GPU_VRAM_MB" -ge 4000 ] 2>/dev/null && [ "$STT_IMAGE" != "ghcr.io/speaches-ai/speaches:latest-cpu" ]; then
    COMPOSE_FILES="docker-compose.yml:docker-compose.gpu.yml"
    say "GPU compose override attached (docker-compose.gpu.yml)."
  fi
  # plugin compose files join the stack automatically
  if echo " $enable_plugins " | grep -q ' ollama ' && [ -f server/plugins/ollama/docker-compose.yml ]; then
    COMPOSE_FILES="${COMPOSE_FILES:+$COMPOSE_FILES:}server/plugins/ollama/docker-compose.yml"
    [ "$STT_IMAGE" = "ghcr.io/speaches-ai/speaches:latest-cuda" ] \
      && COMPOSE_FILES="$COMPOSE_FILES:server/plugins/ollama/docker-compose.gpu.yml"
    say "Ollama sidecar compose attached (service ollama-local, models in a named volume)."
  fi
  if [ -n "$COMPOSE_FILES" ]; then
    upsert_env COMPOSE_FILE "$COMPOSE_FILES"
  elif grep -q '^COMPOSE_FILE=' .env 2>/dev/null; then
    sed -i.bak '/^COMPOSE_FILE=/d' .env && rm -f .env.bak
  fi
  say ".env written."

  # the esphome plugin needs the host's LAN address for device pushes — the
  # core runs in Docker and cannot see it; detect the primary LAN IP here
  if echo " $enable_plugins " | grep -q ' esphome '; then
    LAN_IP=""
    LAN_IP="$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')"
    if [ -z "$LAN_IP" ]; then
      LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
    fi
    if [ -n "$LAN_IP" ]; then
      upsert_env HOLAI_LAN_URL "http://$LAN_IP:$HOLO_PORT"
      say "LAN address detected: $LAN_IP (HOLAI_LAN_URL — devices push their readings to it)."
    else
      say "No LAN address detected — set HOLAI_LAN_URL in .env for device pushes."
    fi
  fi

  stack_up

  URL="http://localhost:$HOLO_PORT"
  say "Waiting for the core at $URL…"
  up=0
  for _ in $(seq 1 60); do
    code=$(curl -s -o /dev/null -w "%{http_code}" "$URL/api/v1/plugins" 2>/dev/null) || true
    [ -z "$code" ] && code="000"
    [ "$code" != "000" ] && { up=1; break; }
    sleep 2
  done
  [ "$up" = 1 ] || say "Warning: the core did not answer yet — check: docker compose logs core"

  # enable chosen plugins + set the admin password through the API
  TOKEN=$(curl -s -X POST "$URL/api/v1/auth/login" -H 'content-type: application/json' \
    -d '{"username":"admin","password":"admin"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p') || TOKEN=""
  if [ -n "$TOKEN" ]; then
    for p in $enable_plugins; do
      curl -s -o /dev/null -X POST "$URL/api/v1/plugins/$p/enable" \
        -H "Authorization: Bearer $TOKEN" && say "plugin enabled: $p"
    done
    # the core defaults EVERY plugin to enabled — the installer promises
    # "empty = none": explicitly disable everything the user did not pick
    local installed notp
    installed=$(curl -s "$URL/api/v1/plugins" -H "Authorization: Bearer $TOKEN" \
      | grep -o '"name":"[^"]*"' | cut -d'"' -f4) || installed=""
    for notp in $installed; do
      case " $enable_plugins " in *" $notp "*) ;; *)
        curl -s -o /dev/null -X POST "$URL/api/v1/plugins/$notp/disable" \
          -H "Authorization: Bearer $TOKEN"
      ;; esac
    done
    if echo " $enable_plugins " | grep -q ' ollama '; then
      # default model choice + the first download (async — progress shows in the admin UI)
      curl -s -o /dev/null -X PUT "$URL/api/v1/plugins/ollama/default" \
        -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
        -d "{\"model\":\"$OLLAMA_MODEL\"}" && say "ollama default model: $OLLAMA_MODEL"
      curl -s -o /dev/null -X POST "$URL/api/v1/plugins/ollama/model" \
        -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
        -d "{\"model\":\"$OLLAMA_MODEL\"}"
    fi
    if [ -n "$ADMIN_PASS" ]; then
      UID_=$(curl -s "$URL/api/v1/users" -H "Authorization: Bearer $TOKEN" \
        | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
      lock=$(curl -s -X PUT "$URL/api/v1/users/$UID_" \
        -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
        -d "{\"password\":\"$ADMIN_PASS\"}" -o /dev/null -w "%{http_code}")
      [ "$lock" = "200" ] && say "admin password set." || say "Warning: setting the admin password failed (HTTP $lock) — it is still admin/admin."
    fi
  fi

  ADMIN_URL="$URL/admin"
  echo
  echo "=========================================================="
  [ -n "$ADMIN_PASS" ] && echo "  Admin login:  admin / $ADMIN_PASS" \
    || echo "  Admin login:  admin / admin  (CHANGE IT in the dashboard!)"
  echo "  Admin panel:  $ADMIN_URL"
  echo "  API:          $URL/api/v1"
  echo "  manage/doctor/repair later:     ./setup.sh manage|doctor|repair"
  echo "=========================================================="
  say "$ADMIN_URL"
  if ask_yn "Open the admin panel now?" Y && [ "$up" = 1 ]; then
    if command -v xdg-open >/dev/null 2>&1 && [ -n "${DISPLAY:-}" ]; then xdg-open "$ADMIN_URL"
    elif command -v open >/dev/null 2>&1; then open "$ADMIN_URL"
    else say "Open $ADMIN_URL in your browser."; fi
  fi
}

# -------------------------------------------------------------------- main ----
banner

MODE="${1:-}"
if [ -z "$MODE" ]; then
  if [ -f .env ] || (docker info >/dev/null 2>&1 && docker compose ps 2>/dev/null | grep -q core); then
    echo
    say "An installed instance was detected."
    echo "  1) manage — change the instance (voice models, …)"
    echo "  2) doctor — check the installation (health, env, containers)"
    echo "  3) repair — auto-fix broken parts (env keys, containers, voices)"
    echo "  4) exit"
    MODE=$(ask "Choice (or run: ./setup.sh setup)" "1")
    case "$MODE" in
      2) MODE="doctor" ;;
      3) MODE="repair" ;;
      4) echo "bye"; exit 0 ;;
      *) MODE="manage" ;;
    esac
  else
    MODE="setup"
  fi
fi

case "$MODE" in
  setup)  say "Mode: fresh installation"; setup_flow ;;
  manage) say "Mode: manage";        [ -f .env ] || { echo "No instance found here (missing .env) — run './setup.sh setup' first."; exit 1; }; manage ;;
  doctor) say "Mode: doctor";        [ -f docker-compose.yml ] || { echo "Run inside the holai folder."; exit 1; }; DOCTOR_QUIET=0 doctor || true ;;
  repair) say "Mode: repair";        [ -f docker-compose.yml ] || { echo "Run inside the holai folder."; exit 1; }; repair ;;
  *) echo "Usage: ./setup.sh [setup|manage|doctor|repair]"; exit 64 ;;
esac
