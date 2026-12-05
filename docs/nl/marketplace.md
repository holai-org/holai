# Plugin-marketplace (npm)

Plugins worden verspreid als gewone npm-packages; ontdekken, installeren en
bijwerken lopen via de publieke npm-registry — er is geen aangepaste
package-infrastructuur nodig. Het developer-gerichte contract (manifest,
ctx, routes, UI) is [plugins-api.md](plugins-api.md); deze pagina behandelt
distributie en levenscyclus. Het developer-gerichte contract (manifest,
ctx, routes, UI) is [plugins-api.md](plugins-api.md).

## Package-conventies

- **Naming**: officiële plugins gebruiken de door de organisatie gecontroleerde npm-scope `@holai-org/plugin-<name>`;
  community-plugins gebruiken `holai-plugin-<name>`. Beide moeten
  `"keywords": ["holai-plugin"]` in `package.json` opnemen om door de
  zoekfunctie vindbaar te zijn.
- **Inhoud**: het package is precies de plugin-map — `manifest.json`,
  `index.js`, optioneel `migrations/`, `ui/`. De `version` van het
  npm-package moet overeenkomen met de `version` van `manifest.json`
  (gehandhaafd tijdens de validatie). De modulecode doet nooit een
  `require()` van core-internals — alles wat de runtime biedt komt via de
  host-plugin-API `ctx`
  ([plugins-api.md](plugins-api.md)); eigen npm-afhankelijkheden worden in
  het `package.json` van het package gezet en met het package
  geïnstalleerd.
- **Lock-bestand**: `server/plugins/plugins.lock.json` houdt elk
  geïnstalleerd package bij: naam, resolved version, bron-URL, checksum,
  installatiedatum — het pluginequivalent van `package-lock.json`. Rollback
  leest eerdere entries hieruit.

## Ontdekking

Het dashboard raadpleegt de npm-registry via de core (de browser praat
nooit rechtstreeks met het internet):

```text
Marketplace search box → GET /api/v1/registry/search?q=light
    → core calls https://registry.npmjs.org/-/v1/search?text=keywords:holai-plugin+light
    → normalized results
```

Elke resultaatkaart toont: packagenaam, omschrijving, nieuwste versie,
auteur/publisher, wekelijkse downloads, laatste publicatiedatum,
repo-link — en een **permissions-preview** (de scopes die de plugin
declareert), opgehaald uit de package-metadata voordat er iets wordt
geïnstalleerd.

## Installeer- & update-flow

Zowel installatie als update hergebruikt de gestagede levenscyclus — npm is
slechts een andere bron die `.staging` voedt:

1. **Fetch** — de core draait `npm pack <pkg>@<version>` (tarball in
   `.staging/`, nooit een global install).
2. **Verify & validate** — checksum tegen het lock-bestand / het
   integrity-veld van de registry, manifest-schema-check,
   versie-synchroniteit-check.
3. **Permission-prompt** — eerste installatie toont de gevraagde scopes
   voor admin-goedkeuring; bij updates wordt een **permission-diff**
   getoond als de nieuwe versie meer scopes vraagt.
4. **Migrate → swap → health check** — identiek aan een lokale update; de
   oude versie belandt in `.versions/`.
5. **Registreer** — het tool wordt beschikbaar voor de Agent (gefilterd op
   rol); het lock-bestand wordt bijgewerkt.

**Update-checks & meldingen**: een periodieke job (elke 6 h; dezelfde
gegevens on-demand via `GET /api/v1/plugins/updates`) vergelijkt gelockte
versies met de nieuwste registry-versies en publiceert een
`update.available`-gebeurtenis per nieuwe versie — ÉÉN keer per versie,
zodat telefoons en het dashboard het bericht krijgen zonder spam. Niets
installeert zichzelf: de gebruiker opent de marketplace en klikt zelf op
**Bijwerken**; de staged-flow (met zijn scope-goedkeuringsdialoog) draait
zoals altijd. Semver-beleid: `PATCH`/`MINOR`-updates worden als één klik
aangeboden; `MAJOR`-updates krijgen een badge en vereisen een expliciete
bevestiging.

**Bijgeleverde plugins** (verpakt in de core-image) hebben geen
npm-pakket: ze verschijnen nooit in de updatelijst en worden samen met de
core bijgewerkt — het Plugins-scherm markeert ze als bijgeleverd, en
„Terugrollen” verschijnt alleen als er echt een vorige versie is
opgeslagen.

## Plugin-verificatie & vertrouwen

npm is open — iedereen kan een `holai-plugin-*`-package publiceren. Het
huis moet controlled distributie van al het andere kunnen onderscheiden:

| niveau | betekenis | poort |
|---|---|---|
| **officieel** | het package leeft in de **door de organisatie gecontroleerde npm-scope** `@holai-org/…` — alleen holai-org-leden met publicatierechten kunnen daar iets neerzetten; de organisatie controleert dus wat er onder haar naam verspreid wordt | normale installatie (scope-goedkeuringsdialoog zoals altijd) |
| **goedgekeurd** | een community-package dat de organisatie bekeken heeft en toevoegde aan de gecureerde lijst `approved-plugins.json` in de repo `holai-org/holai` (opgehaald met een cache van 24 h; onbereikbare feed = NIET goedgekeurd — eerlijke standaard) | normale installatie |
| **ongeverifieerd** | alles anders | de installatie (en de eerste update) vereist een expliciete bevestiging **„ik installeer op eigen risico”** (`acknowledgeRisk=true`); de bevestiging ligt in de lock, latere updates van hetzelfde package vragen niet opnieuw — maar elke update loopt nog steeds door de volledige staged-flow met zijn permission-diff |

Het dashboard voorziet elk zoekresultaat en elke update-rij van de
passende badge (officieel / goedgekeurd / ongeverifieerd), en de
ongeverifieerde flow toont een dialoog die precies uitlegt waarom het
package niet te vertrouwen is en welke toegang het zou krijgen. Elke
install-/update-auditregel houdt de trust-niveau van het package vast en of
het risico erkend werd. Knoppen voor forks: `HOLO_OFFICIAL_SCOPE`,
`HOLO_APPROVED_URL`.

## Versionering & migrations

Elke `manifest.json` draagt een `version`-veld (semver). Plugins bezitten
hun persistente toestand (config, caches, device-maps) in `ctx.dataDir`;
formaatwijzigingen over versies heen worden meegeleverd als genummerde
`migrations/`-scripts met `up(state)` / `down(state)`:

```javascript
// migrations/002_add_schedules.js
module.exports = {
  up(state)   { state.schedules = []; return state; },
  down(state) { delete state.schedules; return state; }
};
```

- De Plugin Manager houdt de toegepaste migration-nummers bij in
  `.plugin-state.json` en voert alleen de openstaande uit, in volgorde,
  vóór activering.
- Als een migration faalt, wordt de update afgebroken, wordt `down`
  toegepast op de al gemigreerde stappen en blijft de vorige
  pluginversie actief — het smart home eindigt nooit met een half
  gemigreerde plugin.
- `down`-migrations maken rollback veilig, ook na datawijzigingen.

### Ondertekende swap-levenscyclus (gestaged, nooit in-place)

1. **Stage** — de nieuwe versie wordt gedownload/uitgepakt in
   `plugins/.staging/<name>/` terwijl de oude versie blijft draaien.
2. **Validate** — manifest-schema-check; statische permission-diff: als de
   nieuwe versie *meer* scopes vraagt dan voorheen, vereist de update
   expliciete admin-goedkeuring (permission-escalatie is nooit stil).
3. **Migrate** — openstaande migrations draaien tegen een backup van de
   plugin-toestand.
4. **Swap** — atomische rename: de huidige map →
   `plugins/.versions/<name>/<old-version>/`, staging → actief. De Plugin
   Manager herlaadt de instance hot en herregistreert het toolschema
   zonder server-restart.
5. **Health check** — een optionele `health()`-hook in `index.js` wordt
   aangeroepen; faalt hij binnen N seconden, dan automatische rollback
   naar de vorige versie.

```text
staging → validate → migrate → atomic swap → health check
              ↓ (any failure)              ↓ (unhealthy)
              ←←←←←←← rollback ←←←←←←←←←←←←
```

## Lokale patches verslaan npm-packages (developer-flow)

Twee dingen moeten TEGELIJK werken in één instance: **development** (een
plugin-auteur schrijft/test direct in de `plugins/`-map en publiceert
precies die map naar npm wanneer hij klaar is) en **patchen** (een admin
bewerkt handmatig een ingepakte plugin om een bug te verhelpen vóórdat de
maintainer hem verscheept).

Daarom: **de plugin-map op schijf heeft voorrang op elk npm-package.** De
marketplace-mechaniek registreert de checksums van elk bestand dat het
PACKAGE bezit (`manifest.json`, `index.js`, `package.json`,
`migrations/*`) in `plugins.lock.json` op het moment van installatie/
update:

- een "check updates / apply-update" draait eerst een patch-check;
  wanneer de actieve bestanden niet meer matchen met de lock-checksums
  wordt de update geweigerd (HTTP 409, met de gewijzigde bestandennamen) —
  de patch van de gebruiker gaat nooit stil verloren;
- opzettelijk overschrijven is een expliciete admin-beslissing: herhaal de
  call met `force: true` (gepubliceerd als een `patch.discard`-event);
- een map die ooit niet uit npm kwam, heeft geen lock-checksums en wordt
  dus nooit geraakt.

Daardoor co-bestaan lokale ontwikkeling en npm-verspreiding: ontwikkel in
`plugins/`, publiceer naar npm, blijf lokaal patchen — updates verliezen je
werk nooit stil.

## De plugin-selectie overleeft restarts

Enabled/disabled is onderdeel van de installatie, niet van de levensduur
van een proces: de PluginManager bewaart hem in de db store ("ontbrekende
entry = ingeschakeld"), geschreven door de enable/disable-routes. Restarts,
container-rebuilds en de repair-modus van het installatieprogramma behouden
daardoor welke plugins het huis echt gebruikt; de fresh-install-default
volgt het installatieprogramma — dat zet alleen de gekozen plugins aan,
al het andere blijft uitgeschakeld (expliciete `false`-entries).

## Optionele CLI (headless-servers)

Praat met dezelfde API met een admin-token (formatschets):

```text
holai plugin list --outdated
holai plugin install @holai-org/plugin-light
holai plugin update --all
holai plugin rollback manage_light
```

## Dashboard-scherm

Het **Marketplace**-scherm heeft twee tabbladen:

- **Browse** — zoekveld + resultaatkaarten; "Installed"-badge op aanwezige
  packages; installeren opent een dialoog met de permissions-preview en de
  doelversie.
- **Updates** — openstaande updates met oude → nieuwe versie, changelog-
  link en permission-diff; één klik voor `PATCH`/`MINOR`,
  bevestigingsdialoog voor `MAJOR`. Toont per update de fase (migrate →
  swap → health check) als voortgangsbalk, net zoals het Plugins-scherm.
