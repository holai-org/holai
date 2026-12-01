# holai server

Node.js core server for HomeLite ai (holai) — implements docs/architecture.md: voice pipeline
(STT → Agent → Tool → TTS), plugin engine with permissions, staged updates with
migrations and rollback, npm marketplace, audit log and a WebSocket event bus.
Home identity (name + color) is stored in a SQLite database in the server root
(`holai.db`, `DB_PATH` to override; better-sqlite3 with a `node:sqlite` fallback).

## Quickstart

```
cd server
npm install
npm start          # or: npm run dev
```

- API base: `http://localhost:8080/api/v1`
- Dashboard: `http://localhost:8080/admin` — build it first: `cd dashboard && npm install && npm run build`
  (or run the dashboard in dev mode: `cd dashboard && npm run dev`)
- Default login: `admin` / `admin` (change it via `PUT /api/v1/users/:id`)

## Configuration (environment variables)

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8080` | HTTP port |
| `JWT_SECRET` | dev value | **Set this in production** |
| `DB_PATH` | `<server root>/holai.db` | SQLite database (config table) |
| `STT_URL` | `http://localhost:5001` | faster-whisper (Speaches) base URL |
| `STT_MODEL` | `Systran/faster-whisper-small` | whisper model id (must be installed in the STT service) |
| `STT_ASR_PATH` | `/asr` | transcription path (multipart field `audio_file`) |
| `TTS_URL` | `http://localhost:5002` | piper base URL |
| `TTS_TTS_PATH` | `/` | synthesis path (JSON `{ "text": … }` → `audio/wav`) |
| `NPM_REGISTRY` | `https://registry.npmjs.org` | plugin marketplace registry |
| `TOOL_TIMEOUT_MS` | `10000` | per-plugin execution timeout |

Plugin env variables (e.g. `LIGHTS_CLI`) are managed via `PUT /api/v1/settings/env`
and are injected into the plugin context (`ctx.env`).

## Multi-language

faster-whisper auto-detects the language of each recording: the pipeline
reports the detected `language` code in the response of
`POST /voice` and `POST /chat` (the latter also accepts an explicit `language`
body field). The spoken answer is produced with a per-language piper voice:

1. Map languages to piper voices — `PUT /api/v1/settings/speech`:
   `{ "sttLanguage": "auto", "ttsVoices": { "en": "en_US-lessac-medium", "de": "de_DE-thorsten-medium" } }`
   (also editable in the dashboard: AI provider → "Speech (multi-language)").
2. The piper container needs the voice models present (e.g. mount a models
   dir and start with `--model en_US-lessac-medium`) and must accept the
   `?voice=` parameter to switch models.
3. Unknown/unmapped languages fall back to the piper startup voice.


## API overview

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| POST | `/auth/login` | — | JWT login |
| GET | `/health` | — | core + STT + TTS status |
| POST | `/voice` | any | wav upload → `{ transcript, tool, args, result, audioId }` |
| POST | `/chat` | any | text chat: JSON `{ text, language? }` or multipart `text` + `media` (photo/video attachment → stored, audited, Agent context notes it) |
| POST | `/media` | any | standalone upload of a chat attachment (multipart `file`) → `{ id, kind, mime, url }` |
| GET | `/media/:id` | any | previously uploaded media |
| GET/PUT | `/relay/status`, `/relay/config` | admin | remote access hub session (URL / enabled / status / QR string); `POST /relay/rotate` re-pairs |
| GET | `/audio/:id` | any | TTS wav by id |
| GET | `/tools` | any | tools visible to the current user |
| POST | `/tools/:name` | per-plugin | direct tool invocation |
| GET | `/plugins` | any | installed plugins |
| GET | `/plugins/updates` | any | installed vs npm latest |
| POST | `/plugins/install` | `plugins:install` | `{ package, version?, approveScopes? }` |
| POST | `/plugins/:name/apply-update` | `plugins:update` | staged update (approveScopes for scope escalation) |
| POST | `/plugins/:name/rollback` | `plugins:update` | revert to previous version |
| POST | `/plugins/:name/enable|disable` | `plugins:update` | register/unregister tool |
| DELETE | `/plugins/:name` | `plugins:remove` | uninstall (state kept) |
| GET | `/registry/search?q=…` | `plugins:install` | npm marketplace search |
| GET/PUT | `/settings/ai-provider` | `settings:ai-provider` | mock/openai/ollama/llamacpp/anthropic |
| GET/PUT | `/settings/home` | any / `settings:home` | home identity `{name, color}` (color random by default) |
| GET/PUT | `/settings/speech` | `settings:speech` | STT language (`auto` / fixed code) + language→piper-voice map |
| GET/PUT | `/settings/env` | `env:read`/`env:write` | env vars (values never returned) |
| GET/POST/PUT/DELETE | `/users…` | `users:manage` | household profiles & roles |
| GET | `/audit` | `audit:read` | audit log |
| WS | `/api/v1/events?token=JWT` | any | live events (tool.call, update.progress, …) |

## Roles & scopes

Roles: `kid < guest < user < admin`. Plugins declare `permissions: { scopes, minRole }`
in `manifest.json`; the agent only sees tools allowed for the caller's role and
`PluginManager.callTool()` re-checks scopes at execution time. Scope strings follow
`<domain>:<resource>:<action>` with wildcards (`devices:*`, `*`).

## Plugin development & publishing

See `../docs/plugins-api.md` and `../docs/marketplace.md`. A plugin is a folder with `manifest.json` + `index.js`
(+ optional `migrations/`). To distribute via npm: name the package
`@holai/plugin-<name>` or `holai-plugin-<name>`, add `"keywords": ["holai-plugin"]`
to its `package.json`, keep the npm version in sync with the manifest version, and
the package contents equal the plugin folder. Installed state is tracked in the
`plugins-lock` row of `holai.db`; previous versions are kept under
`server/plugins/.versions/`. Updates run `staging → validate → migrate → swap →
health check` with automatic rollback.
