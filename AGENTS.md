# AGENTS.md — holai (HomeLite ai)

Voice-first smart home ecosystem in four packages. `docs/` is the
authoritative documentation (entry point `docs/README.md`): when the user
asks for a feature, update the relevant doc page(s) first, then implement to
match them.

- `server/` — Node.js core (Express, CommonJS). Entry `src/index.js`.
- `server/dashboard/` — admin SPA (Vite + Svelte 5 runes + Tailwind v4, ESM `"type": "module"`).
- `client/` — Flutter app (phones + web). Flutter SDK (3.47.x) and the Android SDK are **not on the bash PATH** — the SDK locations are machine-specific: extend PATH for the session with the SDK's `bin` dir (`export PATH="$PATH:<flutter-sdk>/bin"`; find the installs with `where flutter` / `where docker`). `flutter analyze`/`flutter build apk --debug` are runnable here; device `flutter run` is the user's. Build times: cold-block first builds take ~30 min on this slow disk (warm builds ~1-2 min). The Gradle config was manually migrated to the current Flutter template (settings/plugins DSL, Gradle 9.3.1 + AGP 9.1 + Kotlin 2.4, Java 17) because a Java 21 toolchain broke the old 2024-era Gradle 7.5 setup; `kotlin.incremental=false` in `client/android/gradle.properties` is load-bearing (incremental kotlin caches fail to lock on this machine — after aborted builds run `./gradlew --stop` in `client/android` (`gradlew.bat` on Windows) and delete `client/build`).
- Client i18n: `client/lib/i18n.dart` holds the seven-language string tables
  (`en,de,es,pl,ru,fr,nl`), picked in the client settings screen (default =
  system locale when supported). User-visible client strings go through
  `t('key')`; the app is portrait-locked (`SystemChrome` in `main.dart`).
- Chat state: client sessions (`ChatSession` in `lib/state/app.dart`, per
  house, capped 40 sessions × 200 turns via SharedPreferences) — legacy flat
  `chat_history` is migrated once on startup. `POST /chat` carries the open
  session's turns as `history` (AI context); `POST /tts {text, language?}`
  returns wav bytes (long-press playback; markdown is stripped server-side).

Doc map (update-the-page-first rule):

| Topic | Page |
|---|---|
| Install / installer / hardware tuning / doctor | `docs/getting-started.md` |
| Architecture, state, roles & scopes | `docs/architecture.md` |
| Agent providers, i18n, language command | `docs/agent-and-language.md` |
| REST / WS endpoints | `docs/api.md` |
| Admin dashboard screens + dashboard i18n | `docs/dashboard.md` |
| Compose layout, profiles, plugin sidecars | `docs/deployment.md` |
| Plugin dev contract (manifest, ctx, routes, UI) | `docs/plugins-api.md` |
| npm marketplace, updates, migrations | `docs/marketplace.md` |
| Core software updates, channels, rollback | `docs/deployment.md` → "Software updates & rollback" (`updater/holai-updater.sh`, `server/src/core/updates.js`, tests `server/tests/updates.js`) |
| Remote access hub | `docs/hub.md` |
| Flutter client | `docs/client.md` |
| Smart speaker bridge (RPi + ReSpeaker, `speaker/`) | `docs/speaker.md` |
| Pre-built plugins | `docs/plugins/<name>.md` |

## Running / verification

- Deployment: `docker compose up -d --build` (the whole stack runs in Docker
  — media/db/plugin data live in Docker volumes / bind mounts, NOT on the
  host tree; the whole system runs in Docker on this machine).
- Bare metal alternative: `cd server && npm install && npm start` (or `npm run dev` for `node --watch`). Listens on `:8080`, API base `/api/v1`.
- Dashboard changes are NOT live until rebuilt: `cd server/dashboard && npm run build`. The server serves `dashboard/dist/` at `/admin` and logs "not built" if it's missing. Vite dev mode proxies `/api` (+WS) to `:8080`.
- Plugin changes are bind-mounted — a plain container restart loads them;
  `server/src/…` and the cameras worker need an image rebuild
  (`docker compose up -d --build core|cameras-worker`).
- Verify by starting the server and curling endpoints
  (`POST /auth/login` default `admin`/`admin` → Bearer token → call the changed route);
  `server/tests/*` are runnable node scripts (python worker: compile-check plus
  functional tests inside the running container).

## State & data — do not confuse the storage layers

- SQLite `holai.db` lives in the **data dir** (`server/data/holai.db` default;
  Docker sets `DB_PATH=/app/data/holai.db`), WAL mode. It is the ONLY
  persistent state layer (see `docs/architecture.md`): table `store` holds users, settings
  (aiProvider, speech), env variables, plugins-lock and plugin enable/disable (see
  `src/core/sqlStore.js` + `src/core/audit.js`); the `config` table holds
  `home_name` / `home_color`. Edited via the `/settings/*`, `/users` routes — never
  hand-edit while a server is running. No JSON fallback/migration files exist.
  A legacy root `server/holai.db` is auto-moved into the data dir on startup
  (only when `DB_PATH` is NOT explicitly set). A `holai.db.pending` file is a
  staged restore of the backup plugin — the core consumes it at the next start.
- `server/data/` holds the db, media (`audio/`, `media/`) and per-plugin data dirs
  (inside the `core-data` Docker volume in the container deployment — the cameras
  media volume is bind-mounted to the host for native access). Per-plugin data
  dirs are runtime artifacts only — ALL plugin config state lives in the db via
  `ctx.sqlStore` (key `plugin-<name>-<sub>`); each plugin still imports legacy
  JSON files from its data dir on first read when the store is empty.
- Deleting test residue: stop the server, then remove `data/holai.db` plus its `-wal`/`-shm`
  sidecars. A fresh instance regenerates a random home color and default admin.
- Sandbox bare-metal tests: `cd server && PORT=<alt> DATA_DIR=<tmp> DB_PATH=<tmp>/holai.db JWT_SECRET=x node src/index.js`
  (better-sqlite3 may fall back to `node:sqlite` — the backup plugin's snapshot has a fallback path for that).
- Plugin state: the `plugins-lock` row in the db + `.versions/`, `.staging/` under
  `server/plugins/`. Installed plugins
  are folders with `manifest.json` + `index.js` (+ optional `migrations/`), e.g. `manage_light`.

## External services (usually absent locally — degrade, don't fail)

- STT = faster-whisper container (`STT_URL`), TTS = piper (`TTS_URL`).
  Without them, `POST /voice` returns 502 with the service URL — that is correct behavior, not a bug.
  `POST /chat` works standalone (TTS failure only drops `audioId`).
- Duplex: voice pipeline = STT → Agent (`src/services/agent.js`, mock provider default) → plugin tool → TTS.
  `/voice` takes multipart field **`audio`** (wav 16 kHz mono PCM); `/chat` takes `{text, language?}`.

## Conventions that differ from framework defaults

- Adding a route: route files export factories taking injected deps, e.g.
  `module.exports = function routes({ pluginManager, agent, settingsStore })` — you must also wire
  the deps in `src/index.js`.
- Auth: wrap handlers with `authenticate` + `requireScope('<scope>')` from `src/middleware/auth.js`;
  roles are `kid < guest < user < admin`, scopes are `<domain>:<resource>:<action>` with wildcards.
  Throw `HttpError` from `src/core/HttpError.js` (status codes propagate); raw errors become 500.
- Dashboard: Svelte **runes** (`$state`, `$derived`) — not legacy `let` reactivity; shadcn-style
  components in `src/lib/ui/*.svelte`; all HTTP via `src/lib/api.ts` (JWT from the auth store).
- Svelte gotcha: JSX-style `\"` escapes are invalid in markup attributes — pass strings as JS
  expressions (`description={'say "auto"'}`) or use different quotes.
- UI strings for every user-visible feature are translated in all seven language
  files (`en,de,es,pl,ru,fr,nl`) — plugin pages via `ui/i18n/*.json`, dashboard via
  `src/lib/i18n.ts` pages.
- Code comments explain the code only — no references to documentation
  paragraphs; docs cross-link by filename instead.

## Shell quirks (machine-specific notes; here that means Windows)

- PowerShell 5.1 (Windows) has **no** `Invoke-RestMethod -Form` — test
  `POST /voice` with curl: `curl -F "audio=@file.wav;type=audio/wav" -H "Authorization: Bearer ..."`
- `npm install` may raise PowerShell `NativeCommandError` from stderr warnings; the install still succeeds.
- Reading multipart results: `curl -s -o file -w "HTTP %{http_code}"` (PowerShell mangles `-w` output).
- Under git-bash on Windows, `curl -o nul` creates a REAL file named `nul` — use
  `/dev/null` in bash-run commands; device-named junk is hard to delete
  (needs the `\\?\` path form).
- Docker CLI is NOT on bash PATH — extend PATH for the session with the
  Docker Desktop CLI dir (`export PATH="$PATH:<docker-cli-dir>"`, find it with
  `where docker`). The
  compose plugin is missing there (`docker compose` fails "unknown shorthand
  flag") — use the standalone `docker-compose` binary instead. `exec` args that
  look like container paths get mangled by git-bash — set `MSYS_NO_PATHCONV=1`
  (also note: a dead cwd in the persistent shell makes redirects silently fail;
  after `rm -rf` of a former cwd, cd somewhere real first).
