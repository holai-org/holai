# holai (HomeLite ai) installer / manager / doctor / repair - Windows
#
# One entry point:
#   iwr https://raw.githubusercontent.com/holai-org/holai/main/setup.ps1 -OutFile setup.ps1; ./setup.ps1
# Modes (chosen automatically, or by argument: setup | manage | doctor | repair):
#   - no installed instance  -> "setup": full questionary -> running instance
#   - instance found         -> menu: manage / doctor / repair
#   manage - change the instance (download a new voice model + restart TTS, ...)
#   doctor - health check to FIND problems (engine, containers, .env, voices)
#   repair - auto-FIX the common problems: missing .env keys, engine down,
#            containers missing/stopped, voices not downloaded
#            (users, settings, plugin state and data are kept)
# (PowerShell 5.1 compatible.)

$ErrorActionPreference = 'Stop'
# localhost calls (port probe, doctor, core wait, admin login) must never
# ride the system proxy - proxies answer 503 and lie about the port/core
try { [System.Net.WebRequest]::DefaultWebProxy = $null } catch { }
$RepoUrl = if ($env:HOLOAI_REPO) { $env:HOLOAI_REPO } else { 'https://github.com/holai-org/holai.git' }
# HOLOAI_YES=1 → fully non-interactive: every question takes its default.
# HOLOAI_PORT / HOLOAI_DIR pre-answer the port / install directory questions.
$script:Auto = [bool]$env:HOLOAI_YES

# ---------------------------------------------------------------- helpers -----
function Banner { Write-Host ("`n" + ('=' * 58) + "`n  holai installer (Windows)`n" + ('=' * 58)) }
function Say($m) { Write-Host "> $m" }
function Ask($q, $d) {
  if ($script:Auto) { if ($d) { return $d } else { return '' } }
  if ($d) { $a = Read-Host "$q [$d]"; if (-not $a) { return $d }; return $a }
  Read-Host $q
}
function AskYn($q, $d = 'n') {
  if ($script:Auto) { return ($d -match '^[Yy]$') }
  $s = if ($d -eq 'y') { '[Y/n]' } else { '[y/N]' }
  $a = Read-Host "$q $s"; $a = if ($a) { $a } else { $d }
  $a -match '^[Yy]$'
}
function EnvValue($key) {
  if (Test-Path .\.env) {
    $line = Get-Content .\.env | Where-Object { $_ -match "^$key=" } | Select-Object -First 1
    if ($line) { return $line.Substring($key.Length + 1) }
  }
  return $null
}
function Test-Docker { try { docker info 2>$null | Out-Null; $LASTEXITCODE -eq 0 } catch { $false } }

# Native commands write progress/errors to stderr; with $ErrorActionPreference
# = 'Stop' a REDIRECTED stderr line becomes a terminating NativeCommandError
# (docker compose outside a project dir, engine down, ...). Run them with
# Continue so stderr lines stay harmless data.
function NativeQuiet {
  param([scriptblock]$sb)
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { return (& $sb 2>$null) } finally { $ErrorActionPreference = $prev }
}

# Hardware auto-tune: nvidia GPU + RAM -> default STT image and
# whisper model size. Returns @{}; VRAM comes from nvidia-smi (Win32 AdapterRAM
# saturates at 4 GB).
function Get-Hardware {
  $gpu = $null; $vram = 0; $ram = 0
  if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
    try {
      $line = (& nvidia-smi --query-gpu=name,memory.total --format=csv,noheader) | Select-Object -First 1
      if ($line) {
        $parts = $line -split ','
        $gpu = $parts[0].Trim()
        $vram = [int]($parts[1] -replace '[^\d]', '')
      }
    } catch { }
  }
  try { $ram = [int]((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB) } catch { }
  $image = 'ghcr.io/speaches-ai/speaches:latest-cpu'
  $idx = '3'
  if ($vram -ge 10000) { $image = 'ghcr.io/speaches-ai/speaches:latest-cuda'; $idx = '5' }
  elseif ($vram -ge 4000) { $image = 'ghcr.io/speaches-ai/speaches:latest-cuda'; $idx = '4' }
  elseif ($ram -ge 8000) { $idx = '3' }
  elseif ($ram -ge 4000) { $idx = '2' }
  elseif ($ram -gt 0) { $idx = '3' }   # unknown -> safe small
  if ($ram -eq 0 -and $vram -eq 0) { $idx = '3' }
  $summary = if ($gpu) { "GPU $gpu ($vram MB VRAM) - CUDA image available" } else { 'no NVIDIA GPU detected - CPU STT' }
  @{ Gpu = $gpu; VramMb = $vram; RamMb = $ram; Image = $image; Idx = $idx; Summary = $summary }
}

function Ensure-Docker {
  if (-not (Test-Docker)) {
    if (AskYn 'Docker is not running/installed. Install/start it for me?' 'n') {
      if (Get-Command winget -ErrorAction SilentlyContinue) {
        winget install -e --id Docker.DockerDesktop --accept-source-agreements --accept-package-agreements
      } else {
        Say 'winget not found - opening the Docker Desktop download page.'
        Start-Process 'https://www.docker.com/products/docker-desktop/'
      }
      Say 'Docker Desktop needs to be STARTED BY HAND once after installing:'
      Say '  - find the Docker Desktop WHALE icon on the desktop or in the start menu,'
      Say '  - click it and wait until the icon in the tray becomes steady (status "running").'
    }
  }

  # patient engine wait: the user may still be starting Docker Desktop right now
  while (-not (Test-Docker)) {
    Say 'Waiting for the Docker engine (it can take 1-2 min after Docker Desktop starts)...'
    for ($i = 0; $i -lt 30 -and -not (Test-Docker); $i++) { Start-Sleep -Seconds 2 }
    if (Test-Docker) { break }
    Say ''
    Say 'IMPORTANT - how to start Docker Desktop:'
    Say '  1) Click the Docker Desktop ICON (whale) on your desktop / start menu.'
    Say '  2) Wait for "Engine running" in the Docker Desktop window.'
    if (-not (AskYn 'Docker is still not running. Keep waiting (try again after you start Docker Desktop by its icon)?' 'y')) {
      Say ''
      Say 'No problem. Start Docker Desktop by clicking its icon, wait until it says'
      Say '"Engine running", then re-run this script - it will continue from here.'
      exit 1
    }
  }
  Say 'Docker is ready.'
  if (-not (docker compose version 2>$null)) { Say 'docker compose (v2 plugin) is required - update Docker Desktop.'; exit 1 }
}

# --------------------------------------------------------------- voices -------
function Get-VoiceMap {
  [ordered]@{
    '1' = 'en_US-lessac-medium'   # English (US)
    '2' = 'en_GB-alan-medium'     # English (UK)
    '3' = 'es_ES-sharvard-medium' # Spanish
    '4' = 'de_DE-thorsten-medium' # German
    '5' = 'fr_FR-siwis-medium'    # French
    '6' = 'ru_RU-irina-medium'    # Russian
    '7' = 'pl_PL-darkman-medium'  # Polish
    '8' = 'it_IT-riccardo-medium' # Italian
  }
}
function Show-VoiceHowto {
  Say 'More voices: https://huggingface.co/rhasspy/piper-voices (download the'
  Say '<voice>.onnx AND <voice>.onnx.json files of a language/voice and put both'
  Say 'into ai-models/piper/ next to this script; the name without the .onnx'
  Say 'extension is the PIPER_VOICES entry in .env). Chosen voices here are'
  Say 'downloaded automatically at the first TTS start.'
}
function Wait-Voices([string[]]$names) {
  if (-not (Test-Docker)) { Say 'Docker is not running - start it, then run: docker compose up -d tts'; return }
  Say 'Restarting the TTS container - it downloads missing voices on start...'
  docker compose up -d tts | Select-Object -Last 3
  foreach ($v in $names) {
    $waited = 0
    while (-not (Test-Path ".\ai-models\piper\$v.onnx") -and $waited -lt 120) { Start-Sleep -Seconds 3; $waited += 3 }
    if (Test-Path ".\ai-models\piper\$v.onnx") {
      $mb = [math]::Round((Get-Item ".\ai-models\piper\$v.onnx").Length / 1MB, 1)
      Say "ready: ai-models/piper/$v.onnx ($mb MB)"
    } else {
      Say "still not present after 2 min: $v - check: docker compose logs tts"
      Say '(or download the files manually from https://huggingface.co/rhasspy/piper-voices into ai-models/piper/)'
    }
  }
}

# --------------------------------------------------------------- stack-up -----
function Stack-Up([object[]]$Profiles = @()) {
  Say 'Building/starting the stack (voice/STT models download on the first start)...'
  $composeArgs = @('compose')
  foreach ($p in $Profiles) { $composeArgs += @('--profile', $p) }
  $composeArgs += @('up', '-d', '--build')

  # builds fail most often on a network hiccup while pulling a base image
  # (e.g. "TLS handshake timeout" from registry-1.docker.io) - detect and retry.
  # A non-interactive run (HOLOAI_YES) must not spin in a yes-loop.
  $upOk = $false; $tries = 0
  while (-not $upOk) {
    (& docker @composeArgs) | Select-Object -Last 5
    $upOk = ($LASTEXITCODE -eq 0)
    if (-not $upOk) {
      $tries++
      Say ''
      Say 'The compose build/bring-up FAILED. Most frequent causes:'
      Say '  - a network hiccup while downloading a base image ("TLS handshake timeout"'
      Say '    from registry-1.docker.io) - simply retrying usually fixes it;'
      Say '  - a broken Dockerfile/requirements - check the lines above this message.'
      if ($script:Auto -and $tries -ge 2) {
        Say 'Non-interactive mode: giving up after 2 attempts. Re-run the script later.'
        exit 1
      }
      if (-not (AskYn 'Retry the build now?' 'y')) {
        if ($Profiles.Count -and (AskYn 'Continue WITHOUT the profile service(s) (cameras detector / esphome builder) for now - the core does not need them?' 'y')) {
          $Profiles = @()
          $composeArgs = @('compose', 'up', '-d', '--build')
          continue
        }
        Say 'No problem. Fix the cause (often just retrying later), then re-run this script.'
        exit 1
      }
    }
  }
  return $Profiles
}

# Test-PortBusy → $true when something already answers on the localhost port
function Test-PortBusy($port) {
  try {
    $null = Invoke-WebRequest "http://localhost:$port/" -UseBasicParsing -TimeoutSec 2
    return $true
  } catch {
    if ($_.Exception.Response) { return $true }
    return $false
  }
}

# ---------------------------------------------------------------- doctor ------
function Invoke-Doctor {
  $script:fails = 0; $script:warns = 0
  function Check($level, $name, $detail) {
    $icon = @{ ok = 'PASS'; warn = 'WARN'; fail = 'FAIL' }[$level]
    Write-Host (" {0,-4} {1,-28} {2}" -f $icon, $name, $detail)
    if ($level -eq 'fail') { $script:fails++ } elseif ($level -eq 'warn') { $script:warns++ }
  }
  Banner
  Say 'Doctor: checking this instance'
  ''

  if (Test-Docker) { Check ok 'docker engine' 'running' }
  else { Check fail 'docker engine' 'not running/installed - start Docker Desktop or the docker service' }

  if (Test-Path .\docker-compose.yml) { Check ok 'sources' 'docker-compose.yml present' }
  else { Check fail 'sources' 'run this script inside the holai folder (docker-compose.yml missing)' }

  if (Test-Path .\.env) {
    Check ok '.env file' 'present'
    $jwt = EnvValue 'JWT_SECRET'
    if ($jwt) {
      if ($jwt -eq 'holai-change-me-in-production') {
        Check warn 'JWT_SECRET' 'still the compose default - regenerate in .env (invalidates sessions)'
      } else { Check ok 'JWT_SECRET' "set ($($jwt.Length) chars)" }
    } else { Check fail 'JWT_SECRET' 'missing in .env - a random dev secret is used' }

    $voices = EnvValue 'PIPER_VOICES'
    $whisper = EnvValue 'WHISPER_MODEL'
    if ($voices) { Check ok 'PIPER_VOICES' $voices }
    else { Check warn 'PIPER_VOICES' 'empty - the TTS container falls back to its default voice' }
    if ($whisper) { Check ok 'WHISPER_MODEL' $whisper }
    else { Check warn 'WHISPER_MODEL' 'empty - stt-setup tries its own default' }

    # GPU pairing
    $sttImg = EnvValue 'STT_IMAGE'
    $runtimes = ''
    try { $runtimes = docker info --format '{{.Runtimes}}' 2>$null } catch { }
    if ($sttImg -match '-cuda') {
      if ($runtimes -match 'nvidia') { Check ok 'STT image' "$sttImg + nvidia runtime (GPU speech)" }
      else {
        Check warn 'STT image' "$sttImg but the docker nvidia runtime is missing (NVIDIA Container Toolkit / Docker Desktop GPU) - the STT container will fail; fix: STT_IMAGE=ghcr.io/speaches-ai/speaches:latest-cpu in .env"
      }
    } elseif ($sttImg -match 'latest-cpu') {
      Check ok 'STT image' "$sttImg (CPU speech)"
      if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
        Check warn 'STT image' 'an NVIDIA GPU IS present but the CPU STT image is selected - re-run setup to enable GPU speech'
      }
    } else { Check ok 'STT image' "$sttImg" }
    $envText = Get-Content .\.env -Raw
    # plugin compose autodiscovery: only plugins that are ENABLED in the
    # core need their sidecar compose merged into COMPOSE_FILE - a disabled
    # plugin's compose file is expected to be absent
    $composeChain = if ($envText -match '(?m)^COMPOSE_FILE=(.*)$') { $Matches[1].Trim() } else { '' }
    $enabledList = ''
    try {
      $coreUp = [bool](docker compose ps --format '{{.Name}}' --status running core 2>$null)
      $coreOk = $false
      if ($coreUp) {
        $js = '(async()=>{try{const jwt=require("jsonwebtoken");const t=jwt.sign({sub:"doctor",username:"doctor",role:"admin",scopes:["*"]},process.env.JWT_SECRET,{expiresIn:"60s"});const r=await fetch("http://localhost:8080/api/v1/plugins",{headers:{authorization:"Bearer "+t}});const l=await r.json();const arr=Array.isArray(l)?l:(l.plugins||[]);console.log(arr.filter(p=>p.enabled).map(p=>p.name).join(","))}catch(e){console.log("")}})()'
        $raw = (NativeQuiet { docker compose exec -T core node -e $js } | Out-String).Trim()
        if ($raw.StartsWith('OK:')) { $enabledList = $raw.Substring(3); $coreOk = $true }
      }
    } catch { }
    $pluginComposes = Get-ChildItem .\server\plugins\*\docker-compose.yml -ErrorAction SilentlyContinue
    $unmerged = @()
    foreach ($pc in $pluginComposes) {
      $pname = $pc.Directory.Name
      if ($enabledList -notmatch "(^|,)$pname(,|$)") { continue }
      $rel = ($pc.FullName -replace [regex]::Escape((Get-Location).Path + '\\'), '').Replace('\', '/')
      if (-not $composeChain.Contains($rel)) { $unmerged += $rel }
    }
    if (-not $coreOk) { Check ok 'plugin compose' 'skipped (core not reachable)' }
    elseif ($unmerged.Count) { Check warn 'plugin compose' "not merged into the stack: $($unmerged -join ', ') - add to COMPOSE_FILE in .env (or re-run setup)" }
    else { Check ok 'plugin compose' 'installed plugin compose files merged' }
    if ($envText -match 'COMPOSE_FILE=.*docker-compose\.gpu\.yml') { Check ok 'GPU compose file' 'docker-compose.gpu.yml attached' }
    else { Check ok 'GPU compose file' 'not attached (CPU reservations)' }

    if ($voices -and (Test-Path .\ai-models\piper)) {
      foreach ($v in ($voices -split ',\s*')) {
        if (-not $v) { continue }
        $f = ".\ai-models\piper\$v.onnx"
        if (Test-Path $f) {
          $mb = [math]::Round((Get-Item $f).Length / 1MB, 1)
          Check ok "voice $v" "$mb MB in ai-models/piper/"
        } else {
          # e.g. env 'es_ES-sharvard-medium' but disk has 'es_ES-davefx-medium'
          $parts = $v -split '-'
          if ($parts.Count -ge 4) { $prefix = ($parts[0..($parts.Count - 3)] -join '-') } else { $prefix = $v }
          $similar = Get-ChildItem .\ai-models\piper -Filter "$prefix*" -ErrorAction SilentlyContinue | Select-Object -First 1
          if ($similar) {
            Check warn "voice $v" "ABSENT, but similar files exist: $($similar.Name) - the .env voice id does not match the downloaded files; valid ids: https://huggingface.co/rhasspy/piper-voices"
          } else {
            Check warn "voice $v" 'not in ai-models/piper - the TTS container downloads it at start (id must exist on https://huggingface.co/rhasspy/piper-voices ), or copy <voice>.onnx + <voice>.onnx.json into ai-models/piper/ yourself'
          }
        }
      }
    } elseif ($voices) {
      Check warn 'ai-models/piper' 'directory missing - the TTS container creates it on start'
    }
  } else {
    Check fail '.env file' 'missing - run repair (recreates the missing keys)'
  }
  ''

  if (Test-Path .\docker-compose.yml) {
    foreach ($svc in @('core', 'stt', 'tts')) {
      # --format: bare `ps` prints the table HEADER even with zero rows,
      # which made the length check claim stopped containers were running
      $running = NativeQuiet { docker compose ps --format '{{.Name}}' --status running $svc }
      if ($running) { Check ok "container $svc" 'running' }
      else { Check fail "container $svc" 'not running - fixable with repair (docker compose up -d --build)' }
    }
    $esphome = NativeQuiet { docker compose ps --format '{{.Name}}' esphome }
    if ($esphome) { Check ok 'container esphome' 'running (flash profile)' }
    $worker = NativeQuiet { docker compose ps --format '{{.Name}}' cameras-worker }
    if ($worker) { Check ok 'container cameras-worker' 'running (cameras profile)' }
  }
  ''

  $port = (EnvValue 'PORT'); if (-not $port) { $port = '8080' }
  $url = "http://localhost:$port"
  $code = '000'
  try { $r = Invoke-WebRequest "$url/api/v1/plugins" -UseBasicParsing -TimeoutSec 4; $code = [string]$r.StatusCode }
  catch { if ($_.Exception.Response) { $code = [string][int]$_.Exception.Response.StatusCode } }
  switch ($code) {
    '000' { Check fail 'core HTTP' "$url does not answer - docker compose logs core" }
    { $_ -in '200', '401' } { Check ok 'core HTTP' "$url/api/v1 answers (HTTP $code)" }
    default { Check warn 'core HTTP' "$url/api/v1 answers with HTTP $code (usually OK while booting)" }
  }

  ''
  Write-Host ('-' * 58)
  Write-Host (" result: {0} problem(s), {1} warning(s)" -f $script:fails, $script:warns)
  Write-Host ('-' * 58)
  return ($script:fails -eq 0)
}

# ---------------------------------------------------------------- manage ------
function Invoke-Manage {
  $port = (EnvValue 'PORT'); if (-not $port) { $port = '8080' }
  Banner
  Say "Manage this instance (admin panel: http://localhost:$port/admin)"
  ''
  '  1) Download a new voice model (Piper TTS)'
  '  2) Run the health check (doctor)'
  '  3) Repair broken parts of the installation (containers, .env, voices)'
  '  4) Exit'
  $c = Ask 'Choice' '1'
  if ($c -eq '2') { $null = Invoke-Doctor; return }
  if ($c -eq '3') { Invoke-Repair; return }
  if ($c -eq '4') { Say 'bye'; return }

  # --- add / refresh voice models --------------------------------------------
  Say 'Piper voice models.'
  'Available here (numbers) or free download via:'
  '  https://huggingface.co/rhasspy/piper-voices - download <voice>.onnx AND'
  '  <voice>.onnx.json into ai-models/piper/, use the name as voice id.'
  $Voices = Get-VoiceMap
  $Voices.GetEnumerator() | ForEach-Object { "  $($_.Key)) $($_.Value)" }
  $pick = Ask 'Voices to ADD (comma/space separated; or a free voice id)' ''
  if (-not $pick) { Say 'nothing selected - nothing to do'; return }
  $names = @()
  foreach ($t in ($pick -split '[,\s]+')) {
    if ($Voices.Contains($t)) { $names += $Voices[$t] } elseif ($t) { $names += $t }
  }
  if (-not $names.Count) { Say 'nothing selected - nothing to do'; return }

  $current = (EnvValue 'PIPER_VOICES')
  $keep = @(($current -split ',\s*') | Where-Object { $_ })
  foreach ($v in $names) {
    if ($keep -contains $v) { Say "already in the list: $v" } else { $keep += $v }
  }
  $current = $keep -join ','
  $text = Get-Content .\.env -Raw
  if ($text -match '(?m)^PIPER_VOICES=') { $text = [regex]::Replace($text, '(?m)^PIPER_VOICES=.*$', "PIPER_VOICES=$current") }
  else { $text = $text.TrimEnd() + "`nPIPER_VOICES=$current`n" }
  Set-Content -Path .\.env -Value $text -NoNewline
  Say "PIPER_VOICES: $current"
  Wait-Voices $names
  Say 'Done. Pick the default voice in the dashboard (Settings - speech) if needed.'
}

# ---------------------------------------------------------------- repair ------
function Invoke-Repair {
  Banner
  Say 'Repair: restoring the installation (users, settings and data are kept)'
  ''
  $null = Invoke-Doctor    # diagnosis table first
  ''
  Ensure-Docker

  # .env keys (only MISSING ones; present values are NEVER rotated)
  if (-not (Test-Path .\.env)) { New-Item -ItemType File -Path .\.env -Force | Out-Null }
  $jwt = EnvValue 'JWT_SECRET'
  if (-not $jwt) {
    if (AskYn 'JWT_SECRET is missing in .env. Generate one? (WARNING: existing logins and the cameras worker pairing must reconnect)' 'y') {
      $jwtN = (-join ((1..48) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) }))
      Add-Content -Path .\.env -Value "JWT_SECRET=$jwtN"
      Say 'JWT_SECRET generated.'
    } else {
      Say "Continuing with the compose default 'holai-change-me-in-production' - CHANGE IT before going online!"
    }
  }
  foreach ($key in @('PIPER_VOICES', 'WHISPER_MODEL')) {
    if (-not (EnvValue $key)) { Add-Content -Path .\.env -Value "$key="; Say "$key was missing - added empty." }
  }

  # containers
  ''
  Say 'Containers.'
  $coreUp = $false
  try { $coreUp = [bool](NativeQuiet { docker compose ps --format '{{.Name}}' --status running core }) } catch { }
  if ($coreUp) {
    Say 'core/stt/tts are running.'
  } else {
    $Profiles = @()
    if (AskYn 'Include the esphome compile service (profile flash)?' 'n') { $Profiles += 'flash' }
    if (AskYn 'Include the camera detector (profile cameras)?' 'n') { $Profiles += 'cameras' }
    $Profiles = & Stack-Up $Profiles
  }

  # missing voice files (now that the .env/TTS is consistent)
  $voices = EnvValue 'PIPER_VOICES'
  if ($voices) {
    $missing = @()
    foreach ($v in ($voices -split ',\s*')) { if ($v -and -not (Test-Path ".\ai-models\piper\$v.onnx")) { $missing += $v } }
    if ($missing.Count) {
      ''
      Say ('Voice files missing for: ' + ($missing -join ', '))
      if (AskYn 'Re-download them now (restart the TTS container)?' 'y') { Wait-Voices $missing }
    }
  }

  ''
  Say 'Re-checking...'
  $null = Invoke-Doctor
  ''
  Say 'Repair finished. Re-run ./setup.ps1 doctor anytime; data/users were kept.'
}

# ---------------------------------------------------------------- setup -------
function Invoke-Setup {
  if (-not (Test-Path .\docker-compose.yml)) {
    Say 'This script was run outside the holai sources - installing them.'
    $dir = if ($env:HOLOAI_DIR) { $env:HOLOAI_DIR } else { Ask 'Install directory' "$env:USERPROFILE\holai" }
    while ((Test-Path $dir) -and (Get-ChildItem $dir -Force -ErrorAction SilentlyContinue)) {
      Say "$dir already exists and is not empty."
      if ($script:Auto) {
        Say "Non-interactive mode: use it (run ./setup.ps1 inside), or re-run with HOLOAI_DIR=<other>."
        exit 1
      }
      $dir = Ask 'Pick another install directory' "$dir-2"
    }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    if (Get-Command git -ErrorAction SilentlyContinue) {
      git clone --depth 1 $RepoUrl $dir
    } else {
      Say 'git not found - falling back to the GitHub zipball'
      $zip = "$env:TEMP\holai.zip"
      Invoke-WebRequest "$($RepoUrl -replace '\.git$', '')/archive/refs/heads/main.zip" -OutFile $zip
      Expand-Archive $zip -DestinationPath $dir -Force
      $inner = Get-ChildItem $dir -Directory | Select-Object -First 1
      Get-ChildItem $inner.FullName | Move-Item -Destination $dir -Force
      Remove-Item $inner.FullName
    }
    Set-Location $dir
  }
  Say "Sources: $(Get-Location)"

  Ensure-Docker

  # voices
  ''
  Say 'Voice models (Piper TTS). Choose one or more (numbers, comma/space separated).'
  $Voices = Get-VoiceMap
  $Voices.GetEnumerator() | ForEach-Object { "  $($_.Key)) $($_.Value)" }
  ''
  Show-VoiceHowto
  $pick = Ask 'Voices (empty = default en_US)' ''
  $names = @($pick -split '[,\s]+' | ForEach-Object { $Voices[$_] } | Where-Object { $_ })
  if (-not $names.Count) { $names = @('en_US-lessac-medium') }
  $PiperVoices = $names -join ','
  Say "Piper voices: $PiperVoices"

  # STT model tuned from the detected hardware
  ''
  $hw = Get-Hardware
  Say "Hardware detected: $($hw.Summary)"
  Say 'Speech recognition (faster-whisper) model size - empty takes the suggestion.'
  $Whisper = [ordered]@{
    '1' = 'Systran/faster-whisper-tiny'; '2' = 'Systran/faster-whisper-base'
    '3' = 'Systran/faster-whisper-small'; '4' = 'Systran/faster-whisper-medium'
    '5' = 'Systran/faster-whisper-large-v3'
  }
  $Whisper.GetEnumerator() | ForEach-Object {
    if ($_.Key -eq $hw.Idx) { "  $($_.Key)) $($_.Value)   <- suggested" } else { "  $($_.Key)) $($_.Value)" }
  }
  $wpick = Ask 'STT model (empty = suggested)' $hw.Idx
  $WhisperModel = if ($Whisper.Contains($wpick)) { $Whisper[$wpick] } else { $Whisper[$hw.Idx] }
  if ($env:HOLOAI_STT) { $SttImage = $env:HOLOAI_STT; Say "STT image (HOLOAI_STT): $SttImage" }
  else { $SttImage = $hw.Image }
  if (-not $env:HOLOAI_STT -and $hw.Gpu) {
    if (AskYn 'Use the NVIDIA GPU for speech + optional LLM/cameras (recommended)' 'y') {
      Say "GPU mode: $SttImage + docker-compose.gpu.yml (a larger CUDA image download)"
    } else {
      $SttImage = 'ghcr.io/speaches-ai/speaches:latest-cpu'
      Say 'Staying on the CPU STT image.'
    }
  } else {
    Say "STT image: $SttImage"
  }
  Say "STT model: $WhisperModel"

  # plugins: ALL DISABLED BY DEFAULT  sequence selection over an ordered list
  $Profiles = @()
  ''
  Say 'Install pre-built plugins? The admin panel needs setup afterwards'
  Say '(Google Docs/Sheets accounts, cameras).'
  'Available:'
  '  1) esphome     - ESP32 device provisioning'
  '  2) google_docs - store data in Google Documents/Spreadsheets'
  '  3) cameras     - RTSP camera detection (+ optional detector container)'
  '  4) ollama      - internal LLM: unanswered requests fall back to a local model (default qwen3:1.7b)'
  $PluginMap = @{ '1' = 'esphome'; '2' = 'google_docs'; '3' = 'cameras'; '4' = 'ollama' }
  $Enable = @()
  $epick = Ask 'Numbers to install, empty = none (e.g. "1 3")' ''
  if ($epick) {
    foreach ($t in ($epick -split '[,\s]+')) {
      if ($PluginMap.ContainsKey($t)) { $Enable += $PluginMap[$t] }
      elseif ($PluginMap.Values -contains $t) { $Enable += $t }
    }
  }
  $OllamaModel = 'qwen3:1.7b'
  if ($Enable -contains 'ollama') {
    ''
    Say 'Ollama: which model answers the no-tool requests? (small = fast; ~1.4 GB download at start)'
    '  1) qwen3:1.7b   (default, balanced quality/speed)'
    '  2) gemma3:1b'
    '  3) llama3.2:1b'
    '  4) llama3.2:3b   (better quality, slower on CPU)'
    '  5) type a custom ollama tag'
    $opick = Ask 'Choice' '1'
    $OllamaModel = switch ($opick) {
      '2' { 'gemma3:1b' }
      '3' { 'llama3.2:1b' }
      '4' { 'llama3.2:3b' }
      '5' { Ask 'Ollama model tag' 'qwen3:1.7b' }
      default { 'qwen3:1.7b' }
    }
    Say "Ollama default model: $OllamaModel"
  }
  if ($Enable -contains 'esphome') {
    ''
    Say 'ESPHome: how should firmware compile?'
    '  1) Local compile service (profile "flash", ~ +2 GB extra download) - RECOMMENDED:'
    '     it compiles the plugin YAML configs for direct browser flashing'
    '  2) Web UI only - web.esphome.io cannot compile the YAML configs,'
    '     it only flashes ready-made .bin files from an external ESPHome dashboard'
    $how = Ask 'Choice' '1'
    if ($how -eq '2') { Say 'Without the builder the "Compile & flash" button stays disabled.' }
    if ($how -eq '1') { $Profiles += 'flash' }
  }
  if ($Enable -contains 'cameras') {
    if (AskYn 'Install the camera detector for the cameras plugin (profile "cameras", YOLO model download)?' 'n') {
      $Profiles += 'cameras'
    }
  }

  # admin password
  ''
  Say 'Admin password (login "admin").'
  '  1) Generate a strong one (recommended)'
  '  2) Keep the default admin/admin (change later in the dashboard)'
  '  3) I will type one'
  $ppick = Ask 'Choice' '1'
  $AdminPass = ''
  if ($ppick -eq '2') { }
  elseif ($ppick -eq '3') { while (-not $AdminPass) { $AdminPass = Read-Host 'Password' } }
  else {
    $bytes = 1..16 | ForEach-Object { Get-Random -Maximum 255 }
    $AdminPass = [Convert]::ToBase64String([byte[]]$bytes).Replace('/', 'x').Replace('+', 'y').TrimEnd('=')
  }

  # port + .env
  $HoloPort = if ($env:HOLOAI_PORT) { $env:HOLOAI_PORT } else { Ask 'HTTP port' '8080' }
  # a busy port would only surface as a late compose failure - check now
  while (Test-PortBusy $HoloPort) {
    Say "Port $HoloPort is already in use by another service (another holai instance? a web server?)."
    if ($script:Auto) {
      Say "Non-interactive mode: stop the other service or re-run with HOLOAI_PORT=<port>."
      exit 1
    }
    $HoloPort = Ask 'Pick another HTTP port' ([string]([int]$HoloPort + 1))
  }
  $jwt = (-join ((1..48) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) }))
  $envPath = Join-Path (Get-Location) '.env'
  if (Test-Path $envPath) {
    $text = Get-Content $envPath -Raw
    if ($text -match '(?m)^JWT_SECRET=') {
      Say '.env already has a JWT_SECRET - keeping it (rotation would invalidate sessions).'
      foreach ($map in @(@('PORT', $HoloPort), @('PIPER_VOICES', $PiperVoices), @('WHISPER_MODEL', $WhisperModel))) {
        if ($text -match "(?m)^$($map[0])=") { $text = [regex]::Replace($text, "(?m)^$($map[0])=.*$", "$($map[0])=$($map[1])") }
        else { $text = $text.TrimEnd() + "`n$($map[0])=$($map[1])`n" }
      }
    } else {
      $text = $text.TrimEnd() + "`nPORT=$HoloPort`nJWT_SECRET=$jwt`nPIPER_VOICES=$PiperVoices`nWHISPER_MODEL=$WhisperModel`n"
    }
    # pin the compose project name: the updater sidecar must target THIS
    # project (its own --project-directory would resolve a different name)
    $projName = Split-Path -Leaf (Get-Location).Path
    if ($text -match '(?m)^COMPOSE_PROJECT_NAME=') { $text = [regex]::Replace($text, '(?m)^COMPOSE_PROJECT_NAME=.*$', "COMPOSE_PROJECT_NAME=$projName") }
    else { $text = $text.TrimEnd() + "`nCOMPOSE_PROJECT_NAME=$projName`n" }
    Set-Content -Path $envPath -Value $text -NoNewline
  } else {
    $projName = Split-Path -Leaf (Get-Location).Path
    "PORT=$HoloPort`nJWT_SECRET=$jwt`nPIPER_VOICES=$PiperVoices`nWHISPER_MODEL=$WhisperModel`nCOMPOSE_PROJECT_NAME=$projName" | Set-Content -Path $envPath -Encoding ascii
  }
  Say '.env written.'

  # the esphome plugin needs the host's LAN address for device pushes — the
  # core runs in Docker and cannot see it; detect the primary LAN IP here
  if ($Enable -contains 'esphome') {
    $lanIp = $null
    try {
      $nic = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.IPv4Address.IPAddress -notmatch '^(127\.|169\.254\.|192\.168\.56\.)' } | Select-Object -First 1
      if ($nic) { $lanIp = $nic.IPv4Address.IPAddress }
    } catch {}
    if (-not $lanIp) {
      try { $lanIp = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.|192\.168\.56\.)' } | Select-Object -First 1).IPAddress } catch {}
    }
    if ($lanIp) {
      Say "LAN address detected: $lanIp (HOLAI_LAN_URL — devices push their readings to it)."
      $text = Get-Content $envPath -Raw
      $lanUrl = "http://$lanIp`:$HoloPort"
      if ($text -match '(?m)^HOLAI_LAN_URL=') { $text = [regex]::Replace($text, '(?m)^HOLAI_LAN_URL=.*$', "HOLAI_LAN_URL=$lanUrl") }
      else { $text = $text.TrimEnd() + "`nHOLAI_LAN_URL=$lanUrl`n" }
      Set-Content -Path $envPath -Value $text -NoNewline
    } else {
      Say 'No LAN address detected - set HOLAI_LAN_URL in .env so devices can push their readings.'
    }
  }

  # GPU wiring: STT image + the compose GPU override when the
  # user accepted the GPU mode.
  $envPath = Join-Path (Get-Location) '.env'
  $text = Get-Content $envPath -Raw
  if ($text -match '(?m)^STT_IMAGE=') { $text = [regex]::Replace($text, "(?m)^STT_IMAGE=.*$", "STT_IMAGE=$SttImage") }
  else { $text = $text.TrimEnd() + "`nSTT_IMAGE=$SttImage`n" }
  $useGpu = $SttImage -match '-cuda'
  $composePattern = '(?m)^COMPOSE_FILE=.*$\r?\n?'
  if ($useGpu) {
    Say 'GPU compose override attached (docker-compose.gpu.yml).'
    if ($text -match '(?m)^COMPOSE_FILE=') { $text = [regex]::Replace($text, "(?m)^COMPOSE_FILE=.*$", 'COMPOSE_FILE=docker-compose.yml;docker-compose.gpu.yml') }
    else { $text = $text.TrimEnd() + "`nCOMPOSE_FILE=docker-compose.yml;docker-compose.gpu.yml`n" }
  }
  elseif ($text -match $composePattern) {
    $text = [regex]::Replace($text, $composePattern, '')
    Say 'GPU compose override removed from .env (not needed without a GPU).'
  }
  # plugin compose autodiscovery: chosen plugins ship their
  # own compose file and join the main stack
  $composeChain = ''
  if ($text -match '(?m)^COMPOSE_FILE=(.*)$') { $composeChain = $Matches[1].Trim() }
  if ($Enable -contains 'ollama' -and (Test-Path .\server\plugins\ollama\docker-compose.yml)) {
    Say 'Ollama sidecar compose attached (service ollama-local, models in a named volume).'
    if ($useGpu) {
      $gpuPluginFile = 'server/plugins/ollama/docker-compose.gpu.yml'
      if (-not $composeChain.Contains($gpuPluginFile)) { $composeChain = "$composeChain;$gpuPluginFile" }
    }
    $pluginFile = 'server/plugins/ollama/docker-compose.yml'
    if (-not $composeChain.Contains($pluginFile)) { $composeChain = "$composeChain;$pluginFile" }
    if ($composeChain) { $text = [regex]::Replace($text, "(?m)^COMPOSE_FILE=.*$", "COMPOSE_FILE=$composeChain") }
    else { $text = $text.TrimEnd() + "`nCOMPOSE_FILE=$composeChain`n" }
  }
  Set-Content -Path $envPath -Value $text -NoNewline

  # bring the stack up (retry + drop-profiles dialog inside)
  $Profiles = & Stack-Up $Profiles

  $url = "http://localhost:$HoloPort"
  Say "Waiting for the core at $url..."
  $up = $false
  for ($i = 0; $i -lt 60; $i++) {
    try {
      $null = Invoke-WebRequest "$url/api/v1/plugins" -UseBasicParsing -TimeoutSec 3
      $up = $true; break
    } catch {
      if ($_.Exception.Response) { $up = $true; break }  # 401/404 etc - server answers
    }
    Start-Sleep -Seconds 2
  }
  if (-not $up) { Say 'Warning: the core did not answer yet - check: docker compose logs core' }

  # enable chosen plugins + set the admin password through the API
  $token = $null
  try {
    $login = Invoke-RestMethod -Method Post -Uri "$url/api/v1/auth/login" -ContentType 'application/json' -Body '{"username":"admin","password":"admin"}'
    $token = $login.token
  } catch { }
  if ($token) {
    $headers = @{ authorization = "Bearer $token" }
    foreach ($p in $Enable) {   # persisted in the db (survives restart/repair)
      try { Invoke-RestMethod -Method Post -Uri "$url/api/v1/plugins/$p/enable" -Headers $headers | Out-Null; Say "plugin enabled: $p" } catch {}
    }
    # the core defaults EVERY plugin to enabled - the installer promises
    # "empty = none": explicitly disable everything the user did not pick
    try {
      $installed = (Invoke-RestMethod -Uri "$url/api/v1/plugins" -Headers $headers)
      foreach ($p in @($installed)) {
        if ($Enable -notcontains $p.name) {
          try { Invoke-RestMethod -Method Post -Uri "$url/api/v1/plugins/$($p.name)/disable" -Headers $headers | Out-Null } catch {}
        }
      }
    } catch { }
    if ($Enable -contains 'ollama') {
      # default model choice + the first download (async — progress in the admin UI)
      try {
        Invoke-RestMethod -Method Put -Uri "$url/api/v1/plugins/ollama/default" -Headers $headers -ContentType 'application/json' -Body (@{ model = $OllamaModel } | ConvertTo-Json) | Out-Null
        Say "ollama default model: $OllamaModel"
        Invoke-RestMethod -Method Post -Uri "$url/api/v1/plugins/ollama/model" -Headers $headers -ContentType 'application/json' -Body (@{ model = $OllamaModel } | ConvertTo-Json) | Out-Null
      } catch { Say "ollama model setup failed (change later in the plugin UI): $($_.Exception.Message)" }
    }
    if ($AdminPass) {
      try {
        $users = Invoke-RestMethod -Uri "$url/api/v1/users" -Headers $headers
        $adminId = ($users | Where-Object username -eq 'admin' | Select-Object -First 1).id
        $json = @{ password = $AdminPass } | ConvertTo-Json
        Invoke-RestMethod -Method Put -Uri "$url/api/v1/users/$adminId" -Headers $headers -ContentType 'application/json' -Body $json | Out-Null
        Say 'admin password set.'
      } catch { Say 'Warning: setting the admin password failed - it is still admin/admin.' }
    }
  }

  # done
  $adminUrl = "$url/admin"
  ''
  Write-Host ('=' * 58)
  if ($AdminPass) { Write-Host "  Admin login:  admin / $AdminPass" }
  else { Write-Host '  Admin login:  admin / admin  (CHANGE IT in the dashboard!)' }
  Write-Host "  Admin panel:  $adminUrl"
  Write-Host "  API:          $url/api/v1"
  Write-Host '  manage/doctor/repair later:     ./setup.ps1 manage|doctor|repair'
  Write-Host ('=' * 58)
  Say $adminUrl
  if (-not $script:Auto -and (AskYn 'Open the admin panel now?' 'y')) {
    if ($up) { Start-Process $adminUrl } else { Say "Open $adminUrl in your browser." }
  }
}

# -------------------------------------------------------------------- main ----
Banner
$mode = ''
if ($args.Count -gt 0) { $mode = $args[0] }
$installed = (Test-Path .\.env) -or ((Test-Docker) -and ((NativeQuiet { docker compose ps }) -match '(?m)^\S*core'))
if (-not $mode -and $installed) {
  ''
  Say 'An installed instance was detected.'
  '  1) manage - change the instance (voice models, ...)'
  '  2) doctor - check the installation (health, env, containers)'
  '  3) repair - auto-fix broken parts (env keys, containers, voices)'
  '  4) exit'
  $c = Ask 'Choice (or run: ./setup.ps1 setup)' '1'
  $mode = switch ($c) { '2' { 'doctor' } '3' { 'repair' } '4' { 'exit' } default { 'manage' } }
  if ($mode -eq 'exit') { Say 'bye'; exit 0 }
}
if (-not $mode) { $mode = 'setup' }

switch ($mode) {
  'setup' { Say 'Mode: fresh installation'; Invoke-Setup }
  'manage' { Say 'Mode: manage'; if (-not (Test-Path .\.env)) { Say "No instance found here (missing .env) - run './setup.ps1 setup' first."; exit 1 }; Invoke-Manage }
  'doctor' { Say 'Mode: doctor'; if (-not (Test-Path .\docker-compose.yml)) { Say 'Run inside the holai folder.'; exit 1 }; $ok = Invoke-Doctor; if (-not $ok) { exit 1 } }
  'repair' { Say 'Mode: repair'; if (-not (Test-Path .\docker-compose.yml)) { Say 'Run inside the holai folder.'; exit 1 }; Invoke-Repair }
  default { Write-Host 'Usage: ./setup.ps1 [setup|manage|doctor|repair]'; exit 64 }
}
