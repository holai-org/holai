# zwave — Z-Wave-apparaten via Z-Wave JS UI

Een kant-en-klaar plugin dat **Z-Wave-apparaten** (lampen, stopcontacten,
muurschakelaars, rolluiken/vitrages, ventilatoren, thermostaten,
sloten, sirenes en elke sensor die de controller interviewt) aan holai
koppelt. De hersenen van de integratie zijn
**[Z-Wave JS UI](https://zwave-js.github.io/zwave-js-ui/)** (de
standaard Z-Wave-gateway): die praat met de USB-controller en
publiceert alles naar een **MQTT-broker**; de plugin spreekt met die
broker volgens de officieel gedocumenteerde topic-API
(`<prefix>/<knoop>/…/set` voor het schrijven van waarden, de
gateway-API's `getNodes`/`startInclusion`/scènes, `<knoop>/status`
voor beschikbaarheid, `<knoop>/nodeinfo` voor details). Aan boord: een
apparaatcache uit het `getNodes`-antwoord, live toestand via
abonnement, een commandomapper, scène-aanroep, inclusiebeheer, een
statuspoller en 5-minutenhistorie.

| | |
|---|---|
| Tool | `zwave` (rol `kid`; scopes `devices:zwave:read` / `devices:zwave:write`) |
| Dashboard | Apparaatraster met schakelaars/schuifregelaars/sensoren, hernoemen, inclusieknop, scènes, historiegrafieken, runtime-widgetkaarten |
| Instellingen | MQTT-broker-URL, basistopic, gateway-naam, gebruiker/wachtwoord |
| Toestand | db-rijen `plugin-zwave-*` (`config`, `aliases`, `hist-…`) — geen bestanden op schijf |
| Externe diensten | Een **MQTT-broker** (de plugin levert een `mosquitto`-sidecar mee) + **Z-Wave JS UI** (sidecar, heeft de USB-controller nodig) — beide degraderen met hints wanneer ze ontbreken |

## Eén huis, één broker

Dit is een integratie **op huisniveau**: elk apparaat in het
Z-Wave-netwerk is zichtbaar voor iedereen die de rol-/scope-controle
doorstaat. Apparaatnamen zijn de namen die je ze in de gateway gaf (de
hernoemknop slaat een lokale alias op waarop de spraakassistent
matcht, zonder de controller aan te raken).

## Hoe het werkt

- **Config: `url` / `base` / `name` / `username` / `password`** leven in
  `ctx.sqlStore`; de omgevingsvariabelen `ZWAVE_MQTT_URL`,
  `ZWAVE_MQTT_BASE`, `ZWAVE_MQTT_NAME`, `ZWAVE_MQTT_USERNAME`,
  `ZWAVE_MQTT_PASSWORD` werken als standaardwaarden (de store wint).
  Standaard-URL is `mqtt://mosquitto:1883` (de meegeleverde sidecar),
  standaardbasistopic `zwave`, standaardgateway-naam `zwave-js-ui` (het
  veld „name” uit de MQTT-instellingen van de gateway).
- **Eén MQTT-verbinding** abonneert op `<base>/#`. De apparaatenlijst
  komt uit de **`getNodes`-API-aanroep van de gateway** (namen, ruimtes,
  productinfo en elke valueId met zijn mogelijkheden); retained
  waarde-topics vullen de live-toestandscache, waardoor leesacties nooit
  het net raken en spraakantwoorden direct zijn. `…/status`-topics
  dragen de klaar/dood-vlag, `…/nodeinfo` voegt hernoemingen en
  productwijzigingen samen.
- **Topic-modi**: de gateway publiceert waarden óf als
  `<ruimte>/<naam>/<Klasse>/endpoint_N/<Eigenschap>` (named-modus), óf
  als `<ruimte>/<id>/<cc>/<endpoint>/<property>` (valueId-modus), plus
  met een streepje samengevoegde ruimte-naam-vormen voor
  status/nodeinfo. De plugin registreert alle vormen per knoop uit het
  `getNodes`-antwoord en attribueert elk binnenkomend topic exact — een
  tellerregister registreert onder beide eigenschapssleutels, een
  meervoudige schakelaar onder zijn endpoints.
- **Bediening** publiceert `{"value": …}` naar het waarde-topic +
  `/set`: `targetValue` `true/false` (binaire schakelaars), niveaus
  `0–99` (dimmers: on/off stuurt naar maximum/minimum), `targetColor`
  `"#rrggbb"` (omgerekend uit de gesproken HSV), `setpoint` in °C
  (thermostaten, begrensd tot het bereik van de waarde), `mode` op
  statustekst, `targetMode` `true/false` (sloten). Meervoudige apparaten
  accepteren een stopcontactnummer dat naar de endpoint mapt. Na de
  publicatie wacht de plugin (tot ~3 s) op de echo van de gerapporteerde
  waarde (`currentValue`) — Z-Wave-apparaten rapporteren asynchroon,
  dus de schrijfactie is bevestigd vóór het antwoord.
- **Beschikbaarheid**: knopen met statusrapportage tonen hun echte
  onlinetoestand; zonder die tellen ze als online (de plugin verzint
  nooit „offline”).
- **Inclusie**: `permit` start de inclusie (`startInclusion`-API) en
  sluit het venster zelf na de duur (10–300 s, standaard 60); de
  adminpagina toont de aftelling. Beveiligde (S2)-apparaten bevestigen
  hun sleutel in de gateway-frontend; het koppelen zelf is de
  koppelknop op het apparaat.
- **Vernieuwingslus**: elke 60 s bewaakt de plugin de MQTT-verbinding
  (de client verbindt vanzelf opnieuw) en herlaadt de knopenlijst na een
  herverbinding; elke 5 minuten gaan de verse numerieke metingen van
  alle apparaten de historie in; dagelijks snoeien na 370 dagen. Alles
  wat holai wijzigt publiceert `zwave.device` op de gebeurtenisbus.

## Installatie

1. **Installeer de plugin** (lokale map `server/plugins/zwave/`;
   herstart de core zodat de loader hem oppikt). De plugin levert een
   optioneel compose-sidecarbestand (`docker-compose.yml`) mee met
   **mosquitto + zwave-js-ui**; het installatieprogramme voegt het samen
   in de hoofdstack. Z-Wave JS UI heeft de **USB-controller** nodig:
   pas de `devices:`-mapping van de service aan (het stabiele
   `/dev/serial/by-id/…`-pad van jouw stick, gemapt naar `/dev/zwave`)
   en start: `docker compose up -d mosquitto zwave-js-ui`.
2. **Eerste configuratie in de gateway-frontend** (poort `8091` in de
   container, gepubliceerd op `127.0.0.1:8098`): Instellingen → Z-Wave →
   Serial Port `/dev/zwave`; daarna Instellingen → MQTT: zet de gateway
   aan, broker-URL `mqtt://mosquitto:1883`, topicvoorvoegsel `zwave` (de
   standaardbasis van de plugin). Die eenmalige configuratie gebeurt in
   de eigen interface van de gateway — op omgevingsvariabelen gebaseerde
   configuratie bestaat daar niet.
3. **Neem apparaten op** (gateway-frontend → „Add node”/inclusie, of de
   **Netwerk openen**-knop op de pluginpagina → koppelknop van het
   apparaat) en geef ze **ruimte-achtige namen** („kitchen light”).
4. **Configureer de plugin** op zijn pagina: broker-URL (binnen het
   compose-netwerk is `mqtt://mosquitto:1883` al juist), basistopic,
   gateway-naam (die uit de MQTT-instellingen van de gateway) en
   eventuele inloggegevens van de broker; druk op **Test**.
5. Zonder een bereikbare broker degradeert alles tot bruikbare hints met
   precies de ontbrekende stap, in plaats van te mislukken.

Z-Wave JS UI ergens anders draaien (een Raspberry Pi, de Z-Wave
JS-add-on van Home Assistant met een eigen MQTT-gateway, …) is even
goed — de plugin heeft alleen de broker-URL, het basistopic en de
gateway-naam nodig.

## Adminpagina (`#/pui/zwave`)

- **Verbinding** — broker-URL, basistopic, gateway-naam,
  gebruiker/wachtwoord (wachtwoord write-only), **Test** (verbindt,
  laadt de knopenlijst en telt apparaten), **Verwijderen**.
- **Nieuwe apparaten toevoegen** — een inclusieknop met
  aftelchip: opent het netwerk 60 s (of de gekozen duur), stopt
  automatisch; beveiligde apparaten bevestigen hun sleutel in de
  gateway-frontend.
- **Apparaten** — een raster van kaarten (filterveld + „toon offline”):
  een echte aan/uit-schakelaar voor elk schakelbaar apparaat (incl.
  stopcontacten van meervoudige apparaten), een helderheidsschuif op
  dimmers, rolluikpositie + open/dicht, slot, ±1° thermostaat, live
  sensoruitslagen (temperatuur, luchtvochtigheid, vermogen, energie,
  verlichtingssterkte, luchtdruk, batterij, …) als kaartregels, een
  eigenschappendetailweergave per apparaat en een globale vernieuwing;
  auto-verversing elke 15 s. Een klik op de kaartnaam hernoemt het
  apparaat inline (✓ slaat de lokale alias op, ✕/Esc annuleert; leeg
  herstelt de gatewaynaam) — de alias is waarop de spraakassistent en
  de zoekfunctie matchen. Het grafiekpictogram van de kaart opent de
  **historiegrafiek** (hieronder).
- **Scènes** — elke scène die in de gateway is opgeslagen, met een
  startknop.

## Historie en grafieken

Elke **5 minuten** samplet de plugin de verse numerieke eigenschappen
van elk apparaat in de centrale db — één opslagrij per apparaat en dag,
ge snoeid na **370 dagen** (een jaar grafieken). Het grafiekpictogram
opent een venster voor dat apparaat: om het even welke numerieke
eigenschap als reeks, vooraf gedefinieerde perioden (7 d / 30 d / 3 / 6 /
12 maanden) of een eigen bereik, automatisch of vaste bucketing. Voor
`power` integreert de grafiek de buckets naar energie (periodetotaal in
`kWh`, gestippelde cumulatieve lijn); voor tellers (`energy`, al in
kWh) somt hij de delta's op over tellerresets; voor gewone sensoren
toont hij de gemiddelde reeks met min/avg/max.

Historieroute: `GET /device/:id/history?from=&to=&bucket=&code=`.

## De tool `zwave`

`POST /api/v1/tools/zwave` (rollen `user+`; gasten kunnen niet — zoals
in holai's andere apparaatscopes hebben kid-tokens de scope-grant van
de admin nodig):

| action | argumenten | wat |
|---|---|---|
| `devices` | optionele `query` | lijst apparaten met type, onlinetoestand en laatste status (op naam gefilterd wanneer `query` gegeven is) |
| `value` | `device`, optionele `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | leest de sensorwaarden van één apparaat en antwoordt in woorden — vragen als „hoe warm is het in de keuken?”; metingen worden in echte eenheden gesproken (°C/%, lx, hPa, V/A/W/kWh — Z-Wave rapporteert echte eenheden, zonder herschaling). Classificatie via de eenheid: het wattregister van een teller is `power`, het kWh-register is `energy` |
| `control` | `device`, `command`, optionele `value`, `outlet` | schakelt een apparaat op (fuzzy gematchte) naam: `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `position` (0–100, rolluiken), `speed` (`low`/`medium`/`high` of een percentage), `temp` (°C, thermostaat), `mode` (op statustekst: heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | volledige apparaatdetails incl. de ruwe valueId-lijst (`dpCodes` met eigenschap, commandoklasse, endpoint, eenheid, lezen/schrijven) |
| `scenes` | — | de scènes die in de gateway zijn opgeslagen |
| `trigger` | `sceneId` | roept een scène aan (op id of naam) |
| `permit` | optionele `value` (seconden, standaard 60) | opent het netwerk voor nieuwe apparaten (alleen admin) |
| `dp` | `device`, `dpCode`, `dpValue`, optionele `outlet` | ruwe eigenschapsschrijfactie `{"<dpCode>": <dpValue>}` voor niet-afgedekte apparaten (alleen admin) |

De typische agentstroom: `devices {query:"slaapkamer"}` → `control
{device:"slaapkamerlicht", command:"off"}. Dubbelzinnige namen
retourneren de dichtstbijzijnde apparaatnamen in de foutmelding zodat
de spraakopvolging werkt. Voor sensorvragen volstaat
`value {device:"keuken"}` — de antwoordtekst is wat de assistent
uitspreekt.

## Routes (backend van de pluginpagina)

| Methode/Pad | Rol | Wat |
|---|---|---|
| `GET /api/v1/plugins/zwave/config` | admin | gemaskeerde config + verbindingsstatus + gatewayversie |
| `PUT /api/v1/plugins/zwave/config` | admin | slaat `{url, base, name, username, password}` op — leeg `password` behoudt het oude; verbindt opnieuw |
| `DELETE /api/v1/plugins/zwave/config` | admin | opgeslagen configuratie verwijderen |
| `GET /api/v1/plugins/zwave/test` | admin | verbindingsproef: aantal knopen + gateway-clientnaam + versie |
| `GET /api/v1/plugins/zwave/devices` | user | lijst apparaten met laatste status |
| `GET /api/v1/plugins/zwave/device/:id` | user | details incl. de ruwe valueId-lijst |
| `GET /api/v1/plugins/zwave/device/:id/history` | user | grafiekreeksen |
| `POST /api/v1/plugins/zwave/control` | user | gemapte bediening `{device, command, value?, outlet?}` |
| `PUT /api/v1/plugins/zwave/device/:id/name` | user | lokale alias opslaan/verwijderen |
| `POST /api/v1/plugins/zwave/refresh` | user | MQTT-client opnieuw verbinden en de knopenlijst opnieuw ophalen |
| `POST /api/v1/plugins/zwave/permit` | admin | `{seconds?}` het inclusievenster starten |
| `GET /api/v1/plugins/zwave/scenes` | user | de scènes van de gateway |
| `POST /api/v1/plugins/zwave/trigger` | user | `{sceneId}` een scène starten (publiceert `zwave.scene`) |
| `POST /api/v1/plugins/zwave/device/:id/commands` | admin | ruwe schrijfactie `{property, value, endpoint?}` |

## Testen

`server/tests/zwave.js` draait volledig offline tegen een **nep-MQTT-
client** die de gateway speelt (beantwoordt elke `api/<name>/set`-
aanroep): `node tests/zwave.js`. Het controleert de topicrouting in
beide gatewaymodi (named/valueId, met en zonder ruimte, tellerregisters
op eigenschapssleutels, node-status/nodeinfo, echofiltering), de
commandomapping voor dimmers/schakelaars/stopcontacten/rolluiken/
ventilatoren/thermostaten/sloten (incl. HSV→RGB en bereikbegrenzing),
fuzzy naammatching met suggesties, de sensor-`value`-formuleringen
(meertalige woordenlijsten, classificatie via eenheid, en/ru), scène-
aanroep via de gateway-API, inclusie (alleen admin, begrensd venster),
configroutes (gemaskeerd wachtwoord, write-only), historie-sampling +
aggregatie + grafiekroute en de rolandoening.

## Probleemoplossing

- **`MQTT broker unreachable`** — verkeerde URL of mosquitto draait
  niet: `docker compose up -d mosquitto`. Binnen het compose-netwerk is
  de broker bereikbaar als `mosquitto:1883` — niet `localhost`.
- **`the gateway did not answer the getNodes API call`** — de MQTT-
  gateway staat niet aan in Z-Wave JS UI (Instellingen → MQTT) of zijn
  topicvoorvoegsel wijkt af van de pluginbasis. De Test-knop zegt
  precies welke kant je moet repareren.
- **Test OK maar geen apparaten** — de controller heeft nog geen
  opgenomen knopen of de lijst is oud: druk op **Vernieuwen** (verbindt
  opnieuw en haalt `getNodes` opnieuw).
- **Een apparaat antwoordt „command not available”** — zijn valueIds
  bieden geen schrijfbare match (bijv. een zuivere sensor): de
  `dp`-actie schrijft elke ruwe eigenschap die de gateway accepteert.
- **Een apparaat is offline vlak na inclusie** — batterijapparaten
  slapen; statusrapportage volgt de knoopstatus in de gateway. Zonder
  enig status-topic telt de plugin apparaten als online.
- **Inclusie vindt het apparaat niet** — het venster is kort: druk op
  de koppelknop zolang de aftelchip zichtbaar is; beveiligde (S2)-
  apparaten bevestigen hun sleutel in de gateway-frontend.
- **Scènes leeg** — er zijn nog geen scènes in de gateway opgeslagen
  (maak ze in de frontend).
- **Nieuwe apparaten verschijnen niet** — de knopenlijst komt uit
  `getNodes`: druk op **Vernieuwen** of wacht op de volgende
  warmup-tick.
