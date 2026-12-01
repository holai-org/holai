# holai-documentatie

**Taal / Language / Sprache / Idioma / Język / Язык:**

| English | Русский | Español | Deutsch | Polski | Français | Nederlands |
|---|---|---|---|---|---|---|
| [English](../README.md) | [Русский](../ru/README.md) | [Español](../es/README.md) | [Deutsch](../de/README.md) | [Polski](../pl/README.md) | [Français](../fr/README.md) | **u bent hier** |

HomeLite ai (holai) is een voice-first smart home-ecosysteem in drie packages:
de **core-server** (`server/`, Node.js + Admin Dashboard SPA), de **client**
(`client/`, Flutter-app voor telefoons en web) en de **hub** (`hub/`, optionele
relay voor externe toegang). Spraakverwerking draait volledig lokaal
(faster-whisper STT, piper TTS); de agent voert ofwel plugins uit als Tools of
valt terug op een lokale LLM (ollama).

Deze `docs/`-boom is de enige bron van waarheid voor gebruikers én
ontwikkelaars.

## Begin hier

| Als je wilt… | Lees |
|---|---|
| **Een instance installeren / bijwerken** | [getting-started.md](getting-started.md) |
| **De architectuur begrijpen** (agent + tools, toestand, rechten) | [architecture.md](architecture.md) |
| **De agent afstemmen, antwoordtaal, i18n** | [agent-and-language.md](agent-and-language.md) |
| **Een REST/WS-endpoint opzoeken** | [api.md](api.md) |
| **De instance beheren via het admin-dashboard** | [dashboard.md](dashboard.md) |
| **Deployen met eigen profiles / GPU / sidecars** | [deployment.md](deployment.md) |
| **Een plugin bouwen of publiceren** | [plugins-api.md](plugins-api.md) |
| **Plugins verspreiden / npm-marketplace** | [marketplace.md](marketplace.md) |
| **Het huis vanaf internet benaderen** | [hub.md](hub.md) |
| **De telefoon-/webclient gebruiken** | [client.md](client.md) |
| **Een altijd-aan smart speaker draaien (RPi + ReSpeaker)** | [speaker.md](speaker.md) |

## Kant-en-klare plugins

Elke plugin heeft een eigen pagina met doel, installatie, instellingen,
tool-acties (wat de agent kan) en troubleshooting:

| Plugin | Wat het doet | Documentatie |
|---|---|---|
| `manage_light` | Met de stem bedienbare kamerverlichting | [plugins/manage_light.md](plugins/manage_light.md) |
| `esphome` | ESPHome-apparaten inrichten & flashen vanuit de browser | [plugins/esphome.md](plugins/esphome.md) |
| `google_docs` | De agent schrijft in de Google Docs / Sheets van de gebruiker | [plugins/google_docs.md](plugins/google_docs.md) |
| `cameras` | RTSP-objectdetectie, clips/snapshots, notificaties | [plugins/cameras.md](plugins/cameras.md) |
| `ollama` | De interne lokale LLM van de assistent (chat-fallback) | [plugins/ollama.md](plugins/ollama.md) |
| `orbit` | Plaats, lokale tijd, weer, alarmen, verjaardagen, feestdagen | [plugins/orbit.md](plugins/orbit.md) |
| `backup` | Zips voor noodherstel van de hele huiskonfiguratie (standaard Google Drive, FTP/S3), herstel op een verse instance | [plugins/backup.md](plugins/backup.md) |
| `obsidian` | De Obsidian-kluis als kennisbank van de agent (obsidian-mcp-server-brug, versiebeheer, zit in elke back-up) | [plugins/obsidian.md](plugins/obsidian.md) |
| `media_library` | Huismuziek via Music Assistant: stembesturing, spelers met transportknoppen, bibliotheekzoekopdracht — native :8095-API | [plugins/media-library.md](plugins/media-library.md) |
| `composio` | Acties in 1000+ online SaaS-apps (gmail, slack, github, …) via het Composio-platform — API-key per persoon + een gecureerde gastidentiteit, OAuth regelt Composio | [plugins/composio.md](plugins/composio.md) |
| `tuya` | Slimme apparaten uit het Tuya-ecosysteem (lampen, stopcontacten, rolgordijnen/gordijnen, ventilatoren, airconditioners, sloten) via de Tuya-IoT-cloud — App koppelen via QR met de telefoon-app of een ontwikkelaarsproject, scenariolinks | [plugins/tuya.md](plugins/tuya.md) |
| `scenarios` | Huisautomatisering bovenop de apparaat-plugins: WANNEER een meting een drempel kruist / een planning / een stemzin → actiecascade (apparaten, pauzes, meldingen, willekeurig gereedschap) — stem + dashboard | [plugins/scenarios.md](plugins/scenarios.md) |

## Snelle links

- Overzicht van de stack en de doorloop van de voice pipeline:
  [architecture.md](architecture.md)
- Installatiebronnen + doctor-/repair-modi: [getting-started.md](getting-started.md)
- Alles over het samenvoegen van service-compose: [deployment.md](deployment.md)
