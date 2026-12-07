# API-Referenz

Basis-URL: `/api/v1` (Port 8080, derselbe Host wie das Dashboard). Alle
Routen außer `/auth/login` und `/health` verlangen `Authorization: Bearer
<JWT>`; die Scope-Durchsetzung folgt [architecture.md](architecture.md).

## Auth & Health

| Methode | Pfad | Scope | Beschreibung |
|--------|------|-------|-------------|
| POST | `/auth/login` | öffentlich | `{username, password, remember?}` → `{token, user}` (JWT, eingebettete Rolle) |
| POST | `/auth/guest` | öffentlich | Passwortlose Gast-Session (am wenigsten privilegierte Rolle); akzeptiert dasselbe `remember`-Flag |
| GET | `/health` | öffentlich | Status von Core + STT + TTS + Plugins |

Standardmäßig läuft der ausgestellte JWT nach `JWT_TTL` (12 h) ab. Die
Übergabe von `"remember": true` stellt stattdessen einen langlebigen
Token aus (`JWT_LONG_TTL`, Standard 90 Tage), damit mobile Clients die
Session über App-Neustarts hinweg behalten — sie speichern ihn bereits
lokal und nutzen ihn über `/auth/me` wieder. Der Token ist in sich
geschlossen: Eine Rollen-/Passwortänderung greift erst bei der neuen
Anmeldung, und alle zuvor ausgestellten Tokens werden durch das
Rotieren von `JWT_SECRET` auf einmal ungültig.

## Voice & Ausführung

| Methode | Pfad | Scope | Beschreibung |
|--------|------|-------|-------------|
| POST | `/voice` | jede authentifizierte | Multipart-`.wav` (16 kHz PCM), Feld **`audio`** — die volle Pipeline STT → Agent → Tool → TTS; optionales Multipart-Feld `history` (`JSON-String von [{mine, text}]`, wie bei `/chat`), damit der Assistent den Dialog in der Voice-Pipeline behält; ohne ihn liefert das rollierende pro-Nutzer-Gedächtnis des Core den Kontext. Liefert JSON + `audioId` |
| POST | `/chat` | jede authentifizierte | Textvariante: JSON `{text, language?, history?}` **oder** multipart mit `text` + einer angehängten `media`-Datei (Foto/Video). `history` ist der aktuelle Gesprächskontext (`[{mine, text}, …]`, letzte ~20 Runden), den Clients mitsenden, damit der Agent die laufende Unterhaltung sieht und nicht nur die aktuelle Nachricht. Angehängte Medien werden gespeichert, auditiert und dem Agent als Teil des Nachrichtenkontexts gezeigt |
| POST | `/tts` | jede authentifizierte | `{text, language?}` — synthetisiert beliebigen clientseitigen Text über die Piper-Pipeline; liefert `audio/wav`-Bytes. Die Stimme wird genauso gewählt wie für gespeicherte Antworten (Map pro Sprache über `/settings/speech`); ohne TTS-Container → 502. Markdown-Hervorhebung in `text` wird aus der gesprochenen Version entfernt, wie bei Antworten |
| POST | `/tools/:name` | Scopes pro Plugin | Direkter Tool-Aufruf ohne Voice; Args werden gegen die `parameters` des Manifests validiert |
| GET | `/tools` | jede authentifizierte | Tools, die dem *aktuellen Nutzer* zur Verfügung stehen (bereits nach Rolle gefiltert) |
| GET | `/audio/:id` | jede authentifizierte | Holt eine generierte TTS-Antwort per ID |
| POST | `/media` | jede authentifizierte | Eigenständiger Upload eines Chat-Anhangs (multipart `file`, ≤ 25 MB) — liefert `{id, kind, mime, size, url}` |
| GET | `/media/:id` | jede authentifizierte | Zuvor hochgeladenes Medium |
| POST | `/notify` | jede authentifizierte | `{title, body, audioId?}` — veröffentlicht eine In-App-Benachrichtigung (Phone-Push, wenn remote) |
| POST | `/dictation` | jede authentifizierte | Ein wav-Chunk eines **langen Diktats** — Minuten- bis stundenlange Sprachaufnahme, die als DATEN geliefert wird, nie als Befehl. Multipart `audio` (wav-Chunk) oder JSON `{id, audioBase64, target, doc, final}` (der Hub-Tunnel-Weg). Felder: `id` (Sitzungs-id, clientgeneriert), `target` (`message` \| `docs` \| `obsidian` — gilt beim ERSTEN Chunk), `doc` (Dokument-/Notizname, optional), `final` (`1` am letzten Chunk; ein Final ohne Audio finalisiert das Transkript wie es ist). Jeder Chunk wird sofort transkribiert (faster-whisper pro Chunk hält die Latenz flach; die im ersten Chunk erkannte Sprache pinnt den Hinweis für die restlichen); eine Antwort mit `final: true` trägt `{text, minutes, chars, reply, confirmAudioId, audioId, delivered}` — `audioId` ist ein `/media/:id`-Eintrag mit der ZUSAMMENGEFÜGTEM Aufnahme (Ziel message), `confirmAudioId` eine kurze gesprochene Bestätigung. Sitzungen leben unter `data/dictation/<id>/` und überleben einen Core-Neustart; die harte Grenze ist 2 h (die Sitzung finalisiert am Limit selbst) |
| GET | `/dictation/:id` | jede authentifizierte | Sitzungsstatus: `{id, target, doc, language, seconds, chars, final, text}` — das Transkript bis jetzt |

Ein fertiges Diktat wird an alle Clients als **`dictation`-Ereignis**
gesendet (`{by, id, minutes, chars, target, doc, audioId, text (erste
4000 Zeichen), truncated}`) — andere Geräte rendern es als Feed-Karte;
das vollständige Transkript bleibt über `GET /dictation/:id` abrufbar.
Zustellziele: `message` → Feed-Karte plus komplette Aufnahme
(Media-Eintrag); `docs` → der Text geht durch das
[google_docs](plugins/google_docs.md)-Werkzeug (datierter Block oben im
Dokument, Standardtitel "holai notes"); `obsidian` → der Text wird an
eine Notiz angehängt (Standard `Dictation.md`) über das
[obsidian](plugins/obsidian.md)-Werkzeug. Ist das Ziel-Plugin nicht
installiert/verbunden, degradiert das Diktat ehrlich zu einer
Nachrichten-Karte.

Die `/voice`-Pipeline trägt auch den DIKTAT-START: Phrasen wie "dictation",
„Diktat", "dictation to my document" greifen VOR dem Agenten und antworten
mit `tool: "dictation"`, `args: {action: "start", target}` (gesprochene
Bestätigung) — daraufhin geht die Lautsprecher-Brücke in ihren
Langaufnahme-Zustand; das Weckwort (Lautsprecher) oder der Stopp-Button
(Client) BEENDET das Diktat.

Beispielantwort von `/voice`:

```json
{
  "transcript": "turn off the lights in the kitchen",
  "tool": "manage_light",
  "args": { "room": "kitchen", "action": "off" },
  "result": { "success": true, "message": "The lighting in the kitchen is off." },
  "audioId": "resp_ab12cd"
}
```

Ohne erreichbare STT-/TTS-Container liefert `/voice` 502 mit der
Service-URL — das ist das beabsichtigte Degrade, kein Bug; `/chat` arbeitet
eigenständig (ein TTS-Fehler kostet nur `audioId`).

## Plugins

| Methode | Pfad | Scope | Beschreibung |
|--------|------|-------|-------------|
| GET | `/plugins` | jede authentifizierte | Installierte Plugins: Version, Aktiviert-Zustand, garantierte Scopes, `minRole` |
| GET | `/plugins/:name/manifest` | jede authentifizierte | Raw-`manifest.json` |
| POST | `/plugins/:name/enable` | `plugins:update` | Registriert das Tool beim Agent |
| POST | `/plugins/:name/disable` | `plugins:update` | entfernt die Registrierung des Tools, Instanz entladen |
| POST | `/plugins/install` | `plugins:install` | npm-Paket (name/version) → gestaffelte Installation; unverifizierte Pakete (nicht im @holai-org-Scope, nicht auf der Freigabeliste) verlangen `acknowledgeRisk: true` (docs/marketplace.md „Plugin-Verifizierung & Vertrauen“) |
| POST | `/plugins/:name/apply-update` | `plugins:update` | Läuft validate → migrate → swap → health check; liefert die Permission-Diff, wenn eine Admin-Freigabe nötig ist |
| POST | `/plugins/:name/rollback` | `plugins:update` | Stellt die vorherige Version wieder her |
| GET | `/plugins/:name/migrations` | jede authentifizierte | Liste angewendeter / ausstehender Migrationen |
| GET | `/plugins/updates` | jede authentifizierte | Installierte vs. neueste Versionen für verriegelte Pakete |
| DELETE | `/plugins/:name` | `plugins:remove` | Deinstallieren (State bleibt für Neuinstallation) |
| * | `/plugins/<plugin>/<path>` | Rolle/Scope pro Route | Eigene HTTP-Routen des Plugins — der Vertrag steht in [plugins-api.md](plugins-api.md) |

Plugin-UI-Seiten werden (statisch) unter `GET /plugins-ui/<plugin>/<path>`
ausgeliefert; sie authentifizieren sich mit dem Dashboard-Token über die API
oben.

## Einstellungen, Nutzer, Audit, Registry

| Methode | Pfad | Scope | Beschreibung |
|--------|------|-------|-------------|
| GET/PUT | `/settings/ai-provider` | `settings:ai-provider` | Provider, Modell, Temperature, Fallback |
| GET/PUT | `/settings/env` | `env:read` / `env:write` | Env-Variablen; Secrets sind write-only und in GET maskiert |
| GET/POST | `/users` | `users:manage` | Haushaltsprofile, Rollen, kid-Beschränkungen, Voice-Enrollment |
| GET | `/audit` | `audit:read` | Abfragbares Log (filterbar nach Nutzer, Tool, Datumsbereich von/bis; Paginierung über `limit` + `offset`).Der Tool-Filter schließt standardmäßig ein; `toolExclude=1` lässt stattdessen die Einträge des Tools weg. Jede Zeile trägt auch die Antwort: Tool-Ergebnis, Agenten-Antwort, JSON-Körper einer Plugin-Route |
| GET/PUT | `/events/priorities` | `settings:events` | Ereignis-Prioritätsregeln (Dashboard → Ereignis-Prioritäten): eine Regel passt auf Typ, Quelle und/oder Textfragment und weist `moderate` oder `alarm` zu; der erste Treffer gewinnt, ohne Regel gilt `normal` |
| GET | `/events/recent` | `settings:events` | Die letzten ~200 veröffentlichten Ereignisse (Ring, seit Neustart) — die „Vergangenes markieren“-Liste des Regel-Editors |
| GET | `/events/alarms?since=ISO` | jeder authentifizierte |  — von Thin Clients gepollt (der Lautsprecher spricht ALARME laut); `deep=1` liest zusätzlich die persistente Audit-Historie für den Nachhol-Abruf eines Telefons nach Offline-Zeit |
| GET | `/consent/pending` | jeder authentifizierte | Offene KI-Berechtigungsanfragen ([architecture.md](architecture.md) „KI-Berechtigungen & Consent“) — eigene; der Admin sieht alle. Antwort `{requests: [{id, userId, username, kind, key, name, at}]}` |
| POST | `/consent/respond` | Besitzer oder Admin | `{id, allow, always?}` beantwortet eine offene Anfrage; `always:true` hebt den Modus des Subjekts auf `allow`. Fehler: 403 (nicht Besitzer), 404 (schon beantwortet/abgelaufen) |
| GET/PUT | `/permissions/:userId` | `settings:ai-permissions` | KI-Berechtigungsmodi pro Benutzer: `{provider, tool, device, scenario}`-Maps mit `allow/ask/deny` (Standard `ask`); das PUT nimmt `{kind, key, mode}` |
| GET | `/permissions/catalog` | `settings:ai-permissions` | Was überhaupt erlaubt werden kann: externe Provider + die `control`-Aktionen jedes Tools; Geräteschlüssel liefert `GET /plugins/tuya/devices` |
| POST | `/stt` | jeder authentifizierte | Nackt-Transkription: multipart `audio` (wav 16 kHz PCM) → `{text, language}` — die gesprochenen Consent-Antworten des Lautsprechers; ohne Agent und Tools |
| GET | `/registry/search?q=` | `plugins:install` | Suche im npm-Marketplace |
| GET | `/registry/:pkg` | `plugins:install` | Paketdetails + Manifest-Vorschau + Scopes + `trust` (offiziell/geprüft/unverifiziert) |
| GET | `/updates` | jeder authentifizierte | Software-Update-Zustand des Cores: aktuelle Version, Kanal, neuestes Release des Kanals, `updateAvailable`, vorgemerkte Anfrage, Live-Status des Updaters, Verlauf (docs/deployment.md „Software-Updates & Rollback“) |
| POST | `/updates/check` | jeder authentifizierte | GitHub-Releases jetzt erzwingen (Feed-Cache 10 min; `HOLO_GH_API` ersetzt die API-Basis — für Tests/Forks) |
| PUT | `/updates/channel` | `settings:updates` | `{channel: stable\|unstable, repo?: owner/name}` — der Kanal entscheidet, ob Prereleases zählen |
| POST | `/updates/apply` | `settings:updates` | `{version?}` (Standard: das neueste Release des Kanals) — DB-Schnappschuss → vorgemerkte Anfrage an den Host-Updater; nur Docker-Modus (sonst 409 mit den manuellen Befehlen) |
| POST | `/updates/rollback` | `settings:updates` | `{version?}` (Standard: die vorherige Version) — stellt dieselbe Rollback-Anfrage (vorheriges Image + DB-Schnappschuss von vor dem Update) |

**WebSocket** `ws://…/api/v1/events` — pushes Live-Events an das Dashboard:
Plugin-State geändert, Update-Fortschritt, Migrationsschritte, Fehler,
eingehende Befehle, `speech.language`-Wechsel. Remote-Telefone erhalten
dieselben Events als `push`-Frames durch den Hub (siehe
[hub.md](hub.md)). Jedes Ereignis trägt eine `priority`, wenn eine Regel passt (`moderate`/`alarm` — siehe `/events/priorities`).
Das KI-Berechtigungstor veröffentlicht `consent.request` (ein Dialog in der App / eine gesprochene Frage am Lautsprecher) und `consent.done` (die Antwort oder der Timeout) für jeden kontrollierten Aufruf — siehe docs/architecture.md.

## Machine-Tokens (Plugin → Core / Sidecar-Auth)

`ctx.token(ttl='10m')` prägt ein kurzlebiges JWT mit Admin-Rolle und
`sub: plugin-<name>` — die Standard-Authentifizierung zwischen einem Plugin,
der Core-API und seinen eigenen Worker-Containern. Cameras-worker ist der
Referenznutzer: Worker → Core-Ingest-Aufrufe tragen ein selbst geprägtes
Machine-JWT; Widerruf = `JWT_SECRET` rotieren.
