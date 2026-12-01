# Architectuur

## AI Agent & Tools-patroon

De systeemkern fungeert als **Agent**; plugins dienen als **Tools** die de AI
dynamisch kan aanroepen. Elke plugin registreert zichzelf met een exacte
JSON-beschrijving van zijn mogelijkheden; de agent matcht het request tegen
de tools die beschikbaar zijn voor de huidige gebruiker en voert de
gekozen tool uit.

Voice-doorloop (de volledige pipeline):

1. De client neemt audio op in `.wav` (16 kHz PCM) en post die naar de core.
2. STT — de core stuurt de audio door naar een faster-whisper-container en
   ontvangt de getranscribeerde tekst.
3. Agent — de tekst gaat naar het AI-model (mock matcher, lokale of cloud
   LLM — zie [agent-and-language.md](agent-and-language.md)), dat het
   request matcht tegen de beschikbare tools.
4. Tool-uitvoering — de core roept de `execute()` van de plugin aan; het
   resultaat is een object `{success, message?, data?, error?}` waarvan
   `message` is wat de gebruiker hoort.
5. TTS & response — piper synthetiseert het antwoord; de client krijgt
   JSON + de response-audio.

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

Details over toestand, plugins en opslag staan hieronder; het REST-oppervlak
staat in [api.md](api.md), de admin-UI in [dashboard.md](dashboard.md).

## De toestand leeft in de database

Gebruikers, instellingen, env-variabelen, de plugin-aan/uit-selectie, de
plugin-lock en de AUDIT LOG leven in de SQLite-database (`holai.db`) — tabel
`store` (één rij per logische store, JSON-waarde: users / settings / env /
plugin-state / plugins-lock) en tabel `audit` (uitgesplitste filterkolommen +
volledige event-JSON, echte SQL-filtering). De `store`-interface-klassen
(`SqlStore`) zijn drop-in compatibel met oude JSON-file-stores, dus routes en
services blijven onaangetast.

- `holai.db` is de ENIGE persistente toestandslaag — geen JSON-fallback en
  geen migratie vanuit legacy-bestanden: een ontbrekende store-rij wordt bij
  het opstarten simpelweg gevuld met de defaults van de store. Het bestand
  leeft in de data dir (`data/holai.db`, `DB_PATH` overschrijft dit); een
  legacy-kopie in de root wordt bij de volgende start verplaatst.
- Bericht-/gespreksgeschiedenis wordt bewust NIET op deze manier
  gepersisteerd (voice-antwoorden zijn ephemere audio); retentie van het
  chat-log hoort bij de media store.
- Backup van de hele instance is de **backup**-plugin
  ([plugins/backup.md](plugins/backup.md)): die levert een geplande zip van
  uitsluitend de db-snapshot (format 2 — de toestand van elke plugin zit
  binnen de db als `ctx.sqlStore`-rijen) naar Google
  Drive (standaard)/FTP/S3 en herstelt die op een verse instance. Handmatig:
  kopieer `holai.db` (+ mediadirs). Legacy zips in format 1 met
  `data/plugin-data/**` erin restaureren nog steeds — de plugins importeren
  hun JSON-bestanden weer in de db bij de eerste lezing. Het verwijderen
  van het db-bestand reset het huishouden in feite volledig
  (users/settings/env/plugin-selectie keren terug naar defaults: default
  admin/admin, mock provider, geen env-sleutels).

## Rechten & rollen

Toegangscontrole is verdeeld in twee lagen: **wie vraagt** (gebruikersrollen)
en **wat een plugin mag** (permission scopes). Beide worden door de core
afgedwongen voordat er een tool wordt uitgevoerd.

### Gebruikersrollen

| Rol | Wie | Mogelijkheden |
|------|-----|--------------|
| `admin` | Eigenaar | Alles: plugins installeren/bijwerken/verwijderen, env-config, wisselen van AI-provider, gebruikersbeheer |
| `user` | Familielid | Alle plugins aanroepen met `minRole: user`, apparaatstatussen bekijken |
| `guest` | Tijdelijk | Alleen plugins met `minRole: guest` (lampen, muziek); geen toegang tot geschiedenis, geen gevoelige tools |
| `kid` | Kinderen | Gewhitelistte tools + tijdsbeperkingen (stille uren). De rol-poort laat alleen tools door die op het laagste `kid`-niveau zijn gedeclareerd — gasten en gebruikers halen die ook (licht, muziek, tijd/alarms); de witte lijst per gebruiker versmalt verder — sloten, camera's, backups etc. blijven onbereikbaar |

Rolbepaling:

1. Clients authentiseren met een JWT (uitgegeven bij login); de rol zit
   ingebed in het token.
2. Voor voice mapt een optionele sprekerherkenningsstap (voice embedding)
   de audio op een huishoudprofiel; bij lage betrouwbaarheid valt het
   request terug op de rol met de minste rechten (`guest`).

### Permission scopes

Plugins declareren wat ze nodig hebben in `manifest.json`. De Agent ziet
alleen de tools die de huidige gebruiker mag aanroepen, en bij de
tool-uitvoering worden de scopes opnieuw gecontroleerd
(defense in depth):

```json
{
  "name": "manage_light",
  "permissions": {
    "scopes": ["devices:lights:write"],
    "minRole": "user"
  }
}
```

Scope-conventie: `<domain>:<resource>:<action>` — bijv.
`devices:lights:write`, `media:music:play`, `system:exec`,
`data:history:read`, `network:external` (elke uitgaande HTTP-call vanuit
een plugin).

Interne (core-)operaties gebruiken dezelfde conventie:
`plugins:install` / `plugins:update` / `plugins:remove`, `env:write`
(waarden worden in responses altijd gemaskeerd), `settings:ai-provider`.

### Afdwingingsflow

```text
voice/HTTP request → auth token / speaker ID → role
    → tool list filtered by role (the LLM only sees allowed tools)
    → agent picks tool → callTool()
    → permission check: role ≥ minRole AND scopes ⊆ user's granted scopes
    → execute → audit log (who, which tool, args, result, timestamp)
```

Elke uitvoering wordt weggeschreven naar de audit log, zichtbaar in het
Admin Dashboard — zo kun je altijd beantwoorden "welk commando heeft om 3
uur 's nachts de lampen uitgezet".

### Rechten & toestemmingen configureren (hoe doe je dat)

Alles leeft in het dashboard; geen configuratiebestand nodig.

| Wat | Waar | Stuurt |
|---|---|---|
| Accounts & rollen | **Gebruikers** | gebruikers aanmaken, de rol kiezen (`admin`/`user`/`guest`/`kid`), wachtwoorden |
| Tool-witte lijst per gebruiker | **Gebruikers** → „toegestane tools" | multiselect over de momenteel geïnstalleerde tools (schakelchips, opgeslagen als komma-gescheiden lijst, `tuya, media_library`); leeg = alles wat de rol toestaat. Gefilterde tools verdwijnen uit de toollenlijst van het LLM EN worden bij uitvoering geweigerd |
| AI-rechtenmodi | **AI-rechten** | per gebruiker: `altijd toestaan` / `elke keer vragen` / `weigeren` voor externe providers, stuuracties van tools, losse apparaten, losse scenario's (zie „AI-rechten & consent" hieronder); de „Altijd”-knop in de consent-dialoog schrijft naar dezelfde opslag |
| Stille uren voor kinderen | **Gebruikers** → stille-uren-schakelaar + begin/einde | tijdens het venster wordt elke tool-aanroep van het kind geweigerd (403, vóórdat er ook maar iets loopt) |
| Plugin-scopes | **Marketplace** bij installatie | de gedeclareerde scopes worden getoond en eenmaal per installatie/update goedgekeurd; niet per gebruiker |
| Speaker-identiteit | `config.yaml` van de speaker (`core.username/password`) | elke speaker logt in ALS een huishoudgebruiker — de speaker in de kinderkamer logt in met het kinderaccount, dus rol, witte lijst, stille uren en consent gelden ook daar |

Een praktische kindersetup:

1. Maak het kind-account aan met rol `kid` (de eigen login werkt ook in een
   eigen telefoon-/tablet-app van het kind).
2. Zet de tools op de witte lijst die het kind mag gebruiken — bijv. `tuya`
   voor de lamp in zijn kamer en `media_library` voor muziek. Let op de
   beperking in twee lagen: een `kid` moet eerst het `minRole` van elke tool
   halen (alleen licht, muziek en tijd/alarms zijn op het laagste `kid`-niveau
   gedeclareerd — dat halen gasten ook — sloten, camera's, backups, scenario's, webacties blijven
   voor kinderen onbereikbaar wat de witte lijst ook zegt), en de witte
   lijst versmalt daarna wat overblijft.
3. Zet de stille uren aan (bijv. 21 → 7): 's nachts beantwoordt de AI alleen
   algemene vragen — elke tool-aanroep wordt met een heldere melding geweigerd.
4. Geef het kind een **eigen speaker**: richt diens `config.yaml` op de core
   met gebruikersnaam/wachtwoord van het kind. Spraakverzoeken van die speaker
   draaien onder de rol van het kind — witte lijst, stille uren en
   AI-rechtenmodi gelden precies zoals op zijn telefoon. Een algemene vraag
   krijgt 's nachts nog steeds antwoord (geen tool, geen provider als het
   lokale model antwoordt), het huis bedienen niet.
5. Consent voor het kind: een `ask`-verzoek van het kind wordt beantwoord
   door de dialoog van zijn eigen app óf door **elke admin** (de ouder) —
   de app van de ouder toont de open verzoeken van het hele huishouden en
   kan ze op afstand goed- of afkeuren. „Altijd toestaan” wordt daarmee
   feitelijk een ouderlijke beslissing.

Alles wat het kind doet komt in hetzelfde auditlog terecht (gebruiker, tool,
argumenten, resultaat) — inclusief welke externe provider antwoordde, wanneer
om consent werd gevraagd en wie het verleende.

## Waar gewijzigde code thuishoort

Belangrijkste punten uit de bronlayout (de core is `server/src/`):

| Gebied | Bestanden |
|---|---|
| HTTP-entry + serveren van plugin-UI | `server/src/index.js` |
| Plugin-laden, route-mounting, tool-filtering | `server/src/core/PluginManager.js` |
| Gestagede plugin-updates, npm-marketplace | `server/src/core/PluginUpdater.js` |
| SQLite-toestand + audit | `server/src/core/sqlStore.js`, `server/src/core/audit.js` |
| Voice-pipeline-routes | `server/src/routes/voice.js`, `server/src/routes/chat.js` |
| Agent + LLM-providers | `server/src/services/agent.js` |
| Tunnel voor externe toegang | `server/src/services/hubSession.js`, `hub/server.js` |
| Machine-auth voor plugin→core-calls | `server/src/core/auth.js` (JWT_SECRET) |

## AI-afbakening & code-integriteit

Een externe AI met geïnjecteerde prompt (of gewoon buggy) mag nooit in staat zijn holai-code te patchen of bij het OS te komen. De verdediging is gelaagd:

- **Het agent-oppervlak is een gesloten toollenlijst.** Het model kan alleen `{tool, args}` uitbrengen tegen de manifests die het kreeg, en `callTool` valideert elke aanroep opnieuw: onbekende parameters worden geweigerd, `enum`-velden (bijv. `action: on|off` bij het licht, `action: status|run` bij de backup) werken als waardewitte lijst, string-/getaltypes worden strikt gecontroleerd (`PluginManager.validateArgs`). Geen enkel schema bevat vrije shell-strings, paden of codefragmenten — een „voer commando uit”-tool bestaat niet. Rol, scopes en (voor kinderen) stille uren worden bij uitvoering opnieuw gecontroleerd, niet alleen bij het samenstellen van de lijst.
- **Gevaarlijke primitieven zijn nooit agent-tools.** Schrijfrechten op codeniveau (marketplace-installatie, plugin-herstel, migraties) en het starten van processen (esphome-compilatie, backup-CLI) leven uitsluitend achter admin-routes van het dashboard; de voor de agent zichtbare backup-tool kan alleen `status`/`run`. Plugin-pakketten komen van de marketplace die de admin koos — een installatie door de admin is een expliciete vertrouwensbeslissing.
- **OS-niveau (Docker-deployment).** De core-container draait met een **rootbestandssysteem dat alleen leesbaar is** (`read_only: true`, `/tmp` op tmpfs): `server/src`, `node_modules` en `dashboard/dist` zijn tijdens runtime fysiek onbeschrijfbaar — zelfs een volledig gecompromitteerd proces kan de code niet wijzigen; alleen de plugin-bind-mount, het datavolume en `/tmp` zijn beschrijfbaar, en de Linux-capabilities zijn afgepakt (`cap_drop: [ALL]`, `no-new-privileges`). Een gemanipuleerd plugin-bestand is het enige resterende persistente codepad — bekijk de plugins-map even nauwkeurig als de marketplace.
- **Zonder Docker (bare metal).** Draai `npm start` onder een toegewijde, niet-administratieve OS-gebruiker en ontneem die gebruiker schrijfrecht (NTFS-ACL / chmod) op `server/src`, `server/dashboard` en `node_modules`. Dan kan het Node-proces zijn eigen code niet patchen, zelfs niet als een laag bezwijkt.

Integriteit is observeerbaar: elke tool-aanroep, plugin-installatie/-herstel en rechtenwijziging komt met de handelende gebruiker in het auditlog terecht.

## AI-rechten & consent

Een eigen laag boven de code-integriteit: WAT de AI zelfstandig mag gebruiken, per gebruiker. Drie modi per object — **allow** (handelt vrij), **ask** (elk gebruik wacht op bevestiging: een dialoog in de app, een gesproken ja-nee op de speaker; de standaard) en **deny** (de AI mag het niet aanraken). Objecten:

| soort | wat |
|---|---|
| `provider` | een externe AI-dienst (openrouter, openai, anthropic) — queries verlaten het huis niet zonder consent; lokaal ollama/llamacpp vraagt nooit |
| `tool` | de stuuracties van een tool (muziek afspelen, in de kluis schrijven, een scenario starten …) — alleen-lezen queries vragen nooit |
| `device` | één bestuurbaar apparaat (tuya control per opgelost apparaat, manage_light-kamers) |
| `scenario` | één door de gebruiker gedefinieerd scenario (een door de AI gestarte run) |

Mechaniek: de poort (`src/core/consent.js`) controleert de modus; bij `ask` publiceert hij een `consent.request`-event en houdt de pijplijn aan tot de gebruiker antwoordt (`POST /consent/respond`, timeout ~45 s → weigering). De Flutter-client toont de dialoog (één keer toestaan / altijd / weigeren); de speaker-bridge spreekt de vraag uit en leest het gesproken ja-nee. „Altijd” verheft de modus van het object. Moduswijzigingen beheert de admin in het dashboard (pagina AI-rechten) en komen in het auditlog.

Door de gebruiker geschreven logica vraagt nooit: autostart van scenario's (event, voorwaarde, schema) en geketende stappen lopen zonder de poort — de scenario-editor is de uitdrukkelijke wil van de gebruiker. Mechanisch: de kern markeert elke plugin-pseudogebruiker-aanroep met `ctx.aiCall = false` (PluginManager) en de poort-plugins (tuya, manage_light, scenarios) slaan dan `ctx.confirm` over — een aanroep uit de chat of het dashboard door een echte gebruiker vraagt nog steeds. Zo kan een externe AI geen apparaat bedienen zonder consent, en verleende consent wordt ingetrokken door de modus op `deny` te zetten in het dashboard.
