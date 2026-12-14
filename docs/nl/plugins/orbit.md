# orbit — plaats, tijd & de dag om je heen

De gecombineerde geo/datum-tijd/kalender-plugin: hij vertelt de assistent
**waar het huis is, hoe laat het daar is, het weer, de feestdagen en wie er
verjaardag viert**. De agent pakt hem voor "wat is het weer", "herinner me
om 19:30", "when is Easter", "wie heeft er binnenkort verjaardag" — en de
Ollama-chat-fallback ontvangt bij elke beurt een geconcentreerde
`facts`-regel over dit alles, zodat algemene vragen ("is het een
feestdagenweek in Polen?") met echte data worden beantwoord in plaats van
met hallucinaties.

Alles draait zonder API-keys op gratis publieke diensten; offline meldt de
plugin wat hij niet kon ophalen en faalt de voice-beurt nooit.

## Installatie

Ingebouwde plugin (Plugins-scherm → enable). Hij gebruikt:

- **Open-Meteo** geocoding + forecast (`api.open-meteo.com`,
  `geocoding-api.open-meteo.com`) — geen key, geen quota;
- **Nager.Date** (`date.nager.at`) voor feestdagen per ISO-landcode (het
  land van de thuisplaats wordt automatisch afgeleid van de gezette
  plaats).

## Setup

1. Voice: "set the home location to [*Berlijn*]" — of de admin-UI.
2. Admin-UI: het veld Plaats geocodeert de naam (suggesties van
   Open-Meteo, klik erop). Opslaan bewaart lat/lon, land en de lokale
   timezone — alle latere datum/tijd/alarmen worden in die timezone
   geëvalueerd, niet die van de server.
   De taal van de geplande pushes (alarmen, verjaardags- en
   feestdagenherinneringen) wordt op de plugin-pagina gewisseld —
   standaard Engels.

De plugin-pagina is logisch verdeeld: een **statusregel** (lokale
datum/tijd en de actuele temperatuur) en de sectie **thuislocatie** — het
huidige adres (naam, regio, land, coördinaten, tijdzone) toont meteen in
één kaart, en de **sleutelloze map-picker** — een ingebouwde
Leaflet-kaart (OpenStreetMap-tiles, vendored, geen API-keys) — wisselt hem
**in dezelfde kaart** alleen uit als er nog geen locatie is of na een klik
op "Wijzigen" ("Sluiten" keert terug naar de adresweergave): klik om de
pin te droppen en bevestig "Stel in als thuis", of druk op "My location"
(browser-geolocatie). De kaart initialiseert lui — de pagina laadt geen
tiles tot de picker echt open is. De coördinaten van de pin krijgen via
Nominatim reverse geocoding een mensleesbare naam (ook sleutelloos),
zodat de tool-actie `set_location` een `place`-naam óf `latitude` +
`longitude` accepteert. De **push-taal** voor geplande meldingen leeft in
een eigen sectie onderaan de pagina — ze zet de taal van alleen de
proactieve pushes van de plugin (alarmen, verjaardagen, feestdagen);
spraakantwoorden volgen altijd de taal van het verzoek van de gebruiker.

## Tool-acties (POST /api/v1/tools/orbit)

| action | extra parameters | wat |
|---|---|---|
| `status` | – | de alles-in-één-snapshot: plaats, lokale tijd, weer nu, alarmen, eerstvolgende verjaardagen/feestdagen |
| `facts` | – | hetzelfde als één compacte regel — zo roept Ollama hem aan |
| `now` | – | datum, tijd, weekdag, timezone van het huis |
| `set_location` | `place` | geocodeer een plaatsnaam en maak hem de thuislocatie |
| `weather` | `days?` (1–7, standaard 3), `place?` | forecast voor het huis (of een andere plaats) |
| `alarms` | – | gezette alarmen in een lijst |
| `alarm_add` | `time` (HH:MM) ORELSE `in` (`15`, `"15m"`, `"2h30"`, `"1:30"` = minuten/interval — de vorm "zet een alarm in 15 minuten"), `date?` (`YYYY-MM-DD`, `DD.MM.`, `today`/`tomorrow` — standaard vandaag), `label?`, `repeat?` (`once`/`daily`/`weekdays`), `weekdays?` (`Mon,Wed` of `1,3`) | zet een alarm (relatieve intervallen worden opgelost naar een absolute tijd in de tijdzone van het huis; gedateerde alarmen mogen niet in het verleden liggen); gaat af als telefoonpush (eventbus `notify`) en uitgesproken op de doelspeaker (`speaker?`, bijv. «keuken») — of op alle speakers zonder doel |
| `alarm_remove` | `id` of `all: true` | verwijder een alarm / alle alarmen |
| `birthdays` | – | verjaardagen op dagen-tot |
| `birthday_add` | `name`, `date` (YYYY-MM-DD of DD.MM.) | voeg een persoon toe (ook per voice) |
| `birthday_remove` | `name` | verwijder een persoon |
| `birthdays_import` | `text` | plak een contactlijst (één per regel: `Name, YYYY-MM-DD`; CSV/puntkomma/dubbele-punt-tolerant) |
| `holidays` | `country?` (ISO-2), `year?` | feestdagen van Nager.Date met de "binnen N dagen"-uitspraken |

De resultaatvorm is de standaard `{success, message, data}` — het bericht
is wat de agent spreekt: "7:30 weekday alarm gezet voor de keukenlampen",
"3 verjaardagen deze week: Anna over 3 dagen (de 22e), …".

## Verjaardagsherinneringen & alarmen (host event bus)

De plugin houdt een scheduler draaien in het core-proces:

- elk alarm dat matcht met de lopende minuut in de tijdzone van het huis
  gaat exact één keer af (`ctx.publish('notify', …)` → de hub pusht naar
  de telefoons); `once`-alarmen worden daarna als gedaan gemarkeerd; de speaker speelt de alarm af op
  het moment van afgaan: met een `speaker`-doel («keuken») alleen die
  speaker, zonder doel — allemaal; gevaargebeurtenissen met prioriteit
  `alarm` klinken als «Alarm! …» op alle speakers (zie
  [speaker.md](../speaker.md) «Alarmen»).
- verjaardagen: een keer per dag (9:00 lokale tijd van het huis) — wie
  er **vandaag** een heeft en wie in de komende 7 dagen;
- feestdagen: wanneer de eerstvolgende feestdag binnen 3 dagen valt, een
  eenmalig dagelijkse kennisgeving.

De afgevuurde toestand wordt gepersisteerd (SQLite-store `plugin-orbit-…`),
dus een core-restart kan dezelfde minuut niet een tweede keer laten
afgaan. Het verwijderen van de plugin-data reset de alarmen en
verjaardagen naar leeg.

## Admin-UI

Het Plugins-scherm → pagina orbit: statusregel, plaats-zoeken, alarmtabel
(toevoegen/verwijderen/inschakelen), verjaardagentabel met import (plak
een lijst of laad een CSV/JSON-bestand vanaf schijf) en de feestdagen van
het jaar. Volledig vertaald (alle zeven talen) net als de rest van het
dashboard.

## Troubleshooting

- "no location set …" → de plaats was nooit gezet (`set_location` of UI).
- Weer-/feestdagenfouten worden letterlijk beantwoord wanneer hun dienst
  plat ligt — kom later opnieuw; alarmen en herinneringen zijn
  onaangetast (die hebben alleen lokale tijd nodig).
- Een stilletjes wegblijvende push → controleer de hub-verbinding van de
  telefoons ([../hub.md](../hub.md)); het eventbus-type is `notify`.
