# Deployment

## Basisstack

Het deployment staat in `docker-compose.yml` in de repo-root (één bestand,
drie services plus optionele profiles) — `docker compose up -d --build`
installeert de hele stack op elk OS. Alleen de core wordt gepubliceerd op
de host-poort (8080); STT en TTS zijn intern in het compose-netwerk.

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

De core-image bouwt de Admin Dashboard-SPA tijdens `docker build`
(`server/Dockerfile`) en serveert die op `/admin`. Huisidentiteit,
instellingen en audit-gegevens worden gepersisteerd in een named volume
(`DB_PATH=/app/data/holai.db`); plugins blijven in een bind mount
(`./server/plugins`).

De TTS-container is de moderne piper HTTP-server (piper1-gpl): `POST
/synthesize` met `{"text": "...", "voice": "..."}` geeft een WAV terug — de
core mapt een gedetecteerde STT-taal op een voicenaam uit
`/api/v1/settings/speech` (`ttsVoices`).

Als het netwerk van het deployment het internet alleen via een proxy
bereikt (sommige plugins roepen publieke API's aan, bijv. de weer-/
feestdagendiensten van orbit), voeg dan `NODE_USE_ENV_PROXY=1` plus
`HTTPS_PROXY=http://<host>:<port>` toe aan de environment van de
`core`-service — Node's `fetch` volgt dan de proxy.

## Optionele profiles

| Profile | Wat het start |
|---|---|
| `llm` | de lokale `ollama`-LLM-container voor de Agent |
| `flash` | de lichtgewicht ESPHome-compileservice (~+2 GB; zie [plugins/esphome.md](plugins/esphome.md)) |
| `cameras` | de camera-detectiecontainer (zie [plugins/cameras.md](plugins/cameras.md)) |

GPU-reserveringen worden door het installatieprogramma toegevoegd via het
zusterbestand `docker-compose.gpu.yml` (zie
[getting-started.md](getting-started.md)).

## Autodiscovery van plugin-compose

Plugins mogen hun eigen `docker-compose.yml` meeleveren naast `index.js`
(sidecar-services). Het installatieprogramma voegt die bestanden samen met
de hoofdstack:
`COMPOSE_FILE=docker-compose.yml[:…]:server/plugins/<name>/docker-compose.yml`
in `.env` — daardoor sluiten de services zich aan op het holai-netwerk en
bereikt de core ze bij service-naam met plain HTTP, en NOOIT heeft een
plugin de docker socket of een `require()` van docker-SDK's nodig. De
doctor waarschuwt wanneer een geïnstalleerde plugin een compose-bestand
meeneemt dat nog niet is samengevoegd, en print de exacte toe te voegen
regel.

Regels voor plugin-compose-bestanden:

- sidecar-servicenamen mogen niet botsen met de servicenamen van de core
  (de ollama-plugin levert `ollama-local` mee omdat het optionele
  `llm`-profiel `ollama` definieert);
- een optioneel zusterbestand `docker-compose.gpu.yml` wordt aan de keten
  toegevoegd wanneer de GPU-modus is geaccepteerd;
- networks/volumes zijn project-scoped — een plugin-compose-bestand voegt
  alleen zijn eigen service, zijn volume en verder niets toe.

Referentievoorbeeld: [plugins/ollama.md](plugins/ollama.md).

## Backend-containers die de core beheert (opt-in)

Sommige plugins zijn slechts frontend voor een container die het zware werk
doet; de core/plugin kan de build (`docker build`) zelf niet draaien, dus
het profiel moet een keer door de admin worden gestart:

- **cameras-worker** — `docker compose --profile cameras up -d --build`.
  Plugin-opslag/UI-details: [plugins/cameras.md](plugins/cameras.md).
- **esphome flash** — `docker compose --profile flash up -d`.
  Details: [plugins/esphome.md](plugins/esphome.md).

Wijzigingen binnen `server/src/…` worden ingebakken in de core-image → voer
`docker compose up -d --build core` uit. Plugin-wijzigingen worden
bind-mounted — een simpele `docker restart <container>` is genoeg. De
cameras-worker bevat zijn eigen kopie van `app.py` → na bewerkingen
herbouwen.

## Software-updates & terugrollen

Nieuwe core-releases verschijnen op GitHub (`holai-org/holai`): een tag
`vX.Y.Z` per release; elke voorversie (`vX.Y.Z-rc.N`, het GitHub-
„pre-release”-vinkje) telt als **onstabiel**. Een release levert kant-en-
klare Docker-images mee: `ghcr.io/holai-org/holai/core:<tag>` — op de
machine van de gebruiker wordt niets gebouwd. Plugins werken zelfstandig
bij via de npm-marketplace met eigen sturing en terugrollen
([marketplace.md](marketplace.md)).

Het dashboard heeft een pagina **Software-updates** (admin):

- **Zoeken** — de core raadplegt de GitHub-releases-feed (elke 6 h op de
  achtergrond, via de knop op verzoek) en vergelijkt met de eigen versie.
  Het **kanaal** beslist wat telt: `stable` ziet alleen echte releases,
  `unstable` ook voorversies.
- **Nu bijwerken** — vraagt om bevestiging (de core herstart). Na
  bevestiging neemt de core een **databasemomentopname**, legt een plat
  verzoekbestand neer in `server/data/updates/` — en daarmee is zijn werk
  klaar: de container kan zichzelf niet vervangen.
- De **host-updater** (`updater/holai-updater.sh`, één keer gestart met
  `./updater/holai-updater.sh install-service` of op de voorgrond) pakt
  het verzoek op:
  bash + docker CLI — draait op Linux/RPi/macOS/Git-Bash-Windows; heeft
  Compose nodig en valt anders terug op het losse `docker-compose`-programma.
  `install-service` registreert een systemd-user-service op Linux/RPi; op
  macOS/Windows drukt het commando het launchd-/Taakplanner-recept af in
  plaats van te installeren (of draai het in een terminal wanneer nodig). haalt het release-image op, tagt het draaiende image als
  `holai-core:rollback`, maakt de core-container opnieuw aan en wacht op
  de HTTP-gezondheidscheck. De live voortgang (database-kopie → pull → swap → health) is op
  dezelfde dashboardpagina te zien.
- **Veilig falen**: antwoordt de nieuwe versie nooit, dan herstelt de
  updater zelf het vorige image + de momentopname en meldt de fout.
  **Terugrollen** is ook één klik (of `./updater/holai-updater.sh once`
  na het verzoek via de API) — terug naar de vorige versie en de
  databasemomentopname van vóór de update; wijzigingen na de update gaan
  verloren (dat is de eerlijke prijs).
- **Update vanuit de console** — de updater stelt het verzoek zelf op: `./updater/holai-updater.sh update v0.1.1` (of `update latest`) maakt de database-kopie, haalt de image van die exacte versie op en verwisselt de container met hetzelfde vangnet; `rollback` zonder argument gaat terug naar de versie van de nieuwste kopie. Werkt vanuit elke console: `bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/updater/holai-updater.sh) update v0.1.1` — de updater vindt de installatiemap vanzelf (uit de draaiende containers); `HOLOAI_DIR=<map>` is alleen nodig als dat niet lukt, bijv. bij meerdere installaties op één machine. De Windows-tweeling in PowerShell (`updater/holai-updater.ps1`) accepteert dezelfde argumenten.
Handmatige modus (zonder host-updater, of bare-metal-installaties): het
dashboard heeft geen bijwerkknop en verwijst naar deze documentatie. De
console-commando's: `docker compose pull core && docker compose up -d
core` (Docker-installatie) of `git fetch --tags && git checkout vX.Y.Z
&& cd server && npm install && npm start` (bare-metal). De releases-feed is
instelbaar (`HOLO_REPO`-env / een `repo`-veld op het kanaal-endpoint)
voor forks.

## Bare-metal-alternatief

Een Node-proces (`cd server && npm install && npm start`) draait zonder
Docker; de STT/TTS-URL's worden simpele env-overschrijvingen. De
ollama-plugin start zijn compose-bestand in deze modus via de docker CLI.
Dashboard dev mode:

```bash
cd server && npm install && npm start             # core on :8080
cd server/dashboard && npm install && npm run dev # dashboard on :5173 (proxies /api)
```

## Stoppen / resetten

```bash
docker compose down        # stop (data volumes are kept)
docker compose down -v     # stop and delete ALL data (models, users, db)
```
