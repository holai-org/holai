# scenarios — Heimautomatisierungen aus Gerätebedingungen

Ein vorgebautes Plugin, das das Haus in eine Reihe von
**Automatisierungen** verwandelt: Ein Szenario beobachtet die
EINGANGSDATEN (Gerätezustände der Geräte-Plugins, Tageszeit, ein
beliebiges Ereignis auf dem Heim-**Ereignisbus**) und läuft, wenn seine
Bedingungen gelten, eine AKTIONSKASKADE (Geräte schalten, Pausen
zwischen Schritten, Nachricht pushen, ein beliebiges anderes Tool
rufen, ein Ereignis zurück auf den Bus publizieren). Szenarien entstehen
und starten **per Sprache** und werden im
**Dashboard** bearbeitet — die Plugin-Seite unter `#/pui/scenarios`.

Die klassischen zwei Hälften jeder Smart-Home-App, vereint: ein
Geräteregister (was existiert und was es meldet) und eine
Automatisierungs-Engine (WANN etwas → ETWAS TUN). holai hat die Geräte
schon — dieses Plugin legt die WANN→TUN-Schicht darüber.

## Szenario-Modell

```json
{
  "name": "Person an der Haustür",
  "enabled": true,
  "trigger": { "type": "event", "event": "cameras.detect",
               "matches": [ { "path": "camera", "op": "==", "value": "Haustür" },
                            { "path": "labels", "op": "==", "value": "person" } ] },
  "conditions": [ { "device": "Telefon Papa", "attribute": "presence", "op": "==", "value": true } ],
  "actions": [
    { "type": "device", "provider": "tuya", "device": "Terrassenlicht", "command": "on" },
    { "type": "notify", "text": "Person an der Haustür." }
  ],
  "cooldownSeconds": 120
}
```

| Teil | Was |
|---|---|
| `trigger` | WAS das Szenario startet — genau eines: **Bedingung** (ein Gerätemesswert kreuzt einen Schwellwert: `{device, provider, attribute, op, value, forSeconds?}`), **Ereignis** (ein Ereignis auf dem Heim-Bus: `{event: "cameras.detect", matches?: [{path, op, value}]}`), **Zeitplan** (`{kind:"daily", time:"22:00", weekdays:[1..7]?}` oder `{kind:"interval", minutes:30}`), **manuell** (Spruchsatz oder der Start-Button im Dashboard) |
| `conditions` | optionale Nebenbedingungen, die ALLE gelten müssen, wenn der Auslöser will: Gerätevergleiche (gleiche Form wie ein Bedingungs-Auslöser) und/oder ein Zeitfenster (`{window:{start,end}}`, Nachtfenster wickeln über Mitternacht) |
| `actions` | die geordnete Kaskade: `{type:"device", …}` (Gerät schalten), `{type:"wait", seconds}` (Pause zwischen Schritten, ≤ 300 s), `{type:"notify", text}` (Push auf die Handys), `{type:"tool", plugin, args}` (ein beliebiges anderes holai-Tool rufen), `{type:"event", event, payload?}` (ein Ereignis zurück auf den Bus publizieren — das nächste ereignisgesteuerte Szenario greift es auf), `{type:"scenario", name}` (ein bestehendes Szenario ausführen — Ketten enden bei Tiefe 3 und ein Szenario kann sich nicht selbst ausführen, sodass eine versehentliche A→B→A-Schleife abbricht) |
| `phrases` | zusätzliche Sprechaliase für den Start per Sprache („ich gehe raus“, „gute Nacht“, …) |
| `cooldownSeconds` | Mindestsekunden zwischen zwei Auslösungen desselben Szenarios (Standard 300) — ein flatternder Sensor darf die Kaskade nicht im Maschinengewehrfeuer abgeben |

## Wie die Engine arbeitet

- Ein **Timer-Tick** (Standard alle 20 s, `checkSeconds` in den
  Plugin-Einstellungen) wertet die aktivierten Szenarien im
  Kernprozess aus — dasselbe zeitzonenaufgelöste In-Prozess-Scheduler-
  Muster wie beim orbit-Plugin. Kein Sidecar, kein externer Scheduler.
- Gerätelesungen kommen von den **Geräte-Plugins**: jeder Tick erfrischt
  eine Momentaufnahme über jeden konfigurierten **Provider** (Standard:
  AUTO — jedes installierte Plugin mit einer `devices`/`players`-Tool-Aktion
  wird gefragt, also tuya, zigbee, zwave, matter und mqtt alle ohne
  Einrichtung; eine explizite Provider-Liste in den Einstellungen grenzt ein)
  durch den Aufruf seiner Tool-Aktion `devices` (die
  Momentaufnahme wird eine Minute gecacht — einem stillen Zuhause
  kostet ein Provider-Ruf).
- **Bedingungs-Auslöser feuern am ÜBERGANG**: der Messwert muss die
  Schwellwertzone verlassen und wieder betreten haben, bevor das
  Szenario erneut feuern kann (plus Abklingzeit). `forSeconds` verlangt,
  dass die Bedingung so lange ununterbrochen gilt (z. B. „über 30° für
  2 Minuten“) — ein Sensorzucken löst die Kaskade nicht aus.
- **Zeitpläne** feuern einmal pro passender Minute (täglich, optional
  mit Wochentagsmaske) oder alle N Minuten (Intervall).
- **Ereignis-Auslöser** warten gar nicht auf den Tick: die Engine
  abonniert den Heim-Ereignisbus (`ctx.on`) und reagiert im Moment der
  Veröffentlichung eines passenden Ereignisses — eine
  Kamera-Erkennung wird binnen Millisekunden zu einem geschalteten
  Licht. Dieselben Nebenbedingungen (Gerätevergleiche, Zeitfenster) und
  die Abklingzeit gelten wie bei jedem anderen Auslöser.
- Aktionen laufen **der Reihe nach**; ein fehlgeschlagener Schritt wird
  geloggt, die Kaskade läuft weiter (ein Offline-Gerät blockiert den
  Rest nicht); jede Auslösung wird am Szenario vermerkt
  (`lastFiredAt`, `firedCount`, `lastError`) und als `scenarios.fired`-
  Ereignis auf die Handys gepusht.

## Provider — woher die Geräte kommen

Die Engine spricht EINE Konvention mit jedem Geräte-Plugin: das Tool
muss `devices` akzeptieren (→ `data.devices`: Zeilen mit `id`, `name`,
`status`-DP-Map, `online`) und `control`
(`{device, command, value, outlet}` — Namen werden unscharf gematcht).
`tuya` implementiert das heute; eine künftige Geräteintegration braucht
nur dieselben zwei Aktionen, dann kommt ihr Toolname in die Provider-
Liste auf der Plugin-Seite (Einstellungen-Panel) — und alle ihre Geräte
sind sofort Szenarien-Material.

Die `devices`-Aktion zeigt das Live-Register — die Geräte jedes
Providers mit ihren Messgrößen — und daran lernt auch der Assistent,
was sich in ein Szenario verdrahten lässt.
Gerätebezüge überstehen Umbenennungen: ein Szenario bindet seine Geräte über die id (der Name dient nur der Anzeige) — ein umbenanntes Gerät blockiert weder Bearbeiten noch Auslösen; der Editor zeigt die aktuellen Namen, und das Speichern kanonisiert die gespeicherten.

## Ereignisse — der Heim-Bus

Jedes Plugin publiziert auf einen internen Ereignisbus
(`ctx.publish`), und die Szenarien-Engine sitzt am Empfang (`ctx.on`).
Ein Auslöser vom Typ `event` feuert, sobald ein passendes Ereignis
vorbeifließt — kein Polling, keine Tick-Wartezeit. Die Ereignis-Nutzlast
ist ein schlichtes Objekt, dessen Felder der Auslöser prüfen und die
Kaskade wiederverwenden kann.

Ereignisse von heute (jedes Plugin erfindet seine eigenen
`<plugin>.<event>`-Namen; `notify` ist das generische
Handy-Push-Ereignis, das alle Plugins sprechen):

| Ereignis | publiziert von | Nutzlast-Highlights |
|---|---|---|
| `notify` | cameras, backup, orbit, scenarios, … | `message`, `title`, `body`, `kind`, `source` |
| `cameras.detect` | cameras | `camera`, `camId`, `objects[]` (`label`, `score`), `labels`, `clip`, `snapshot` |
| `cameras.status` | cameras | `camera`, `camId`, `online` |
| `scenarios.fired` | scenarios | `name`, `reason`, `ok`, `results[]` |
| `orbit.location`, `orbit.alarm` | orbit | `place` / `alarm` |
| `ollama.pull` | ollama | `model`, `pct` / `status` |
| `tool.call` | Kern | `plugin`, `username`, `success`, `durationMs` |

Die `events`-Tool-Aktion (und der Auslöser-Picker des Editors) listet
die letzten Ereignistypen, die die Engine tatsächlich gesehen hat —
binde einen Auslöser an das, was wirklich fließt, nicht an eine
Vermutung.
Das **Event type**-Feld im Editor vervollständigt auch OHNE Verkehr:
Plugins deklarieren die von ihnen publizierten Ereignisse im Manifest
(`"events"`, siehe [plugins-api.md](../../plugins-api.md)
"manifest.json"), und der Editor verschmilzt diese Deklarationen, die
zwei Core-Ereignisse (`notify`, `tool.call`) und die Recent-Liste zu
einer Liste — `cameras.detect` wird schon beim frischen Start angeboten,
bevor eine einzige Detektion passiert ist.

- **Auslöser-Matches** — optionale `matches: [{path, op, value}]` auf
  Nutzlast-Pfaden (Punktpfade, z. B. `camera`, `objects.0.label`): alle
  müssen gelten, die Operatoren sind die bekannten `> < >= <= == !=`.
  Ein fehlender Pfad matcht nie.
  Der Editor autocompletiert den **Pfad** je gewähltem Ereignistyp — aus
  den deklarierten `fields` des Plugins plus den Dot-Pfaden, die seine
  Samples tatsächlich trugen — so rutscht kein Tippfehler durch; ein
  falscher Pfad matcht einfach nie.
  Auch das **Wert**-Feld autocompletiert: statische `values` aus der
  Plugin-Deklaration (z. B. `true`/`false` für online bei cameras.status)
  und LIVE-Namen über `valuesFrom` — echte Szenario-Namen für
  `scenarios.fired`/`name`, echte Kameranamen für
  `cameras.detect`/`camera`.
- **Nutzlast-Templating** — `{{path}}` in `notify.text`, String-`tool`-
  Argumenten und `event`-Payload-Werten wird durch den Ereigniswert
  ersetzt (`„Jemand an der {{camera}}“` → `„Jemand an der Haustür“`;
  ein unbekannter Pfad bleibt sichtbar als Literale).
- **Zurück publizieren** — die `event`-Aktion schreibt auf den Bus
  (`{type:"event", event:"my.event", payload:{…}}`) — so fächert eine
  Kaskade zu anderen ereignisgesteuerten Szenarien auf.

### Schleifenschutz

Ketten über Ereignisse könnten endlos kreisen (A publiziert `x`, B
reagiert auf `x` und publiziert `y`, C reagiert auf `y` und publiziert
`x` …). Zwei Schranken machen das unmöglich:

1. **Zyklusprüfung beim Speichern** — bevor ein Szenario mit
   Ereignisverdrahtung gespeichert wird, durchwandert die Engine den
   Ereignisgraph aller gespeicherten Szenarien (wer auf welches
   Ereignis hört, wer welches publiziert). Schließt die neue
   Verdrahtung einen Zyklus zurück zu einem eigenen Auslöser-Ereignis
   — oder löst und publiziert dasselbe Ereignis —, wird das Speichern
   mit einer expliziten „Ereignisschleife“-Fehlermeldung samt Kettennamen
   abgelehnt.
2. **Kettenwächter zur Laufzeit** — jede Kaskade stempelt die von ihr
   publizierten Ereignisse (sowohl `event`- als auch `notify`-Aktionen)
   mit ihrer Herkunft (den sie erzeugenden Szenario-Ids); ein Auslöser,
   dessen Szenario bereits in der Herkunft eines eingehenden Ereignisses
   steht, wird verweigert, und eine Herkunft tiefer als das
   Hop-Budget wird verworfen — so kann kein Publikationspfad (notify
   eingeschlossen) eine Schleife schließen, selbst nicht mit Szenarien,
   die ein älterer Kern gespeichert hat.

Die gleiche Tiefenbegrenzung schränkt weiterhin schlichte
Szenario→Szenario-Ketten ein (max. Tiefe 3, kein Selbstlauf).

### Wann die event-Aktion sinnvoll ist

Ein Szenario, das nur PUBLIZIERT (kein Geräte-Schritt), ist ein
**Router**: ein Ausloser, eine Stelle zum Pflegen, viele Verbraucher.
"Frost-Wache" beobachtet einen Sensor und publiziert
`home.freeze_warning` mit dem Messwert im Payload (`{{value}}`,
`{{device}}`, `{{attribute}}` — Bedingungs-Ausloser tragen sie auch);
der Push, die Heizung und alles, was du SPATER hinzufugst, lost auf
`home.freeze_warning` aus — den Sensor umzuhangen oder umzubenennen
heisst, EIN Szenario zu andern, nicht funf. Fur eine einfache
lineare A→B-Ubergabe nimm die `scenario`-Aktion (sie zeigt Fehler auf
der Szenario-Karte); die `event`-Aktion ist dafur da, wenn mehrere
Automatisierungen auf dieselbe Detektion reagieren sollen oder der
Verbraucher-Satz wachst. Schleifen bleiben unmoglich: die
Zyklusprufung beim Speichern und das Laufzeit-Herkunftsbudget oben
verwerfen jede Verdrahtung, deren Ereignisse in ihre eigenen
Ausloser zuruckfliesen.

## Per Sprache

Typische Sätze (der Assistent baut das strukturierte Szenario; das Tool
prüft die Namen am Register und antwortet bei Fehlern mit den nächsten
existierenden Geräten):

- „Mach ein Szenario: wenn die Temperatur im Flur über 30 Grad steigt
  und zwei Minuten bleibt, schalte die Heizungssteckdose aus und sag es
  mir.“
- „Jeden Abend um elf das ganze Licht ausschalten und die Vorhänge
  schließen.“ (ein Zeitplan-Szenario; der Assistent listet pro Lampe
  eine Geräte-Aktion)
- „Wenn die Eingangskamera eine Person sieht und ich zu Hause bin,
  schalte das Terrassenlicht ein.“ (ein Ereignis-Szenario: Auslöser
  `cameras.detect` mit Matches, die Anwesenheitsprüfung als
  Geräte-Nebenbedingung)
- „Starte das Szenario Ich gehe raus.“ — und die Kurzform geht auch:
  „**Ich gehe raus**“ / „gute Nacht“ starten ein Szenario, dessen NAME
  oder `phrases` zu den gesprochenen Worten passt (exakt → Präfix →
  Wortüberlappung). Passt nichts, zählt die Antwort die verfügbaren
  Szenarienamen auf — und das anschließende „leg es an“ läuft natürlich.
- „Welche Szenarien gibt es?“, „Aktiviere/Deaktiviere das Szenario …“,
  „Lösche das Szenario …“.

Ein Szenario feuert per Sprache, selbst wenn sein Auslöser eine
Bedingung oder ein Zeitplan ist — der manuelle Start führt die Kaskade
einfach sofort aus.

## Dashboard-Seite (`#/pui/scenarios`)

- **Szenario-Karten** — Name, Auslöser-Zusammenfassung, Nebenbedingungen,
  Aktionsliste, Schalter, **Jetzt starten**, Info zur letzten Auslösung
  (Zeit, Zähler, letzter Fehler), Bearbeiten und Löschen.
- **Editor** — Name + Sprechaliase; Auslöser-Wahl (manuell / Bedingung /
  Ereignis / täglich / Intervall) mit Provider-, Geräte- und
  Messgrößen-Selects aus dem Live-Register (Ereignis-Auslöser bekommen
  ein Ereignisnamen-Feld, gespeist aus der Recent-Bus-Liste, plus
  Payload-Match-Zeilen); Nebenbedingungs-Baukasten (zusätzlich
  Bedingungen + Zeitfenster); Aktions-Baukasten (Geräteschritt, Pause,
  Mitteilung, generischer Tool-Aufruf, Ereignis-Publish) mit
  Umsortieren; Abklingzeit.
  Der Editor folgt dem Live-Register: Gerätelisten zeigen standardmäßig
  nur online Geräte (das Kontrollkästchen „Offline einbeziehen“ hebt
  den Filter überall auf), Messgrößen bieten genau die Codes des
  gewählten Geräts, Operator und Wertfeld folgen dem Typ (Booleans
  bekommen „=“/„≠“ und eine An/Aus-Wahl, Zahlen den vollen Umfang und
  ein numerisches Feld), und Geräteaktionen listen nur steuerbare
  Geräte — ein Sensor lässt sich in Auslöser oder Nebenbedingung
  beobachten, aber nicht schalten. Der Dialog öffnet mit einer
  Kurzanleitung zu manueller Erstellung, „Halten (s)“, Abklingzeit und
  der Sekunden-Konvention.
- **Debug (Probelauf)** — die Debug-Schaltfläche (auf den Karten und im
  Editor) prüft das Szenario gegen das Live-Register: ob die
  Auslöserbedingung gerade gilt (mit der aktuellen Messung des Geräts),
  welche Nebenbedingungen gelten und was jede Aktion täte — nichts
  wird ausgeführt oder aufgezeichnet. Im Editor gibt es das
  Kontrollkästchen „Probelauf“ (standardmäßig an); abschalten, um die
  Kaskade wirklich zu starten (im Hintergrund). Der Editor-Debug
  arbeitet mit dem NICHT gespeicherten Stand — vor dem Speichern
  testbar.
- **Einstellungen (Admin)** — Provider-Tool-Liste (kommagetrennt) und
  das Prüfintervall.

## Das `scenarios`-Tool

`POST /api/v1/tools/scenarios` (Rollen `user+`):

| Aktion | Args | Was |
|---|---|---|
| `list` | — | die Szenarien mit Auslöser-/Aktionszusammenfassungen und Auslösungsstand |
| `devices` | — | das Live-Geräteregister (pro Provider: Geräte + Messgrößen-Codes) |
| `events` | — | die letzten auf dem Bus gesehenen Ereignistypen (Typ, Zeit, Quelle, Nutzlast-Muster) — woran Ereignis-Auslöser binden können |
| `create` | `name`, `trigger`, `actions`, optional `phrases`, `conditions`, `cooldownSeconds`, `enabled` | ein Szenario anlegen (geprüft: unbekannten Geräten/Messgrößen werden die nächsten existierenden entgegengestellt; Ereignisverdrahtung wird auf Zyklen geprüft) |
| `run` | `name` oder `query` | ein Szenario jetzt starten (unscharfes Matching über Namen + Sätze) |
| `enable` / `disable` | `name` | ein Szenario umschalten |
| `delete` | `name` | ein Szenario entfernen |

## Routen (Backend der Plugin-Seite)

| Methode/Pfad | Rolle | Was |
|---|---|---|
| `GET /api/v1/plugins/scenarios/scenarios` | user | volle Szenarioliste |
| `POST /api/v1/plugins/scenarios/scenarios` | admin | anlegen/aktualisieren (der Body trägt `id` für Updates) |
| `DELETE /api/v1/plugins/scenarios/scenarios?id=` | admin | löschen |
| `POST /api/v1/plugins/scenarios/run` | user | `{id}` — jetzt starten |
| `POST /api/v1/plugins/scenarios/toggle` | admin | `{id, enabled}` |
| `GET /api/v1/plugins/scenarios/registry` | user | Gerätemomentaufnahme pro Provider |
| `GET /api/v1/plugins/scenarios/events` | user | zuletzt gesehene Ereignistypen auf dem Bus (Quelle des Auslöser-Pickers) |
| `GET /api/v1/plugins/scenarios/settings` | user | Provider + Prüfintervall |
| `PUT /api/v1/plugins/scenarios/settings` | admin | `{providers: [Toolnamen], checkSeconds}` |

## Speicher und Grenzen

Alles lebt in `ctx.sqlStore('scenarios')` (die zentrale Datenbank — sie
reist im Backup-Zip mit dem ganzen Hauszustand); die Engine hält nur
Laufzeitzustand im Speicher („bewaffnet seit“-Marker, laufende Marken),
also laden Bedingungs-Auslöser nach einem Neustart neu — die
Abklingzeit-Buchhaltung (`lastFiredAt`, `lastFiredDay`) wird
persistiert und überlebt. `notify`-Aktionen und die Auslösungs-Pushes
nutzen den Ereignisbus des Kerns (Typ `notify`) — Handys empfangen sie
wie jedes andere Hausereignis.

## Testen

`server/tests/scenarios.js` läuft komplett offline gegen ein
Fake-Provider-Tool (`node tests/scenarios.js`): Anlage-Validierung,
Übergangs- + Dauer- + Abkling-Semantik, Nebenbedingungen und
Zeitfenster, geordnete Kaskaden mit Pausen, unscharfer Start über Namen
und Sätze, tägliche/Intervall-Zeitpläne, Ereignis-Auslöser (Zustellung,
Nutzlast-Matches, Templating), die `event`-Aktion mit Publish,
Ereignisschleifen-Ablehnung beim Speichern und der Kettenwächter zur
Laufzeit, Aktivieren/Deaktivieren/Löschen
und Überleben eines Engine-Neustarts.
