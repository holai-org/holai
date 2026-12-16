# matter — Matter-apparaten via de Matter Server-controller

Een kant-en-klaar plugin die **Matter-apparaten** (lampen,
stopcontacten, muurschakelaars, rolluiken/vitrages, ventilatoren,
thermostaten, sloten, sirenes en elke sensor die het fabric bevat —
natieven Matter-apparaten én alles wat bruggen in het fabric brengen)
aan holai koppelt. De hersenen van de integratie zijn de **[Matter
Server](https://github.com/matter-js/python-matter-server)** (de
gecertificeerde Matter-controller-daemon van de Open Home
Foundation): die neemt de apparaten op in een eigen fabric en biedt
een officieel gedocumenteerde **WebSocket-API** op poort 5580
(`start_listening` als knoopdump, door de server gepushte
attribuutgebeurtenissen, schrijfacties `device_command` /
`write_attribute`, opname per code `commission_with_code`). Aan boord:
een apparaatcache uit de knoopdump, live toestand via gebeurtenissen,
een commandomapper met de echte Matter-schalen, opname per
koppelcode, een statuspoller en 5-minutenhistorie.

| | |
|---|---|
| Tool | `matter` (rol `kid`; scopes `devices:matter:read` / `devices:matter:write`) |
| Dashboard | Apparaatraster met schakelaars/schuifregelaars/sensoren, hernoemen, opname per code, historiegrafieken, widgetkaarten |
| Instellingen | WebSocket-URL van de Matter Server-controller |
| Toestand | db-rijen `plugin-matter-*` (`config`, `aliases`, `hist-…`) — geen bestanden op schijf |
| Externe diensten | De **Matter Server**-controller (de plugin levert een compose-sidecar mee) + een bereikbaar Matter-netwerk (mDNS, IPv6) — degraderen met hints wanneer ze ontbreken |

## Eén huis, één controller

Dit is een integratie **op huisniveau**: elk endpoint in het fabric
van de controller is zichtbaar voor iedereen die de rol-/scope-controle
doorstaat. Apparaatnamen zijn de namen die het apparaat (of zijn
brug) in `nodeLabel` draagt — de hernoemknop slaat een lokale alias op
waarop de spraakassistent matcht, zonder het fabric aan te raken.

## Hoe het werkt

- **Config: `url`** leeft in `ctx.sqlStore`; de omgevingsvariabele
  `MATTER_SERVER_URL` werkt als standaardwaarde (de store wint).
  Standaard-URL `ws://host.docker.internal:5580/ws` — daar publiceert
  de meegeleverde sidecar zijn WebSocket (Docker Desktop lost de host
  vanzelf op; op een Linux-host geef je de core-service
  `extra_hosts: ["host.docker.internal:host-gateway"]` mee of draai
  je de controller in het projectnetwerk met
  `ws://matter-server:5580/ws`).
- **Eén WebSocket-verbinding.** Bij het verbinden antwoordt de
  controller met zijn informatie (fabric-id, schema- en
  SDK-versie); `start_listening` dumpt eenmalig alle opgenomen
  knopen, en daarna pusht de controller live-gebeurtenissen:
  `attribute_updated` (`[knoop, "endpoint/cluster/attribuut", waarde]`),
  `node_added` / `node_updated` / `node_removed`, `endpoint_removed`.
  Leesacties raken nooit het net en spraakantwoorden zijn direct.
- **Endpoints zijn apparaten.** Elk endpoint met een echt
  apparaattype (lampen 0x0100…, stopcontacten, schakelaars,
  deurslot, raambedekking, thermostaat, ventilator, sensoren,
  elektrische sensor …) wordt een eigen holai-apparaat met het adres
  `knoop:endpoint` — een tweevoudige muurschakelaar is twee
  apparaten, stopcontactnummers zijn niet nodig. Root-/aggregator-/
  brugknoop- en puur dienstop-endpoints worden overgeslagen. Namen
  komen uit `nodeLabel` (gebrugde apparaten dragen die van zichzelf
  in BridgedDeviceBasicInformation), met terugval op de
  productnaam en `knoop N endpoint E`.
- **Bediening** stuurt wat Matter van nature spreekt:
  `device_command` On/Off/Toggle (OnOff), MoveToLevelWithOnOff
  (helderheid, niveau 0–254), MoveToHueAndSaturation plus een
  niveauschrijfactie (kleur uit de gesproken HSV; tint/verzadiging op
  de 0–254-schaal), MoveToColorTemperature (kleurtemperatuur in
  mireds, begrensd tot het fysieke bereik van de lamp), een
  `write_attribute`-actie op TargetPositionLiftPercent100ths
  (rolluiken — Matter telt 0 = open, 10000 = gesloten; de plugin
  rekent de gesproken 0–100 % „open” om), UpOrOpen/DownOrClose,
  een PercentSetting-schrijfactie (ventilatorsnelheid: de woorden
  low/medium/high of een percentage), Occupied-setpoint-
  schrijfacties voor verwarmen/koelen (°C × 100, gekozen naar de
  SystemMode van de thermostaat), een SystemMode-schrijfactie
  (heat/cool/auto/off …), Lock/Unlock (slot). Na de schrijfactie
  wacht de plugin (tot ~2,5 s) op de echo van het gerapporteerde
  attribuut — apparaten rapporteren asynchroon, zodat de schrijf-
  actie vóór het antwoord bevestigd is.
- **Metingen komen in echte eenheden binnen.** De plugin rekent de
  Matter-schalen om: temperatuur en luchtvochtigheid × 100 → °C/%,
  druk (kPa × 10) → hPa, verlichtingssterkte (log10-codering) → lx,
  vermogen/stroom/spanning (mW/mA/mV) → W/A/V, energie (mWh) →
  kWh, batterij (0–200) → %, rolluikposities naar „percent open”.
  De gesproken `value`-actie classificeert metingen op hun
  semantische sleutel, zodat de numerieke cluster-id's van Matter
  nooit aan de oppervlakte komen.
- **Beschikbaarheid**: de `available`-vlag van de controller is de
  echte onlinetoestand; knopen zonder die tellen als online (de
  plugin verzint nooit „offline”).
- **Opname van nieuwe apparaten**: in Matter loopt de richting
  omgekeerd aan het radio-koppelvenster — **het apparaat toont de
  code**. `pair` stuurt `commission_with_code` met de QR-string
  (`MT:…`) of de handmatige koppelcode van een apparaat in
  koppelmodus; de ontdekking loopt uitsluitend via het net (de
  sidecar heeft geen Bluetooth). Na de opname wordt de knoopdump
  ververst en verschijnen nieuwe endpoints in het raster.
- **Vernieuwingslus**: elke 60 s houdt de plugin de WebSocket in
  leven (automatisch opnieuw verbinden na een breuk, na de
  herverbinding opnieuw `start_listening`); elke 5 minuten gaan de
  verse numerieke metingen van alle apparaten de historie in;
  dagelijks snoeien na 370 dagen. Alles wat holai wijzigt publiceert
  `matter.device` op de gebeurtenisbus.

## Installatie

1. **Installeer de plugin** (lokale map `server/plugins/matter/`;
   herstart de core zodat de loader hem oppikt). De plugin levert een
   compose-sidecarbestand (`docker-compose.yml`) mee met de **Matter
   Server**-controller; het installatieprogramme voegt het samen in
   de hoofdstack. De controller heeft echte netwerktoegang voor mDNS
   nodig: de meegeleverde service draait met `network_mode: host` (de
   officiële aanbeveling — zet op Docker Desktop eerst de functie
   host networking aan). Start: `docker compose up -d matter-server`.
   Het fabric (koppelcodes) leeft in een Docker-volume — neem het op
   in back-ups.
2. **Neem apparaten op in het fabric van de controller.** Druk op de
   koppelknop van het apparaat en lees zijn code (QR-sticker /
   koppelscherm van zijn eigen app) of — voor apparaten die al aan
   een andere controller zijn opgenomen — laat die controller een
   koppelvenster openen („apparaat delen”) en plak de getoonde code.
   Voer de code in op de pluginpagina (**Apparaat koppelen**) — de
   controller doet de rest.
3. **Geef de apparaten ruimte-achtige namen** („keukenlicht”) — de
   naam gaat het `nodeLabel` in, dat de plugin leest (hernoemen in de
   app van het apparaat of het brugfrontend werkt ook).
4. **Richt de pluginpagina op de controller**:
   `ws://host.docker.internal:5580/ws` is voor de meegeleverde
   sidecar al juist; druk op **Test**.
5. Zonder een bereikbare controller degradeert alles tot bruikbare
   hints met precies de ontbrekende stap, in plaats van te mislukken.

## Adminpagina (`#/pui/matter`)

- **Verbinding** — controller-URL, **Test** (verbindt, dumpt het
  fabric en telt de apparaten), **Verwijderen**.
- **Nieuwe apparaten toevoegen** — een koppelcode-veld + knop: de
  controller neemt het apparaat via het net op; nieuwe endpoints
  verschijnen in het raster hieronder (hernoem ze daar).
- **Apparaten** — een raster van kaarten (filterveld + „toon
  offline”): een echte aan/uit-schakelaar voor elk schakelbaar
  apparaat, een helderheidsschuif op dimmers, rolluikpositie +
  openen/sluiten, slot, ±1° thermostaat, live
  sensoruitslagen (temperatuur, luchtvochtigheid, vermogen, energie,
  verlichtingssterkte, luchtdruk, batterij, …) als kaartregels, een
  eigenschappendetailweergave per apparaat en een globale vernieuwing;
  auto-verversing elke 15 s. Een klik op de kaartnaam hernoemt het
  apparaat inline (✓ slaat de lokale alias op, ✕/Esc annuleert; leeg
  herstelt de fabricnaam) — de alias is waarop de spraakassistent en
  de zoekfunctie matchen. Het grafiekpictogram van de kaart opent de
  **historiegrafiek** (hieronder).

## Historie en grafieken

Elke **5 minuten** samplet de plugin de verse numerieke eigenschappen
van elk apparaat in de centrale db — één opslagrij per apparaat en
dag, gesnoeid na **370 dagen** (een jaar grafieken). Het
grafiekpictogram opent een venster voor dat apparaat: om het even
welke numerieke eigenschap als reeks, vooraf gedefinieerde perioden
(7 d / 30 d / 3 / 6 / 12 maanden) of een eigen bereik, automatisch of
vaste bucketing. Voor `power` integreert de grafiek de buckets naar
energie (periodetotaal in `kWh`, gestippelde cumulatieve lijn); voor
tellers (`energy`, al in kWh) somt hij de delta's op over
tellerresets; voor gewone sensoren toont hij de gemiddelde reeks met
min/avg/max.

Historieroute: `GET /device/:id/history?from=&to=&bucket=&code=`.

## De tool `matter`

`POST /api/v1/tools/matter` (rollen `user+`; gasten kunnen niet —
zoals in holai's andere apparaatscopes hebben kid-tokens de
scope-grant van de admin nodig):

| action | argumenten | wat |
|---|---|---|
| `devices` | optionele `query` | lijst apparaten met type, onlinetoestand en laatste status (op naam gefilterd wanneer `query` gegeven is) |
| `value` | `device`, optionele `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | leest de sensorwaarden van één apparaat en antwoordt in woorden — vragen als „hoe warm is het in de keuken?”; metingen worden in echte eenheden gesproken (°C/%, lx, hPa, V/A/W/kWh — de plugin rekent de Matter-schalen om). De kamertemperatuur van een thermostaat beantwoordt „temperatuur” |
| `control` | `device`, `command`, optionele `value` | schakelt een apparaat op (fuzzy gematchte) naam: `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `color_temp` (kelvin), `position` (0–100, rolluiken), `speed` (`low`/`medium`/`high` of een percentage), `temp` (°C, thermostaat), `mode` (heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | volledige apparaatdetails incl. de ruwe attributenlijst (`dpCodes` met cluster, attribuut, waarde en het pad `endpoint/cluster/attribuut`) |
| `pair` | `code` (alleen admin) | neemt een apparaat op vanaf zijn koppelcode (QR-string `MT:…` of de handmatige code); ontdekking alleen via het net |
| `dp` | `device`, `dpCode`, `dpValue` (alleen admin) | ruwe attribuutschrijfactie `"<endpoint>/<cluster>/<attribuut>"` voor wat de mapper niet dekt |

De typische agentstroom: `devices {query:"slaapkamer"}` → `control
{device:"slaapkamerlicht", command:"off"}. Dubbelzinnige namen
retourneren de dichtstbijzijnde apparaatnamen in de foutmelding zodat
de spraakopvolging werkt. Voor sensorvragen volstaat
`value {device:"keuken"}` — de antwoordtekst is wat de assistent
uitspreekt.

Matter heeft geen scènesopslag aan controllerzijde — scènes leven in
de controller-ecosystemen (de telefoonapps), dus de tool heeft geen
scenes/trigger-acties.

## Routes (backend van de pluginpagina)

| Methode/Pad | Rol | Wat |
|---|---|---|
| `GET /api/v1/plugins/matter/config` | admin | config + verbindingsstatus + controller-/fabric-info |
| `PUT /api/v1/plugins/matter/config` | admin | slaat `{url}` op — verbindt opnieuw |
| `DELETE /api/v1/plugins/matter/config` | admin | opgeslagen configuratie verwijderen |
| `GET /api/v1/plugins/matter/test` | admin | verbindingsproef: aantal apparaten + fabric + SDK-versie |
| `GET /api/v1/plugins/matter/devices` | user | lijst apparaten met laatste status |
| `GET /api/v1/plugins/matter/device/:id` | user | details incl. de ruwe attributenlijst |
| `GET /api/v1/plugins/matter/device/:id/history` | user | grafiekreeksen |
| `POST /api/v1/plugins/matter/control` | user | gemapte bediening `{device, command, value?}` |
| `PUT /api/v1/plugins/matter/device/:id/name` | user | lokale alias opslaan/verwijderen |
| `POST /api/v1/plugins/matter/refresh` | user | WebSocket-client opnieuw verbinden en het fabric opnieuw dumpen |
| `POST /api/v1/plugins/matter/pair` | admin | `{code}` een apparaat opnemen |
| `POST /api/v1/plugins/matter/device/:id/commands` | admin | ruwe attribuutschrijfactie `{path: "cluster/attribuut", value}` op het endpoint van het apparaat |

## Testen

`server/tests/matter.js` draait volledig offline tegen een **nep-
WebSocket-client** die de controller speelt (hij beantwoordt elke
API-opdracht en kan attribuutgebeurtenissen pushen): `node
tests/matter.js`. Hij controleert de verbindingsstroom
(serverinfo, `start_listening`-dump), het endpoint→apparaat-model
(bruggen, losse knopen, overgeslagen dienstop-endpoints, namen), de
semantische statussleutels met alle eenhedenomrekeningen, live
updates via gebeurtenissen (attribuut/knoop/endpoint), de
commandomapping voor dimmers/schakelaars/stopcontacten/rolluiken/
ventilatoren/thermostaten/sloten (incl. HSV, kelvin, de omgekeerde
rolluikschaal en setpointschaling), fuzzy naammatching met
suggesties, de sensor-`value`-formuleringen (meertalige
woordenlijsten, en/ru), opname (alleen admin, netwerkcode),
configroutes, historie-sampling + aggregatie + grafiekroute en de
rollandoening.

## Probleemoplossing

- **`controller unreachable`** — verkeerde URL of de sidecar draait
  niet: `docker compose up -d matter-server`. Binnen Docker Desktop
  is `ws://host.docker.internal:5580/ws` al juist; op een Linux-host
  geef je de core-service de host-gateway-mapping voor
  `host.docker.internal` (of draai de controller in het
  projectnetwerk met `ws://matter-server:5580/ws`).
- **Opname mislukt** — het apparaat is niet in koppelmodus (druk
  opnieuw op zijn knop), de code is verkeerd getypt of de netwergroute
  naar het apparaat is gebroken: Matter vereist mDNS + IPv6 op het
  LAN; de controller-logs zeggen welke kant de schuldige is.
- **Test OK maar geen apparaten** — het fabric heeft nog geen
  opgenomen apparaten: neem ze op (zie Installatie) en druk op
  **Vernieuwen**.
- **Een apparaat antwoordt „command not available”** — zijn clusters
  bieden geen schrijfbare match (bijv. een zuivere sensor): de
  `dp`-actie schrijft elk ruw attribuut dat het apparaat accepteert
  (de detailweergave noemt de paden).
- **Een apparaat is offline vlak na de opname** — batterijapparaten
  slapen; de controller merkt ze beschikbaar bij hun volgende
  rapport. Zonder beschikbaarheidssignaal telt de plugin apparaten
  als online.
- **De koppelcode is al gebruikt** — een apparaat houdt maar een
  beperkt aantal fabrics vast; maak er één vrij in de app van het
  apparaat (of de fabrikslijst van de controller) en probeer
  opnieuw.
- **Nieuwe apparaten verschijnen niet** — druk op **Vernieuwen**
  (nieuwe fabricdump) of wacht op de volgende warmup-tick.
