# holai dashboard

Admin Dashboard SPA (see docs/dashboard.md) — Vite + Svelte 5 + Tailwind CSS v4 with
shadcn-style UI components.

## Screens

| Hash | Screen | Admin only |
|------|--------|-----------|
| `#/overview` | Service health, live event feed | — |
| `#/plugins` | Installed plugins: enable/disable, staged update with escalation-approval dialog, rollback | — |
| `#/plugins/:name` | Manifest viewer, migration status, per-plugin audit | — |
| `#/marketplace` | npm search + install (scope approval) / Updates tab | — |
| `#/voice` | Mic recording → `/api/v1/voice` → TTS playback → Agent decision viewer | — |
| `#/users` | Household profiles, roles, kid quiet hours / allow-list | ✔ |
| `#/ai` | Provider: mock / openai / ollama / llamacpp / anthropic (+ fallback) | ✔ |
| `#/env` | Env variables (write-only secrets) | ✔ |
| `#/audit` | Filterable audit log + CSV export | — |

## Develop

```
npm install
npm run dev     # http://localhost:5173 — proxies /api (incl. websockets) to the core on :8080
```

Start the core server first: `cd .. && npm start`.

## Build & serve from the core

```
npm run build   # outputs dist/
```

The core server (`../src/index.js`) automatically serves `dashboard/dist` at
`http://localhost:8080/admin` when the build exists.
