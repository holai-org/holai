# esphome — apparaten inrichten vanuit de browser

Het introduceren van nieuwe ESP-hardware in het huis moet kunnen **zonder
SSH of commandoregel**: de gebruiker bouwt/flasht zijn ESP-board en koppelt
het als volwaardig apparaat — en het apparaat **meldt zich zelf bij
holai**, via HTTP. De esphome-plugin is het referentievoorbeeld van een
plugin die geen core-code is en zijn eigen admin-pagina meelevert.

## Installatie

- Selecteer de plugin in het installatieprogramma; de admin-pagina is
  direct beschikbaar op `#/pui/esphome`.
- De **lokale compileservice** (~+2 GB — de lichtgewicht
  `esphome-build`-container) compileert de YAML-configuraties voor direct
  flashen in de browser:

  ```sh
  docker compose --profile flash up -d
  ```

  Het installatieprogramma biedt het aan wanneer esphome gekozen wordt;
  zonder blijft de knop "Compile & flash" uitgeschakeld. Alternatief voor
  bare-metal: zet `ESPHOME_CMD` (scherm Env variables) op een lokaal
  geïnstalleerde esphome CLI (`pip install esphome`).

## Wat de plugin bevat

- **Voorgedefinieerde configuraties** — kant-en-klaar te flashen
  YAML-configuratie voor populaire holai-rollen (voice satellite, relay
  light, climate sensor voor de klassieke ESP32 en voor de ESP32-C3). Elke
  preset heeft een naam, omschrijving en de YAML-code; presets zijn
  read-only.
- **Config-bibliotheek scherm**:
  1. Kies een voorgedefinieerde (of custom) configuratie — zie code +
     omschrijving.
  2. **Bewerken** — een *voorgedefinieerde* configuratie openen voor
     bewerking creëert altijd een **nieuwe kopie** (custom entry);
     *custom*-configuraties worden ter plekke bewerkt.
  3. Custom configuraties **verwijderen** (presets kunnen niet worden
     verwijderd).
  4. De YAML als bestand **downloaden**.
  5. **Op een apparaat installeren** — zie hieronder.
- Custom configuraties worden opgeslagen in de centrale **db** (rij
  `plugin-esphome-configs` via `ctx.sqlStore`, overleeft plugin-updates),
  nooit binnen de plugin-map.

## Op een apparaat installeren

De plugin-UI toont één installatieweg per configuratie — alles gebeurt in
de browser vanuit het dashboard:

| Knop | Voorwaarde | Hoe het werkt |
|--------|-------------|--------------|
| **Compile & flash** (standaard) | de lokale compileservice (of `ESPHOME_CMD`) | De plugin compileert **op de server**, levert de artefacten aan met een ESP Web Tools-manifest en de pagina toont de native flash-wizard |

web.esphome.io wordt hier bewust NIET aangeboden: de service kan de
YAML-configuraties van de plugin niet compileren — die flashet alleen
kant-en-klare .bin-bestanden uit een extern ESPHome-dashboard.

Compile-endpoints (alleen admin): `POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (ESP Web Tools-manifest),
`GET .../parts/:file` — artefacten worden gekopieerd naar de data dir van
de plugin, zodat de browser tijdens het flashen alleen met de core praat.

## Telemetrie — apparaten melden zich via HTTP bij holai

De geflashte sensor-/schakelapparaten sturen hun metingen rechtstreeks naar
de core — geen broker, geen derde partij: **holai leest zijn apparaten**.

- Het apparaat-YAML draagt een `http_request`-blok dat elke 60 s een POST
  `{"device": "holai-climate", "temperatureC": 21.4, "humidityPercent": 44}`
  stuurt naar `POST /api/v1/plugins/esphome/telemetry` (het relay light
  stuurt `lightOn`, de climate sensors temperatuur + luchtvochtigheid).
- De push authenticeert met het **ingest-token**: apparaten sturen het als
  `X-Ingest-Token`-header. Beide waarden komen bij het compileren in `secrets.yaml` terecht — `holai_core_url` (het volledige ingest-adres, bijv.
  `http://192.168.1.10:8080/api/v1/plugins/esphome/telemetry`, automatisch afgeleid uit het adres waarvia het dashboard wordt geopend`) en `ingest_token`. Het installatieprogramma vult het LAN-adres van de host in bij `HOLAI_LAN_URL`, zodat de afleiding ook werkt wanneer het dashboard vanaf de server zelf wordt geopend.
- De route is openbaar (een apparaat kan niet inloggen) — de beveiliging
  is het token, vergeleken in constante tijd. Regeneratie (↻ in het Secrets-dialoog) maakt oude tokens ongeldig: werk de `secrets.yaml` van de apparaten bij.
- holai bewaart de laatste waarden plus de laatste 48 metingen per
  apparaat (vloot begrensd op 32 apparaten — een nieuw apparaat verdringt
  hetgeen het langst zwijgt).
- Het paneel **„Apparaten — live metingen"** op de pagina toont elk
  rapporterend apparaat met zijn waarden en een laatst-gezien-badge
  (groen = binnen de laatste 5 min gezien); apparaten die een week zwijgen verdwijnen automatisch uit de lijst.
- **De assistent leest de apparaten**: het esphome-tool kreeg een
  `readings`-actie — vraag "wat is de temperatuur bij holai-climate" en
  de agent antwoordt uit de gepushte waarden.
- De climate-presets voor de klassieke ESP32 en de ESP32-C3 gebruiken
  dezelfde flow — kies de variant die bij je board past (een verkeerde
  `board:` levert firmware op die de flash-wizard weigert op de echte
  chip te installeren).

## Grafieken — de historie van elke meting

Elke melding wordt als historiebemonstering opgeslagen (een jaar retentie),
zodat zowel de pluginpagina als het clientdashboard tekent hoe een waarde
in de tijd veranderde:

- Klik op de **pluginpagina** op 📊 naast een apparaat: het grafiekvenster
  toont elke meting over 7 dagen / een maand / 3 / 6 / 12 maanden of eigen
  datums, met automatische of vaste aggregatie-intervallen, hover-tips en
  gem/min/max. De meting kies je in de select.
- De **dashboard-widget** tekent een sparkline per meting; in de ⚙ kies je
  de grafiekperiode (24 u / 7 d / 30 d) en welke metingen getoond worden.
- De monsters zijn de meldingen zelf: een apparaat dat elke minuut meldt
  geeft minutresolutie, een diepe-slaap-apparaat één punt per cyclus (de
  gaten zijn echt). De historie begint met deze vernieuwing.

## Diepe slaap voor apparaten op batterij

Een sensornode op batterij hoeft niet altijd online te zijn: zet
**„Batterij sparen — diepe slaap”** aan in het secrets-dialoog van de
configuratie, en het apparaat leeft een andere cyclus — wakker worden,
sensoren lezen, één keer naar holai sturen en de gekozen minuten slapen
(standaard 5). Een slapende ESP32 trekt micro-ampères in plaats van ~80 mA —
de batterij houdt weken in plaats van uren.

- Het herschrijven gebeurt **bij het compileren** — de YAML in de editor
  blijft onaangetast. Sensoren die trager zijn dan het ~30 s waakvenster
  worden versneld naar 15 s, de meting verstuurt één keer per wake-up en het
  venster eindigt altijd met `deep_sleep.enter` (geen Wi-Fi → het apparaat
  slaapt in plaats van de batterij leeg te trekken).
- Het apparatenpaneel en de widget blijven eerlijk: het stipje van een
  slaapwandelaar blijft groen tussen zijn (normale) pauzen van minuten, en
  de assistent noemt dat ritme in plaats van het apparaat als verdwenen te
  melden.
- Niet voor alles: de voice-satellite streamt live audio en het
  relaislicht moet wakker blijven om te reageren — het dialoog verbergt de
  optie en de server weigert de patch (HTTP 400).
- De patch verhardt ook het **Wi-Fi voor de wake-cyclus**: hij wacht tot
  2 minuten op het netwerk (een router kan de eerste snelle
  herauthenticaties weigeren met `Auth Expired`), zet `power_save_mode`
  op `none` en `fast_connect` aan (de verbindingsdetails staan in
  RTC-geheugen — het ontwaken slaat scan en probe over; bij een mislukte
  snelle verbinding volgt alsnog een scan) en verbreekt de koppeling netjes
  vóór het slapen: een stil uitschakelen laat een verouderde client-entry
  op het access point achter en de volgende authenticatie wordt geweigerd.
- **Opnieuw flashen**: het apparaat is ~2 min wakker per cyclus — vang het
  venster of houd de BOOT-knop ingedrukt bij het aansluiten van USB (werkt
  altijd).

De assistent begrijpt **aliassen**: klik in het apparatenpaneel op ✏ bij
een apparaat en voeg aliassen in elke taal toe (bijv. „котельная" voor
boiler-room-temprature). Vragen met een alias — ook met vervoegingen —
bereiken het apparaat; schakelopdrachten blijven bij de schakelhulpmiddelen.
De alias wordt ook de weergavenaam in het paneel en op de widget.

## Dashboard-widget in de client

Elk apparaat dat metingen heeft gestuurd, verschijnt als tegel op het
startdashboard van de **holai-clientapp**: de kaart toont de apparaatnaam,
een live stip (groen = gezien in de laatste 5 min), alle huidige metingen
met hun eenheden en een sparkline van de laatste ~48 minuten (48
metingen, één per minuut). De tegel verschijnt automatisch op het dashboard zodra een apparaat
meldt; als u hem verwijderd heeft, voeg hem opnieuw toe via
**„Widget toevoegen”** — elk apparaat krijgt een eigen kaart. De ⚙-knop op de tegel
kiest welke metingen getoond worden; de taal volgt de apptaal van de
client.

## Scope & beveiliging

- De plugin praat zelf nooit met een echt apparaat; de **browser** is de
  flasher (Web Serial). De enige serverinvoer is de telemetrie-ontvangst,
  beveiligd met het ingest-token (vergelijking in constante tijd).
- Config-schrijf-/verwijder-routes vereisen `admin`; het voice-gedeelte van
  het tool kan alleen lezen (de agent antwoordt "welke
  apparaatconfiguraties hebben we" en leest de ontvangen metingen).
