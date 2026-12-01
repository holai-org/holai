# esphome — apparaten inrichten vanuit de browser

Het introduceren van nieuwe ESP-hardware in het huis moet kunnen **zonder
SSH of commandoregel**: de gebruiker bouwt/flasht zijn ESP-board en koppelt
het als volwaardig apparaat. De esphome-plugin is het referentievoorbeeld
van een plugin die geen core-code is en zijn eigen admin-pagina
meelevert.

## Installatie

- Selecteer de plugin in het installatieprogramma; de admin-pagina is
  direct beschikbaar op `#/pui/esphome`.
- Optioneel: de **lokale compileservice** (~+2 GB — esphome CLI of de
  lichtgewicht `esphome-build`-container):

  ```sh
  docker compose --profile flash up -d
  ```

  of zet `ESPHOME_CMD` (scherm Env variables) op een lokaal geïnstalleerde
  esphome CLI (`pip install esphome`). Zonder het een of het ander legt de
  knop "Compile & flash" zichzelf uit.

## Wat de plugin bevat

- **Voorgedefinieerde configuraties** — kant-en-klaar te flashen
  YAML-configuratie voor populaire holai-rollen (voice satellite, relay
  light, climate sensor). Elke preset heeft een naam, omschrijving en de
  YAML-code; presets zijn read-only.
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

De plugin-UI toont **twee installatieknoppen** per configuratie; beide
houden "minimale gebruikersacties" aan — alles gebeurt in de browser vanuit
het dashboard:

| Knop | Voorwaarde | Hoe het werkt |
|--------|-------------|--------------|
| **Install via ESPHome Web** (standaard) | geen (browser + internet) | Opent de gehoste flash-service web.esphome.io — sluit het apparaat via USB aan, Web Serial flasht het |
| **Compile & flash** (optioneel) | een compiler geconfigureerd via env-vars | De plugin compileert **op de server**, levert de artefacten aan met een ESP Web Tools-manifest en de pagina toont de native flash-wizard |

De direct-compile-backend is bewust optioneel (de esphome-toolchain is een
~2 GB-download die zelden wordt gebruikt).

Compile-endpoints (alleen admin): `POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (ESP Web Tools-manifest),
`GET .../parts/:file` — artefacten worden gekopieerd naar de data dir van
de plugin, zodat de browser tijdens het flashen alleen met de core praat.

## Scope & beveiliging

- De plugin praat zelf nooit met een echt apparaat; de **browser** is de
  flasher (Web Serial). Geen risicovolle operaties vanaf de serverkant.
- Config-schrijf-/verwijder-routes vereisen `admin`; het voice-gedeelte van
  het tool kan alleen lezen (de agent kan antwoorden "welke
  apparaatconfiguraties hebben we").
