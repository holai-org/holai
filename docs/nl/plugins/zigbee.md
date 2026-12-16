# zigbee — apparaten via Zigbee2MQTT

De plugin `zigbee` verbindt **Zigbee-apparaten** (lampen, stopcontacten,
muurschakelaars, rolluiken, ventilatoren, thermostaten, sloten, sirenes en
alle sensoren die Zigbee2MQTT kent) met holai. De hersenen van de
integratie zijn **[Zigbee2MQTT](https://www.zigbee2mqtt.io)**: het praat
met de USB-coördinator en publiceert alles naar een **MQTT-broker**; de
plugin spreekt met die broker via de officiële topic-API
(`zigbee2mqtt/<naam>/set`, `bridge/devices`, `bridge/info`,
`bridge/request/…`). Inbegrepen: een apparaatcache uit de
retained-aankondigingen, live status via een abonnement, een
opdrachtenmapper, groepsscènes, beheer van het koppelvenster en een
5-minuten-historie.

| | |
|---|---|
| Tool | `zigbee` (rol kid; scopes `devices:zigbee:read` / `devices:zigbee:write`) |
| Dashboard | Apparatenraster met schakelaars/schuifregelaars/sensoren, hernoemen, knop «netwerk openen», groepsscènes, historiegrafieken |
| Instellingen | Broker-URL, basistopic, gebruikersnaam/wachtwoord |
| Toestand | db-rijen `plugin-zigbee-*` — geen bestanden op schijf |
| Externe diensten | een **MQTT-broker** (sidecar mosquitto meegeleverd) + **Zigbee2MQTT** (sidecar, heeft de USB-coördinator nodig) — degraderen met hints als ze ontbreken |

## Hoe het werkt

- **Config: `url` / `base` / `username` / `password`** in
  `ctx.sqlStore`; de omgevingsvariabelen `ZIGBEE_MQTT_URL`,
  `ZIGBEE_MQTT_BASE`, `ZIGBEE_MQTT_USERNAME`, `ZIGBEE_MQTT_PASSWORD`
  gelden als defaults (de opslag wint). Standaard `mqtt://mosquitto:1883`
  (de meegeleverde sidecar), basistopic `zigbee2mqtt`.
- **Eén MQTT-verbinding** is geabonneerd op `<base>/#`. De
  retained-aankondigingen vullen de caches: `bridge/devices` (de lijst
  met exposes), `bridge/groups` (groepen + scènes), `bridge/info`
  (versie, koppelstatus). De live status komt binnen op
  `<base>/<naam>` (en `<base>/<naam>/availability`), dus lezingen raken
  het netwerk nooit en de stem antwoordt direct.
- **Bediening** publiceert JSON naar `<base>/<naam>/set`:
  `{"state":"ON"}`, `{"brightness":180}`, `{"color_temp":370}`,
  `{"color":{"x":…,"y":…}}` (omgerekend uit de gesproken HSV),
  `{"position":60}`, `{"fan_mode":"medium"}`,
  `{"current_heating_setpoint":21.5}`, `{"state":"LOCK"}`. Meerkanalige
  apparaten nemen sleutels als `state_l2` per contact. Na de publicatie
  wacht de plugin (tot ~3 s) op de echo op het statustopic.
- **Nieuwe apparaten**: `permit` opent het netwerk 10–254 s
  (`bridge/request/permit_join`); de pluginpagina toont een knop met
  afteller. Het koppelen zelf gebeurt in de Z2M-frontend of via de knop
  op het apparaat.
- **Cyclus**: elke 60 s een verbindingscontrole (auto-reconnect), elke
  5 minuten historiebemonstering, opruimen na 370 dagen. Wijzigingen
  verschijnen als `zigbee.device` op de gebeurtenisbus.

## In bedrijf stellen

1. **Installeer de plugin** (map `server/plugins/zigbee/`; herstart de
   kern). De meegeleverde compose-sidecar brengt **mosquitto +
   zigbee2mqtt** mee (de installer voegt het toe aan de stack).
   Zigbee2MQTT heeft de **USB-coördinator** nodig: pas de `devices:`-
   mapping in de sidecar aan (het `/dev/serial/by-id/…`-pad van jouw
   stick — zie «Supported adapters» in de Z2M-docs) en start:
   `docker compose up -d mosquitto zigbee2mqtt`.
2. **Koppel de apparaten** in de Z2M-frontend (Permit join → knop op het
   apparaat) en geef ze kamernamen („kitchen light").
3. **Configureer de plugin** op zijn pagina: broker-URL (binnen het
   compose-netwerk klopt de standaard al), basistopic, eventueel
   inloggegevens; druk op **Testen**.
4. Zonder bereikbare broker degenereert alles in concrete hints.

Zigbee2MQTT ergens anders (Raspberry Pi, Home-Assistant-add-on) is net
zo goed — de plugin heeft alleen de broker-URL en het basistopic nodig.

## Stem / agent

Tool `zigbee` (rol kid; scopes `devices:zigbee:read` / `devices:zigbee:write`): `devices` (lijst, optionele
`query`), `value` (metingen van een apparaat — „hoe warm is het in de
keuken?", in echte eenheden: °C, %, lx, hPa, V/A/W/kWh — Z2M levert echte
eenheden), `control` (`on/off/toggle/brightness/color_temp/color/
position/speed/temp/mode/lock/unlock/open/close`), `status`, `scenes`,
`trigger` (groepsscène), `permit` (netwerk openen, alleen admin), `dp`
(rawe eigenschap, alleen admin). Fuzzy naamherkenning (cyrillisch inbegrepen)
met suggesties van de dichtstbijzijnde namen bij een fout.

## Routes (pagina-backend)

`GET/PUT/DELETE /config` (admin), `GET /test`, `GET /devices`,
`GET /device/:id`, `GET /device/:id/history?from=&to=&bucket=&code=`,
`POST /control`, `PUT /device/:id/name` (lokale alias), `POST /refresh`,
`POST /permit` (admin), `GET /groups`, `POST /trigger` — allemaal onder
`/api/v1/plugins/zigbee/…`.

## Tests

`node tests/zigbee.js` — volledig offline tegen een **nep-MQTT-client**:
topic-routering, opdrachtmapping (lampen/contacten/rolluiken/ventilatoren/
thermostaten/sloten, incl. HSV→xy en mireds), fuzzy-zoeken, `value`-
formuleringen (ru/en), scènes, permit, config-routes, historie +
aggregatie, rollen.

## Problemen oplossen

- **`MQTT broker unreachable`** — verkeerde URL of mosquitto draait niet
  (`docker compose up -d mosquitto`); binnen het compose-netwerk heet de
  broker `mosquitto:1883`, niet `localhost`.
- **Test OK maar geen apparaten** — Z2M draait niet of publiceert onder
  een ander basistopic: vergelijk `mqtt.base_topic` in zijn config.
- **«Opdracht niet beschikbaar»** — de exposes van het apparaat kennen
  die eigenschap niet (bijv. een pure sensor): schrijf de rawe eigenschap
  via `dp`.
- **Nieuwe apparaten verschijnen niet** — de lijst komt uit
  retained-aankondigingen: druk op «Vernieuwen» (verbindt opnieuw) of
  wacht op de volgende warmup-tick.
- **Scènes leeg** — de Z2M-groepen hebben nog geen scènes (die ontstaan
  in de Z2M-frontend of via gekoppelde afstandsbedieningen).
