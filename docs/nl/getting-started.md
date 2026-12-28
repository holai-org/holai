# Aan de slag

Eén script installeert een volledig draaiende instance op elk OS. Het doet
daarna dienst als manager en doctor (`./setup.sh` / `./setup.ps1`, modi
hieronder).

## Snelle installatie

```sh
# Linux / macOS — one entry point
bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/setup.sh)
# — or after cloning: ./setup.sh
```

```powershell
# Windows
iwr https://raw.githubusercontent.com/holai-org/holai/main/setup.ps1 -OutFile setup.ps1; ./setup.ps1
```

Het script vraagt:

1. **Source** — kloont de holai-repository in de gekozen directory wanneer
   los draaiend (git; valt terug op een GitHub-zipball zonder git).
2. **Docker** — controleert de engine; wanneer ontbrekend biedt het aan om
   die direct vanuit het script te installeren (Linux: package manager van
   de distro of get.docker.com; macOS/Windows: Docker Desktop via
   brew/winget of de downloadpagina, daarna wachten).
3. **Voice-modellen** — welke Piper-voices de instance moet hebben
   (multi-select uit een genummerde presetlijst; standaard Engels) →
   `PIPER_VOICES` in `.env`.
4. **Spraakherkenning** — de modelgrootte van faster-whisper (tiny tot
   medium) → `WHISPER_MODEL`.
5. **Kant-en-klare plugins** — standaard allemaal uitgeschakeld; het script
   zet uiteen wat geïnstalleerd kan worden in een vaste volgorde
   (1 esphome, 2 google_docs, 3 cameras) en schakelt de gekozen in
   (sequentie-selectie zoals `1 2`).
6. **ESPHome-compileren** — wordt alleen gevraagd wanneer esphome is
   gekozen; de lokale compileservice (~+2 GB, compose `flash`-profiel) is
   de aanbevolen keuze — hij compileert de YAML-configuraties van de plugin
   voor direct flashen in de browser. Zonder hem kan web.esphome.io alleen
   kant-en-klare .bin-bestanden flashen (YAML compileert hij niet). Wanneer
   cameras is gekozen wordt het `cameras`-profiel op dezelfde manier
   aangeboden.
7. **Admin-wachtwoord** — genereer een sterk (standaard), behoud
   `admin/admin`, of typ er zelf een.

Vervolgens schrijft het `.env` (`JWT_SECRET` willekeurig, `PORT`,
`PIPER_VOICES`, `WHISPER_MODEL`), voert het `docker compose up -d --build`
uit (+ gekozen profiles), wacht tot de core antwoordt, past de
plugin-selectie en het wachtwoord toe en print tot slot — en opent — de
admin-URI `http://localhost:<port>/admin`.

## Voice-modellen

Gekozen voices worden automatisch gedownload bij de eerste start van het
TTS-container (persistenteren in `ai-models/piper/`). Extra voices worden
handmatig gedownload van <https://huggingface.co/rhasspy/piper-voices> —
plaats voor een voice BEIDE bestanden, `<voice>.onnx` en
`<voice>.onnx.json`, in `ai-models/piper/`. De bestandsnaam zonder de
`.onnx`-extensie is een `PIPER_VOICES`-item in `.env`
(kommagescheiden bij meerdere; de eerste is de default-voice van de
instance).

## Installatie-modi

Het script beslist zelf wat te doen (of accepteert de modus als argument:
`setup | manage | doctor`).

- **Niet geïnstalleerd** → `setup` (de vraagronde hierboven). Daarna
  verwijst het overzicht naar hetzelfde script voor beheer en
  gezondheidscontrole.
- **Instance gedetecteerd** (een repo-`.env` of een draaiende
  core-container) → menu: `manage` of `doctor`.
  - `manage` — op dit moment één functie: een nieuw voice-model downloaden.
    De gekozen voices worden toegevoegd aan `PIPER_VOICES` in `.env`, de
    TTS-container wordt gerecreëerd (downloadt ontbrekende voices bij de
    start) en het script wacht tot elk bestand in `ai-models/piper/`
    verschijnt. Handmatige model-toevoeging (huggingface-bestanden →
    zelfde dir) blijft altijd mogelijk.
  - `doctor` — PASS/WARN/FAIL-tabel: docker-engine, aanwezige bronnen,
    sanity van `.env` (`JWT_SECRET` ver verwijderd van de compose-default,
    `PIPER_VOICES` / `WHISPER_MODEL` gezet), aanwezigheid per voice-bestand
    in `ai-models/piper/`, draaiende core/stt/tts-containers, optionele
    esphome/cameras-worker-profielen, en het HTTP-antwoord van de core.
    Eindigt met een exitcode ongelijk nul bij FAILs, zodat CI/supervisors
    erop kunnen intekenen.

## Hardware-auto-tuning (GPU / edge NPU / modelgrootte)

Het installatieprogramma herkent de machine tijdens `setup` en stemt de
spraakstack af:

- **GPU-detectie** — `nvidia-smi` aanwezig (Windows/Linux) → de CUDA
  Speaches-image wordt gebruikt (`STT_IMAGE=…:latest-cuda` in `.env`) en de
  optionele `docker-compose.gpu.yml`-override (GPU-reserveringen voor stt,
  ollama, cameras-worker) wordt via `COMPOSE_FILE=…` in `.env` toegevoegd.
  Docker Desktop stelt de `nvidia`-runtime standaard beschikbaar; Linux
  heeft de NVIDIA Container Toolkit nodig. Piper TTS blijft op CPU — het
  is audio-DSP-grootte, GPU voegt niets toe.
- **Whisper-model naar hardware** (het installatieprogramma toont een
  suggestie + default): GPU VRAM ≥ 10 GB → `large-v3`; GPU VRAM ≥ 4 GB →
  `medium`; CPU met ≥ 8 GB RAM → `small`; ≥ 4 GB RAM → `base`; anders
  `tiny`. De antwoordtaal wordt niet beïnvloed (zie
  [agent-and-language.md](agent-and-language.md) — medium en groter houden
  de multilinguale nauwkeurigheid vast).
- **Edge-apparaten** — een optionele Google Coral USB-TPU (cameras YOLO)
  wordt op Linux via USB-id herkend en als hint aangeboden
  (`CAMERAS_MODEL=…_edgetpu.tflite` + het `devices:`-blok in de
  compose-camera-service); de gebruiker installeert het expliciet. Het
  GPU-bestand zet zelf nooit edge-apparaten aan.
- **doctor** controleert de combinatie: een `cuda`-STT-image zonder de
  `nvidia`-docker-runtime is een WARN met een eenregelige fix (zet
  `STT_IMAGE` terug op `latest-cpu`).
- Het installatieprogramma op dezelfde instance opnieuw draaien verandert
  deze instellingen alleen wanneer de modus het expliciet zegt (repair mag
  een mismatch voorstellen om te herstellen, setup-vragen herschrijven
  gekozen waarden nooit in stilte).

Verificatie van een draaiende installatie: open
`http://localhost:8080/admin` (standaard `admin`/`admin` — verander het!)
en controleer de Overview-healthkaarten. Zie ook [dashboard.md](dashboard.md).

## Notities bij de eerste start

- Docker downloadt de basis-images en bouwt de core (een paar minuten).
- Het eerste **voice-verzoek** triggert een eenmalige STT-model-download
  (~500 MB in een Docker-volume) — de eerste transcriptie is traag, latere
  zijn snel.
- Voices worden gedownload naar `./ai-models/piper/` (gepersisteerd op de
  host).
- Verander het admin-wachtwoord direct (Users-scherm) en zet een echte
  `JWT_SECRET` — de defaults bestaan alleen voor een snelle eerste blik.

## Configuratie (`.env` naast `docker-compose.yml`)

```dotenv
JWT_SECRET=long-random-string-of-your-choosing   # default: dev value — CHANGE FOR REAL USE
PIPER_VOICES=en_US-lessac-medium de_DE-thorsten-medium   # space-separated; first = default
```

Er bestaat ook een voorgedefinieerde dev-variant:
`docker compose --env-file .env.dev up -d --build`.

Nuttige env-variabelen, verder af te tunen via `docker-compose.yml`-mappings:

| Variabele | Betekenis / default |
|---|---|
| `STT_URL` / `TTS_URL` / `TTS_TTS_PATH` | waar de core de spraakcontainers vindt |
| `STT_MODEL` | faster-whisper-model-id (`Systran/faster-whisper-small`) |
| `STT_DETECT_LANGUAGE` | `false` schakelt het per-opname auto-detecteren van de taal uit |
| `NPM_REGISTRY` | npm-registry-mirror voor de marketplace |
| `TOOL_TIMEOUT_MS` | timeout van de tool-uitvoering |
| `JWT_TTL` | levensduur van het sessietoken voor dashboard/app (`7d` default in compose, `12h` zonder docker) |
| `ESPHOME_CMD` | commando van een lokaal geïnstalleerde esphome CLI (of start het `flash`-profiel — [plugins/esphome.md](plugins/esphome.md)) |
| `HOLAI_LAN_URL` | LAN-adres van deze host (het installatieprogramma detecteert het, bijv. `http://192.168.1.218:8080`) — hierheen sturen de apparaten hun metingen |

## Waar staat mijn data?

| Path / volume | Inhoud |
|---|---|
| Docker volume `core-data` (`/app/data`) | antwoordaudio, data-dirs per plugin |
| SQLite `holai.db` (data dir / `DB_PATH`) | gebruikers, instellingen, env-variabelen, plugin enable/disable + lock, audit log, huisidentiteit |
| `./server/plugins/` (host bind) | geïnstalleerde + marketplace-plugins, `.versions/` |
| `./ai-models/piper/` (host) | Piper-voicemodellen (zie `PIPER_VOICES`) |
| Docker volume `stt-cache` | gedownload whisper-model |

Maak een backup van `core-data` + `./server/plugins/` en je kunt de
installatie overal verplaatsen. Het toestandsmodel zelf is beschreven in
[architecture.md](architecture.md).
