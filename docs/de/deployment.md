# Deployment

## Basis-Stack

Das Deployment liegt in `docker-compose.yml` im Repo-Root (eine Datei, drei
Services plus optionale Profile) — `docker compose up -d --build` installiert
den ganzen Stack auf jedem OS. Nur der Core ist auf dem Host-Port (8080)
veröffentlicht; STT und TTS bleiben im Compose-Netzwerk intern.

```yaml
services:
  core:  # build: ./server (Node.js + built-in dashboard) — host port 8080
         # environment: STT_URL=http://stt:8000, TTS_URL=http://tts:5000, TTS_TTS_PATH=/synthesize
  stt:   # image: ghcr.io/speaches-ai/speaches:latest-cpu (faster-whisper ASR, :8000)
         # volume: named volume for the HuggingFace model cache (downloaded on first use)
  tts:   # build: ./tts (python piper-tts[http] web server, :5000)
         # POST /synthesize {text, voice}; voices downloaded into ./ai-models/piper via PIPER_VOICES
  ollama: # optional (profile llm) local LLM for the Agent
```

Das Core-Image baut die Admin-Dashboard-SPA während `docker build`
(`server/Dockerfile`) und serviert sie unter `/admin`. Home-Identität,
Einstellungen und Audit-Daten persistieren in einem Named Volume
(`DB_PATH=/app/data/holai.db`); Plugins bleiben in einem Bind Mount
(`./server/plugins`).

Der TTS-Container ist der moderne piper HTTP-Server (piper1-gpl): `POST
/synthesize` mit `{"text": "...", "voice": "..."}` liefert eine WAV — der
Core ordnet eine erkannte STT-Sprache einem Voice-Namen aus
`/api/v1/settings/speech` zu (`ttsVoices`).

Erreicht das Netz des Deployments das Internet nur über einen Proxy
(manche Plugins rufen öffentliche APIs auf, z. B. die Wetter-/Feiertags-
Dienste von orbit), ergänze die Umgebung des `core`-Services um
`NODE_USE_ENV_PROXY=1` und `HTTPS_PROXY=http://<host>:<port>` — das
`fetch` von Node beachtet dann den Proxy.

## Optionale Profile

| Profil | Was es startet |
|---|---|
| `llm` | den lokalen `ollama`-LLM-Container für den Agent |
| `flash` | den schlanken ESPHome-Compile-Dienst (~+2 GB; siehe [plugins/esphome.md](plugins/esphome.md)) |
| `cameras` | den Kamera-Erkennungscontainer (siehe [plugins/cameras.md](plugins/cameras.md)) |

GPU-Reservierungen werden vom Installer über die parallele Datei
`docker-compose.gpu.yml` angehängt (siehe
[getting-started.md](getting-started.md)).

## Plugin-Compose-Autodiscovery

Plugins dürfen ihre eigene `docker-compose.yml` neben der `index.js`
mitliefern (Sidecar-Services). Der Installer reicht diese Dateien in den
Hauptstack durch: `COMPOSE_FILE=docker-compose.yml[:…]:server/plugins/<name>/docker-compose.yml`
in der `.env` — so stoßen die Services zum holai-Netzwerk und der Core
erreicht sie per Servicenamen über einfaches HTTP, und KEIN Plugin braucht
jemals den Docker-Socket oder ein `require()` von Docker-SDKs. Der Doctor
warnt, wenn ein installiertes Plugin eine Compose-Datei mitliefert, die noch
nicht eingereiht ist, und gibt die exakte Zeile zum Ergänzen aus.

Regeln für Plugin-Compose-Dateien:

- Sidecar-Servicenamen dürfen nicht mit den Service-Namen des Cores
  kollidieren (das ollama-Plugin liefert `ollama-local`, weil das optionale
  Profil `llm` bereits `ollama` definiert);
- eine optionale parallele `docker-compose.gpu.yml` wird an die Kette
  angehängt, wenn der GPU-Modus angenommen wurde;
- Networks/Volumes sind projektbezogen — eine Plugin-Compose-Datei fügt nur
  ihren Service und ihr Volume hinzu und sonst nichts.

Referenzbeispiel: [plugins/ollama.md](plugins/ollama.md).

## Backend-Container, die der Core verwaltet (opt-in)

Manche Plugins sind nur das Front-End für einen Container, der die eigentliche
Arbeit tut; der Core/das Plugin kann den Build (`docker build`) selbst nicht
ausführen, daher muss das Profil einmal vom Admin gestartet werden:

- **cameras-worker** — `docker compose --profile cameras up -d --build`.
  Storage-/UI-Details des Plugins: [plugins/cameras.md](plugins/cameras.md).
- **esphome flash** — `docker compose --profile flash up -d`.
  Details: [plugins/esphome.md](plugins/esphome.md).

Änderungen in `server/src/…` werden in das Core-Image eingebacken → führe
`docker compose up -d --build core` aus. Plugin-Änderungen sind Bind-Mounts —
ein schlichter `docker restart <container>` genügt. Der Cameras-Worker
enthält eine eigene Kopie von `app.py` → nach Änderungen neu bauen.

## Software-Updates & Rollback

Neue Core-Releases erscheinen auf GitHub (`holai-org/holai`): ein Tag
`vX.Y.Z` pro Release; jeder Prerelease (`vX.Y.Z-rc.N`, GitHub-
„Pre-release“-Flag) zählt als **unstable**. Ein Release liefert fertige
Docker-Images mit: `ghcr.io/holai-org/holai/core:<tag>` — auf der Maschine
des Nutzers wird nichts gebaut. Plugins aktualisieren sich unabhängig über
den npm-Marketplace mit eigener Staging-Phase und Rollback
([marketplace.md](marketplace.md)).

Das Dashboard hat eine Seite **Software-Updates** (Admin):

- **Suchen** — der Core fragt den GitHub-Releases-Feed ab (alle 6 h im
  Hintergrund, per Knopf auf Verlangen) und vergleicht mit der eigenen
  Version. Der **Kanal** entscheidet, was zählt: `stable` sieht nur echte
  Releases, `unstable` auch Prereleases.
- **Jetzt aktualisieren** — fragt nach Bestätigung (der Core startet neu).
  Nach Bestätigung zieht der Core einen **Datenbank-Schnappschuss**, legt
  eine flache Anfrage-Datei in `server/data/updates/` ab — und ist damit
  fertig: der Container kann sich nicht selbst ersetzen.
- Der **Host-Updater** (`updater/holai-updater.sh`, einmal gestartet mit
  `./updater/holai-updater.sh install-service` oder im Vordergrund) nimmt
  die Anfrage auf:
  bash + docker CLI — läuft auf Linux/RPi/macOS/Git-Bash-Windows; braucht
  Compose und fällt sonst auf das eigenständige `docker-compose`-Binary
  zurück. `install-service` registriert einen systemd-User-Service auf
  Linux/RPi; auf macOS/Windows druckt der Befehl das launchd-/Aufgabenplaner-
  Rezept statt zu installieren (oder starte es bei Bedarf in einem Terminal). er zieht das Release-Image, taggt das laufende Image als
  `holai-core:rollback`, erstellt den Core-Container neu und wartet auf den
  HTTP-Gesundheitscheck. Der Live-Fortschritt (pull → swap → health) ist
  auf derselben Dashboard-Seite sichtbar.
- **Ausfallsicher**: antwortet die neue Version nie, stellt der Updater
  selbständig das vorherige Image + den DB-Schnappschuss wieder her und
  meldet den Fehler. **Zurückrollen** ist ebenfalls ein Klick (oder
  `./updater/holai-updater.sh once` nach der Anfrage über die API) —
  Rückkehr zur vorherigen Version und zum DB-Schnappschuss von vor dem
  Update; Änderungen seit dem Update gehen verloren (der ehrliche Preis).

Manueller Modus (ohne Host-Updater oder Bare-Metal-Installationen): das
Dashboard zeigt statt des Knopfes die Befehle — `docker compose pull core
&& docker compose up -d core`, oder `git fetch --tags && git checkout
vX.Y.Z && cd server && npm install && npm start`. Der Releases-Feed ist
konfigurierbar (`HOLO_REPO`-Env / ein `repo`-Feld am Channel-Endpoint)
für Forks.

## Bare-Metal-Alternative

Ein Node-Prozess (`cd server && npm install && npm start`) läuft ohne Docker;
die STT-/TTS-URLs sind dann einfach Umgebungs-Overrides. Das ollama-Plugin
startet in diesem Modus seine Compose-Datei über die Docker-CLI.
Dashboard-Dev-Modus:

```bash
cd server && npm install && npm start             # core on :8080
cd server/dashboard && npm install && npm run dev # dashboard on :5173 (proxies /api)
```

## Stop / Reset

```bash
docker compose down        # stop (data volumes are kept)
docker compose down -v     # stop and delete ALL data (models, users, db)
```
