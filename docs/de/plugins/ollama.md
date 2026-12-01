# ollama — das lokale interne LLM des Assistenten

Ein fertig gebautes Plugin, das die größte Lücke der Keyword-Matcher-Ära
schließt: JEDE Anfrage, die keines der Tools bedienen kann („Wie wird das
Wetter?", Smalltalk, „erzähl mir was über X") wird von einem LOKALEN Modell
beantwortet statt mit der „Sorry, kein Tool"-Formel.

## Wie es läuft

- Das Plugin `server/plugins/ollama/` liefert seine eigene
  `docker-compose.yml` (Service `ollama-local`, Image ollama/ollama, Named
  Volume `ollama-local-data`) + eine parallele `docker-compose.gpu.yml`
  (GPU-Reservierung). Der Installer reiht sie in den Stack ein
  ([deployment.md](../deployment.md)) — kein Docker-Socket, keine
  Host-SDKs, nichts zusätzlich zu konfigurieren.
- Ein Bare-Metal-Core startet dieselbe Datei selbst
  (`docker compose -f plugins/ollama/docker-compose.yml up -d` über die
  Docker-CLI; der containerisierte Core spawnt niemals Docker).
- Modelle laden über die Ollama-API (Pull mit Fortschritt) und BLEIBEN im
  Volume — Restart/Update/Neuinstallation des Plugins lädt nie erneut
  (der State lebt in der zentralen DB via `ctx.sqlStore`, Modelle im Docker-Volume).
- URL-Discovery-Reihenfolge (die erste antwortende gewinnt, persistiert):
  persistierte URL → `OLLAMA_URL` (Env-Store / process env) →
  `http://ollama-local:11434` → `http://host.docker.internal:11434` →
  `http://localhost:11434`. Kein Server → degradiert mit einem exakten
  Starthinweis (Status-Endpunkt + Tool-Nachricht); die anderen Tools
  funktionieren weiter.

## Einrichtung

1. Installiere das Plugin (der Installer listet es; oder aktiviere es im
   Plugins-Screen).
2. Starte den Modell-Container: die Dashboard-Seite des Plugins bietet den
   Download-Fortschritt an; im Compose-Deployment führe einmalig
   `docker compose -f server/plugins/ollama/docker-compose.yml up -d` aus.
3. Das Standardmodell `qwen3:1.7b` installiert sich bei der ersten Frage
   automatisch.
4. Optional: schalte den AI-Provider auf Ollama um im AI-Provider-Screen,
   oder behalte den Provider und lasse das Tool nur ein befehlbares LLM
   sein.

## Admin-Seite (`#/pui/ollama`)

Status (genutzte URL, Standardmodell, Bereitschaft), das Modell-Menü
(installierte Modelle + Vorschläge + Standard), asynchrone
Modelldownloads mit Fortschritt (`ollama.pull`-Events; das UI pollt).

## Tool + Fallback

`POST /api/v1/tools/ollama`:

| action | args | Was |
|---|---|---|
| `ask` | `prompt` | den Prompt senden, die Modellantwort zurückgeben (die erste Frage installiert das Standardmodell automatisch) |
| `models` | — | installierte Modelle + Vorschläge + Standard |
| `install` | `model` | einen Download starten (asynchron; Progress-Events) |
| `set` | `model` | das Modell zum Standard machen (installiert automatisch, wenn fehlend) |

Modell-Wahl (ALLE installierbar; Menü beim Setup + auf der Admin-Seite):
`qwen3:1.7b` (Standard), `gemma3:1b`, `llama3.2:1b`, `llama3.2:3b`,
`qwen3:0.6b`, `tinyllama`, oder JEDES andere ollama.com-Tag. Ein
Sprach-Prompt geht mit jeder Anfrage mit („antworte in der Sprache, in der
der Nutzer schrieb") — das Modell entscheidet; TTS folgt der Frage-Sprache
(siehe [../agent-and-language.md](../agent-and-language.md)).

## Als Konversational-Fallback

Das Plugin exportiert `chat(text, ctx)` und registriert sich als FALLBACK:
die decide-Aufrufe des Agents erreichen es genau dann, wenn (a) der
Mock-Matcher kein Tool fand, oder (b) der konfigurierte LLM-Provider
warf. Die eigenen erfolgreichen Antworten eines ECHTEN Providers werden
nie ersetzt. Ist auch das Fallback-Modell down, bleibt die lokalisierte
„kein passendes Tool"-Formel als letzte Verteidigungslinie.

Ist das Plugin [orbit](orbit.md) installiert, bekommt der Fallback bei
jedem Zug ZUSÄTZLICH eine kompakte Fakten-Zeile (Heimatort, Ortszeit,
akuelles Wetter, nächste Feiertage, anstehende Geburtstage, gesetzte
Alarme) — 10 Minuten in orbit gecachet — und Fragen zu
Wetter/Zeit/Feiertagen werden damit aus echten Daten beantwortet, ohne
einen Tool-Hop.

## Testen

`server/tests/ollama.js` (Fake-Ollama-Server; install→ask→set + Agent
entscheidet). Die GPU/Docker-Compose-Integration validiert der Doctor
([../getting-started.md](../getting-started.md)) statt Unit-Tests.
