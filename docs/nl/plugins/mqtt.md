# mqtt — apparaten via de MQTT-broker

Een kant-en-klaar plugin die **generieke MQTT-apparaten** verbindt met
holai (DIY-lampen, stopcontacten, rolluiken, ventilatoren, thermostaten,
sloten, sensoren en meters waarvan de firmware al MQTT spreekt). Geen
gateway ertussen: de plugin is zelf de MQTT-client — hij abonneert op de
hele broker, houdt de live status bij van de apparaten in zijn
**apparatenregister**, zet gesproken opdrachten om in gepubliceerde
payloads en ontdekt nieuwe apparaattopics onderweg. Inbegrepen: een
opdracht-mapper met metingen in echte eenheden, beschikbaarheidsvolging,
statuspolling en 5-minuten historie.

| | |
|---|---|
| Tool | `mqtt` (rol `kid`; scopes `devices:mqtt:read` / `devices:mqtt:write`) |
| Dashboard | Register-editor, paneel gevonden topics, apparatenraster met schakelaars/schuifregelaars/sensoren, hernoemen, historiegrafieken, runtime-widgets |
| Instellingen | MQTT-broker-URL, gebruikersnaam/wachtwoord |
| Status | db-rijen `plugin-mqtt-*` (`config`, `devices`, `aliases`, `hist-…`) — geen bestanden op schijf |
| Externe diensten | Een **MQTT-broker** (de plugin levert een `mosquitto`-sidecar mee) — degradeert met hints wanneer die ontbreekt |

## Eén huis, één broker

Dit is een **integratie op huisniveau**: elk geregistreerd apparaat is
zichtbaar voor iedereen die de rol-/scope-controle van de tool passeert.
Apparaatnamen zijn die uit het register (de hernoemknop bewaart een
lokale alias waarop de spraakassistent matcht — de broker wordt daarbij
niet aangepast).

## Hoe het werkt

- **Register in plaats van gateway.** Een kale broker kondigt niets aan,
  dus de apparatenlijst leeft in de db (`plugin-mqtt-devices`). Elk
  entry beschrijft één apparaat:
  - `name` — hoe jij en de assistent het noemen;
  - `stateTopic` — waar het apparaat zijn status publiceert (verplicht);
  - `commandTopic` — waar opdrachten worden gepubliceerd (optioneel —
    een read-only sensor heeft er geen nodig);
  - `availTopic` — optioneel beschikbaarheidstopic
    (`online`/`offline`, plat of `{"state":…}`);
  - `format` — `json` (standaard; een kale `true`/`false`/getal kan ook
    en belandt op de state-key) of `plain` (tekst/getal);
  - `keys` — JSON-key-overschrijvingen (`state`, `brightness`,
    `position`, `color`, `color_temp`, `setpoint` — standaard de
    simpele namen, de setpoint default is `target_temperature`);
  - `onPayload` / `offPayload` — eigen ON/OFF-payloads voor
    `plain`-apparaten (standaard `ON`/`OFF`);
  - `brightnessMax` — de helderheidsschaal van het apparaat (standaard
    255; zet 100 voor procent-apparaten);
  - `colorTempRange` — optioneel mireds-bereik `[min, max]`
    (standaard 153–500 als de gezien waarden mireds zijn; bij
    procentapparaten gaat het percentage er zo doorheen).
- **Eén MQTT-verbinding** abonneert op `#` (broker-internals `$SYS…`
  worden genegeerd). Elk bericht op het state-topic van een
  geregistreerd apparaat wordt geparsed en samengevoegd met de
  live-status in het geheugen — leesacties raken het netwerk nooit en
  spraakantwoorden blijven direct. De apparatenlijst zelf komt uit het
  register en overleeft een dode broker.
- **Bediening** publiceert op het command-topic van het apparaat. De
  ON/OFF-waarden volgen uit de laatst gezien status (`ON`/`OFF`,
  booleans, `1`/`0`); helderheid vertaalt het gesproken percentage naar
  de apparaatschaal, kleurtemperatuur naar mireds (bij
  procentapparaten blijft het percentage), kleur wordt gepubliceerd als
  `{h,s,v}`, rolluiken nemen `position`, de thermostaat-setpoint wordt
  op halve graden afgerond en begrensd op 5–40 °C. Na de publicatie
  wacht de plugin (tot ~2 s) tot het state-topic de verandering
  weerspiegelt. Een apparaat dat nooit status heeft gerapporteerd
  belooft geen opdrachten (eerlijk); de admin-actie `publish` schrijft
  elk willekeurig topic/payload voor alles wat de mapper niet kent.
- **Beschikbaarheid**: apparaten met een `availTopic` tonen hun echte
  onlinestatus; alles anders telt als online (de plugin verzint nooit
  „offline”).
- **Ontdekking**: elk niet-geregistreerd topic waarvan de JSON-payload
  herkenbare apparaatkeys draagt (`state`, `brightness`, `position`,
  `color`, `color_temp`, `temperature`, `humidity`, `battery`, `power`,
  `energy`, `voltage`, `current`, `illuminance`, `pressure`, `contact`,
  `motion`, …) belandt in een ontdekkingsbuffer (de 50 meest recente
  topics) met een voorbeeldpayload, een voorgestelde naam en
  opdrachttopic. Hij voedt het paneel „Gevonden topics” op de
  pluginpagina en de admin-actie `learn`.
- **Verversingslus**: elke 60 s houdt de plugin de MQTT-verbinding in
  leven (de client herverbindt zelf); elke 5 minuten gaan de verse
  numerische metingen van alle apparaten de historie in; dagelijkse
  opruiming na 370 dagen. Alles wat holai verandert publiceert
  `mqtt.device` op de eventbus.

## Installatie

1. **Installeer de plugin** (map `server/plugins/mqtt/`; herstart de
   core zodat de loader hem oppikt). De plugin levert een optioneel
   compose-sidecar-bestand (`docker-compose.yml`) met **mosquitto**;
   de installer merged het in de stack. Draait er al een broker als
   service `mosquitto` in de stack, dan smelten de definities samen —
   houd er precies één over. Indien nodig:
   `docker compose up -d mosquitto`.
2. **Richt je apparaten op de broker** (firmware-instellingen) en laat
   ze hun status-JSON op een state-topic publiceren.
3. **Registreer de apparaten**: houd het paneel „Gevonden topics” op de
   pluginpagina in de gaten — **Toevoegen** opent de editor
   voorgevuld (naam en opdrachttopic voorgesteld), pas aan en sla op.
   Of **Apparaat toevoegen** en vul de topics handmatig.
4. **Configureer de plugin** op zijn pagina: broker-URL (binnen het
   compose-netwerk is de standaard `mqtt://mosquitto:1883` al goed) en
   eventuele broker-credentials; druk op **Testen**.
5. Zonder bereikbare broker laadt de apparatenlijst alsnog uit het
   register; alleen bediening/publicatie heeft de verbinding nodig en
   antwoordt anders met bruikbare hints.

Een broker ergens anders (Raspberry Pi, NAS, …) is net zo goed — de
plugin heeft alleen de URL en de credentials nodig.

## Beheerpagina (`#/pui/mqtt`)

- **Verbinding** — broker-URL, gebruikersnaam/wachtwoord (wachtwoord
  write-only), **Testen** (verbindt en telt de registerapparaten),
  **Verwijderen** (het apparatenregister blijft).
- **Gevonden topics** — elk niet-geregistreerd topic dat op
  apparaatstatus lijkt, met de laatste payload en een **Toevoegen**-
  knop die de voorgevulde editor opent; ververs- en maak-leeg-knoppen.
- **Apparaten** — een raster van kaarten (filterveld + „offline tonen”):
  een echte aan/uit-schakelaar voor elk schakelbaar apparaat,
  helderheids- en kleurtemperatuurregelaars, rolluikpositie + open/
  dicht, slot vergrendelen/ontgrendelen, thermostaat ±1°, live
  metingen (temperatuur, luchtvochtigheid, vermogen, energie,
  verlichtingssterkte, luchtdruk, batterij, …) als kaartregels, een
  eigenschappendetailweergave per apparaat en een algemene verversing;
  auto-verversing elke 15 s. Klik op de kaartnaam om het apparaat te
  hernoemen (✓ slaat de alias op, ✕/Esc annuleert; leeg zet terug op
  de registernaam). De ✎-knop opent de **apparaateditor** (topics,
  payloadformaat, payloads, schalen), ✕ haalt het apparaat uit het
  register. Het grafiek-icoon van een kaart opent de **historiegrafiek**
  (hieronder).

## Historie en grafieken

Elke **5 minuten** bemonstert de plugin de verse numerische
eigenschappen van elk apparaat in de centrale db — één store-rij per
apparaat en dag, opgeruimd na **370 dagen** (een jaar grafieken). Het
grafiek-icoon opent een modal voor dat apparaat: elke numerieke
eigenschap als reeks, vooraf ingestelde perioden (7 d / 30 d / 3 / 6 /
12 maanden) of een eigen bereik, automatische of vaste bucketing. Voor
`power` integreert de grafiek de buckets tot energie (`kWh`-periodetotaal,
gestippelde cumulatieve lijn); voor meters (`energy`, al in kWh) telt hij
de verschillen op en verdraagt hij meterresets; voor gewone sensoren
toont hij de gemiddelde reeks met min/gem/max.

Historieroute: `GET /device/:id/history?from=&to=&bucket=&code=`.

## De `mqtt`-tool

`POST /api/v1/tools/mqtt` (rollen `user+`; gasten kunnen de tool niet
gebruiken — zoals in holai's andere apparaatscopes hebben kid-tokens de
door de admin toegekende scope nodig):

| actie | argumenten | wat |
|---|---|---|
| `devices` | optioneel `query` | het register met type, onlinestatus, laatste status en de ondersteunde opdrachten (op naam gefilterd) |
| `value` | `device`, optioneel `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | leest de metingen van één apparaat en antwoordt in gewone woorden — „wat is de temperatuur in de keuken?”; waarden worden in echte eenheden uitgesproken (°C/%, lx, hPa, V/A/W/kWh — apparaten rapporteren echte eenheden, zonder schaling) |
| `control` | `device`, `command`, optioneel `value` | schakelt een apparaat op (fuzzy gematchte) naam: `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, rolluiken), `temp` (°C, thermostaat), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | volledige details incl. topics, payloadformaat en key-mapping |
| `learn` | — | de ontdekkingsbuffer: niet-geregistreerde topics die op apparaatstatus lijken (alleen admin) |
| `publish` | `topic`, `payload` | ruwe publicatie voor alles wat de mapper niet kent — firmware-eigen payloads, herstartopdrachten, … (alleen admin; tekst die op booleans/getallen lijkt wordt geconverteerd) |

De typische agentflow: `devices {query:"slaapkamer"}` → `control
{device:"slaapkamer lamp", command:"off"}. Ambigue namen geven de
dichtstbijzijnde opties in de foutmelding zodat de verbale vervolgvraag
werkt. Voor metingen volstaat `value {device:"keuken"}` — de antwoordtekst
is wat de assistent uitspreekt.

## Routes (backend van de pluginpagina)

| Methode/Pad | Rol | Wat |
|---|---|---|
| `GET /api/v1/plugins/mqtt/config` | admin | gemaskeerde config + verbindingsstatus + tellers |
| `PUT /api/v1/plugins/mqtt/config` | admin | `{url, username, password}` opslaan — leeg `password` houdt het opgeslagen; herverbindt |
| `DELETE /api/v1/plugins/mqtt/config` | admin | opgeslagen verbinding verwijderen (het register blijft) |
| `GET /api/v1/plugins/mqtt/test` | admin | verbindingsprobe |
| `GET /api/v1/plugins/mqtt/discover` | admin | de ontdekkingsbuffer |
| `DELETE /api/v1/plugins/mqtt/discover` | admin | buffer legen |
| `GET /api/v1/plugins/mqtt/devices` | user | register met laatste status |
| `POST /api/v1/plugins/mqtt/device` | admin | apparaatdefinitie toevoegen (gevalideerd) |
| `PUT /api/v1/plugins/mqtt/device/:id` | admin | apparaatdefinitie wijzigen |
| `DELETE /api/v1/plugins/mqtt/device/:id` | admin | uit het register halen |
| `GET /api/v1/plugins/mqtt/device/:id` | user | details incl. topics en ruwe definitie |
| `GET /api/v1/plugins/mqtt/device/:id/history` | user | grafiekreeksen |
| `POST /api/v1/plugins/mqtt/control` | user | bediening `{device, command, value?}` |
| `PUT /api/v1/plugins/mqtt/device/:id/name` | user | lokale alias zetten/verwijderen |
| `POST /api/v1/plugins/mqtt/refresh` | user | MQTT-client herverbinden |
| `POST /api/v1/plugins/mqtt/publish` | admin | ruwe publicatie `{topic, payload}` |

## Testen

`server/tests/mqtt.js` draait volledig offline tegen een **nep-
MQTT-client** (`node tests/mqtt.js`): het controleert de register-CRUD
en -validatie, de topic-routing (status-samenvoeging, kale scalars,
plain-payloads, beschikbaarheid, uitsluiting van echo's en
opdrachtttopics, `$SYS`-filter), de ontdekkingsbuffer met suggesties,
de opdrachtmapping voor lampen/stopcontacten/booleans/rolluiken/
thermostaten/sloten (incl. schaalinferentie, mireds vs. percentage,
HSV-payloads), fuzzy naamherkenning met suggesties, de
`value`-uitspraak (meertalige woordenlijsten, en/ru), de ruwe actie
`publish`, configuratieroutes (gemaskeerd wachtwoord, write-only),
historie-sampling + aggregatie + grafiekroute en de rolcontrole.

## Problemen oplossen

- **`MQTT broker unreachable`** — verkeerde URL of mosquitto draait
  niet: `docker compose up -d mosquitto`. Binnen het compose-netwerk
  heet de broker `mosquitto:1883` — niet `localhost`.
- **Niets bij Gevonden topics** — de payload moet een JSON-object zijn
  met minstens één herkende apparaatkey (debugwaarden, app-heartbeats
  en `$SYS`-internals worden genegeerd); registreer het apparaat
  handmatig via **Apparaat toevoegen**.
- **Een apparaat antwoordt „not reported state yet”** — JSON-apparaten
  halen hun ON/OFF-waarden uit de laatst gezien status: wacht op het
  eerste statusbericht (of stuur er een) voor het bedienen.
- **Een apparaat antwoordt „command not available”** — zijn status
  heeft die mogelijkheid nooit getoond (bijv. een pure sensor): de
  actie `publish` schrijft elk topic/payload dat het apparaat accepteert.
- **Helderheid schiet voorbij** — het apparaat gebruikt vermoedelijk
  een procentuele schaal: zet `brightnessMax: 100` in de editor.
- **Apparaat toont offline terwijl het werkt** — het ingestelde
  beschikbaarheidstopic wordt niet gevoed (of zegt iets anders dan
  `online`/`true`); maak het veld in de editor leeg.
- **De apparatenlijst is leeg na een herstart** — het register leeft in
  de db en overleeft herstarts; ontbreekt de rij, voeg de apparaten
  dan opnieuw toe (de ontdekkingsbuffer helpt).
