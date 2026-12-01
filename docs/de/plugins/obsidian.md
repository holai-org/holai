# obsidian — die Wissensbasis des Haushalts („zweites Gehirn")

Ein fertig gebautes Plugin, das einen **[Obsidian-Tresor](https://obsidian.md/)**
zum Langzeitgedächtnis der KI macht: Fakten, Rezepte, Garantien, Routinen,
Ideen — einfache Markdown-Notizen, die der Agent durchsuchen, lesen, erweitern
und ausdünnen kann. Die Familie arbeitet mit ihm in der **echten
Obsidian-App**; der Agent arbeitet über den **obsidian-mcp-server** daran,
und alles wird mit git versionisiert und von jedem Backup-Zip mitgetragen.

## Wo der Tresor liegt

Alle md-Dateien liegen im Datenordner des Plugins:

```text
<data>/plugin-data/obsidian/vault/     # ← der Obsidian-Tresor
```

- Die Änderungen des Agenten landen dort; jede Tresor-Änderung wird in ein
  lokales git-Repo im Tresor committed (`isomorphic-git`, Meldungen wie
  `agent: Remembered.md (append)` / `vault sync (file changes)`).
- Der Tresor ist eine Hülle, die Obsidian direkt öffnet — kein Import/Export,
  kein Sync-Dienst: Obsidian bearbeitet dieselben Dateien, die der Agent
  schreibt.
- Das Manifest deklariert `backup.include: ["vault"]`, daher packt das
  Format-3-Zip des backup-Plugins jede md-Datei
  ([plugins/backup.md](backup.md)). `.git` und node_modules werden nie
  gepackt — die Historie ist ein lokaler Sync-Komfort, das Zip ist die
  Katastrophenrettungs-Schicht.

## Wie die KI-Seite sich verbindet (drei Transporte)

Die schwere Arbeit macht `obsidian-mcp-server` — das Plugin implementiert
die Tresor-Logik nie selbst, es spricht das MCP-Protokoll mit ihm:

| Transport | wie | wann |
|---|---|---|
| `sidecar` (HTTP) | das Plugin liefert seine eigene `docker-compose.yml` mit, die das vorgebaute Image `ghcr.io/cyanheads/obsidian-mcp-server` laufen lässt (Service `obsidian-mcp`, Port 3010); der Core ruft `http://obsidian-mcp:3010/mcp` | Docker-Deployment (empfohlen — das Core-Image läuft Node 20, das MCP-Server-Image läuft in seiner eigenen Runtime) |
| `spawn` (stdio) | das Plugin startet den mitgelieferten obsidian-mcp-server als MCP-Kindprozess (braucht Node ≥ 24 auf dem HOST — ein Bare-Metal-Host mit `npm start` qualifiziert sich meist; der Docker-Core-Container nicht) | Bare Metal |
| `off` / Fallback | gar kein MCP — der Agent liest und schreibt die Markdown-Dateien direkt | immer als degradierter Modus verfügbar |

Mechanik:

- obsidian-mcp-server spricht mit deiner **Obsidian-App**, die das
  Community-Plugin **„Local REST API with MCP"** laufen haben muss. Der
  API-Schlüssel wird plugin-seitig gespeichert (in der UI nur schreibbar)
  oder über die Env-Variable `OBSIDIAN_API_KEY`.
- **Die Brücke erreicht die App über deren HTTPS-Port (27124)** — er ist
  immer an, nichts zusätzlich einzuschalten; das selbstsignierte Zertifikat
  wird akzeptiert, weil die Zertifikatsprüfung standardmäßig aus ist
  (`OBSIDIAN_VERIFY_SSL=false`, beim Sidecar wie beim gestarteten Server).
- **Loopback-Hinweis**: von innen des Docker-Cores ist `127.0.0.1` der
  Container selbst — das Plugin setzt die REST-URL im Docker-Deployment
  deshalb standardmäßig auf `https://host.docker.internal:27124` (Bare
  Metal behält `https://127.0.0.1:27124`). Dasselbe gilt für die
  `OBSIDIAN_BASE_URL` des Sidecars.
- Ist die Obsidian-App zu (oder der Sidecar down), übernimmt der
  Datei-Fallback automatisch: Suchen/Lesen/Schreiben/Anhängen/Auflisten/
  Tags funktionieren auf den plain-Dateien weiter. `status` vermerkt,
  welche Seite geantwortet hat (`via: mcp` vs. `via: file-fallback`).
- Zusätzliche Endpunkte/Werkzeuge des MCP-Servers (Frontmatter-OPs,
  Tags-Verwaltung, Latest-File-Introspektion) sind ebenfalls erreichbar,
  wenn der MCP-Server sie anbietet — die agentenseitige Oberfläche bleibt
  der kleine Enum unten.

## Einrichtung (Nutzerseite)

1. Installiere/aktiviere das Plugin. Der Tresor-Ordner existiert sofort
   (eine `Welcome.md` erklärt dieselben Schritte).
2. **Lege die Workspace-Verknüpfung an**: installiere Obsidian auf deinem
   Computer, öffne es, → *Datei → Ordner als Vault öffnen* → wähle den
   Tresor-Ordner auf dem PC, den die Plugin-Seite zeigt: im Docker-Deployment
   bindet die compose-Datei den Tresor bereits auf dem Host unter
   `<repo>/server/data/plugin-data/obsidian/vault` ein; ein Bare-Metal-Server
   liefert genau diesen Pfad nativ.
3. In Obsidian: *Einstellungen → Community-Plugins → Community-Plugins
   aktivieren → „Local REST API with MCP" installieren → aktivieren*, in
   den Einstellungen davon einen API-Schlüssel anlegen (der HTTPS-Port
   27124 ist immer an — nichts anderes einzuschalten).
4. Füge denselben Schlüssel auf der Plugin-Seite ein (Abschnitt Brücke) oder
   setze `OBSIDIAN_API_KEY` unter *Dashboard → Settings → Env variables*.
   Wähle den Transport und drücke **Verbindung testen**.

Der Docker-Bind-Mount ist ab Werk in der `docker-compose.yml` (eine Zeile
am `core`-Service, wie das Media-Volume der Kameras) — kein manuelles
Editieren nötig:

```yaml
services:
  core:
    volumes:
      - ./server/data/plugin-data/obsidian/vault:/app/data/plugin-data/obsidian/vault
```

## Admin-Seite (`#/pui/obsidian`)

- Status: Notizanzahl, Tresor-Größe, der auf dem PC in Obsidian zu öffnende
  Ordner und der serverseitige Tresor-Pfad, Brücken-Zustand (erreichbar /
  nicht erreichbar / nur Datei-Fallback).
- Bridge-Einstellungen: Transport (`sidecar` / `spawn` / `off`), MCP-URL,
  Local-REST-API-URL (spawn-Modus), API-Schlüssel (nur schreibbar),
  Auto-Commit an/aus, Knopf **Verbindung testen**.
- Git: Sync-Zustand, **Jetzt committen** (Meldungsfeld), Historienliste
  (Hash, Zeit, Autor, Meldung).

## Tool-Aktionen (`POST /api/v1/tools/obsidian`)

| action | args | Was |
|---|---|---|
| `search` | `query`, `limit` | passende Notizen finden (Ausschnitte; Haupteinstiegspunkt des Agenten) |
| `read` | `path` | das Markdown einer Notiz |
| `write` | `path`, `content` | eine Notiz anlegen oder vollständig ersetzen |
| `append` | `path`, `content`, `heading?` | Text am Ende (oder unter einer Überschrift) anhängen; fehlende Notiz → wird angelegt |
| `list` | `path?` | Notizen und Ordner unter einem Pfad |
| `tags` | `limit` | Tresor-Tags nach Häufigkeit |
| `delete` | `path`, `confirm=true` | eine Notiz entfernen (ohne `confirm` verweigert) |
| `history` | `limit` | aktuelle git-Commits des Tresors |
| `status` | — | Tresor-Statistik + welche Seite geantwortet hat |

Die agentenseitige Manifest-Beschreibung lenkt die Haushalts-KI hierher für
„merke dir, dass …", „was wissen wir über …" — mit dem lokalen
Ollama-Fallback bekommt das kleine Modell so ein durchsuchbares
Langzeitgedächtnis.
Die [Diktat](../api.md)-Funktion nutzt die Aktion `append` serverseitig: der Text einer langen Sprachaufnahme wird an eine Notiz angehängt (Standard `Dictation.md`), wenn der Nutzer in den Vault diktiert.

## Fehlersuche

- **„Brücke nicht erreichbar"** — die Obsidian-App ist zu, Local REST API with MCP
  ist deaktiviert, der Schlüssel ist ein anderer oder der Sidecar ist dem
  Stack nicht beigetreten: `curl -k https://<host>:27124/` vom Server-Host
  zeigt, ob die App antwortet; `docker compose ps obsidian-mcp` den
  Sidecar. Das Tool arbeitet unterdessen im Datei-Modus weiter.
- **`fetch failed` auf einer `127.0.0.1`-URL** — von innen eines
  Containers wurde eine Loopback-URL benutzt, wo `127.0.0.1` der Container
  selbst ist. Die REST-URL muss `https://host.docker.internal:27124` sein
  (das Plugin setzt sie im Docker-Deployment standardmäßig so; Bare Metal
  behält die Loopback).
- **spawn scheitert** — der Host läuft mit Node < 24 (der mitgelieferte
  obsidian-mcp-server verlangt ≥ 24): nutze den Sidecar-Transport oder
  stelle den Modus auf `off`.
- **Notizen in Obsidian nicht sichtbar** — die Desktop-App hat einen
  ANDEREN Ordner als Vault geöffnet. Der Tresor-Pfad muss exakt der auf
  der Plugin-Seite sein.
- **Wiederherstellung hat eine Notiz gewischt** — prüfe zuerst die
  git-Historie auf der Plugin-Seite; das Backup-Zip stellt den ganzen
  Tresor zum Stand der Sicherung wieder her, Notizen, die danach bearbeitet
  wurden, leben in der lokalen git-Historie weiter.
