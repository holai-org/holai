# holai host updater (Windows) — the arm of the dashboard "Software updates" page.
#
# The core (Docker, read-only rootfs) stages an update request into
# <holai>\server\data\updates\request.json (flat KEY=VALUE); this script
# watches that directory and performs the actual swap:
#
#   update    -> db snapshot is already staged by the core -> tag the current
#                image as holai-core:rollback -> pull the new image -> recreate
#                the core container -> health check -> on failure AUTOMATIC
#                rollback (previous image + db snapshot restored)
#   rollback  -> previous image + db snapshot -> restart -> report
#
# Modes (PowerShell 5.1 compatible):
#   .\holai-updater.ps1 run             foreground watch loop (Ctrl-C ends)
#   .\holai-updater.ps1 once            process one pending request, exit
#   .\holai-updater.ps1 status          print the current status file
#   .\holai-updater.ps1 install-service Windows Task Scheduler how-to
#   .\holai-updater.ps1 update <v|latest>  console-driven update (snapshot + swap)
#   .\holai-updater.ps1 rollback [<v>]     roll back (default: the newest snapshot)
# Only docker CLI required (Docker Desktop must be running).
# Piped/remote use: the sources folder is found automatically (the running
# core container knows it); HOLOAI_DIR overrides, %USERPROFILE%\holai is the
# fallback.

$ErrorActionPreference = 'Continue'
try { [System.Net.WebRequest]::DefaultWebProxy = $null } catch { }

# when the script is downloaded to a temp folder, the running containers know
# the real install on this host. Two shapes:
#   core container  -> its /app/data/updates bind points at
#                      <sources>\server\data\updates
#   updater sidecar -> its sources bind points at <sources> (mounted /holai)
# The sidecar shape matters after a swap: the sidecar recreated the core, so
# the core's own bind source is the sidecar-internal path.
function Find-InstallViaDocker {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { return }
  foreach ($name in (docker ps --format '{{.Names}}' 2>$null)) {
    # {{json .Mounts}} instead of an eq-template: PowerShell 5.1 doubles
    # embedded quotes when calling native exes, which breaks those templates
    $ms = docker inspect $name --format '{{json .Mounts}}' 2>$null | ConvertFrom-Json
    foreach ($m in $ms) {
      $src = "$($m.Source)"
      if (-not $src) { continue }
      $dest = "$($m.Destination)"
      $dir = $null
      if ($dest -eq '/app/data/updates') { $dir = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $src)) }
      elseif ($dest -eq '/holai') { $dir = $src }
      else { continue }
      if (Test-Path (Join-Path $dir 'docker-compose.yml')) {
        $script:HolaiDir = $dir
        $cf = Join-Path $dir 'docker-compose.yml'
        $id = docker compose -f $cf --project-directory $dir ps -q core 2>$null | Select-Object -First 1
        if (-not "$id".Trim()) {
          $id = docker-compose -f $cf --project-directory $dir ps -q core 2>$null | Select-Object -First 1
        }
        $script:DetectedCore = if ("$id".Trim()) { "$id".Trim() } else { $name }
        return
      }
    }
  }
}

# resolve the sources dir: explicit env > the script's own location >
# the running core container > the default install folder
$HolaiDir = $null
$DetectedCore = $null
if ($env:HOLOAI_DIR) {
  $HolaiDir = $env:HOLOAI_DIR
} else {
  try { $HolaiDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path) } catch { $HolaiDir = $null }
  if ($HolaiDir -and -not (Test-Path (Join-Path $HolaiDir 'docker-compose.yml'))) { $HolaiDir = $null }
}
if (-not $HolaiDir) { Find-InstallViaDocker }
if (-not $HolaiDir) { $HolaiDir = Join-Path $env:USERPROFILE 'holai' }
if (-not (Test-Path (Join-Path $HolaiDir 'docker-compose.yml'))) {
  Write-Host "couldn't find the holai install folder (tried: $HolaiDir) - set HOLOAI_DIR to the folder with docker-compose.yml" -ForegroundColor Red
  exit 1
}
$Repo = if ($env:HOLO_REPO) { $env:HOLO_REPO } else { 'holai-org/holai' }
$UpdDir = Join-Path $HolaiDir 'server\data\updates'
# the real HOST path of the sources, forward-slashed for docker: the compose
# binds are interpolated with HOLO_SRC so a swap never points them at
# daemon-side empty dirs (the core would lose its plugins and the update
# channel). This script always runs on the host.
$HostSrc = ($HolaiDir -replace '\\', '/')
# a leaked COMPOSE_* env var (left over from another tool or session) would
# override the project's own .env and point the swap at the wrong files or
# project - compose reads the project .env itself, so drop the strays
Remove-Item Env:COMPOSE_FILE -ErrorAction SilentlyContinue
Remove-Item Env:COMPOSE_PROFILES -ErrorAction SilentlyContinue
Remove-Item Env:COMPOSE_PROJECT_NAME -ErrorAction SilentlyContinue
$CoreContainer = if ($env:CORE_CONTAINER) { $env:CORE_CONTAINER } else { if ($DetectedCore) { $DetectedCore } else { (Split-Path -Leaf $HolaiDir) + '-core-1' } }
$HealthTimeout = if ($env:HEALTH_TIMEOUT) { [int]$env:HEALTH_TIMEOUT } else { 240 }
$PollSeconds = if ($env:POLL_SECONDS) { [int]$env:POLL_SECONDS } else { 10 }

New-Item -ItemType Directory -Force -Path $UpdDir | Out-Null

function Get-Port {
  $envFile = Join-Path $HolaiDir '.env'
  if (Test-Path $envFile) {
    $line = (Get-Content $envFile | Where-Object { $_ -match '^PORT=' } | Select-Object -First 1)
    if ($line) { return ($line -replace '^PORT=', '').Trim() }
  }
  return '8080'
}

$script:ComposeCmd = $null
function Invoke-Compose {
  if (-not $script:ComposeCmd) {
    docker compose version *> $null
    if ($LASTEXITCODE -eq 0) { $script:ComposeCmd = @('docker', 'compose') }
    elseif (Get-Command docker-compose -ErrorAction SilentlyContinue) { $script:ComposeCmd = @('docker-compose') }
    else { Write-Host "neither 'docker compose' nor 'docker-compose' found - install Compose" -ForegroundColor Red; return $false }
  }
  # an explicit single-file chain: a stale COMPOSE_FILE env var (left by
  # another tool) would override the project .env and point at wrong files;
  # the core service lives in docker-compose.yml only (the gpu/plugin
  # sidecars never touch it), so the swap stays correct on every setup
  $env:COMPOSE_FILE = Join-Path $HolaiDir 'docker-compose.yml'
  $env:HOLO_SRC = $HostSrc
  & $script:ComposeCmd[0] $script:ComposeCmd[1..($script:ComposeCmd.Count - 1)] --project-directory $HolaiDir @args
  return ($LASTEXITCODE -eq 0)
}

function Write-Status {
  $tmp = Join-Path $UpdDir '.status.env.tmp'
  ($args + @('AT=' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))) | Set-Content -Path $tmp -Encoding ascii
  Move-Item -Force -Path $tmp -Destination (Join-Path $UpdDir 'status.env')
}

function Test-Health {
  # HOLO_HEALTH_URL: the compose sidecar reaches the core by service name
  $base = if ($env:HOLO_HEALTH_URL) { $env:HOLO_HEALTH_URL } else { "http://localhost:$(Get-Port)" }
  $waited = 0
  while ($waited -lt $HealthTimeout) {
    $code = '000'
    try {
      $r = Invoke-WebRequest "$base/api/v1/health" -UseBasicParsing -TimeoutSec 4
      $code = [string]$r.StatusCode
    } catch {
      if ($_.Exception.Response) { $code = [string][int]$_.Exception.Response.StatusCode }
    }
    if ($code -in @('200', '401', '403')) { return $true }
    Start-Sleep -Seconds 3
    $waited += 3
  }
  return $false
}

function Get-CoreVolume {
  # {{json .Mounts}} + ConvertFrom-Json: an eq-template with embedded quotes
  # breaks under PowerShell 5.1 native-argument quoting
  $ms = docker inspect $CoreContainer --format '{{json .Mounts}}' 2>$null | ConvertFrom-Json
  foreach ($m in $ms) {
    if ("$($m.Destination)" -eq '/app/data') { return "$($m.Name)" }
  }
  return ''
}

function Set-RollbackTag {
  $img = docker inspect $CoreContainer --format '{{.Image}}' 2>$null
  if ($img) { docker tag "$img" holai-core:rollback *> $null }
}

function Restore-Db($backup) {
  if (-not $backup -or -not (Test-Path (Join-Path $UpdDir $backup))) { return $true }
  $vol = Get-CoreVolume
  if (-not $vol) {
    Write-Status STATE=failed ERROR='cannot find the core data volume for the db restore'
    return $false
  }
  docker run --rm -v "${vol}:/data" -v "${UpdDir}:/upd:ro" busybox sh -c "cp /upd/$backup /data/holai.db && rm -f /data/holai.db-wal /data/holai.db-shm"
  return ($LASTEXITCODE -eq 0)
}

function Swap-To($image) {
  if ($image) {
    $env:CORE_IMAGE = $image
    Invoke-Compose up -d --no-deps core | Out-Null
  } else {
    Invoke-Compose up -d --no-deps core | Out-Null
  }
  return $?
}

function Read-Request {
  $req = Join-Path $UpdDir 'request.json'
  if (-not (Test-Path $req)) { return $null }
  $flat = @{}
  foreach ($line in (Get-Content $req)) {
    if ($line -match '^([A-Z]+)=(.*)$') { $flat[$Matches[1]] = $Matches[2] }
  }
  return $flat
}

function Archive-Request($id) {
  $req = Join-Path $UpdDir 'request.json'
  if (Test-Path $req) { Move-Item -Force -Path $req -Destination (Join-Path $UpdDir "request.done-$id") }
}

# ---------------------------------------------------- console-driven update --
function Get-CoreVersion {
  # pipe $null: exec -T still attaches the caller's stdin - an open pipe
  # would leave the exec waiting for EOF forever
  $null | Invoke-Compose exec -T core node -p "require('/app/package.json').version"
  return ("$($args[0])")
}

function Resolve-Version($v) {
  if (-not $v -or $v -eq 'latest') {
    try {
      $rel = Invoke-RestMethod "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ 'user-agent' = 'holai-updater' } -TimeoutSec 15
      return $rel.tag_name
    } catch { return $null }
  }
  return $v
}

# snapshot THROUGH the running core — the db.js backup API keeps the copy
# consistent even while the WAL is active
function Invoke-Snapshot($backup) {
  $null | Invoke-Compose exec -T core node -e "require('/app/src/core/db').snapshot('/app/data/updates/$backup')"
  return ($LASTEXITCODE -eq 0)
}

function Get-NewestSnapshot {
  $f = Get-ChildItem (Join-Path $UpdDir 'backup-*.db') -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($f) { return $f.Name }
  return $null
}

function Stage-Request($action, $version, $image, $backup, $from) {
  $id = 'console-' + (Get-Date -UFormat %s)
  $flat = @(
    "ID=$id",
    "ACTION=$action",
    "VERSION=$version",
    "IMAGE=$image",
    "BACKUP=$backup",
    "FROM=$from",
    ('REQUESTED_AT=' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
  )
  Set-Content -Path (Join-Path $UpdDir 'request.json') -Value $flat -Encoding ascii
}

function Invoke-ConsoleUpdate($v) {
  $v = Resolve-Version $v
  if (-not $v) { Write-Host 'could not resolve the version - check the network and the repo'; exit 1 }
  $cur = $null | Invoke-Compose exec -T core node -p "require('/app/package.json').version"
  $cur = ("$cur").Trim()
  if (-not $cur) { $cur = 'unknown' }
  $backup = "backup-$v.db"
  $image = "ghcr.io/$Repo/core:$v"
  Write-Host '> snapshotting the database (rollback safety)...'
  if (-not (Invoke-Snapshot $backup)) {
    Write-Host 'snapshot failed - aborting, nothing was touched'
    exit 1
  }
  Stage-Request 'update' $v $image $backup $cur
  Process-Request
}

function Invoke-ConsoleRollback($v) {
  if (-not $v) {
    $snap = Get-NewestSnapshot
    if (-not $snap) { Write-Host 'no snapshot found - pass the version explicitly: rollback v0.1.0'; exit 1 }
    $v = $snap -replace '^backup-', '' -replace '\.db$', ''
  }
  $cur = $null | Invoke-Compose exec -T core node -p "require('/app/package.json').version"
  $cur = ("$cur").Trim()
  if (-not $cur) { $cur = 'unknown' }
  Stage-Request 'rollback' $v "ghcr.io/$Repo/core:$v" "backup-$v.db" $cur
  Process-Request
}

function Process-Request {
  $r = Read-Request
  if (-not $r) { return }
  $id = $r['ID']; $action = $r['ACTION']; $version = $r['VERSION']
  $image = $r['IMAGE']; $backup = $r['BACKUP']; $from = $r['FROM']
  Write-Host "> update request: action=$action version=$version image=$image backup=$backup"

  if ($action -eq 'update') {
    Write-Status "ID=$id" STATE=running ACTION=update "VERSION=$version" STEP=pull
    $pulled = $true
    if ($image) {
      docker pull $image
      $pulled = ($LASTEXITCODE -eq 0)
    }
    if (-not $pulled) {
      Write-Status "ID=$id" STATE=failed ACTION=update "VERSION=$version" ERROR='docker pull failed - the image is not published (or not public) yet, or the network is down'
      Archive-Request $id
      return
    }
    Set-RollbackTag
    Write-Status "ID=$id" STATE=running ACTION=update "VERSION=$version" STEP=swap
    if (-not (Swap-To $image)) {
      Write-Status "ID=$id" STATE=failed ACTION=update "VERSION=$version" ERROR='container recreate failed'
      Archive-Request $id
      return
    }
    # the container WAS swapped - a later failure leaves something to roll back
    Write-Status "ID=$id" STATE=running ACTION=update "VERSION=$version" STEP=health SWAPPED=1
    if (Test-Health) {
      Write-Status "ID=$id" STATE=done ACTION=update "VERSION=$version" "FROM=$from" "TO=$version"
      Write-Host "> update to $version done"
    } else {
      Write-Host '> health check failed - rolling back to the previous image'
      Write-Status "ID=$id" STATE=running ACTION=rollback "VERSION=$version" STEP=swap REASON='health check failed'
      Swap-To 'holai-core:rollback' | Out-Null
      Restore-Db $backup | Out-Null
      Test-Health | Out-Null
      Write-Status "ID=$id" STATE=failed ACTION=update "VERSION=$version" SWAPPED=1 ERROR="new version did not become healthy - rolled back to $from"
    }
    Archive-Request $id

  } elseif ($action -eq 'rollback') {
    Write-Status "ID=$id" STATE=running ACTION=rollback "VERSION=$version" STEP=swap
    if (-not (Swap-To $image)) {
      # the pinned version image may be gone locally - the rollback tag wins
      Swap-To 'holai-core:rollback' | Out-Null
    }
    Write-Status "ID=$id" STATE=running ACTION=rollback "VERSION=$version" STEP=db
    Restore-Db $backup | Out-Null
    Write-Status "ID=$id" STATE=running ACTION=rollback "VERSION=$version" STEP=health SWAPPED=1
    if (Test-Health) {
      Write-Status "ID=$id" STATE=done ACTION=rollback "VERSION=$version" "FROM=$from" "TO=$version"
      Write-Host "> rollback to $version done"
    } else {
      Write-Status "ID=$id" STATE=failed ACTION=rollback "VERSION=$version" ERROR='the core did not become healthy after the rollback - check docker compose logs core'
    }
    Archive-Request $id
  } else {
    Write-Status STATE=failed "ERROR=unknown action `"$action`" in request.json"
    Archive-Request $id
  }
}

switch ($args[0]) {
  'run' {
    Write-Host "holai updater watching $UpdDir (every $PollSeconds s)"
    while ($true) {
      Process-Request
      Start-Sleep -Seconds $PollSeconds
    }
  }
  'once' { Process-Request }
  'status' {
    $f = Join-Path $UpdDir 'status.env'
    if (Test-Path $f) { Get-Content $f } else { Write-Host 'no status yet' }
  }
  'update' { Invoke-ConsoleUpdate $(if ($args.Count -gt 1) { $args[1] } else { 'latest' }) }
  'rollback' { Invoke-ConsoleRollback $(if ($args.Count -gt 1) { $args[1] } else { $null }) }
  'install-service' {
    Write-Host @'
Windows has no systemd - keep the watcher alive with the Task Scheduler, e.g.:

  schtasks /create /tn "holai-updater" /sc onlogon /tr "powershell -NoProfile -ExecutionPolicy Bypass -File `"$HolaiDir\updater\holai-updater.ps1`" run"

Or simply run '.\updater\holai-updater.ps1 run' in a PowerShell window while
needed. Keep Docker Desktop running - the watcher needs the docker CLI.
Without the watcher you can still apply an update by hand:

  docker compose pull core ; docker compose up -d core
'@
  }
  default {
    Write-Host 'Usage: .\updater\holai-updater.ps1 [run|once|status|install-service|update <v|latest>|rollback [<v>]]'
    exit 64
  }
}
