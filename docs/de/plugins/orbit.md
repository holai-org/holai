# orbit — Ort, Uhrzeit und dein Tag

Das kombinierte Geo/Datum-Uhrzeit/Kalender-Plugin: Es sagt dem Assistenten,
**wo das Zuhause liegt, wie spät es dort ist, wie das Wetter ist, welche
Feiertage anstehen und wer Geburtstag hat**. Der Agent wählt es für „Wie
wird das Wetter?", „Erinnere mich um 7:30“, „Wann ist Ostern?“, „Wer hat
demnächst Geburtstag?“ — und der Ollama-Chat-Fallback bekommt bei jedem
Zug eine komprimierte `facts`-Zeile mit all dem, sodass allgemeine Fragen
(„sind das bei uns in Polen Feiertage?“) mit echten Daten beantwortet
werden statt Halluzinationen.

Alles läuft ohne API-Keys auf freien öffentlichen Diensten; offline meldet
das Plugin, was es nicht abrufen konnte, und lässt den Voice-Zug nie
scheitern.

## Installation

Eingebautes Plugin (Plugins-Screen → aktivieren). Es nutzt:

- **Open-Meteo** Geocoding + Forecast (`api.open-meteo.com`,
  `geocoding-api.open-meteo.com`) — ohne Key, ohne Kontingent;
- **Nager.Date** (`date.nager.at`) für gesetzliche Feiertage nach ISO-
  Ländercode (das Land des Heimatortes folgt automatisch aus dem gesetzten
  Ort).

## Einrichtung

1. Per Stimme: "setze den Heimatort auf [*Berlin*]" — oder die Admin-UI.
2. Admin-UI: das Feld Place geocodiert den Namen (Vorschläge von Open-Meteo,
   einen anklicken). Beim Speichern werden lat/lon, Land und die lokale
   Zeitzone gespeichert — alle Datums-/Uhrzeit- und Alarm-Wertungen laufen
   in dieser Zeitzone, nicht in der des Servers.
   Die Sprache der geplanten Pushes (Alarme, Erinnerungen zu Geburtstagen
   und Feiertagen) wird auf der Plugin-Seite umgeschaltet — Voreinstellung ist Englisch.

Die Plugin-Seite ist logisch geteilt: eine **Statuszeile** (lokales
Datum/Zeit und die aktuelle Temperatur) und der Abschnitt
**Heimatstandort** — die aktuelle Adresse (Name, Region, Land,
Koordinaten, Zeitzone) zeigt sich sofort in einer einzigen Karte, und der
**schlüsselfreie Karten-Picker** — eine eingebettete Leaflet-Karte
(OpenStreetMap-Tiles, lokal beim Plugin, keine API-Keys) — tauscht sie
**in derselben Karte** nur aus, wenn es noch keinen Ort gibt oder nach
einem Klick auf "Ändern" ("Schließen" kehrt zur Adressansicht zurück):
klicke, um die Nadel zu setzen, und bestätige "Set as home", oder drücke
"My location" (Browser-Geolokalisierung). Die Karte initialisiert sich
träge — die Seite lädt keine Tiles, bis der Picker wirklich geöffnet ist.
Die Nadel-Koordinaten bekommen einen lesbaren Namen per Reverse-Geocoding
von Nominatim (ebenfalls schlüsselfrei), sodass die Tool-Aktion
`set_location` einen `place`-Namen ODER `latitude` + `longitude`
annimmt. Die **Push-Sprache** für geplante Benachrichtigungen lebt im
eigenen Abschnitt am Seitenende — sie setzt nur die Sprache der
proaktiven Pushes des Plugins (Alarme, Geburtstage, Feiertage);
Sprachantworten folgen immer der Sprache der Nutzeranfrage.

## Tool-Aktionen (POST /api/v1/tools/orbit)

| Aktion | Zusatzparameter | Was |
|---|---|---|
| `status` | – | die Gesamtübersicht: Ort, Ortszeit, Wetter jetzt, Alarme, nächste Geburtstage/Feiertage |
| `facts` | – | dasselbe als eine kompakte Zeile — so ruft es Ollama auf |
| `now` | – | Datum, Uhrzeit, Wochentag, Zeitzone des Zuhauses |
| `set_location` | `place` | einen Ortsnamen geocodieren und zum Heimatort machen |
| `weather` | `days?` (1–7, Standard 3), `place?` | Forecast für das Zuhause (oder einen anderen Ort) |
| `alarms` | – | gesetzte Alarme auflisten |
| `alarm_add` | `time` (HH:MM) ODER `in` (`15`, `"15m"`, `"2h30"`, `"1:30"` — Minuten/Intervall; die Form „stelle einen Alarm in 15 Minuten“), `date?` (`JJJJ-MM-TT`, `TT.MM.`, `today`/`tomorrow` — Standard heute), `label?`, `repeat?` (`once`/`daily`/`weekdays`), `weekdays?` (`Mon,Wed` oder `1,3`) | einen Alarm setzen (relative Intervalle werden in eine absolute Uhrzeit in der Heimatzeitzone aufgelöst; datierte Alarme dürfen nicht in der Vergangenheit liegen); klingelt als Phone-Push (Event-Bus `notify`) und auf dem Ziel-Lautsprecher gesprochen (`speaker?`, z. B. „Küche“) — oder auf allen, wenn kein Ziel |
| `alarm_remove` | `id` oder `all: true` | einen Alarm / alle entfernen |
| `birthdays` | – | Geburtstage nach "in N Tagen" sortiert |
| `birthday_add` | `name`, `date` (JJJJ-MM-TT oder TT.MM.) | eine Person hinzufügen (auch per Stimme) |
| `birthday_remove` | `name` | eine Person entfernen |
| `birthdays_import` | `text` | eine Kontaktliste einfügen (eine Zeile je Person: `Name, JJJJ-MM-TT`; verträgt CSV/Semikolon/Doppelpunkt) |
| `holidays` | `country?` (ISO-2), `year?` | gesetzliche Feiertage von Nager.Date samt „in N Tagen“-Aussagen |

Das Ergebnis hat die Standardform `{success, message, data}` — der Agent
spricht die `message`: „Wochentags-Alarm 7:30 für das Küchenlicht ist
gesetzt“, „3 Geburtstage diese Woche: Anna in 3 Tagen (22.)…“.

## Geburtstags-Erinnerungen & Alarme (Event-Bus des Hosts)

Das Plugin hält einen Scheduler im Kernprozess laufen:

- jeder Alarm, der auf die aktuelle Minute in der Heimatzeitzone passt,
  klingelt genau einmal (`ctx.publish('notify', …)` → der Hub pusht auf die
  Telefone); `once`-Alarme werden danach als erledigt markiert; der Lautsprecher spielt den
  Alarm beim Auslösen: mit einem `speaker`-Ziel („Küche“) nur dieser
  Lautsprecher, ohne Ziel — alle; Gefahren-Ereignisse der Priorität
  `alarm` ertönen als „Alarm! …“ auf allen Lautsprechern (siehe
  [speaker.md](../speaker.md) „Alarme“).
- Geburtstage: einmal täglich (9:00 Ortszeit) — wer **heute** und wer in
  den nächsten 7 Tagen;
- Feiertage: wenn der nächste gesetzliche Feiertag 3 Tage oder weniger weg
  ist, eine einmalige Tagesnotiz.

Der „schon geklingelt“-Stand wird persistiert (SQLite `plugin-orbit-…`),
ein Kern-Neustart kann dieselbe Minute also nicht doppelt auslösen. Das
Löschen der Plugin-Daten setzt Alarme und Geburtstage auf leer zurück.

## Admin-UI

Plugins-Screen → orbit-Seite: Statuszeile, Ortssuche, Alarm-Tabelle
(hinzufügen/entfernen), Geburtstagstabelle mit Import (Liste einfügen oder
eine CSV/JSON-Datei laden) und die Feiertage des Jahres. Komplett
übersetzt (alle sieben Sprachen) wie der Rest des Dashboards.

## Fehlersuche

- „kein Ort gesetzt …“ → der Ort wurde nie gesetzt (`set_location` oder UI).
- Wetter-/Feiertagsfehler werden wörtlich beantwortet, wenn der jeweilige
  Dienst down ist — später erneut versuchen; Alarme und Erinnerungen hängen
  nicht davon ab (sie brauchen nur die Ortszeit).
- Ein Push bleibt aus → Hub-Verbindung der Telefone prüfen
  ([../hub.md](../hub.md)); der Event-Bus-Typ ist `notify`.
