# Erste Schritte

Ein Skript installiert auf jedem OS eine voll lauffähige Instanz. Danach dient
es als Manager und Doctor (`./setup.sh` / `./setup.ps1`, Modi siehe unten).

## Schnellinstallation

```sh
# Linux / macOS — ein Einstiegspunkt
bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/setup.sh)
# — oder nach dem Klonen: ./setup.sh
```

```powershell
# Windows
iwr https://raw.githubusercontent.com/holai-org/holai/main/setup.ps1 -OutFile setup.ps1; ./setup.ps1
```

Das Skript fragt ab:

1. **Quelle** — klonet das holai-Repository in das gewählte Verzeichnis, wenn
   es eigenständig läuft (git; ohne git fällt es auf ein GitHub-Zipball
   zurück).
2. **Docker** — prüft die Engine; fehlt sie, bietet es an, sie direkt aus dem
   Skript zu installieren (Linux: Paketmanager der Distribution oder
   get.docker.com; macOS/Windows: Docker Desktop via brew/winget oder
   Download-Seite, dann wartet es).
3. **Voice-Modelle** — welche Piper-Stimmen in der Instanz sein sollen
   (Mehrfachauswahl aus einer nummerierten Preset-Liste; Standard Englisch) →
   `PIPER_VOICES` in `.env`.
4. **Spracherkennung** — die Größe des faster-whisper-Modells (tiny bis
   medium) → `WHISPER_MODEL`.
5. **Fertig gebaute Plugins** — standardmäßig alle deaktiviert; das Skript
   listet, was in fester Reihenfolge installiert werden kann (1 esphome,
   2 google_docs, 3 cameras) und aktiviert die gewählten (Sequenzauswahl wie
   `1 2`).
6. **ESPHome-Kompilieren** — wird nur gefragt, wenn esphome ausgewählt
   wurde; der lokale Compile-Dienst (~+2 GB, Compose-Profil `flash`) ist
   die empfohlene Wahl — er kompiliert die YAML-Konfigurationen des Plugins
   für das direkte Flashen im Browser. Ohne ihn kann web.esphome.io nur
   fertige .bin-Dateien flashen (YAML kompiliert er nicht). Wurde cameras
   gewählt, wird das Profil `cameras` auf dieselbe Weise angeboten.
7. **Admin-Passwort** — ein starkes generieren (Standard), `admin/admin`
   behalten oder eines eingeben.

Danach schreibt es `.env` (`JWT_SECRET` zufällig, `PORT`, `PIPER_VOICES`,
`WHISPER_MODEL`), führt `docker compose up -d --build` aus (+ gewählte
Profile), wartet, bis der Core antwortet, übernimmt die Plugin-Auswahl und das
Passwort und gibt schließlich die Admin-URI `http://localhost:<port>/admin`
aus — und öffnet sie.

## Voice-Modelle

Die gewählten Stimmen werden beim ersten Start des TTS-Containers automatisch
heruntergeladen (persistent in `ai-models/piper/`). Weitere Stimmen werden
von Hand von <https://huggingface.co/rhasspy/piper-voices> bezogen — für eine
Stimme gehören BEIDE Dateien, `<voice>.onnx` und `<voice>.onnx.json`, nach
`ai-models/piper/`. Der Dateiname ohne die `.onnx`-Endung ist ein
`PIPER_VOICES`-Eintrag in `.env` (bei mehreren kommasepariert; die erste ist
die Standardstimme der Instanz).

## Installer-Modi

Das Skript entscheidet selbst, was zu tun ist (oder akzeptiert den Modus als
Argument: `setup | manage | doctor`).

- **Nicht installiert** → `setup` (der Frageblock oben). Danach zeigt die
  Zusammenfassung auf dasselbe Skript für Verwaltung und Gesundheitsprüfung.
- **Instanz erkannt** (eine `.env` im Repo oder ein laufender Core-Container)
  → Menü: `manage` oder `doctor`.
  - `manage` — aktuell eine Funktion: ein neues Voice-Modell herunterladen.
    Die gewählten Stimmen werden an `PIPER_VOICES` in der `.env` angehängt,
    der TTS-Container wird neu erstellt (lädt fehlende Stimmen beim Start
    nach) und das Skript wartet, bis jede Datei in `ai-models/piper/`
    erscheint. Manuelles Hinzufügen von Modellen (huggingface-Dateien →
    dasselbe Verzeichnis) bleibt jederzeit möglich.
  - `doctor` — PASS/WARN/FAIL-Tabelle: Docker-Engine, Quellen vorhanden,
    Plausibilität der `.env` (`JWT_SECRET` weit weg vom Compose-Standard,
    `PIPER_VOICES` / `WHISPER_MODEL` gesetzt), Vorhandensein jeder
   -Stimmendatei in `ai-models/piper/`, laufende Container core/stt/tts,
    optionale Profile esphome/cameras-worker und die HTTP-Antwort des Cores.
    Bricht mit Nicht-Null ab, wenn FAILs auftreten, damit CI/Supervisoren
    sich einklinken können.

## Hardware-Auto-Tuning (GPU / Edge-NPU / Modellgröße)

Der Installer erkennt die Maschine während `setup` und stellt den Speech-Stack ein:

- **GPU-Erkennung** — `nvidia-smi` vorhanden (Windows/Linux) → das
  CUDA-Speaches-Image wird verwendet (`STT_IMAGE=…:latest-cuda` in der
  `.env`) und das optionale Override `docker-compose.gpu.yml` (GPU-
  Reservierungen für stt, ollama, cameras-worker) wird über
  `COMPOSE_FILE=…` in der `.env` eingebunden. Docker Desktop macht den
  `nvidia`-Runtime von Haus aus verfügbar; unter Linux braucht man das
  NVIDIA Container Toolkit. Piper TTS bleibt auf der CPU — es ist
  audio-dsp-groß, ein GPU würde nichts bringen.
- **Whisper-Modell nach Hardware** (der Installer zeigt einen Vorschlag +
  Standard): GPU-VRAM ≥ 10 GB → `large-v3`; GPU-VRAM ≥ 4 GB → `medium`;
  CPU mit ≥ 8 GB RAM → `small`; ≥ 4 GB RAM → `base`; sonst `tiny`. Die
  Antwortsprache wird dadurch nicht beeinflusst (siehe
  [agent-and-language.md](agent-and-language.md) — medium und größer behalten
  die mehrsprachige Genauigkeit).
- **Edge-Geräte** — ein optionaler Google Coral USB TPU (cameras YOLO) wird
  unter Linux per USB-ID erkannt und als Hinweis angeboten
  (`CAMERAS_MODEL=…_edgetpu.tflite` + der `devices:`-Block im Camera-Service
  des Compose); der Nutzer installiert ihn explizit. Die GPU-Datei aktiviert
  Edge-Geräte nie selbst.
- **doctor** prüft das Paar auf Zusammenpassen: ein `cuda`-STT-Image ohne den
  `nvidia`-Docker-Runtime ist ein WARN mit Ein-Zeilen-Fix (diesen
  `STT_IMAGE` zurück auf `latest-cpu` stellen).
- Wird der Installer auf derselben Instanz erneut ausgeführt, ändert er diese
  Einstellungen nur, wenn der Modus es explizit verlangt (repair darf bei
  einer Abweichung eine Korrektur vorschlagen, setup-Fragen überschreiben
  gewählte Werte nie stillschweigend).

Prüfung einer laufenden Installation: `http://localhost:8080/admin` öffnen
(Standard `admin`/`admin` — ändern!) und die Gesundheitskarten der Übersicht
ansehen. Siehe auch [dashboard.md](dashboard.md).

## Hinweise zum ersten Lauf

- Docker lädt die Basis-Images und baut den Core (einige Minuten).
- Die erste **Voice-Anfrage** löst einen einmaligen Download des STT-Modells
  aus (~500 MB in ein Docker-Volume) — die erste Transkription ist langsam,
  spätere sind schnell.
- Stimmen werden nach `./ai-models/piper/` heruntergeladen (auf dem Host
  persistiert).
- Das Admin-Passwort sofort ändern (Users-Screen) und ein echtes
  `JWT_SECRET` setzen — die Standards gibt es nur für einen schnellen ersten
  Blick.

## Konfiguration (`.env` neben `docker-compose.yml`)

```dotenv
JWT_SECRET=long-random-string-of-your-choosing   # default: dev value — CHANGE FOR REAL USE
PIPER_VOICES=en_US-lessac-medium de_DE-thorsten-medium   # space-separated; first = default
```

Es existiert auch eine vordefinierte Dev-Variante: `docker compose
--env-file .env.dev up -d --build`.

Nützliche Variablen, die sich per `docker-compose.yml`-Mapping weiter
einstellen lassen:

| Variable | Bedeutung / Standard |
|---|---|
| `STT_URL` / `TTS_URL` / `TTS_TTS_PATH` | wo der Core die Speech-Container findet |
| `STT_MODEL` | faster-whisper-Modell-ID (`Systran/faster-whisper-small`) |
| `STT_DETECT_LANGUAGE` | `false` deaktiviert die automatische Spracherkennung pro Aufnahme |
| `NPM_REGISTRY` | npm-Registry-Spiegel für den Marketplace |
| `TOOL_TIMEOUT_MS` | Timeout für Tool-Ausführungen |
| `JWT_TTL` | Lebensdauer des Sitzungs-Tokens fur Dashboard/App (`7d` Default in compose, `12h` bare-metal) |
| `ESPHOME_CMD` | Befehl einer lokalen esphome-CLI (oder das Profil `flash` starten — [plugins/esphome.md](plugins/esphome.md)) |
| `HOLAI_LAN_URL` | LAN-Adresse dieses Hosts (der Installer erkennt sie, z. B. `http://192.168.1.218:8080`) — dorthin schicken die Geräte ihre Messwerte |

## Wo liegen meine Daten?

| Pfad / Volume | Inhalt |
|---|---|
| Docker-Volume `core-data` (`/app/data`) | Antwort-Audio, Datenverzeichnisse pro Plugin |
| SQLite `holai.db` (Datenverzeichnis / `DB_PATH`) | Nutzer, Einstellungen, Env-Variablen, Plugin Enable/Disable + Lock, Audit-Log, Home-Identität |
| `./server/plugins/` (Host-Bind) | installierte + Marketplace-Plugins, `.versions/` |
| `./ai-models/piper/` (Host) | Piper-Stimmenmodelle (siehe `PIPER_VOICES`) |
| Docker-Volume `stt-cache` | heruntergeladenes Whisper-Modell |

Sichere `core-data` + `./server/plugins/` und du kannst die Installation
überallhin umziehen. Das State-Modell selbst ist in
[architecture.md](architecture.md) beschrieben.
