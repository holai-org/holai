# scenarios — Heimautomatisierungen aus Gerätebedingungen

Ein vorgebautes Plugin, das das Haus in eine Reihe von
**Automatisierungen** verwandelt: Ein Szenario beobachtet die
EINGANGSDATEN (Gerätezustände der Geräte-Plugins, Tageszeit) und läuft,
wenn seine Bedingungen gelten, eine AKTIONSKASKADE (Geräte schalten,
Pausen zwischen Schritten, Nachricht pushen, ein beliebiges anderes Tool
rufen). Szenarien entstehen und starten **per Sprache** und werden im
**Dashboard** bearbeitet — die Plugin-Seite unter `#/pui/scenarios`.

Die klassischen zwei Hälften jeder Smart-Home-App, vereint: ein
Geräteregister (was existiert und was es meldet) und eine
Automatisierungs-Engine (WANN etwas → ETWAS TUN). holai hat die Geräte
schon — dieses Plugin legt die WANN→TUN-Schicht darüber.

## Szenario-Modell

```json
{
  "name": "Ich gehe raus",
  "phrases": ["ich verlasse das Haus"],
  "enabled": true,
  "trigger": { "type": "condition", "provider": "tuya", "device": "Sensor im Flur",
               "attribute": "temperature", "op": ">", "value": 30, "forSeconds": 120 },
  "conditions": [ { "window": { "start": "08:00", "end": "23:00" } } ],
  "actions": [
    { "type": "device", "provider": "tuya", "device": "Heizungssteckdose", "command": "off" },
    { "type": "notify", "text": "Es ist heiß im Flur — die Heizung ist aus." }
  ],
  "cooldownSeconds": 600
}
```

| Teil | Was |
|---|---|
| `trigger` | WAS das Szenario startet — genau eines: **Bedingung** (ein Gerätemesswert kreuzt einen Schwellwert: `{device, provider, attribute, op, value, forSeconds?}`), **Zeitplan** (`{kind:"daily", time:"22:00", weekdays:[1..7]?}` oder `{kind:"interval", minutes:30}`), **manuell** (Spruchsatz oder der Start-Button im Dashboard) |
| `conditions` | optionale Nebenbedingungen, die ALLE gelten müssen, wenn der Auslöser will: Gerätevergleiche (gleiche Form wie ein Bedingungs-Auslöser) und/oder ein Zeitfenster (`{window:{start,end}}`, Nachtfenster wickeln über Mitternacht) |
| `actions` | die geordnete Kaskade: `{type:"device", …}` (Gerät schalten), `{type:"wait", seconds}` (Pause zwischen Schritten, ≤ 300 s), `{type:"notify", text}` (Push auf die Handys), `{type:"tool", plugin, args}` (ein beliebiges anderes holai-Tool rufen), `{type:"scenario", name}` (ein bestehendes Szenario ausführen — Ketten enden bei Tiefe 3 und ein Szenario kann sich nicht selbst ausführen, sodass eine versehentliche A→B→A-Schleife abbricht) |
| `phrases` | zusätzliche Sprechaliase für den Start per Sprache („ich gehe raus“, „gute Nacht“, …) |
| `cooldownSeconds` | Mindestsekunden zwischen zwei Auslösungen desselben Szenarios (Standard 300) — ein flatternder Sensor darf die Kaskade nicht im Maschinengewehrfeuer abgeben |

## Wie die Engine arbeitet

- Ein **Timer-Tick** (Standard alle 20 s, `checkSeconds` in den
  Plugin-Einstellungen) wertet die aktivierten Szenarien im
  Kernprozess aus — dasselbe zeitzonenaufgelöste In-Prozess-Scheduler-
  Muster wie beim orbit-Plugin. Kein Sidecar, kein externer Scheduler.
- Gerätelesungen kommen von den **Geräte-Plugins**: jeder Tick erfrischt
  eine Momentaufnahme über jeden konfigurierten **Provider** (Standard
  `tuya`) durch den Aufruf seiner Tool-Aktion `devices` (die
  Momentaufnahme wird eine Minute gecacht — einem stillen Zuhause
  kostet ein Provider-Ruf).
- **Bedingungs-Auslöser feuern am ÜBERGANG**: der Messwert muss die
  Schwellwertzone verlassen und wieder betreten haben, bevor das
  Szenario erneut feuern kann (plus Abklingzeit). `forSeconds` verlangt,
  dass die Bedingung so lange ununterbrochen gilt (z. B. „über 30° für
  2 Minuten“) — ein Sensorzucken löst die Kaskade nicht aus.
- **Zeitpläne** feuern einmal pro passender Minute (täglich, optional
  mit Wochentagsmaske) oder alle N Minuten (Intervall).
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
  täglich / Intervall) mit Provider-, Geräte- und Messgrößen-Selects aus
  dem Live-Register; Nebenbedingungs-Baukasten (zusätzlich Bedingungen +
  Zeitfenster); Aktions-Baukasten (Geräteschritt, Pause, Mitteilung,
  generischer Tool-Aufruf) mit Umsortieren; Abklingzeit.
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
| `create` | `name`, `trigger`, `actions`, optional `phrases`, `conditions`, `cooldownSeconds`, `enabled` | ein Szenario anlegen (geprüft: unbekannten Geräten/Messgrößen werden die nächsten existierenden entgegengestellt) |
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
und Sätze, tägliche/Intervall-Zeitpläne, Aktivieren/Deaktivieren/Löschen
und Überleben eines Engine-Neustarts.
