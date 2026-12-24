# holai-Plugins entwickeln (API-Vertrag)

Ein holai-Plugin ist **ein Ordner mit `manifest.json` + `index.js`**, wobei
`index.js` ein Objekt mit `execute(...)` exportiert (das vom AI-Agent
aufgerufene Tool), optional `routes(...)` (HTTP-API für Admin) plus
`ui/index.html` (eigener Admin-Screen). Ein Plugin = EIN Tool: Der Plugin-
Name IST der Tool-Name, die Argumentoberfläche wird über einen `action`-Enum
in `execute` geschaltet.

Du entwickelst im Ordner `server/plugins/<name>/` deiner Instanz, testest
live und — wenn fertig — veröffentlichst genau diesen Ordner als
npm-Paket; ab dann installieren Nutzer es aus dem Dashboard-Marketplace
über die Stichwortsuche ([marketplace.md](marketplace.md)).

## 1. Ordner-Layout

```text
my-plugin/
├── manifest.json      # the tool schema the AI sees + permissions + UI entry
├── index.js           # module.exports = { execute(args, ctx), routes?(ctx), health?() }
├── ui/index.html      # optional: own admin screen (iframe page)
├── ui/i18n/*.json     # optional: translations for the admin page (see §6)
├── migrations/        # optional: data-dir migrations for updates
└── package.json       # for npm publishing (version must equal manifest version)
```

## 2. manifest.json

```json
{
  "name": "my_plugin",
  "version": "1.0.0",
  "description": "What the tool does — the agent chooses it by this text, so
                  write it for the AI, not for humans.",
  "parameters": {
    "type": "object",
    "properties": {
      "action": {
        "type": "string",
        "enum": ["list", "run"],
        "description": "'list' shows ..., 'run' starts ..."
      }
    },
    "required": ["action"]
  },
  "ui": { "title": "My plugin", "entry": "ui/index.html" },
  "permissions": {
    "scopes": ["devices:lights:write"],
    "minRole": "user"
  },
  "events": [
    { "type": "my_plugin.washed", "label": "the car wash finished",
      "fields": ["car", { "path": "bay", "label": "wash bay number", "values": [1, 2] },
                 { "path": "car", "valuesFrom": { "tool": "my_plugin", "args": { "action": "list" }, "list": "data.cars", "pick": "plate" } }] }
  ]
}
```

Vom Core erzwungene Regeln: Ordnername == `name`; Version des npm-Pakets ==
Manifest-`version`; Erstinstallation + jeder **neue Scope** verlangt die
Freigabe des Admins ([marketplace.md](marketplace.md)). `minRole` gilt für
Tool-Aufrufe aller Nutzer.

Das optionale Feld `"events"` deklariert die Bus-Ereignisse, die dein Plugin
publiziert (`ctx.publish` — siehe ctx-Tabelle unten): ein Array aus
"type"-Strings oder {type, label}-Objekten (das Label ist ein kurzer
englischer Hinweis, wie bei Widget-Titeln). Jeder Eintrag darf auch `fields`
tragen — die Payload-Pfade, auf die sich matchen lasst: "path"-Strings oder
{path, label}-Objekte. Ein Feld darf auch vorschlagen, WORauf gematcht wird:
statische `values` (Booleans/Enums) oder ein `valuesFrom`-Zeiger auf dein
eigenes read-only Listen-Tool — {tool, args?, list?, pick?} — so bietet der
Editor LIVE-Namen an (Szenario-Namen, Kameranamen, Modelle), keine Raterei.
Der Core listet sie unter `GET /api/v1/plugins`, und der Szenario-Editor
befullt aus diesen Deklarationen plus dem jungen Bus-Verkehr alle drei
Autovervollstandigungen — das Feld **Event type**, die Payload-Match-Pfade
und deren Werte — so verdrahtet ein Nutzer "dein Ereignis -> eine Aktion",
ohne deinen Code zu lesen. Benenne Ereignistypen `<plugin>.<was>`
(`cameras.detect`, `orbit.location`) und halte die Payloads flach und auf
deiner Plugin-Seite dokumentiert.

Noch ein Manifest-Feld, das das backup-Plugin versteht:
`"backup": { "include": ["vault"] }` — Verzeichnisnamen (relativ zu deinem
Datenordner), die im Katastrophenrettungs-Zip als `files/<name>/…`
mitfahren ([plugins/backup.md](plugins/backup.md)); benutze es nur für
Dateien, die für externe Werkzeuge zwingend auf der Platte liegen müssen
(z. B. der obsidian-Tresor) — alles andere bleibt in `ctx.sqlStore`.

## 3. index.js — die Form

```js
class MyPlugin {
  // ---- the TOOL (called by the AI agent / voice pipeline) ----
  async execute(args, ctx) {
    try {
      switch (args?.action) {
        case 'list': return { success: true, message: '…', data: {…} };
        case 'run':  return { success: true, message: 'done', data: {…} };
        default: return { success: false, error: `unknown action "${args?.action}"` };
      }
    } catch (err) {
      return { success: false, error: err.message }; // human error, never a crash
    }
  }

  // ---- own HTTP routes under /api/v1/plugins/<name>/… (optional) ----
  routes(ctx) {
    return [
      { method: 'GET', path: '/status', role: 'user', handler: (req, res) => res.json({ ok: true }) },
      { method: 'PUT', path: '/settings', role: 'admin', handler: (req, res) => { /* … */ } },
    ];
  }
}

module.exports = new MyPlugin();
```

- Rückgabewerte sind `{ success, message?, data?, error? }` — der Agent
  zitiert `message` dem Nutzer gegenüber per Stimme; die eigene
  ERFOLGSMeldung eines Tools wird vom Plugin verfasst (serverseitige
  Dienstformeln/Fehler sind bereits vom Core lokalisiert, siehe
  [agent-and-language.md](agent-and-language.md)).
  Setze `data.noData = true`, wenn das Tool bei einer wissensartigen
  Abfrage NICHTS gefunden hat (z. B. die Geburtstagsliste des Haushalts
  enthält diese Person nicht) — die Pipeline fragt dann den konfigurierten
  AI-Provider nach einer direkten Antwort aus Allgemeinwissen
  («Geburtstag Puschkin») und nutzt sie als gesprochene Antwort; ohne
  Provider-Antwort bleibt deine «nicht gefunden»-Formel. Setze es nie bei
  Fehlschlägen mit Echtzeitdaten (Geräte, Wetter) — der Provider darf
  Messwerte nicht erfinden.
- Der `role` einer Route wird vom Core erzwungen
  (`kid < guest < user < admin`); Authentifizierung und Scope-Prüfung
  laufen, BEVOR dein Handler läuft. Eine Route kann Core-Endpunkte der
  Plugin-Verwaltung nie überlagern (wird nach den Core-Routen abgeglichen).
  Wirf Fehler mit Statuscode — rohe Fehler werden zu HTTP 500.
- Eine optionale `health()`-Methode läuft nach Plugin-Updates; ein Wurf
  rollt das Update zurück.
- **DIE LOKALISIERUNGS-REGEL** — Tools sprechen die Sprache des Nutzers: der
  Core injiziert die Pipeline-`language` in JEDEN Tool-Aufruf (chat, voice;
  direkte `/tools`-Aufrufe reichen sie selbst mit). Ein Tool SOLLTE das
  optionale `language`-Argument annehmen und sein `message` darin verfassen;
  `en` ist der Ausweichwert für Codes ohne Phrasen. `language` ist ein
  vom Core reservierter Transport-Schlüssel — ein undeklarierter läuft
  trotzdem durch die Argument-Validierung.

### HTTP-Routen im Detail

Statische UI-Dateien — alles unterhalb von `<plugin>/ui/` wird vom Core
unter `GET /plugins-ui/<plugin>/<path>` ausgeliefert (gleiche Origin wie
`/admin`). Seiten sind plain HTML/JS (kein Build-Schritt). Sie
authentifizieren sich wie die SPA: `holai_token` aus dem (same-origin)
localStorage lesen und als `Authorization: Bearer` senden. Im Dashboard
öffnet die Seite unter `#/pui/<plugin-name>`; der Nav-Eintrag erscheint
automatisch für Nutzer, deren Rolle das `minRole` des Plugins erfüllt.

### Chat-Fallback

Neben `execute` darf ein Plugin `chat(text, ctx)` exportieren — das ERSTE
aktivierte Plugin, das das tut, wird zum Konversational-Fallback: Es
beantwortet jede Anfrage, zu der kein Tool passt (und jeden Fall, in dem
der konfigurierte LLM-Provider versagte). Rückgabe `{ reply, model? }` oder
`null` zum Ablehnen. Referenzimplementierung:
[plugins/ollama.md](plugins/ollama.md).

## 4. Die Host-Plugin-API — `ctx`

Alles, was du brauchst, kommt über das ctx-Argument. **Rufe niemals
`require()` auf Core-Interna** auf — diese Pfade existieren nur im
gebundlekten Repo und brechen, sobald das Plugin aus npm installiert ist.

| Member | Was |
|---|---|
| `ctx.plugin` | dein Mount-Name (== Manifest-Name == Tool-Name) |
| `ctx.dataDir` | persistentes Datenverzeichnis, das Plugin-Updates/Restarts überlebt (`<data>/plugin-data/<plugin>/`) — nur für Runtime-Artefakte (Zips, Caches, Staging); **Config-State gehört in `ctx.sqlStore`** |
| `ctx.plugins` | schreibgeschützter Überblick über jedes GELADENE Plugin: `ctx.plugins()` → `{ name: { dir, dataDir, manifest } }` (flache Admin-Level-Info; z. B. verschifft das backup-Plugin so die pro Plugin deklarierten Ordner — schreibe nie durch sie in den Datenordner eines anderen Plugins) |
| `ctx.env` | schreibgeschützte Kopie des Env-Stores (Dashboard → Settings → Env variables); mit `process.env` kombinierbar |
| `ctx.logger` | namespaced Logger |
| `ctx.publish(type, payload)` | auf den Home-Event-Bus veröffentlichen — Push an Telefone über den Hub (siehe [hub.md](hub.md)). Typen: `notify`, oder dein eigener `<plugin>.<event>`; der Host stempelt `plugin:` für dich |
| `ctx.token(ttl='10m')` | kurzlebiges Machine-JWT (admin, `sub: plugin-<name>`) zum Aufruf der eigenen HTTP-API des Cores oder zur Authentifizierung gegen DEINEN Sidecar-Container (gleiches Secret-Muster wie der Worker des cameras-Plugins) |
| `ctx.sqlStore(sub)` | ein zeilenweiser JSON-Speicher in der zentralen holai.db (Tabelle `store`, Schlüssel `plugin-<name>-<sub>`), gleiche Form wie JsonStore (`data`/get/set/persist). **Der gesamte persistente Plugin-Zustand gehört hierher** — das Backup-Zip liefert nur die DB (Format 2), Zustand außerhalb (Medien, Artefakte) überlebt eine Wiederherstellung nicht. Builds vor der Registry hielten JSON-Dateien im Datenordner: beim ersten Lesen importiert und die Datei gelöscht — so re-importieren restaurierte alte Zips automatisch |
| `ctx.user` | wer den Tool-Aufruf ausgelöst hat: `{ id, username, role, scopes }` (der Core stempelt den authentifizierten Anrufer ein, Plugins bauen darauf ihr per-user Credential-Routing auf; ein plugin-interner Pseudouser-Aufruf trägt `id: null` und den eigenen Namen des Plugins) |
| `ctx.dbPath` + `ctx.snapshot(to)` | Pfad der zentralen holai.db und eine await-bare konsistente Kopie davon (`await ctx.snapshot('<path>')`) — Katastrophenrettung-Stil (das backup-Plugin verschifft damit den ganzen Zustand) |

Mehr nötig? Schlag eine Ergänzung dieser Tabelle vor, statt den Kontext zu
umgehen — die Tabelle ist der distributionsstabile Vertrag (gebundlekter
Ordner und npm-Pakete erhalten exakt dieselbe API).

### Sidecar-Services ohne Docker-Socket

Ein Plugin darf `docker-compose.yml` neben `index.js` mitliefern — der
Installer reiht die Datei in den Hauptstack ein (`COMPOSE_FILE` in der
`.env`; in einem GPU-Setup auch die parallele `docker-compose.gpu.yml`),
so dass dein Service ins holai-Netzwerk stößt und per Name erreichbar ist
(`http://<service>:<port>`; wähle einen Namen, der nicht mit den Services
des Cores kollidieren kann). Der Doctor warnt, wenn sie nicht eingereiht
ist. Rufe dafür nie `require()` des Docker-SDK auf und mounte den Socket
nicht. Details: [deployment.md](deployment.md).

## 5. `ui/index.html` (optionaler Admin-Screen)

Eigene HTML-Seite, ausgeliefert unter `/plugins-ui/<name>/`, vom Dashboard
als iframe eingebettet:

```html
<script>
  const headers = () => ({
    authorization: `Bearer ${localStorage.getItem('holai_token')}`,
    'content-type': 'application/json',
  });
  fetch('/api/v1/plugins/my_plugin/status', { headers: headers() }).then(r => r.json())
</script>
```

### Dashboard-Widgets (optional)

Ein Plugin kann kompakte Live-Kacheln für den Dashboard-Startscreen
anbieten. Deklariert werden sie im Manifest:

```json
"widgets": [
  {
    "id": "last-motion",
    "title": "Last motion",
    "entry": "widgets/last-motion.html",
    "size": [2, 2],
    "min": [2, 1],
    "max": [2, 2]
  }
]
```

`size` ist die Standard-Fläche auf dem Dashboard-Raster (Breite × Höhe in
Rasterzellen), `min`/`max` begrenzen, worauf der Nutzer sie wechseln kann.
Das HTML liegt unter `ui/widgets/<id>.html` — ausgeliefert unter
`/plugins-ui/<name>/widgets/<id>.html` und vom Dashboard als kleines
same-origin iframe eingebettet, daher gilt derselbe Vertrag wie bei der
Admin-Seite: der i18n-Loader (`/plugins-i18n.js`, `data-i18n`,
`holaiT.ready.then(boot)`), der Theme-Vertrag (`holai_theme` im
localStorage + `holai-theme`-postMessage) und das geteilte Token
(`localStorage.getItem('holai_token')`) für die eigenen Routen des Plugins.
Halte ein Widget in sich abgeschlossen, mit transparentem Hintergrund und
ohne Scrollen — es zeichnet in eine Rasterzelle von 88 px pro Zeile und
aktualisiert seine Daten selbst per Timer (der Core pusht nichts an
Widgets). Der Dashboard-Startscreen bringt außerdem zwei eingebaute
`core`-Widgets mit (System-Health, Live-Events), die kein Plugin liefert;
die Anordnung pro Nutzer (Reihenfolge + Flächen) persistiert die
`/dashboard/layout`-Route des Cores.

Laufzeit-Widget-Karten: neben der statischen Manifest-Liste kann ein Plugin
eine Methode `widgets(ctx)` in `index.js` implementieren, die zusätzliche
Deklarationen liefert — der Core verschmilzt beide Listen per id (ein
Laufzeit-Eintrag gewinnt den Konflikt). Tuya nutzt das, um je Gerät eine
Diagramm-Karte nur für Geräte anzubieten, die tatsächlich Messwerte
liefern (Stecker und Hubs ohne Messwerte bekommen keine — ihre Schalter
leben im Übersichts-Widget)
(`entry: "widgets/device.html?dev=<id>"` — das Widget nimmt die Geräte-id
aus dem eigenen URL-Query). Halte den Hook billig: er läuft bei jedem
`/dashboard/widgets`-Aufruf, liefere also nur gecachte Daten und gib `[]`
zurück, wenn nichts da ist; ein langsamer oder werfender Hook degradiert
einfach zur statischen Liste.

Widget-Einstellungen: ein Widget, das eine Einstellungs-UI will, deklariert
`"settings": true` in seinem Manifest-Eintrag (oder in seiner
Laufzeit-Karte aus `widgets(ctx)`) — der ⚙-Knopf erscheint **nur bei diesem
Widget**. Die Widget-iframes sind same-origin, daher ist das Handshake ein
einfacher Funktionsaufruf, wettkampffrei: das Dashboard ruft
`iframe.contentWindow.holaiWidgetSettings()` auf (mit Wiederholung, solange
das Widget noch montiert oder Daten lädt), und das Widget liefert sein
Schema und seine aktuellen Werte — `fields` sind
`{id, type:'select'|'multi', label, options:[{v,l}]}` (Beschriftungen
bereits mit dem eigenen i18n des Widgets übersetzt; `options` darf
dynamisch sein, z. B. die Geräteliste), `values` sind die aktuellen
Einstellungen; `null` heißt „noch nicht bereit". Der Aufruf kann die
aktuellen Entwurfswerte erhalten — ein Widget kann seine Optionen live
neu aufbauen (Tuya: die Geräte-Checkboxliste folgt dem
Online/Alle-Schalter vor dem Anwenden). Das Dashboard zeichnet ein generisches Modal (select =
Auswahl-Knöpfe, multi = Checkboxen) und speichert beim Anwenden die Werte
als `s`-Objekt des Layout-Elements (pro Nutzer, in `/dashboard/layout`)
und lädt das iframe mit `?s=<urlencoded json>` neu — das Widget liest
seine Einstellungen aus der eigenen URL:

```js
let S = {};
try { S = JSON.parse(new URLSearchParams(location.search).get('s') || '{}'); } catch { }
```
Native Clients (der Dashboard-Tab der mobilen App) betten dieselben Widget-Seiten in WebViews ein und übergeben `?token=` (der Authenticate des Core akzeptiert sie auf jeder Route) und `?lang=` — die Sprache aus der URL schlägt localStorage, das ein fremder WebView nicht hat.

Tuyas Widgets nutzen das: die Übersichtskarte filtert nur-online gegen
alle Geräte plus eine Geräte-Checkboxliste (die Übersicht ist nur
Schalter); die Geräte-Karte wählt den Diagrammzeitraum (24 h / 7 d / 30 d)
und welche Parameter gezeichnet werden (die Karte ist nur Diagramme).
Dasselbe Widget darf mehrfach mit unterschiedlichen Einstellungen
platziert werden (das Layout-Element trägt `iid`) — z. B. zwei Karten
desselben Geräts: eine zeichnet Temperatur, die andere Luftfeuchte.

## 6. Admin-Seiten-i18n

Seiten binden den gemeinsamen Loader einmal ein
(`<script src="/plugins-i18n.js"></script>`) und:

- markieren Texte mit `data-i18n="KEY"` (textContent),
  `data-i18n-ph="KEY"` (placeholder), `data-i18n-title="KEY"` (title);
- legen Übersetzungen als flache `{ KEY: "text with {vars}" }`-Objekte in
  `ui/i18n/{en,ru,es,de,pl,fr,nl}.json` ab (en ist die Fallback-Tabelle);
- nutzen `const t = window.holaiT.t;` für dynamische Strings
  (`t('KEY', {count})`).

Die gewählte Sprache folgt dem `holai_lang` des Dashboards (live,
Storage-Event). Ein funktionierendes `t()` wird synchron bereitgestellt, aber
es liefert den rohen Schlüssel, bis die Sprachtabelle angekommen ist — eine
Seite, die übersetzte Inhalte sofort zeichnet (Listen, Buttons), wartet vor
dem ersten Rendern auf `holaiT.ready` und kann ihre dynamischen Teile über
das `holaiT:lang`-Ereignis neu zeichnen, wenn der Nutzer die Sprache wechselt

Theme-Vertrag: Plugin-Seiten kommen standardmäßig in Schwarz und folgen dem
gemeinsamen Theme des Dashboards — beim Laden lesen sie den localStorage-Key
`holai_theme` (`"light"` / `"dark"`, Standard `"dark"`), lauschen auf
Storage-Events zu diesem Key und auf `{type:'holai-theme', theme}`-PostMessages
vom Eltern-Frame, und die Seite spiegelt die Palette über eine
`html.light`-Klasse.
Modal-Schleier-Vertrag: Der Hintergrund eines fixierten Modals deckt nur den Plugin-iframe ab — Klicks auf den App-Rahmen darum wären verloren. Eine Seite mit fixierten Modals meldet `{type:'holai-modal', open}` an das Elternteil, wann immer eines aufgeht/zugeht; der Dashboard-Host dimmt und weicht dann die GANZE App UM den iframe (der Frame bleibt über dem Schleier gestapelt) und antwortet auf einen Schleier-Tipp mit `{type:'holai-modal-close'}` — die Seite schließt darauf ihre offenen Modals. Wenn `window.parent === window`, entfällt der ganze Austausch.

## 7. State im Datenverzeichnis

Speichere State in `ctx.sqlStore` — die zentrale SQLite-DB ist die einzige
persistente Zustandsschicht, und das Backup-Zip liefert genau diese DB. Die
EINE Ausnahme: Ordner, die ein Nutzer mit einer externen App
öffnen/anfassen darf (ein Texteditor, Obsidian …), müssen als plain-Dateien
leben — deklariere sie (`manifest.backup.include`) und das Backup-Zip trägt
sie ebenfalls mit. Der Datenordner (`ctx.dataDir`) ist für Runtime-Artefakte (Caches, Staging-Dateien);
dort abgelegte Dateien dienen als Legacy-Import: ist der Speicher leer, wird
eine `<datei>.json` mit derselben State-Form beim ersten Lesen importiert und
entfernt. Wenn sich das STATE-FORMAT zwischen
Versionen ändert, schreibe einen nummerierten Deskriptor
`migrations/0020-add-field.js` mit `up(state)/down(state)`
(Lebenszyklus: [marketplace.md](marketplace.md)).

## 8. Lokaler Entwicklungsablauf

1. Lege `server/plugins/my_plugin/` in deiner laufenden Instanz mit den
   Dateien oben an; der Loader greift es beim Neustart auf — bearbeiten +
   neustarten (`npm run dev` lädt beim Speichern neu; im Docker-Deployment
   nach Plugin-Änderungen den Core-Container neu starten).
2. Teste das Tool per Stimme oder über die API:
   `POST /api/v1/tools/my_plugin {"action":"list"}` (Bearer-Token aus
   `POST /api/v1/auth/login`).
3. Teste Routen/UI im Plugins-Screen des Dashboards.
4. Debugge den Fall „der Agent hat es schlecht gewählt", indem du die
   Manifest-`description` und die Beschreibungen pro Action schärfst.

## 9. Veröffentlichung auf npm

1. Ergänze `package.json` im Plugin-Ordner:

```json
{
  "name": "@holai/plugin-my_plugin",     // community: "holai-plugin-my_plugin"
  "version": "1.0.0",                    // == manifest.json version
  "description": "…",
  "keywords": ["holai-plugin"],          // REQUIRED for marketplace discovery
  "main": "index.js",
  "dependencies": {}                     // real deps if any; installed on install
}
```

2. `npm publish` (gescoped Packages brauchen `--access public`).
3. Installationen/Updates laufen danach über das Dashboard: Stichwortsuche →
   Install → Scope-Diff bestätigen → der Core staffelt, validiert,
   migriert, tauscht, health-checkt und vermerkt `plugins.lock.json`. Der
   Rollback stellt das vorherige Versionsverzeichnis wieder her.
4. Die Prioritätsregel schützt dich: Ein lokaler Ordner mit gleichem Namen
   in `plugins/` IST die maßgebliche Quelle; Marketplace-Operationen weigern sich,
   lokale Edits zu überschreiben (HTTP 409 + `{force: true}`, um absichtlich
   zu verwerfen). Details: [marketplace.md](marketplace.md).

## 10. Referenzimplementierungen

| Plugin | demonstriert |
|---|---|
| `manage_light` | minimalstes Tool, keine Routen/UI ([plugins/manage_light.md](plugins/manage_light.md)) |
| `esphome` | Presets, Datenverzeichnis-Customs, child_process-CLI + optionaler Sidecar-Service (getrieben von `ctx.env`), reiche UI-Seite ([plugins/esphome.md](plugins/esphome.md)) |
| `google_docs` | OAuth2-Flow in Routen, Multi-Account-Store in der zentralen DB (`ctx.sqlStore`), Token-Refresh, Google-REST-Aufrufe ([plugins/google_docs.md](plugins/google_docs.md)) |
| `cameras` | `ctx.publish` (Phone-Push bei Events) + `ctx.token` (Machine-JWT zu einem Worker-Container), Media-Proxying, eigener dockerisierter Detector ([plugins/cameras.md](plugins/cameras.md)) |
| `orbit` | freie externe APIs ohne Keys (Open-Meteo, Nager.Date), zeitzonensensibler Scheduler im Kernprozess, Erinnerungen über `ctx.publish`, umfangreiche Admin-UI ([plugins/orbit.md](plugins/orbit.md)) |
| `backup` | `ctx.snapshot` (konsistente DB-Kopie), zip R/W in purem Node (`lib/zip.js`), OAuth Drive + minimalistisches FTP (net) + S3 SigV4 ohne Abhängigkeiten, gestaffelte Wiederherstellung, die der Core beim Neustart verbraucht, Format-3-Verpacken der deklarierten Extras ([plugins/backup.md](plugins/backup.md)) |
| `obsidian` | Tooling mit Fallback für alles: MCP-Brücke (streamable-HTTP + stdio-Kindprozess) zum echten obsidian-mcp-server, direkter Datei-Degraded-Modus, isomorphic-git Auto-Commit-Watcher, `backup.include`-Tresor ([plugins/obsidian.md](plugins/obsidian.md)) |
| `composio` | Cloud-SaaS-Brücke: lazy ESM-SDK-Laden (`import('@composio/core')` aus einem CJS-Plugin), OAuth-Handshakes nur mit Key auf Composios Seite, Agent-Gateway in drei Schritten (kits/find/run) ([plugins/composio.md](plugins/composio.md)) |
| `tuya` | Cloud-Client ohne Abhängigkeiten: HMAC-signiertes REST (nur crypto-Primitiven), Token-Cache + Refresh, Geräte-Cache + DP-Code-Mapper im `warmup`-Tick, aus env/store verschmolzene Credentials ([plugins/tuya.md](plugins/tuya.md)) |

## Stolperfallen (Projektkonventionen)

- Routen-Dateien exportieren Factories mit injizierbaren Deps, z. B.
  `module.exports = function routes({ pluginManager, agent, settingsStore })`
  — neue Deps in `src/index.js` verdrahten (nur relevant für Core-seitige
  Routen).
- Svelte-JSX-artige `\"`-Escapes sind im Markup ungültig — Strings als
  JS-Ausdrücke übergeben oder umquoten (Dashboard-HTML-Einbettung).
- HTML aus Nutzerdaten (`&<>"`) escapen, bevor es injiziert wird.
