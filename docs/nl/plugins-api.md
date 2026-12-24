# holai-plugins ontwikkelen (API-contract)

Een holai-plugin is **één map met `manifest.json` + `index.js`** waarin
`index.js` een object exporteert met `execute(...)` (de Tool die de
AI-agent aanroept), optioneel `routes(...)` (admin-HTTP-API) plus
`ui/index.html` (zijn eigen admin-scherm). Eén plugin = EEN tool: de
pluginnaam IS de toolnaam en het argumentoppervlak wordt geschakeld met
een `action`-enum binnen `execute`.

Je ontwikkelt in de map `server/plugins/<name>/` van je instance, test het
live en publiceert — wanneer het klaar is — precies die map als
npm-package; vanaf dan installeren gebruikers het vanuit de
dashboard-marketplace met zoekwoorden ([marketplace.md](marketplace.md)).

## 1. Maplayout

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

Door de core afgedwongen regels: mapnaam == `name`; npm-package-versie ==
manifest-`version`; eerste installatie + elke **nieuwe scope** vraagt de
admin om goedkeuring ([marketplace.md](marketplace.md)). `minRole` geldt
voor de tool-calls van elke gebruiker.

Het optionele veld `"events"` declareert de bus-gebeurtenissen die je plugin
publiceert (`ctx.publish` — zie de ctx-tabel hieronder): een array van
"type"-strings of {type, label}-objecten (het label is een korte Engelse
hint, zoals widgettitels). Elke entry mag ook `fields` meedragen — de
payload-paden die het matchen waard zijn, als "path"-strings of
{path, label}-objecten. Een veld mag ook suggereren WAAROP gematcht wordt:
statische `values` (booleans/enums) of een `valuesFrom`-verwijzing naar je
eigen read-only lijsttool — {tool, args?, list?, pick?} — zo biedt de
editor LEVENDE namen (scenarionamen, cameranamen, modellen), geen giswerk.
De core zet ze in `GET /api/v1/plugins`, en de scenarios-editor vult vanuit
deze declaraties plus het recente busverkeer alle drie de autocompletes —
het veld **Event type**, de payload-match-paden en hun waarden — zo kan
een gebruiker "jouw gebeurtenis -> een actie" koppelen zonder je code te
lezen. Noem gebeurtenistypes `<plugin>.<wat>` (`cameras.detect`,
`orbit.location`) en houd de payload plat en gedocumenteerd op je
pluginpagina.

Nog één manifest-veld dat de backup-plugin begrijpt:
`"backup": { "include": ["vault"] }` — mapnamen (relatief aan je data
dir) die mee reizen in de noodherstel-zip als `files/<name>/…`
([plugins/backup.md](plugins/backup.md)); gebruik het alleen voor
bestanden die MOETEN leven op schijf voor externe tools (bijv. de
obsidian-kluis) — al het andere blijft in `ctx.sqlStore`.

## 3. index.js — het sjabloon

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

- Teruggegeven waarden zijn `{ success, message?, data?, error? }` — de
  agent citeert `message` tegen de gebruiker per voice; het eigen
  SUCCESS-bericht van een tool wordt geschreven door de plugin (de
  serverzijdige servicezinnen/storingen zijn al door de core gelokaliseerd,
  zie [agent-and-language.md](agent-and-language.md)).
  Zet `data.noData = true` wanneer een tool voor een kennisachtige opvraag
  NIETS vond (bv. de verjaardagslijst van het huishouden bevat die persoon
  niet) — de pipeline vraagt dan de geconfigureerde AI-provider om een
  direct antwoord uit algemene kennis («verjaardag Poesjkin») en gebruikt
  dat als gesproken antwoord; zonder providerantwoord blijft jouw
  «niet gevonden»-zin staan. Zet het nooit bij missers op levende data
  (apparaten, weer) — de provider mag metingen niet verzinnen.
- Route-`role` wordt door de core afgedwongen
  (`kid < guest < user < admin`); authenticatie en scope-controles
  gebeuren VOORDAT je handler draait. Een route kan core-endpoints van
  plugin-beheer nooit overschaduwen (hij matcht nadat de core-routes hun
  kans hebben gehad). Gooi fouten met een statuscode — raw-fouten worden
  HTTP 500.
- Een optionele `health()`-methode draait na plugin-updates; gooi een fout
  om terug te rollen.
- **DE LOCALISATIEREGEL** — tools spreken de taal van de gebruiker: de core
  injecteert de pipeline-`language` in ELKE tool-aanroep (chat, voice; directe
  `/tools`-aanroepen geven hem zelf mee). Een tool HOORT het optionele
  `language`-argument te accepteren en zijn `message` daarin op te stellen;
  `en` is de terughoudende fallback voor codes zonder zinnen. `language` is
  een door de core gereserveerde transportsleutel — een ongedeclarede passeert
  de argumentvalidatie toch.

### HTTP-routes in detail

Statische UI-bestanden — alles onder `<plugin>/ui/` wordt door de core
geserveerd op `GET /plugins-ui/<plugin>/<path>` (zelfde origin als
`/admin`). Pagina's zijn plain HTML/JS (geen build-stap). Ze authenticeren
zoals de SPA dat doet: lees `holai_token` uit (same-origin) localStorage
en stuur het als `Authorization: Bearer`. In het dashboard opent de pagina
op `#/pui/<plugin-name>`; het navigatie-item verschijnt automatisch voor
gebruikers wiens rol voldoet aan de `minRole` van de plugin.

### Chat-fallback

Behalve `execute` mag een plugin `chat(text, ctx)` exporteren — de EERSTE
ingeschakelde plugin die dat doet wordt de conversationele fallback: die
beantwoordt elk request dat bij geen enkel tool past (en elk geval waarin
de geconfigureerde LLM-provider faalde). Geef `{ reply, model? }` terug of
`null` om te weigeren. Referentie-implementatie:
[plugins/ollama.md](plugins/ollama.md).

## 4. De host-plugin-API — `ctx`

Alles wat je nodig hebt komt via het ctx-argument. Doe **GEEN `require()`
op core-internals** — die paths bestaan alleen binnen de gebundelde repo
en zouden breken zodra de plugin via npm wordt geïnstalleerd.

| member | wat |
|---|---|
| `ctx.plugin` | je mount-naam (== manifest name == tool name) |
| `ctx.dataDir` | persistente data-dir die plugin-updates/restarts overleeft (`<data>/plugin-data/<plugin>/`) — alleen voor runtime-artefacten (zips, caches, staging-bestanden); **config-toestand hoort in `ctx.sqlStore`** |
| `ctx.plugins` | read-only overzicht van elke GELOADEN plugin: `ctx.plugins()` → `{ name: { dir, dataDir, manifest } }` (platte admin-info; zo levert bijvoorbeeld de backup-plugin de per-plugin gedeclareerde dirs aan — schrijf via dit kanaal nooit in de data dir van een andere plugin) |
| `ctx.env` | read-only kopie van de env store (dashboard → Settings → Env variables); combineer met `process.env` |
| `ctx.logger` | logger met namespace |
| `ctx.publish(type, payload)` | publiceren op de home event bus — pusht naar telefoons via de hub (zie [hub.md](hub.md)). Types: `notify`, of je eigen `<plugin>.<event>`; de host zet `plugin:` er voor je voor |
| `ctx.token(ttl='10m')` | kortlopende machine-JWT (admin, `sub: plugin-<name>`) om de eigen HTTP-API van de core aan te roepen of je EIGEN sidecar-container te authenticeren (zelfde secret-patroon als de worker van de cameras-plugin) |
| `ctx.sqlStore(sub)` | een store op rijniveau als JSON in de centrale holai.db (tabel `store`, key `plugin-<name>-<sub>`), zelfde `data`/get/set/persist-vorm als een JsonStore. **Alle persistente plugin-toestand hoort hier** — de backup-zip levert alleen de db mee (format 2), dus toestand erbuiten (Media, artefacten) overleeft een restore niet. Pre-registry-builds hielden JSON-bestanden bij in de datadir: importeert ze bij de eerste lezing en verwijdert het bestand, zodat gerestaureerde legacy-zips automatisch opnieuw importeren |
| `ctx.user` | wie de tool-aanroep heeft gedaan: `{ id, username, role, scopes }` (de core stempelt de geverifieerde aanroeper erop, plugins bouwen er hun per-user credential-routing op; een plugin-interne pseudogebruiker-aanroep draagt `id: null` en de eigen naam van de plugin) |
| `ctx.dbPath` + `ctx.snapshot(to)` | path van de centrale holai.db en een awaitable consistente kopie ervan (`await ctx.snapshot('<path>')`) — noodherstel-stijl (de backup-plugin levert daarmee de hele toestand mee) |

Meer nodig? Stel een uitbreiding van deze tabel voor in plaats van de
context te omzeilen — de tabel is het distributiestabiele contract
(gebundelde map en npm-packages krijgen exact dezelfde API).

### Sidecar-services zonder de docker socket

Een plugin mag een `docker-compose.yml` neerzetten naast `index.js` — het
installatieprogramma voegt die samen met de hoofdstack (`COMPOSE_FILE` in
`.env`; in een GPU-setup ook het zusterbestand
`docker-compose.gpu.yml`), dus je service sluit zich aan op het
holai-netwerk en is bereikbaar bij naam (`http://<service>:<port>`; kies
een naam die niet kan botsen met de eigen services van de core). Doctor
waarschuwt wanneer hij niet is samengevoegd. Doe in dit geval nooit een
`require()` van de docker-SDK of mount de socket voor deze doeleinden.
Details: [deployment.md](deployment.md).

## 5. `ui/index.html` (optioneel admin-scherm)

Eigen HTML-pagina geserveerd op `/plugins-ui/<name>/`, door het dashboard
ingelijst als iframe:

```html
<script>
  const headers = () => ({
    authorization: `Bearer ${localStorage.getItem('holai_token')}`,
    'content-type': 'application/json',
  });
  fetch('/api/v1/plugins/my_plugin/status', { headers: headers() }).then(r => r.json())
</script>
```

### Dashboard-widgets (optioneel)

Een plugin kan compacte, live tegels aanbieden voor het startscherm van het
dashboard. Ze worden gedeclareerd in het manifest:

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

`size` is de standaardoppervlakte op het dashboardraster (breedte × hoogte
in rastercellen), `min`/`max` begrenzen waar de gebruiker hem naartoe kan
wisselen. De HTML leeft in `ui/widgets/<id>.html` — geserveerd op
`/plugins-ui/<name>/widgets/<id>.html` en door het dashboard ingelijst als
klein same-origin iframe, dus hetzelfde contract geldt als voor de
admin-pagina: de i18n-loader (`/plugins-i18n.js`, `data-i18n`,
`holaiT.ready.then(boot)`), het themacontract (`holai_theme` in localStorage
+ postMessage `holai-theme`) en het gedeelde token
(`localStorage.getItem('holai_token')`) om de eigen routes van de plugin aan
te roepen. Houd een widget zelfvoorzienend, met transparante achtergrond en
zonder scrollen — hij tekent in een rastercel van 88 px per rij en ververset
zijn data zelf met een timer (de kern pusht niets naar widgets). Het
startscherm van het dashboard draagt ook twee ingebouwde `core`-widgets
(systeem-health, live gebeurtenissen) die geen plugin levert; de indeling
per gebruiker (volgorde + oppervlakten) bewaart de route `/dashboard/layout`
van de kern.

Runtime-widgetkaarten: naast de statische manifestlijst kan een plugin een
methode `widgets(ctx)` in `index.js` implementeren die extra declaraties
teruggeeft — de kern voegt beide lijsten samen per id (een runtime-invoer
wint het conflict). Tuya gebruikt dit om per apparaat dat werkelijk
metingen rapporteert een grafiekkaart aan te bieden (stekkers en hubs
zonder metingen krijgen er geen — hun schakelaars leven in het
overzichtswidget)
(`entry: "widgets/device.html?dev=<id>"` — de widget haalt de
apparaat-id uit de query van zijn eigen URL). Houd de hook goedkoop: hij
draait bij elke `/dashboard/widgets`-aanroep, serveer dus alleen gecachte
data en geef `[]` terug als er niets is; een trage of foutief hook degradeert
gewoon naar de statische lijst.

Widgetinstellingen: een widget die een instellingen-UI wil, declareert
`"settings": true` in zijn manifest-invoer (of in zijn runtime-kaart uit
`widgets(ctx)`) — de ⚙-knop verschijnt **alleen bij die widget**. De
widget-iframes zijn same-origin, dus de handdruk is een simpele
functieaanroep, zonder race: het dashboard roept
`iframe.contentWindow.holaiWidgetSettings()` aan (herhalend zolang de
widget nog monteert of data laadt), en de widget geeft zijn schema en
huidige waarden terug — `fields` zijn
`{id, type:'select'|'multi', label, options:[{v,l}]}` (labels al vertaald
met de eigen i18n van de widget; `options` mag dynamisch zijn, bijv. de
apparaatlijst), `values` zijn de huidige instellingen; `null` betekent
"nog niet klaar". De aanroep kan de huidige ontwerpwaarden meekrijgen —
een widget kan zijn opties live herbouwen (Tuya: de vinklijst van
apparaten volgt de online/alle-schakelaar vóór het toepassen). Het dashboard
tekent een generieke modal (select = keuzeknoppen, multi = vinkjes) en
slaat bij toepassen de waarden op als het `s`-object van het
indelingselement (per gebruiker, in `/dashboard/layout`) en herlaadt de
iframe met `?s=<urlencoded json>` — de widget leest zijn instellingen uit
de eigen URL:

```js
let S = {};
try { S = JSON.parse(new URLSearchParams(location.search).get('s') || '{}'); } catch { }
```
Native clients (het dashboard-tabblad in de mobiele app) sluiten dezelfde widgetpagina’s in WebViews in en geven `?token=` mee (de authenticate van de core accepteert die op elke route) en `?lang=` — de taal uit de URL gaat boven localStorage, dat een vreemde WebView niet heeft.

Tuyas widgets gebruiken dit: de overzichtskaart filtert alleen-online
tegen alle apparaten plus een vinklijst per apparaat (het overzicht is
alleen schakelaars); de apparaatkaart kiest de grafiekperiode
(24 u / 7 d / 30 d) en welke parameters geplot worden (de kaart is alleen
grafieken). Dezelfde widgetsoort kan meerdere keren met verschillende
instellingen geplaatst worden (het indelingselement draagt `iid`) — bijv.
twee kaarten van hetzelfde apparaat: één plot temperatuur, de andere
luchtvochtigheid.

## 6. i18n voor de admin-pagina

Pagina's voegen de gedeelde loader een keer in
(`<script src="/plugins-i18n.js"></script>`) en:

- markeren teksten met `data-i18n="KEY"` (textContent),
  `data-i18n-ph="KEY"` (placeholder), `data-i18n-title="KEY"` (title);
- zetten vertalingen als platte `{ KEY: "text with {vars}" }`-objecten in
  `ui/i18n/{en,ru,es,de,pl,fr,nl}.json` (en is de fallback-tabel);
- gebruiken `const t = window.holaiT.t;` voor dynamische strings
  (`t('KEY', {count})`).

De gekozen taal volgt de `holai_lang` van het dashboard (live,
storage-event). Een werkende `t()` wordt synchroon beschikbaar gesteld,
maar geeft de raw-key terug totdat de taaltabel is binnengekomen — een
pagina die direct vertaalde content tekent (lijsten, knoppen) wacht op
`holaiT.ready` vóór de eerste render en mag zijn dynamische delen opnieuw
renderen op het `holaiT:lang`-event wanneer de gebruiker van taal wisselt.

Thema-contract: plugin-pagina's komen standaard in het zwart en volgen het
gemeenschappelijke thema van het dashboard — bij het laden lezen ze de
localStorage-sleutel `holai_theme` (`"light"` / `"dark"`, standaard
`"dark"`), luisteren naar storage-events op die sleutel en naar
`{type:'holai-theme', theme}`-postMessages van het bovenliggende frame, en
de pagina spiegelt het palet met een `html.light`-klasse.
Modal-sluiercontract: de achtergrond van een vaste modal dekt alleen de plugin-iframe — klikken op de app-rand eromheen zouden doodvallen. Een pagina met vaste modals meldt `{type:'holai-modal', open}` aan de ouder bij elke open/dicht; de dashboard-host dimt en vervaagt dan de HELE app ROND de iframe (het frame blijft boven de sluier gestapeld) en antwoordt op een tik op de sluier met `{type:'holai-modal-close'}` — de pagina sluit daarop zijn open modals. Als `window.parent === window`, is de hele uitwisseling overbodig.

## 7. Data-dir-toestand

Bewaar toestand in `ctx.sqlStore` — de centrale SQLite-db is de enige
persistente toestandslaag, en de backup-zip verscheept precies die db.
De ENIGE uitzondering: mappen die een gebruiker met een externe app mag
openen/bewerken (een teksteditor, Obsidian …) moeten als platte
bestanden leven — declareer ze (`manifest.backup.include`) en de
backup-zip verscheept ze mee. De
data dir (`ctx.dataDir`) is voor runtime-artefacten (caches,
staging-bestanden); bestanden die daar bewust worden geplaatst vallen
terug als legacy-imports: wanneer de store leeg is, wordt een
`<file>.json` met dezelfde toestandsvorm bij de eerste lezing geïmporteerd
en verwijderd. Wanneer het TOESTANDSFORMAT over versies heen wijzigt,
schrijf een genummerde descriptor `migrations/0020-add-field.js` met
`up(state)/down(state)` (levenscyclus: [marketplace.md](marketplace.md)).

## 8. Lokale development-workflow

1. Maak `server/plugins/my_plugin/` aan in je draaiende instance met de
   bestanden hierboven; de loader pakt hem op bij restart — bewerken +
   herstarten (`npm run dev` herlaadt bij opslaan; herstart in het
   Docker-deployment de core-container na plugin-bewerkingen).
2. Test het tool met voice of via de API:
   `POST /api/v1/tools/my_plugin {"action":"list"}` (Bearer-token van
   `POST /api/v1/auth/login`).
3. Test routes/UI in het plugins-scherm van het dashboard.
4. Debug het geval "de agent koos hem slecht" door de manifest-
   `description` en de per-actiebeschrijvingen scherper te maken.

## 9. Publiceren naar npm

1. Voeg `package.json` toe aan de plugin-map:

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

2. `npm publish` (scoped packages hebben `--access public` nodig).
3. Installaties/updates komen daarna vanuit het dashboard: zoeken op
   keyword → Install → scope-diff goedkeuren → de core staget, valideert,
   migreert, swapt, doet de health-check en schrijft
   `plugins.lock.json`. Rollback zet de catalogus van de vorige versie
   terug.
4. De prioriteitsregel beschermt je: een lokale map met dezelfde naam in
   `plugins/` IS de bron van waarheid; marketplace-operaties weigeren
   lokale bewerkingen te overschrijven (HTTP 409 + `{force: true}` om
   bewust weg te gooien). Details: [marketplace.md](marketplace.md).

## 10. Referentie-implementaties

| plugin | toont |
|---|---|
| `manage_light` | minimaal tool, geen routes/UI ([plugins/manage_light.md](plugins/manage_light.md)) |
| `esphome` | presets, data-dir-eigen configuraties, child_process CLI + optionele sidecar-service (`ctx.env`-gestuurd), rijke UI-pagina ([plugins/esphome.md](plugins/esphome.md)) |
| `google_docs` | OAuth2-flow in routes, multi-account store in `ctx.dataDir`, token-refresh, Google REST-calls ([plugins/google_docs.md](plugins/google_docs.md)) |
| `cameras` | `ctx.publish` (telefoonpush bij events) + `ctx.token` (machine-JWT naar een worker-container), media-proxying, eigen gedockte detector ([plugins/cameras.md](plugins/cameras.md)) |
| `orbit` | gratis externe API's zonder keys (Open-Meteo, Nager.Date), timezone-aware scheduler in het core-proces, `ctx.publish`-herinneringen, grote admin-UI ([plugins/orbit.md](plugins/orbit.md)) |
| `backup` | `ctx.snapshot` (consistente db-kopie), pure-node zip R/W (`lib/zip.js`), OAuth Drive + minimale FTP (net) + S3 SigV4 zonder dependencies, gestagede pending-restore die de core bij de restart verbruikt, format-3-packing van gedeclareerde extras ([plugins/backup.md](plugins/backup.md)) |
| `obsidian` | alles-fallback tooling: MCP-brug (streamable-HTTP + stdio-child) naar de echte obsidian-mcp-server, directe-bestands-gedegradeerde modus, isomorphic-git auto-commit-watcher, `backup.include`-kluis ([plugins/obsidian.md](plugins/obsidian.md)) |
| `composio` | brug naar cloud-SaaS: lazy ESM-SDK-laden (`import('@composio/core')` vanuit een CJS-plugin), OAuth-handshakes alleen met key aan Composio-kant, agent-gateway in drie stappen (kits/find/run) ([plugins/composio.md](plugins/composio.md)) |
| `tuya` | cloudclient zonder dependencies: HMAC-ondertekende REST (alleen crypto-primitieven), tokencache + refresh, apparaatcache + DP-code-mapper in de `warmup`-tick, credentials samengevoegd uit env/store ([plugins/tuya.md](plugins/tuya.md)) |

## Valstrikken (projectconventies)

- Route-bestanden exporteren factories die de geïnjecteerde deps
  meekrijgen, bijv.
  `module.exports = function routes({ pluginManager, agent, settingsStore })`
  — koppel nieuwe deps in `src/index.js` (alleen relevant voor
  core-side-routes).
- Svelte JSX-stijl `\"`-escapes zijn ongeldig in markup — geef strings door
  als JS-expressies of herquote (dashboard-HTML-embedding).
- Escape HTML uit gebruikersdata (`&<>"`) vóór injectie.
