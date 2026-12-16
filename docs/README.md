# holai documentation

**Language / Язык / Idioma / Sprache / Język / Langue / Taal:**

| English | Русский | Español | Deutsch | Polski | Français | Nederlands |
|---|---|---|---|---|---|---|
| **you are here** | [Документация](ru/README.md) | [Documentación](es/README.md) | [Dokumentation](de/README.md) | [Dokumentacja](pl/README.md) | [Documentation](fr/README.md) | [Documentatie](nl/README.md) |

HomeLite ai (holai) is a voice-first smart home ecosystem in three packages:
the **core server** (`server/`, Node.js + Admin Dashboard SPA), the **client**
(`client/`, Flutter app for phones and web) and the **hub** (`hub/`, optional
relay for remote access). Voice processing runs entirely locally
(faster-whisper STT, piper TTS); the agent either executes plugins as Tools or
falls back to a local LLM (ollama).

This `docs/` tree is the single source of truth for both users and developers.

## Start here

| If you want to… | Read |
|---|---|
| **Install / update an instance** | [getting-started.md](getting-started.md) |
| **Understand the architecture** (agent + tools, state, permissions) | [architecture.md](architecture.md) |
| **Tune the agent, answer language, i18n** | [agent-and-language.md](agent-and-language.md) |
| **Look up a REST/WS endpoint** | [api.md](api.md) |
| **Manage the instance via the admin dashboard** | [dashboard.md](dashboard.md) |
| **Deploy with custom profiles / GPU / sidecars** | [deployment.md](deployment.md) |
| **Build or publish a plugin** | [plugins-api.md](plugins-api.md) |
| **Distribute plugins / npm marketplace** | [marketplace.md](marketplace.md) |
| **Access the home from the internet** | [hub.md](hub.md) |
| **Use the phone / web client** | [client.md](client.md) |
| **Run an always-on smart speaker (RPi + ReSpeaker)** | [speaker.md](speaker.md) |

## Pre-built plugins

Each plugin gets its own page with purpose, installation, settings, tool
actions (what the agent can do) and troubleshooting:

| Plugin | What it does | Docs |
|---|---|---|
| `manage_light` | Voice-controlled room lighting | [plugins/manage_light.md](plugins/manage_light.md) |
| `esphome` | ESPHome device provisioning & flashing from the browser | [plugins/esphome.md](plugins/esphome.md) |
| `google_docs` | Agent writes into the user's Google Docs / Sheets | [plugins/google_docs.md](plugins/google_docs.md) |
| `cameras` | RTSP object detection, clips/snapshots, notifications | [plugins/cameras.md](plugins/cameras.md) |
| `ollama` | The assistant's internal local LLM (chat fallback) | [plugins/ollama.md](plugins/ollama.md) |
| `orbit` | Place, local time, weather, alarms, birthdays, holidays | [plugins/orbit.md](plugins/orbit.md) |
| `backup` | Disaster-recovery zips of the whole home config (Google Drive default, FTP/S3), restore on a fresh instance | [plugins/backup.md](plugins/backup.md) |
| `obsidian` | Obsidian vault as the agent's knowledge base (obsidian-mcp-server bridge, versioning, included in backups) | [plugins/obsidian.md](plugins/obsidian.md) |
| `media_library` | Household music via Music Assistant: voice control, players with transport controls, library search — native :8095 API | [plugins/media-library.md](plugins/media-library.md) |
| `composio` | Actions in 1000+ online SaaS apps (gmail, slack, github, …) through the Composio platform — per-person API keys + a curated guest identity, OAuth handled by Composio | [plugins/composio.md](plugins/composio.md) |
| `tuya` | Smart devices from the Tuya ecosystem (lights, sockets, curtains, fans, AC, locks) via the Tuya IoT cloud — QR app bind with the phone app or a developer project, scene links | [plugins/tuya.md](plugins/tuya.md) |
| `zigbee` | Zigbee devices (lights, sockets, blinds, fans, thermostats, locks, sensors) via Zigbee2MQTT over an MQTT broker — live state, group scenes, join permit, history charts | [plugins/zigbee.md](plugins/zigbee.md) |
| `zwave` | Z-Wave devices (lights, sockets, switches, blinds, fans, thermostats, locks, sensors) via Z-Wave JS UI over an MQTT broker — live state, scenes, inclusion, history charts | [plugins/zwave.md](plugins/zwave.md) |
| `matter` | Matter devices (lights, plugs, switches, blinds, fans, thermostats, locks, sensors) via the Matter Server controller over its WebSocket API — live state, pairing by code, history charts | [plugins/matter.md](plugins/matter.md) |
| `mqtt` | Generic MQTT devices (DIY lights, sockets, blinds, fans, thermostats, locks, sensors, meters) via the local MQTT broker — topic registry, live state, topic discovery, history charts | [plugins/mqtt.md](plugins/mqtt.md) |
| `scenarios` | Home automations on top of the device plugins: WHEN a device reading crosses a threshold / a schedule / a spoken phrase → an action cascade (switch devices, waits, pushes, any tool) — voice + dashboard | [plugins/scenarios.md](plugins/scenarios.md) |

## Quick links

- Stack overview and the voice pipeline walk-through: [architecture.md](architecture.md)
- Installer sources + doctor / repair modes: [getting-started.md](getting-started.md)
- Everything about service-compose merging: [deployment.md](deployment.md)
