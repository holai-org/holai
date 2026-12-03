<p align="center">
  <img src="client/assets/logo.webp" alt="holai" width="220" />
</p>

# HomeLite ai (holai)

<p align="center">
  <a href="https://holai.org"><img src="https://img.shields.io/badge/Website-holai.org-2AA5A5?logo=safari&logoColor=white" alt="holai.org website" /></a>
  &nbsp;
  <a href="https://discord.gg/zBJf8uqpUc"><img src="https://img.shields.io/badge/Discord-Community-5865F2?logo=discord&logoColor=white" alt="Discord community" /></a>
  &nbsp;
  <a href="https://github.com/holai-org/holai/discussions"><img src="https://img.shields.io/badge/GitHub-Discussions-181717?logo=github&logoColor=white" alt="GitHub Discussions" /></a>
  &nbsp;
  <a href="https://github.com/holai-org/holai/releases/latest/download/holai-client.apk"><img src="https://img.shields.io/badge/Download-Android%20APK-2EA043?logo=android&logoColor=white" alt="Download the Android APK" /></a>
</p>

<p align="center">
  Voice-first smart home core: you talk, a local AI agent runs the right
  smart-home plugin and answers with a generated voice — <b>everything offline
  by default</b> (local speech recognition + local voice synthesis, local
  plugin execution).
</p>

## Demo

The admin dashboard with the device widgets — one click on a toggle moves it
at once, ✓ confirms and the home switches the device:

<p align="center">
  <img src="docs/media/device-widget-demo.gif" alt="device widget demo" width="720" />
</p>

The voice console — one spoken question, transcribed locally, answered by the
local agent and spoken back by the local TTS:

<p align="center">
  <img src="docs/media/voice-console-demo.gif" alt="voice console demo" width="720" />
</p>

The phone client (Flutter): hold-to-talk voice with quick commands on the left,
the same home dashboard — camera, weather, device toggles, scenarios — on the
right:

<p align="center">
  <img src="docs/media/mobile-voice-demo.gif" alt="mobile voice demo" width="350" style="display:inline-block" />
  <img src="docs/media/mobile-dashboard-demo.gif" alt="mobile dashboard demo" width="350" style="display:inline-block" />
</p>

The ready Android client is on the
[Releases page](https://github.com/holai-org/holai/releases/latest) — the
badge above always points at the newest `holai-client.apk`.

## Quick setup (one script, all OS)

From the CLI of any machine with internet — one script installs Docker (if
missing), downloads the sources, asks a few questions (voice models, speech
recognition size, plugins, admin password) and leaves you with a **fully
running instance** that opens in the browser:

```bash
# Linux / macOS:
bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/setup.sh)
```
```powershell
# Windows PowerShell:
iwr https://raw.githubusercontent.com/holai-org/holai/main/setup.ps1 -OutFile setup.ps1; ./setup.ps1
```

Admin dashboard opens at `http://localhost:8080/admin` (first login
`admin`/`admin` unless you let the script generate a password — change it!).
Full details, hardware auto-tuning, doctor/repair: see
[docs/getting-started.md](docs/getting-started.md).

## Documentation

The complete documentation lives in **[docs/](docs/README.md)** — the same
pages are localized:

| Language | Docs entry point |
|---|---|
| English | [docs/README.md](docs/README.md) |
| Русский | [docs/ru/README.md](docs/ru/README.md) |
| Español | [docs/es/README.md](docs/es/README.md) |
| Deutsch | [docs/de/README.md](docs/de/README.md) |
| Polski | [docs/pl/README.md](docs/pl/README.md) |

| If you want to… | Read |
|---|---|
| Install / manage / doctor an instance | [docs/getting-started.md](docs/getting-started.md) |
| Understand the architecture (agent, state, roles) | [docs/architecture.md](docs/architecture.md) |
| Look up a REST/WS endpoint | [docs/api.md](docs/api.md) |
| Drive the admin dashboard | [docs/dashboard.md](docs/dashboard.md) |
| Answer language / i18n / "change language" | [docs/agent-and-language.md](docs/agent-and-language.md) |
| Deploy with profiles, GPU, plugin sidecars | [docs/deployment.md](docs/deployment.md) |
| Build or publish a plugin | [docs/plugins-api.md](docs/plugins-api.md) |
| Distribute plugins (npm marketplace, updates) | [docs/marketplace.md](docs/marketplace.md) |
| Control the home from the internet | [docs/hub.md](docs/hub.md) |
| Use the phone / web client | [docs/client.md](docs/client.md) |

Pre-built plugins, each with its own page:

| Plugin | What it does | Docs |
|---|---|---|
| `manage_light` | Voice-controlled room lighting | [docs/plugins/manage_light.md](docs/plugins/manage_light.md) |
| `esphome` | ESPHome device provisioning & browser flashing | [docs/plugins/esphome.md](docs/plugins/esphome.md) |
| `google_docs` | Agent writes into Google Docs / Sheets | [docs/plugins/google_docs.md](docs/plugins/google_docs.md) |
| `cameras` | RTSP object detection, clips, notifications | [docs/plugins/cameras.md](docs/plugins/cameras.md) |
| `ollama` | The assistant's internal local LLM | [docs/plugins/ollama.md](docs/plugins/ollama.md) |
| `orbit` | Place, local time, weather, alarms, birthdays, holidays | [docs/plugins/orbit.md](docs/plugins/orbit.md) |
| `backup` | Disaster-recovery zips of the whole home config (Google Drive default, FTP/S3), restore on a fresh instance | [docs/plugins/backup.md](docs/plugins/backup.md) |
| `obsidian` | Obsidian vault as the agent's knowledge base (obsidian-mcp-server bridge, versioning, carried in every backup) | [docs/plugins/obsidian.md](docs/plugins/obsidian.md) |

## Community

Questions, ideas and help — join the Discord server:
**[discord.gg/zBJf8uqpUc](https://discord.gg/zBJf8uqpUc)**

Package-level details: [server/README.md](server/README.md) ·
[server/dashboard/README.md](server/dashboard/README.md) ·
[client/README.md](client/README.md) · [hub/README.md](hub/README.md)
