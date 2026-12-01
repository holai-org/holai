# scenarios — huisautomatisering uit apparaatvoorwaarden

Een vooraf gebouwde plugin die het huis omzet in een reeks
**automatiseringen**: een scenario bewaakt de INVOERGEYGEGEVENS
(apparaattoestanden uit de apparaat-plugins, het uur van de dag) en als
zijn voorwaarden gelden, draait een ACTIECASCADE (apparaten schakelen,
wachten tussen stappen, een melding sturen, willekeurig ander
gereedschap aanroepen). Scenario's ontstaan en starten **via stem** en
worden bewerkt in het **dashboard** — de pluginpagina onder
`#/pui/scenarios`.

De klassieke twee helften van elke smart-home-app, verenigd: een
apparaatregister (wat bestaat er en wat rapporteert het) en een
automatiseringsengine (WANNEER iets → IETS DOEN). holai heeft de
apparaten al — deze plugin legt de WANNEER→DOEN-laag erbovenop.

## Scenariomodel

```json
{
  "name": "Ik ga weg",
  "phrases": ["ik verlaat het huis"],
  "enabled": true,
  "trigger": { "type": "condition", "provider": "tuya", "device": "Sensor in de gang",
               "attribute": "temperature", "op": ">", "value": 30, "forSeconds": 120 },
  "conditions": [ { "window": { "start": "08:00", "end": "23:00" } } ],
  "actions": [
    { "type": "device", "provider": "tuya", "device": "Verwarming-stekker", "command": "off" },
    { "type": "notify", "text": "Het is heet in de gang — de verwarming staat uit." }
  ],
  "cooldownSeconds": 600
}
```

| deel | wat |
|---|---|
| `trigger` | WAT het scenario start — precies één van: **voorwaarde** (een apparaatmeting kruist een drempel: `{device, provider, attribute, op, value, forSeconds?}`), **planning** (`{kind:"daily", time:"22:00", weekdays:[1..7]?}` of `{kind:"interval", minutes:30}`), **handmatig** (stemzin of de Start-knop in het dashboard) |
| `conditions` | optionele voorwaarden die ALLE moeten gelden bij het afgaan: apparaatvergelijkingen (zelfde vorm als een voorwaarde-trigger) en/of een tijdvenster (`{window:{start,end}}`, nachtvensters omhelzen middernacht) |
| `actions` | de geordende cascade: `{type:"device", …}` (een apparaat sturen), `{type:"wait", seconds}` (pauze tussen stappen, ≤ 300 s), `{type:"notify", text}` (push naar de telefoons), `{type:"tool", plugin, args}` (willekeurig ander holai-gereedschap aanroepen), `{type:"scenario", name}` (een bestaand scenario starten — kettingen eindigen op diepte 3 en een scenario kan zichzelf niet starten, dus een per ongeluk A→B→A-lus stopt) |
| `phrases` | extra spreekaliassen voor het matchen bij stemstart („ik ga weg”, „goedenacht”, …) |
| `cooldownSeconds` | minimaal aantal seconden tussen twee afgaan van hetzelfde scenario (standaard 300) — een trillerige sensor mag de cascade niet machineweel aftuigen |

## Hoe de engine werkt

- Een **timer-tik** (standaard elke 20 s, `checkSeconds` in de
  plugininstellingen) evalueert de ingeschakelde scenario's in het
  kernproces — hetzelfde tijdzonebewuste in-proces planningspatroon als
  het orbit-plugin. Geen sidecar, geen externe planner.
- Apparaatmetingen komen van de **apparaat-plugins**: elke tik
  ververst een momentopname via elke geconfigureerde **provider**
  (standaard `tuya`) door zijn gereedschapsactie `devices` aan te roepen
  (de momentopname wordt een minuut gecachet — een rustig huis kost één
  provideraanroep).
- **Voorwaarde-triggers gaan af op de OVERGANG**: de meting moet de
  drempelzone verlaten en opnieuw binnengaan voordat het scenario weer
  kan afgaan (plus de afkoeltijd). `forSeconds` eist dat de voorwaarde
  zo lang aaneengesloten geldt (bijv. „boven 30° gedurende 2 minuten”) —
  een sensorvliegje lost de cascade niet uit.
- **Planningen** gaan één keer per passende minuut af (dagelijks,
  optioneel met een weekdagmasker) of elke N minuten (interval).
- Acties lopen **op volgorde**; een mislukte stap wordt gelogd en de
  cascade loopt door (één offline apparaat blokkeert de rest niet);
  elke afgang wordt op het scenario genoteerd (`lastFiredAt`,
  `firedCount`, `lastError`) en gepusht als een `scenarios.fired`-
  gebeurtenis naar de telefoons.

## Providers — waar de apparaten vandaan komen

De engine spreekt ÉÉN conventie met elke apparaat-plugin: zijn
gereedschap moet `devices` accepteren (→ `data.devices`: rijen met
`id`, `name`, `status`-DP-kaart, `online`) en `control`
(`{device, command, value, outlet}` — namen worden vaag gematcht).
`tuya` implementeert dat vandaag; een toekomstige apparaatintegratie
heeft alleen dezelfde twee acties nodig, waarna zijn gereedschapsnaam
in de providerlijst op de pluginpagina gaat (Instellingen-paneel) — en
al zijn apparaten zijn onmiddellijk scenariomateriaal.

De `devices`-actie toont het live register — de apparaten van elke
provider met hun grootheden — en zo leert ook de assistent wat er in
een scenario gewisseld kan worden.
Apparaatverwijzingen overleven hernoemingen: een scenario koppelt zijn apparaten op id (de naam is alleen voor weergave), dus een apparaat bij de provider hernoemen blokkeert noch bewerken noch triggeren — de editor toont de actuele namen en het opslaan kanoniseert de opgeslagen.

## Via stem

Typische zinnen (de assistent stelt het gestructureerde scenario samen;
het gereedschap controleert namen tegen het register en antwoordt bij
een misherkenning met de dichtstbijzijnde bestaande apparaten):

- „Maak een scenario: als de temperatuur in de gang boven 30 graden komt
  en twee minuten blijft, schakel de stekker van de verwarming uit en
  vertel het me.”
- „Elke avond om elf uur al het licht uit en de gordijnen dicht.”
  (een planningscenario; de assistent zet per lamp één apparaatstap
  neer)
- „Start het scenario Ik ga weg.” — en de korte vorm werkt ook:
  „**Ik ga weg**” / „goedenacht” starten een scenario waarvan de NAAM of
  `phrases` bij de gesproken woorden past (exact → voorvoegsel →
  woordoverlap). Past niets, dan somt het antwoord de beschikbare
  namen op — en het daaropvolgende „maak het” loopt vanzelf.
- „Welke scenario's zijn er?”, „Schakel het scenario … in/uit”, „Verwijder
  het scenario …”.

Een scenario gaat ook via stem af als zijn trigger een voorwaarde of
planning is — de handmatige start voert de cascade gewoon nu uit.

## Dashboardpagina (`#/pui/scenarios`)

- **Scenario-kaarten** — naam, triggersamenvatting, voorwaarden,
  actielijst, schakelaar, **Nu starten**, info over de laatste afgang
  (tijd, teller, laatste fout), bewerken en verwijderen.
- **Editor** — naam + stemaliassen; triggerkeuze (handmatig /
  voorwaarde / dagelijks / interval) met provider-, apparaat- en
  grootheidskeuzelijsten uit het live register; voorwaardenbouwer
  (extra voorwaarden + tijdvenster); actiebouwer (apparaatstap, pauze,
  melding, generieke gereedschapsaanroep) met herordenen; afkoeltijd.
  De editor volgt het live register: apparaatlijsten tonen standaard
  alleen online apparaten (het vinkje „offline opnemen” heft het filter
  overal op), grootheden bieden exact de codes die het gekozen apparaat
  rapporteert, operator en waardeveld volgen het type (booleans →
  „=”/„≠” en een aan/uit-keuze, getallen → het volledige bereik en een
  numeriek veld), en apparaatacties tonen alleen bestuurbare apparaten
  — een sensor is te observeren in een trigger of voorwaarde, maar niet
  te schakelen. Het venster opent met een korte gids: handmatig
  aanmaken, „vasthouden (s)”, afkoeltijd en de secondenconventie.
- **Debuggen (proefdraai)** — de Debug-knop (op de kaarten en in de
  editor) toetst het scenario aan het live register: geldt de
  triggervoorwaarde nu (met de huidige meting van het apparaat),
  welke waakjes gelden en wat elke actie zou doen — er wordt niets
  uitgevoerd of vastgelegd. De editor heeft een vinkje „proefdraai”
  (standaard aan); vink het uit om de cascade echt te starten (op de
  achtergrond). Het debuggen in de editor werkt op de NIET
  opgeslagen stand — testen vóór het opslaan kan.
- **Instellingen (admin)** — provider-gereedschapslijst (kommagescheiden)
  en het controle-interval.

## Het `scenarios`-gereedschap

`POST /api/v1/tools/scenarios` (rollen `user+`):

| actie | args | wat |
|---|---|---|
| `list` | — | de scenario's met hun trigger-/actiesamenvattingen en afgangstand |
| `devices` | — | het live apparaatregister (per provider: apparaten + grootheidscodes) |
| `create` | `name`, `trigger`, `actions`, optioneel `phrases`, `conditions`, `cooldownSeconds`, `enabled` | een scenario aanmaken (gecontroleerd: onbekende apparaten/grootheden krijgen de dichtstbijzijnde bestaande) |
| `run` | `name` of `query` | een scenario nu starten (vaag matchen over namen + zinnen) |
| `enable` / `disable` | `name` | een scenario aan-/uitzetten |
| `delete` | `name` | een scenario verwijderen |

## Routes (backend van de pluginpagina)

| Methode/Pad | Rol | Wat |
|---|---|---|
| `GET /api/v1/plugins/scenarios/scenarios` | user | volledige scenariolijst |
| `POST /api/v1/plugins/scenarios/scenarios` | admin | aanmaken/bijwerken (de body draagt `id` voor updates) |
| `DELETE /api/v1/plugins/scenarios/scenarios?id=` | admin | verwijderen |
| `POST /api/v1/plugins/scenarios/run` | user | `{id}` — nu starten |
| `POST /api/v1/plugins/scenarios/toggle` | admin | `{id, enabled}` |
| `GET /api/v1/plugins/scenarios/registry` | user | apparaatmomentopname per provider |
| `GET /api/v1/plugins/scenarios/settings` | user | providers + controle-interval |
| `PUT /api/v1/plugins/scenarios/settings` | admin | `{providers: [gereedschapsnamen], checkSeconds}` |

## Opslag en grenzen

Alles leeft in `ctx.sqlStore('scenarios')` (de centrale database — ze
reist in de backup-zip met de rest van de huisstaat); de engine houdt
alleen runtime-toestand in het geheugen („gewapend sinds”-markeringen,
draaiende vlaggen), dus na een herstart laden voorwaarde-triggers opnieuw
— de afkoelboekhouding (`lastFiredAt`, `lastFiredDay`) wordt
gepersisteerd en overleeft. `notify`-acties en de afgang-pushes hergebruiken
de gebeurtenisbus van de kern (type `notify`) — telefoons ontvangen ze
als elke andere huisgebeurtenis.

## Testen

`server/tests/scenarios.js` draait volledig offline tegen een
nep-provider-gereedschap (`node tests/scenarios.js`): aanmaakvalidatie,
overgangs- + duur- + afkoelsemantiek, voorwaarden en tijdvensters,
geordende cascades met pauzes, vaag starten over namen en zinnen,
dagelijkse/intervalplanningen, aan-/uit-/verwijderen en overleven van
een engineherstart.
