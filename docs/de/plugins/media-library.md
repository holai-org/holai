# Mediathek (Music Assistant)

Das Plugin `media_library` verbindet holai mit einem laufenden
[Music Assistant](https://music-assistant.io)-Server: Die Musikbibliothek
des Haushalts (lokale Dateien, Spotify, YouTube Music, Radio — was immer MA
als Quellen hat) wird über das Dashboard von holai und per Sprache
abspielbar („spiel etwas Jazz in der Küche"). Ein Sprachbefehl von einem
benannten Lautsprecher spielt standardmäßig auf DESSEN Player — nenne
einen anderen Raum, um anderswo zu spielen. Die Integration spricht die
**native JSON-API** von MA (`POST http://<ma-host>:8095/api`) — dieselbe
API, die die Home-Assistant-Integration benutzt, hier in plain Node —
daher ist auf der Music-Assistant-Seite kein MCP-Setup nötig.

| | |
|---|---|
| Tool | `media_library` (Rolle user) |
| Dashboard | Player mit Transport-Steuerung, gerade läuft, Bibliothekssuche, kürzlich gespielt, Link zum MA-Dashboard |
| Einstellungen | MA-URL, langlebiger Token (nur schreibbar), Standard-Player |
| Zustand | db-Zeilen `plugin-media-library-config` / `-default-player` — keine Dateien auf der Platte |
| Externer Dienst | Music-Assistant-Server (Docker `ghcr.io/music-assistant/server`, Web/API-Port **8095**) — degradiert brav, wenn er fehlt |

## Einrichtung (einmalig)

1. **Starte den Music-Assistant-Server** (einmal, nach dem Aktivieren des
   Plugins): das Plugin liefert einen optionalen compose-Sidecar mit
   (`server/plugins/media_library/docker-compose.yml`). Der Installer
   mergt ihn in den Haupt-Stack (`COMPOSE_FILE` in `.env` —
   compose-Autodiscovery der Plugins), aber er trägt ein compose-
   **Profil**, daher installiert ein pures `docker compose up -d` ihn
   NICHT. Starte ihn nur, wenn das media_library-Plugin aktiviert ist:

   ```
   docker compose --profile media-assistant up -d music-assistant
   ```

   Er startet ihn auf `http://localhost:8095` (Web-Dashboard + API) mit
   seinen Daten in `server/data/music-assistant/`. MA will das
   **Host-Networking** für die Player-Erkennung (mDNS/uPnP) — aktiviere
   in Docker Desktop „Host networking" in dessen Einstellungen; ohne es
   funktionieren Software-Player weiterhin, aber die Erkennung von
   AirPlay/Chromecast/Sonos nicht. Ebenso gut kannst du MA irgendwo
   anders laufen lassen — das Plugin braucht nur die URL.

2. **Lege einen langlebigen Token an** in Music Assistant: Settings →
   Profile → Long-lived access tokens → anlegen, kopieren.

3. **Konfiguriere das Plugin** (Dashboard → Media Library →
   Einstellungen): MA-URL (innerhalb des Containers standardmäßig
   `http://host.docker.internal:8095`, auf Bare Metal
   `http://127.0.0.1:8095`) und der Token. Der Token ist nur schreibbar —
   das Feld bleibt leer; ein leeres Feld zu speichern behält den
   hinterlegten. Wähle den **Standard-Player**, auf den die
   Sprachbefehle zielen sollen.

## Dashboard-Seite

- **Statuszeile** — Erreichbarkeitspunkt, die Adresse des MA-Servers und
  ein Knopf **Music Assistant öffnen**, der MAs eigenes Web-Dashboard
  öffnet (Abkürzung für maximale Integration; Bibliotheksverwaltung,
  Provider und MA-Einstellungen leben dort).
- **Player** — eine Zeile pro MA-Player: Name, Statuspunkt, was läuft
  (Titel · Künstler, Artwork), Transport-Knöpfe (play/pause, zurück,
  weiter, stop) und ein Lautstärkeregler. Gruppierte Player zeigen ihren
  Gruppennamen.
- **Suche** — eine Eingabe durchsucht die ganze Bibliothek (Tracks,
  Alben, Künstler, Playlists, Radio); jeder Treffer hat einen Play-Knopf,
  der ihn auf dem gewählten Player startet.
- **Kürzlich gespielt** — die letzten Dinge, die MA sich merkt, ein Tipp,
  um erneut zu spielen.

## Sprache / Agent

Das Tool `media_library` ist dem Agenten exponiert (Rolle user), sodass
Floskeln wie diese in jeder Sprache funktionieren, die holai spricht:

| sag | der Agent macht |
|---|---|
| „spiel <irgendwas>" / „spiel etwas Jazz in der Küche" | `play` — durchsucht die Bibliothek, spielt den besten Treffer auf dem Standard-Player (oder dem genannten) |
| „pausier die Musik" / „weiter" / „stop" | `pause` / `resume` / `stop` |
| „nächster Track" / „zurück" | `next` / `previous` |
| „setze Lautstärke auf 30" / „lauter" / „leiser" | `volume` (level / up / down) |
| „was läuft?" | `now` — aktueller Track und Player |
| „welche Lautsprecher gibt es?" | `players` — Liste mit Zuständen |
| „find <Song>" | `search` — listet Bibliotheks-Treffer, dann „spiel den zweiten" |

Aktionen: `play`, `pause`, `resume`, `play_pause`, `stop`, `next`,
`previous`, `volume`, `players`, `now`, `search`, `recent`, `status`.

## Verwendete API-Befehle

Alle Aufrufe sind `POST <ma-url>/api` mit `{message_id, command, args}`
und `Authorization: Bearer <token>` (vollständiger Befehlskatalog:
`http://<ma-host>:8095/api-docs`):

| Befehl | benutzt für |
|---|---|
| `players/all` | Player-Liste + Zustände (Dashboard, Tool) |
| `players/cmd/play_pause` · `pause` · `resume` · `stop` · `next` · `previous` | Transport |
| `players/cmd/volume_set` · `volume_up` · `volume_down` | Lautstärke (0–100) |
| `player_queues/play_media` | Medien starten (uri aus der Suche) in einer Queue |
| `player_queues/all` · `player_queues/items` | gerade läuft / Queue-Inhalte |
| `music/search` | Bibliothekssuche (`search_query`, `media_types`, `limit`) |
| `music/recently_played_items` | kürzlich gespielt |

Artwork wird über die Plugin-Route `GET …/artwork?u=…&token=…` als Proxy
ausgeliefert, weil `<img>`-Tags keinen Authorization-Header senden können.

## Hinweise

- Ist MA nicht erreichbar, zeigt die Statuszeile einen Offline-Punkt mit
  Hinweis, und das Tool antwortet mit einer umsetzbaren Nachricht — die
  Sprache funktioniert für alles andere weiter.
- Die holai-db speichert nur die obigen Konfigurationszeilen; MAs eigener
  Zustand (Bibliothek, Player, Queues) lebt komplett im Datenordner des
  MA-Servers.
- MA muss vom Core-Container aus erreichbar sein — im compose-Netz benutze
  `host.docker.internal:8095` (Docker Desktop) oder den MA-Containernamen
  / die Host-IP deines Setups.
