# tuya — slimme apparaten uit het Tuya-ecosysteem

Een kant-en-klare plugin die **apparaten uit het Tuya-ecosysteem**
(apps Tuya Smart / Smart Life: lampen, stopcontacten, schakelaars,
rolgordijnen/gordijnen, ventilatoren, airconditioners, sloten,
sirenes, luchtreinigers …) verbindt met holai: de **Tuya IoT-cloud** is
de hersenen, en de plugin spreekt beide kanalen van Tuya — de
ondertekende OpenAPI (project-inloggegevens) en het sharing
app-link-kanaal (QR-koppeling via de Tuya-app). Hij levert een
DP-code-mapper, een apparaatcache, scenariolinks en een status-poller.

## Eén huisaccount

Dit is een **integratie op huisniveau**:
na de koppeling is één Tuya-app-account gekoppeld, en elk apparaat van
dat account is zichtbaar voor wie de rol/scope-poort van de tool
passeert. Er is geen identiteitslaag per persoon — het app-account is
eigenaar van het hele huis.

## Twee manieren om binnen te komen

- **App koppelen via QR** — voer de **User Code** van je Tuya Smart / Smart Life-app in (in de
  app: **Ik** → ⚙ → **Account en beveiliging** → **User Code**,
  helemaal onderaan), druk op *Generate QR* en scan de code met de app
  (**+** → **Scannen**). Achter dit zit Tuyas gedeelde loginkanaal
  (client `HA_3y9q4ak7g4ephrvke`, schema `haauthorize`,
  overschrijfbaar via de env-variabelen `TUYA_QR_CLIENT_ID` /
  `TUYA_QR_SCHEMA`): de scan geeft uid,
  endpoint en een set sharing-tokens terug, en de plugin spreekt dan
  Tuyas "sharing transport" (met AES-GCM versleutelde payloads met
  HMAC-header-ondertekening) — een IoT-project op iot.tuya.com is
  helemaal niet nodig.
- **Project-inloggegevens** — access id + secret van je eigen
  cloud-project plus de uid van het gekoppelde app-account (de
  klassieke route hieronder). Eén reden om dit te verkiezen: volledige
  ruwe DP-toegang kan per kanaal verschillen, en alleen
  project-inloggegevens combineren met je eigen API keys.

De actieve modus verschijnt op de pluginpagina
(`{mode: 'qr' | 'project'}`); een QR-ontkoppeling herstelt de
project-inloggegevens als datpad. Apparaten met LAN-ondersteuning
kunnen bovendien worden omgezet naar **directe besturing via het
lokale netwerk** (zie „Lokale LAN-modus” hieronder), zodat ze zonder
internet blijven werken.

## Lokale LAN-modus (tinytuya-stijl)

Apparaten die **LAN-besturing** ondersteunen kunnen **rechtstreeks via
het lokale netwerk** worden aangestuurd — dezelfde aanpak als
tinytuya/tuya-local: TCP-poort 6668, AES-ECB (protocol 3.1–3.4) of
AES-GCM (3.5) met de `local_key` van het apparaat, de 3-staps
sessiesleutel-handshake voor 3.4/3.5 en CRC32/HMAC/GCM-integriteit per
protocolrevisie. Wat elk apparaat nodig heeft:

- **`local_key`** — komt uit de cloud-apparaatenlijst (de projectmodus
  bevat hem; het QR-sharingkanaal meestal niet — de lokale modus is dus
  een project-inloggegevensfunctie, tenzij de sleutel al eerder was
  opgeslagen).
- **Het apparaat in hetzelfde netwerk als de server** en **aangezette
  LAN-besturing** in de Tuya-app (apparaatinstellingen → Apparaat
  bijwerken / LAN-besturing). Protocol 3.5 met zijn handshake wordt
  ondersteund; batterijgevoede Zigbee-losse apparaten achter een hub
  niet.
- **Welke apparaten in aanmerking komen** — de catalogus
  [make-all/tuya-local `DEVICES.md`](https://github.com/make-all/tuya-local/blob/main/DEVICES.md)
  (~1500 modellen: verwarming, airco's, thermostaten, ventilatoren,
  luchtreinigers, huishoudelijke apparaten, meters/automaten, stopcontacten,
  wandcontacten, verlichting, zonwering, stofzuigers, sloten, sirenes,
  deurbellen, alarmpanelen, kranen …) is de referentie; holai beslist
  **per apparaat** door het echt te peilen (de proefrun) — alles wat via
  het LAN antwoordt werkt, met of zonder lijst.

Per-apparaatverloop op de pluginpagina (proefrun → omschakeling, volledig
omkeerbaar):

1. **LAN scannen** — UDP-broadcasts (6666/6667) plus een TCP-sweep van
   de lokale /24 op poort 6668; de sweep is wat werkt vanuit een
   Docker-bridge (broadcasts uit het LAN komen daar nooit aan).
   Kandidaten komen uit de cloud-apparaatenlijst; gevonden IP en
   protocolversie worden opgeslagen.
2. **Testen (proefrun)** — leest de apparaatstatus via het LAN met de
   opgeslagen `local_key` en bouwt de **DP-map** (cloud-DP-code → lokale
   numerieke dp id) uit de cloudspecificaties (`v1.1 …/specifications`
   bevat `dp_id`); ontbreken die, dan lost een exacte waardevergelijking
   tussen cloudstatus en live lokale status de eenduidige codes op
   (meervoudige stekkerblokken met gelijke waarden kunnen cloud-only
   blijven).
3. **LAN gebruiken / Terug naar cloud** — de schakelaar. Aanzetten peilt
   het apparaat eerst opnieuw; daarna krijgt het de groene **LAN**-chip
   en loopt al zijn besturings-/status-/waarde-/geschiedenisverkeer
   LAN-eerst met de cloud als automatische terugval bij elke netwerkfout.
   **Vergeten** verwijdert de opgeslagen configuratie.

Beschikbaarheid: de apparaatcache blijft bewaard als de cloud onbereikbaar
is, dus LAN-modus-apparaten blijven bestuurbaar en hun status/geschiedenis
wordt **zonder internet** verder bemonsterd; voor de spraakassistent
verandert niets (ook niet de schakelaar en de toestemmingspoort voor
actuering) — `control` antwoordt alleen sneller en werkt offline.

Routes (admin): `GET /local` (status per apparaat + gevonden subnetten),
`POST /local/scan` (`{subnet?}` — standaard de omgevingsvariabele
`LAN_SUBNET`, anders het eigen /24),
`POST /local/test` (`{id, ip?}` — de proefrun), `PUT /local/:id`
(`{enabled}`), `DELETE /local/:id`.

## Hoe het werkt

- Credentials: `accessId`/`accessSecret`/`uid`/`region` (projectmodus)
  staan in `ctx.sqlStore`, de env-variabelen `TUYA_ACCESS_ID`,
  `TUYA_ACCESS_SECRET`, `TUYA_USER_ID`, `TUYA_REGION` werken als
  defaults (de store wint); `TUYA_BASE_URL` en `TUYA_QR_BASE`
  overschrijven de endpoints (de offline test gebruikt ze).
- Tokens: `GET /v1.0/token?grant_type=1`, ververst via `grant_type=3`
  + refresh token vóór verstrijken, opnieuw aangevraagd bij een 401
  van de cloud. Aanroepen worden ondertekend volgens de
  OpenAPI-regels: HMAC-SHA256 over `client_id + access_token + t`
  (+ MD5 van de JSON-body voor POST/PUT).
- Achtergrondcyclus: elke 60 s wordt de token en de apparaatcache
  ververst; alles wat holai wijzigde publiceert `tuya.device` op de
  event bus.
- Apparaatgegevens: in projectmodus `GET /v1.0/users/{uid}/devices`;
  in QR-modus de sharing-SDK-paden
  (`/v1.0/m/life/users/homes` → `/v1.0/m/life/ha/home/devices`, de
  apparaatspecificaties `/v1.1/m/life/:id/specifications` worden lui
  opgehaald voor bediening). Beide worden gecacht (status afgevlakt
  tot DP-codes); bediening post gemapte DP-commando's
  (`/v1.0/devices/:id/commands` / `/v1.1/m/thing/:id/commands`).
- Scenario's: `GET /v1.0/homes/{home_id}/scenes` van het huis (de
  eerste home van het account tenzij `homeId` in de UI is ingesteld)
  met `POST .../trigger`.

## Setup

1. **Installeer de plugin** (lokale map `server/plugins/tuya/`;
   herstart de core zodat de loader hem oppikt).
2. **Voorkeur, QR**: voer op de pluginpagina de **User Code** van de
   app in (zie "Twee manieren om binnen te komen") → *Generate QR* →
   scan met de app → de pagina schakelt naar de gekoppelde status,
   lijst en bediening gaan live. De scan-token leeft ~24 h en wordt
   door de plugin automatisch ververst.
3. Alternatief, **project-inloggegevens**: registreer op
   [iot.tuya.com](https://iot.tuya.com) (het gratis tier is genoeg
   voor privé-huizen), maak een **Cloud project** aan (elke naam,
   branche "Smart Home"), noteer de **Client ID** en de
   **Client secret**; open in het project *Devices → Linked
   Tuya-App Accounts* en koppel het account van je
   "Tuya Smart"/"Smart Life"-app (scan de gegenereerde QR met je app,
   of kopieer de **Member/uid**-waarde); vul het credentials-paneel in
   en druk op **Test**.
4. Zonder enige koppeling degradeert alles tot bruikbare hints met de
   exacte ontbrekende stap, in plaats van te falen.

## Admin-pagina (`#/pui/tuya`)

- **App koppelen via QR** (het primaire paneel) — invoer van User
  Code, *Generate QR* toont de `tuyaSmart--qrLogin`-code, een
  automatische poll schakelt naar "gekoppeld als ..." zodra de app
  heeft bevestigd; *Unlink* laat het sharing-terminal verlopen en
  terug naar projectmodus.
- **Credentials (admin)** — standaard dichtgeklapt voor de
  QR-first-flow (experts klappen het uit): client id, client secret
  (write-only, daarna gemaskeerd opgeslagen), uid, regiokeuze +
  optioneel eigen endpoint + gewenste home; **Test** checkt het
  sign/token-pad en telt de bereikbare apparaten. Een installatie
  alleen in projectmodus klapt het paneel automatisch uit.
- **Apparaten** — een raster van kaarten (filterveld over de kamers
  + een "offline tonen"-toggle): een echte on/off-schakelaar voor elk
  schakelbaar apparaat (`switch_led`/`switch_1..6`/`power`),
  helderheids- en zonweringpositie-sliders, open/dicht +
  vergrendel/ontgrendel-knoppen, ventilatorsnelheid-knoppen,
  ±1°-temperatuurbediening, live sensorwaarden (temperatuur,
  vochtigheid, vermogen, spanning, batterij, …) als kaartregels, een
  per-apparaat rauwe-DP-detailweergave en een globale verversing;
  auto-verversing elke 15 s.
  DP-codes worden met leesbare labels getoond (schakelaar,
  helderheid, kleurtemperatuur, energiemeters,
  kalibratiecoëfficiënten, omgevingssensoren …) volgens Tuya's
  standaard-DP-codesets; codes zonder toewijzing blijven rauw.
  Klikken op de kaartnaam hernoemt het
  apparaat inline (✓ slaat de lokale alias op, ✕/Esc annuleert; een
  lege invoer zet terug naar de eigennaam van de app) — de alias is
  waarop de spraakassistent en de zoekfunctie matchen. Het grafiek-icoon
  van de kaart opent de **geschiedenisgrafiek** (zie hieronder).
  Apparaten met een configuratie voor de lokale modus tonen een **LAN**-chip
  op de kaart (groen = LAN-modus actief) die de modal van de lokale modus
  opent: proefrun (eventueel met handmatig ingevuld IP), „LAN gebruiken” /
  „Terug naar cloud”, „Vergeten”. Onder het apparaatenraster ligt het
  paneel **Lokale LAN-modus** (alleen admin) met de knop „LAN scannen” en
  een subnetveld.

## Geschiedenis en grafieken

Elke **5 minuten** sampelt de plugin de verse numerieke DP-waarden van
elk online apparaat (project- en QR-modus gelijkelijk) in de centrale
db — één plugin-store-rij per apparaat en per dag, na **370 dagen**
bijgesneden (een jaar aan grafieken). Ook kalibratieachtige DP's landen
daar (`voltage_coe`, `electric_coe`, `power_coe`, `electricity_coe` —
de eigen constanten van de meters, handig om de ruwe uitlezingen van
bijv. een slimme stroomonderbreker van 63 A te interpreteren).

Het grafiek-icoon van elke kaart opent een modal voor dat apparaat:

- **Datapunt** — elke numerieke DP die het apparaat meldde (`power`,
  `add_ele`, coëfficiënten, …; `power` is de standaardkeuze).
- **Vooraf ingestelde periodes** — 7 dagen / vorige maand /
  3 maanden / 6 maanden / vorig jaar, of een **aangepast** bereik.
- **Interval** — auto (15 min → 1 dag, afhankelijk van de spanne) of
  vaste 5 / 15 / 30 / 60 minuten, 1 dag, 1 maand.
- De grafiek tekent de gemiddelde reeks plus een **gestreepte
  cumulatieve lijn**: voor `power`-achtige DP's integreert hij de
  buckets in energie (`kWh` getoond als totaal van de periode), bij
  optellende meters (`add_ele`, …) vangt hij meter-resets af en
  sommeert hij de delta's, bij gewone sensoren toont hij een lopende
  som. Min/avg/max van de periode staan in de kopregel.

Geschiedenistroute:
`GET /device/:id/history?from=&to=&bucket=&code=` levert
`{code, kind (power|counter|sensor), series, cumulative, total, min,
avg, max, bucketMs, sampleCount, codes}` — `empty: true` met de
bekende `codes` zolang er nog niets in het venster is terechtgekomen
(bijv. vlak na het installeren van de plugin: de sampler vult vanaf
nu).
- **Scenario's** — scenariolinks van de ingestelde home met een
  trigger-knop.

## De `tuya`-tool

`POST /api/v1/tools/tuya` (rollen `user+`; scopes `devices:tuya:read` /
`devices:tuya:write`; guests kunnen de tool niet gebruiken — zoals bij
holai's andere apparaat-scopes hebben kid-tokens de scope-toekenning
van de admin nodig):

| action | args | wat |
|---|---|---|
| `devices` | optioneel `query` | lijst van apparaten met type, onlinestatus en afgevlakte status (gefilterd op naam wanneer `query` gegeven is) |
| `value` | `device`, optioneel `reading` (`temperature`/`humidity`/`voltage`/`current`/`power`/`energy`/`illuminance`/`battery`), `dpCode` | de sensorwaarden van één apparaat lezen en in gewone woorden antwoorden — vragen in de stijl "wat is de temperatuur in de keuken?": de assistent matcht de apparaatnaam (kamer), de metingen worden in echte eenheden uitgesproken (°C/%RH, V/A/W; geschaalde sensor-ints zijn al omgezet). `power` antwoordt met het verbruik op dit moment (W, geschaald volgens de apparaatspec); `energy` antwoordt met de opgetelde meterstand (rauw — omzetten naar kWh vereist de eigen `_coe`-kalibratiecoëfficiënten van het apparaat); wanneer een van de twee families ontbreekt antwoordt de tool vanuit de andere met een eerlijke formulering in plaats van een eenheid te verzinnen |
| `control` | `device`, `command`, optioneel `value`, `outlet` (multi-socket stekkerblokken 1–6) | bedient een apparaat op (fuzzy gematchte) naam: `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, rolgordijnen), `speed` (ventilator: `low`/`medium`/`high`), `temp` (°C, airco), `mode` (airco/ventilatormodus), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | volledige apparaatdetails incl. de ruwe DP-code/waarde-lijst |
| `scenes` | — | scenariolinks van het huis (naam + ingeschakeld) |
| `trigger` | `sceneId` | start een scenariolink |
| `dp` | `device`, `dpCode`, `dpValue` | ruwe DP-code-schrijfactie voor niet-gemapte apparaten (alleen admin) |

Typieke agent-flow: `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Dubbelzinnige namen geven in
de foutmelding de dichtstbijzijnde apparaatnamen terug zodat de
stem-opvolgvraag werkt.
Voor sensorvragen is de flow simpelweg `value {device:"kitchen"}` — de
antwoordtekst is wat de assistent uitspreekt; de Ollama-provider
beantwoordt dit met dezelfde one-tool-beslissing als de andere
providers, en de keyword-matcher valt automatisch terug op `value`
wanneer een apparaatnaam aanwezig is zonder expliciete actie.

Apparaten zonder herkende DP-set worden toch genoemd (type `other`) —
`status` toont hun ruwe codes voor de `dp`-actie.

## Routes (backend van de pluginpagina)

| Methode/Pad | Rol | Wat |
|---|---|---|
| `GET /api/v1/plugins/tuya/config` | admin | gemaskeerde credentials + opgeloste endpoint/home |
| `PUT /api/v1/plugins/tuya/config` | admin | opslaan `{accessId, accessSecret, uid, region, baseUrl?, homeId?}` — een lege `accessSecret` houdt de opgeslagen |
| `DELETE /api/v1/plugins/tuya/config` | admin | de opgeslagen credentials verwijderen |
| `POST /api/v1/plugins/tuya/qr-link` | admin | `{userCode}` → een in behandeling zijnde QR-koppeling aanmaken (token van het login-kanaal) |
| `GET /api/v1/plugins/tuya/qr-svg` | admin | de in behandeling zijnde QR als SVG (`tuyaSmart--qrLogin?token=…`) |
| `GET /api/v1/plugins/tuya/qr-status` | admin | poll de in behandeling zijnde koppeling; zodra de app scande, slaat hij de sharing-token-info op en rapporteert `bound` |
| `DELETE /api/v1/plugins/tuya/qr-link` | admin | laat het sharing-terminal verlopen en ontkoppelt |
| `GET /api/v1/plugins/tuya/test` | admin | echte auth + probe van de apparatenlijst (telt apparaten, rapporteert fouten) |
| `GET /api/v1/plugins/tuya/devices` | user | verse apparatenlijst met afgevlakte status |
| `GET /api/v1/plugins/tuya/device/:id` | user | detail incl. ruwe DP-codes |
| `GET /api/v1/plugins/tuya/device/:id/history` | user | grafiekserie: `from`/`to`/`bucket`/`code`, geaggregeerd + cumulatief + periode-totaal |
| `POST /api/v1/plugins/tuya/control` | user | gemapte bediening `{device, command, value?, outlet?}` (hetzelfde pad dat de snelle knoppen gebruiken) |
| `PUT /api/v1/plugins/tuya/device/:id/name` | user | de lokale alias voor een apparaat opslaan/verwijderen (`{name}`; leeg = terug naar de eigen naam van de app) |
| `POST /api/v1/plugins/tuya/refresh` | user | de cache laten vallen en opnieuw ophalen |
| `POST /api/v1/plugins/tuya/device/:id/commands` | admin | ruwe DP-commando's `[{code,value}]` |
| `GET /api/v1/plugins/tuya/scenes` | user | scenario's van het huis |
| `POST /api/v1/plugins/tuya/scene/:id/trigger` | user | een scenario starten (publiceert `tuya.scene`) |
| `GET /api/v1/plugins/tuya/local` | admin | status van de lokale modus per apparaat + gevonden subnetten |
| `POST /api/v1/plugins/tuya/local/scan` | admin | LAN-apparaten vinden (`{subnet?}`) — UDP-broadcast + TCP-sweep van de /24 |
| `POST /api/v1/plugins/tuya/local/test` | admin | proefrun `{id, ip?}` — peilt het apparaat via het LAN en bouwt de DP-map |
| `PUT /api/v1/plugins/tuya/local/:id` | admin | schakelaar `{enabled}` (peilt opnieuw voor het aanzetten) |
| `DELETE /api/v1/plugins/tuya/local/:id` | admin | de opgeslagen lokale configuratie vergeten |

## Testen

`server/tests/tuya.js` draait volledig offline tegen een
**nep-Tuya-OpenAPI** en een **nep-sharing-kanaal**
(`node tests/tuya.js`): 67 checks — hij verifieert het ondertekenen
van aanroepen op beide transporten (de nep rekent elke HMAC/X-sign en
de AES-GCM-huls opnieuw uit), token-verstrijken/ververs-paden, de
apparaatcache, commandomapping voor
lampen/schakelaars/rolgordijnen/ventilatoren, fuzzy-naammatching met
hints van de dichtstbijzijnde match, de scenariolijst/trigger, de
config-routes (gemaskeerde secret, write-only), de
QR-koppelingsflow van begin tot eind en rolgating.
`TUYA_BASE_URL` + `TUYA_QR_BASE` wijzen de plugin op de nep.

`server/tests/tuya-local.js` (`node tests/tuya-local.js`) dekt de
lokale LAN-modus af tegen **mokken die het echte draadprotocol spreken**
(3.3, 3.4 met de sessiesleutel-handshake, 3.5 met GCM en de
device22-omweg „data unvalid”): codec-roundtrips, ontcijferen van de
discovery-broadcasts (alle drie de formaten), de DP-mapping (spec
`dp_id` en de waarde-match-fallback), protocolautodetectie
(`probeVersion` inclusief verwerping van een verkeerde sleutel) en de
pluginflow van begin tot eind — proefrun, aanzetten, LAN-eerst-besturing
(zonder cloud-aanroep), statuslezing, cloud-terugval als het apparaat
uit het LAN verdwijnt, uitzetten en vergeten.

## Troubleshooting

- **`token failed (status 100/...)`** — verkeerd access id/secret-paar
  of het project is nooit geactiveerd; de statuscode is die van Tuya
  zelf.
- **"QR code not scanned yet"** — de QR is niet op tijd gescand.
  Genereer een nieuwe; de scan moet binnen enkele minuten gebeuren.
- **`nickname/username empty` na een scan** — het app-account
  bevestigde wel, maar het sharing-kanaal antwoordde zonder het
  gebruikersprofiel; druk op Unlink en koppel opnieuw (de tokenset is
  nog geldig, maar de pagina mist de profielswitch).
- **QR-scan belandt op "device not found"** — de User Code hoorde bij
  een andere Tuya-app-regio dan het endpoint van de plugin; er is
  server-side niets te repareren — de QR draagt zijn eigen kanaal.
- **`uid ... has no devices`** — het app-account is niet gekoppeld aan
  het cloud-project (stap 3 van Setup); koppel het op het IoT-platform
  en ververs daarna.
- **`Tuya request failed (status 1106)`** — de uid hoort bij een
  andere app-regio dan het ingestelde endpoint (bv. een mismatch
  "server near Europe / China mainland").
- **Apparaat doet niets** — het is online, maar zijn DP-codes worden
  niet herkend (type `other`); open `status` en gebruik `dp` met de
  exacte code/waarde voor categoriespecifieke dingen, of controleer de
  apparaatcategorie op het Tuya-platform.
- **Hero-apparaten met countdown/vochtigheids-DP's negeren `control`**
  — alleen de core-codes zijn gemapt; ruwe codes werken altijd via
  `dp`.
- **Scenario's leeg** — het gekoppelde account heeft geen home met
  scenariolinks, of de ingestelde `homeId` wijst ergens anders heen.
- **De LAN-scan vindt niets** — de servercontainer bereikt het LAN via
  NAT: broadcasts komen daar nooit aan, dus de scan gebruikt de TCP-sweep
  van het ingestelde subnet (standaard de omgevingsvariabele
  `LAN_SUBNET`, anders het eigen /24 van de server — in Docker is dat
  het bridge-netwerk; zet `LAN_SUBNET=192.168.1.0/24` in de
  compose-omgeving of vul je thuis-SN in het paneel in). Controleer ook
  of de apparaten online zijn en of LAN-besturing in de app is
  ingeschakeld.
- **De lokale test mislukt voor één apparaat** — verkeerde of ontbrekende
  `local_key` (het apparaat opnieuw koppelen maakt hem ongeldig: ververs
  de apparaatenlijst), LAN-besturing uit in de app, of een protocol dat
  het apparaat niet spreekt.
- **Een apparaat in LAN-modus reageert niet meer** — holai valt
  automatisch terug op de cloud voor besturing en status; de groene
  LAN-chip blijft maar het log toont de terugval. Zet het apparaat weer
  binnen wifi-bereik of zet zijn LAN-modus uit.
