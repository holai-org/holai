# Architektur

## AI Agent & Tools-Muster

Der Systemkern agiert als **Agent**; Plugins dienen als **Tools**, die die AI
dynamisch aufrufen kann. Jedes Plugin registriert sich mit einer präzisen
JSON-Beschreibung seiner Fähigkeiten; der Agent gleicht die Anfrage mit den
für den aktuellen Nutzer verfügbaren Tools ab und führt das ausgewählte aus.

Voice-Durchgang (die volle Pipeline):

1. Der Client nimmt Audio als `.wav` (16 kHz PCM) auf und postet es an den
   Core.
2. STT — der Core leitet das Audio an einen faster-whisper-Container weiter
   und erhält den transkribierten Text.
3. Agent — der Text geht an das AI-Modell (Mock-Matcher, lokales oder
   Cloud-LLM — siehe [agent-and-language.md](agent-and-language.md)), das die
   Anfrage mit den verfügbaren Tools abgleicht.
4. Tool-Ausführung — der Core ruft `execute()` des Plugins auf; das Ergebnis
   ist ein Objekt `{success, message?, data?, error?}`, dessen `message`
   das ist, was der Nutzer hört.
5. TTS & Antwort — piper synthetisiert die Antwort; der Client erhält JSON +
   das Antwort-Audio.

```mermaid
graph TD
    Client[Flutter Client] -->|1. POST .wav| Core[holai Core Node.js]
    Core -->|2. Transcribe| Whisper[Faster-Whisper]
    Core -->|3. Agent| Agent[AI Agent Layer]
    Agent -->|4. Tool| Plugins[Plugins Engine]
    Plugins -->|execute| Tool[Specific Plugin]
    Core -->|5. Synthesize| Piper[Piper TTS]
    Core -->|6. JSON + .wav| Client
```

State-, Plugin- und Storage-Details folgen unten; die REST-Oberfläche steht
in [api.md](api.md), das Admin-UI in [dashboard.md](dashboard.md).

## Der State lebt in der Datenbank

Nutzer, Einstellungen, Env-Variablen, die Plugin-An/Aus-Auswahl, der Plugin-
Lock und das AUDIT-LOG leben in der SQLite-Datenbank (`holai.db`) — Tabelle
`store` (eine Zeile pro logischem Store, JSON-Wert: users / settings / env /
plugin-state / plugins-lock) und Tabelle `audit` (extrahierte Filterspalten +
vollständiges Event-JSON, echte SQL-Filterung). Die `store`-Interface-Klassen
(`SqlStore`) sind Drop-in-kompatibel mit alten JSON-Datei-Stores, sodass
Routes und Services unangetastet bleiben.

- `holai.db` ist die EINZIGE persistente State-Schicht — kein JSON-Fallback
  und keine Migration aus Legacy-Dateien: Ein fehlender Store-Row wird beim
  Boot einfach mit den Defaults des Stores gefüllt. Die Datei liegt im
  Datenverzeichnis (`data/holai.db`, `DB_PATH` überschreibt); eine
  Legacy-Kopie im Root wandert beim nächsten Start.
- Nachrichten-/Konversationshistorie wird ABSICHTLICH nicht so persistiert
  (Voice-Antworten sind flüchtiges Audio); Chat-Log-Aufbewahrung gehört zum
  Media-Store.
- Backup der ganzen Instanz macht das **backup**-Plugin
  ([plugins/backup.md](plugins/backup.md)): geplant lädt es ein Zip aus dem
  nur den DB-Snapshot (Format 2 — der Zustand jedes Plugins steckt
  ohnehin in der DB, in `ctx.sqlStore`-Zeilen) auf Google Drive
  (Standard)/FTP/S3 — und stellt es auf einer frischen Installation wieder
  her. Manuell: `holai.db` kopieren (+ Media-Verzeichnisse). Alte
  Format-1-Zips mit `data/plugin-data/**` lassen sich weiterhin
  wiederherstellen — die Plugins re-importieren ihre JSON-Dateien beim
  ersten Lesen in die DB.
  Das Löschen der DB-Datei setzt den Haushalt faktisch zurück
  (Nutzer/Einstellungen/Env/Plugin-Auswahl kehren zu den Defaults zurück:
  Standard admin/admin, Mock-Provider, keine Env-Keys).

## Berechtigungen & Rollen

Die Zugriffskontrolle ist in zwei Schichten geteilt: **wer fragt**
(Nutzerrollen) und **was ein Plugin tun darf** (Permission-Scopes). Beide
werden vom Core erzwungen, bevor irgendein Tool ausgeführt wird.

### Nutzerrollen

| Rolle | Wer | Fähigkeiten |
|------|-----|--------------|
| `admin` | Besitzer | Alles: Plugin installieren/aktualisieren/entfernen, Env-Konfiguration, Wechsel des AI-Providers, Nutzerverwaltung |
| `user` | Familienmitglied | Alle Plugins mit `minRole: user` aufrufen, Gerätezustände ansehen |
| `guest` | Temporär | Nur Plugins mit `minRole: guest` (Lichter, Musik); kein Historienzugriff, keine sensiblen Tools |
| `kid` | Kinder | Freigegebene Tools + zeitliche Beschränkungen (Ruhezeiten). Das Rollen-Tor lässt nur Tools zu, die auf der untersten `kid`-Stufe deklariert sind — Gäste und Benutzer bestehen sie ebenfalls (Licht, Musik, Zeit/Alarme); die Whitelist pro Benutzer engt weiter ein — Schlösser, Kameras, Backups etc. bleiben unerreichbar |

Rollenauflösung:

1. Clients authentifizieren sich mit einem JWT (beim Login ausgestellt); die
   Rolle steckt im Token.
2. Für Voice mappt ein optionaler Sprechererkennungsschritt (Voice-Embedding)
   das Audio auf ein Haushaltsprofil; bei geringer Konfidenz fällt die
   Anfrage auf die am wenigsten privilegierte Rolle (`guest`) zurück.

### Permission-Scopes

Plugins deklarieren ihren Bedarf in der `manifest.json`. Der Agent sieht nur
Tools, die der aktuelle Nutzer aufrufen darf, und die Tool-Ausführung prüft
die Scopes bei der Ausführung erneut (Defense in Depth):

```json
{
  "name": "manage_light",
  "permissions": {
    "scopes": ["devices:lights:write"],
    "minRole": "user"
  }
}
```

Scope-Konvention: `<domain>:<resource>:<action>` — z. B.
`devices:lights:write`, `media:music:play`, `system:exec`,
`data:history:read`, `network:external` (jeder ausgehende HTTP-Aufruf aus
einem Plugin).

Interne (Core-)Operationen folgen derselben Konvention:
`plugins:install` / `plugins:update` / `plugins:remove`, `env:write` (Werte
werden in Antworten immer maskiert), `settings:ai-provider`.

### Erzwingungsablauf

```text
voice/HTTP request → auth token / speaker ID → role
    → tool list filtered by role (the LLM only sees allowed tools)
    → agent picks tool → callTool()
    → permission check: role ≥ minRole AND scopes ⊆ user's granted scopes
    → execute → audit log (who, which tool, args, result, timestamp)
```

Jede Ausführung wird ins Audit-Log geschrieben, sichtbar im Admin-Dashboard —
dass sich die Frage „welcher Befehl hat die Lichter um 3 Uhr morgens
ausgeschaltet" immer beantworten lässt.

### Rechte & Berechtigungen konfigurieren (Anleitung)

Alles lebt im Dashboard; keine Konfigurationsdatei nötig.

| Was | Wo | Steuert |
|---|---|---|
| Konten & Rollen | **Benutzer** | Benutzer anlegen, Rolle wählen (`admin`/`user`/`guest`/`kid`), Passwörter |
| Tool-Whitelist pro Benutzer | **Benutzer** → „erlaubte Tools" | Multiselect über die aktuell installierten Tools (Umschalt-Chips, gespeichert als kommaseparierte Liste, `tuya, media_library`); leer = alles, was die Rolle erlaubt. Gefilterte Tools verschwinden aus der Tool-Liste des LLM UND werden bei der Ausführung abgelehnt |
| KI-Berechtigungsmodi | **KI-Berechtigungen** | pro Benutzer: `immer erlauben` / `jedes Mal fragen` / `verweigern` für externe Provider, Steuer-Aktionen von Tools, einzelne Geräte, einzelne Szenarien (siehe „KI-Berechtigungen & Consent" unten); der „Immer"-Button im Consent-Dialog schreibt in denselben Speicher |
| Ruhezeiten für Kinder | **Benutzer** → Ruhezeiten-Schalter + Start/Ende | während des Fensters wird jeder Tool-Aufruf des Kindes abgelehnt (403, bevor irgendein Tool läuft) |
| Plugin-Scopes | **Marketplace** bei der Installation | die deklarierten Scopes werden angezeigt und einmal pro Installation/Update freigegeben; nicht pro Benutzer |
| Lautsprecher-Identität | `config.yaml` des Lautsprechers (`core.username/password`) | jeder Lautsprecher meldet sich ALS einen Haushaltsbenutzer an — der Lautsprecher im Kinderzimmer meldet sich mit dem Kinderkonto, sodass Rolle, Whitelist, Ruhezeiten und Consent auch dort gelten |

Ein praktischer Kinder-Aufbau:

1. Lege das Kinderkonto mit Rolle `kid` an (der eigene Login funktioniert
   auch in einer eigenen Telefon-/Tablet-App des Kindes).
2. Whitliste die Tools, die das Kind benutzen darf —    z. B. `tuya` für die Lampe im Zimmer und `media_library` für Musik.
   Beachte die zweistufige Einschränkung: ein `kid` muss zuerst das
   `minRole` jedes Tools bestehen (nur Licht, Musik und Zeit/Alarme sind
   auf der untersten `kid`-Stufe deklariert — die Gäste auch bestehen — Schlösser, Kameras, Backups, Szenarien,
   Web-Aktionen bleiben für Kinder unerreichbar, egal was die Whitelist
   sagt), und die Whitelist engt dann den Rest ein.
3. Aktiviere die Ruhezeiten (z. B. 21 → 7): nachts beantwortet die KI nur
   allgemeine Fragen — jeder Tool-Aufruf wird mit klarer Meldung abgelehnt.
4. Gib dem Kind einen **eigenen Lautsprecher**: richte dessen `config.yaml`
   auf den Core mit Benutzername/Passwort des Kindes. Sprachanfragen dieses
   Lautsprechers laufen unter der Rolle des Kindes — Whitelist, Ruhezeiten
   und KI-Berechtigungsmodi gelten genau wie auf seinem Handy. Nachts wird
   eine allgemeine Frage trotzdem beantwortet (kein Tool, kein Provider,
   wenn das lokale Modell antwortet), das Haus betätigen nicht.
5. Consent für das Kind: eine `ask`-Anfrage des Kindes beantwortet entweder
   der eigene App-Dialog des Kindes oder **ein beliebiger Admin** (das
   Elternteil) — die App des Elternteils listet die offenen Anfragen des
   ganzen Haushalts und kann sie aus der Ferne genehmigen oder ablehnen.
   „Immer erlauben" ist damit faktisch eine elterliche Entscheidung.

Alles, was das Kind tut, landet imselben Audit-Log (Benutzer, Tool, Argumente,
Ergebnis) — inklusive welchem externen Provider geantwortet hat, wann Consent
gefragt wurde und wer ihn erteilt hat.

## Wohin geänderter Code gehört

Highlights des Source-Layouts (der Kern ist `server/src/`):

| Bereich | Dateien |
|---|---|
| HTTP-Einstieg + Plugin-UI-Auslieferung | `server/src/index.js` |
| Plugin-Laden, Routen-Mounting, Tool-Filterung | `server/src/core/PluginManager.js` |
| Gestaffelte Plugin-Updates, npm-Marketplace | `server/src/core/PluginUpdater.js` |
| SQLite-State + Audit | `server/src/core/sqlStore.js`, `server/src/core/audit.js` |
| Voice-Pipeline-Routen | `server/src/routes/voice.js`, `server/src/routes/chat.js` |
| Agent + LLM-Provider | `server/src/services/agent.js` |
| Fernzugriff-Tunnel | `server/src/services/hubSession.js`, `hub/server.js` |
| Machine-Auth für Plugin→Core-Aufrufe | `server/src/core/auth.js` (JWT_SECRET) |

## KI-Einsperrung & Code-Integrität

Ein per Prompt injizierter (oder einfach fehlerhafter) externer KI-Agent darf niemals in der Lage sein, den holai-Code zu patchen oder zum OS durchzustoßen. Die Verteidigung ist mehrschichtig:

- **Die Agent-Oberfläche ist eine geschlossene Tool-Liste.** Das Modell kann nur `{tool, args}` gegen die ihm gegebenen Manifeste ausgeben, und `callTool` validiert jeden Aufruf erneut: unbekannte Parameter werden abgelehnt, `enum`-Felder (z. B. `action: on|off` beim Licht, `action: status|run` beim Backup) wirken als Wert-Whitelist, String-/Zahltypen werden strikt geprüft (`PluginManager.validateArgs`). Freie Shell-Strings, Dateipfade oder Code-Schnipsel stehen in keinem Tool-Schema — ein „Befehl ausführen“-Tool existiert nicht. Rolle, Scopes und (für Kinder) Ruhezeiten werden zur Ausführung erneut geprüft, nicht nur beim Aufbau der Tool-Liste.
- **Gefährliche Primitive sind nie Agent-Tools.** Schreibzugriffe auf Code-Ebene (Marketplace-Installation, Plugin-Wiederherstellung, Migrationen) und Prozessstarts (esphome-Kompilierung, Backup-CLI) liegen ausschließlich hinter Admin-routen des Dashboards; das agent-sichtbare Backup-Tool kann nur `status`/`run`. Plugin-Pakete kommen vom Marketplace, den der Admin gewählt hat — eine Admin-Installation ist eine explizite Vertrauensentscheidung.
- **OS-Ebene (Docker-Deployment).** Der Core-Container läuft mit **schreibgeschütztem Root-Dateisystem** (`read_only: true`, `/tmp` auf tmpfs): `server/src`, `node_modules` und `dashboard/dist` sind zur Laufzeit physisch unbeschreibbar — selbst ein vollkommen kompromittierter Prozess kann den Code nicht ändern; beschreibbar sind nur das Plugin-Bind-Mount, das Daten-Volume und `/tmp`, und die Linux-Capabilities sind gestrichen (`cap_drop: [ALL]`, `no-new-privileges`). Eine manipulierte Plugin-Datei ist der einzige verbleibende persistente Code-Pfad — prüfe den plugins-Ordner genauso sorgfältig wie den Marketplace.
- **Ohne Docker (bare metal).** Starte `npm start` unter einem dedizierten, nicht-administrativen OS-Benutzer und verweigere diesem Benutzer den Schreibzugriff (NTFS-ACL / chmod) auf `server/src`, `server/dashboard` und `node_modules`. Dann kann der Node-Prozess seinen eigenen Code nicht patchen, selbst wenn eine Schicht fällt.

Integrität ist beobachtbar: jeder Tool-Aufruf, jede Plugin-Installation/-Wiederherstellung und jede Rechteänderung landet mit dem handelnden Benutzer im Audit-Log.

## KI-Berechtigungen & Consent

Eigene Ebene oberhalb der Code-Integrität: WAS die KI selbstständig benutzen darf, pro Benutzer. Drei Modi pro Subjekt — **allow** (läuft frei), **ask** (jede Benutzung wartet auf eine Bestätigung: ein Dialog in der App, ein gesprochenes Ja-Nein am Lautsprecher; der Standard) und **deny** (die KI darf es nicht anfassen). Subjekte:

| Art | was |
|---|---|
| `provider` | ein externer KI-Dienst (openrouter, openai, anthropic) — Anfragen verlassen das Haus nicht ohne Consent; lokales ollama/llamacpp fragt nie |
| `tool` | die Steuer-Aktionen eines Tools (Musik abspielen, Vault schreiben, Szenario starten …) — Nur-Lese-Anfragen fragen nie |
| `device` | ein steuerbares Gerät (tuya control pro aufgelöstem Gerät, manage_light-Zimmer) |
| `scenario` | ein benutzerdefiniertes Szenario (ein KI-gestarteter Lauf) |

Mechanik: das Tor (`src/core/consent.js`) prüft den Modus; bei `ask` veröffentlicht es ein `consent.request`-Event und hält die Pipeline an, bis der Benutzer antwortet (`POST /consent/respond`, Timeout ~45 s → Ablehnung). Der Flutter-Client zeigt den Dialog (einmal erlauben / immer / verweigern); die Lautsprecher-Bridge spricht die Frage und wertet das gesprochene Ja-Nein aus. „Immer“ hebt den Modus des Subjekts an. Modusänderungen verwaltet der Admin im Dashboard (Seite KI-Berechtigungen) und landen im Audit-Log.

Vom Benutzer geschriebene Logik fragt nie: Szenario-Autostart (Ereignis, Bedingung, Zeitplan) und verkettete Schritte laufen ohne das Tor — der Szenario-Editor ist der ausdrückliche Wille des Benutzers. Mechanisch: der Kern markiert jeden Plugin-Pseudouser-Aufruf mit `ctx.aiCall = false` (PluginManager) und die Tor-Plugins (tuya, manage_light, scenarios) überspringen dann `ctx.confirm` — ein Aufruf aus dem Chat oder Dashboard durch einen echten Benutzer fragt weiterhin. So kann eine externe KI kein Gerät ohne Consent betätigen, und erteilter Consent wird durch Umschalten auf `deny` im Dashboard widerrufen.
