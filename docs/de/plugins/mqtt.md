# mqtt — Geräte über den MQTT-Broker

Ein fertiges Plugin, das **generische MQTT-Geräte** (DIY-Licht, Steckdosen,
Rollos, Ventilatoren, Thermostate, Schlösser, Sensoren und Zähler, deren
Firmware bereits MQTT spricht) an holai anbindet. Kein Gateway dazwischen:
das Plugin ist selbst der MQTT-Client — es abonniert den ganzen Broker,
hält den Live-Zustand der in der **Geräteregistry** registrierten Geräte,
setzt gesprochene Befehle in Payloads um und entdeckt neue Geräte-Topics
nebenbei. Enthalten: ein Befehls-Mapper mit Messwerten in echten Einheiten,
Verfügbarkeits-Tracking, Statusabfrage und 5-Minuten-Historie.

| | |
|---|---|
| Tool | `mqtt` (Rolle `kid`; Scopes `devices:mqtt:read` / `devices:mqtt:write`) |
| Dashboard | Registry-Editor, Panel gefundener Topics, Geräteraster mit Schaltern/Reglern/Sensoren, Umbenennen, Verlaufsdiagramme, Runtime-Widgets |
| Einstellungen | MQTT-Broker-URL, Benutzername/Passwort |
| Zustand | db-Zeilen `plugin-mqtt-*` (`config`, `devices`, `aliases`, `hist-…`) — keine Dateien auf der Platte |
| Externe Dienste | Ein **MQTT-Broker** (das Plugin legt einen `mosquitto`-Sidecar bei) — degradiert mit Hinweisen, wenn er fehlt |

## Ein Haus, ein Broker

Das ist eine **haushaltsweite Integration**: jedes registrierte Gerät ist
für jeden sichtbar, der die Rollen-/Scope-Prüfung des Tools passiert.
Gerätenamen sind die aus der Registry (der Umbenennen-Knopf speichert
einen lokalen Alias, nach dem der Sprachassistent matcht — der Broker
wird dabei nicht angefasst).

## Wie es funktioniert

- **Registry statt Gateway.** Ein nackter Broker kündigt nichts an, darum
  lebt die Geräteliste in der db (`plugin-mqtt-devices`). Jeder Eintrag
  beschreibt ein Gerät:
  - `name` — so nennen Sie und der Assistent es;
  - `stateTopic` — wo das Gerät seinen Zustand veröffentlicht (Pflicht);
  - `commandTopic` — wohin Befehle veröffentlicht werden (optional —
    ein reiner Sensor braucht keinen);
  - `availTopic` — optionales Verfügbarkeits-Topic
    (`online`/`offline`, plain oder `{"state":…}`);
  - `format` — `json` (Standard; ein nacktes `true`/`false`/Zahl geht
    auch und landet auf dem State-Key) oder `plain` (Text/Zahl);
  - `keys` — JSON-Key-Overrides (`state`, `brightness`, `position`,
    `color`, `color_temp`, `setpoint` — Standard sind die einfachen
    Namen, der Setpoint defaultet auf `target_temperature`);
  - `onPayload` / `offPayload` — eigene ON/OFF-Payloads für
    `plain`-Geräte (Standard `ON`/`OFF`);
  - `brightnessMax` — die Helligkeitsskala des Geräts (Standard 255;
    für Prozent-Geräte 100 setzen);
  - `colorTempRange` — optionaler Mired-Bereich `[min, max]`
    (Standard 153–500, wenn die gesehenen Werte Mireds sind, sonst
    Prozent-Durchreichung).
- **Eine MQTT-Verbindung** abonniert `#` (Broker-Internes `$SYS…` wird
  ignoriert). Jede Nachricht auf dem State-Topic eines registrierten
  Geräts wird geparst und in den Live-Zustand im Speicher gemergt —
  Lesezugriffe gehen nie übers Netz, Sprachantworten bleiben sofort.
  Die Geräteliste selbst kommt aus der Registry und überlebt einen
  toten Broker.
- **Steuerung** veröffentlicht auf das Command-Topic des Geräts. Die
  ON/OFF-Werte leiten sich aus dem zuletzt gesehenen Zustand ab
  (`ON`/`OFF`-Strings, Booleans, `1`/`0`); Helligkeit übersetzt die
  gesprochene Prozentzahl auf die Geräteskala, Farbtemperatur auf
  Mireds (bei Prozent-Geräten bleibt es Prozent), Farbe wird als
  `{h,s,v}` veröffentlicht, Rollos nehmen `position`, der Thermostat-
  Setpoint wird auf halbe Grade gerundet und auf 5–40 °C begrenzt. Nach
  dem Publish wartet das Plugin (bis ~2 s), bis das State-Topic die
  Änderung spiegelt. Ein Gerät, das nie einen Zustand gemeldet hat,
  verspricht keine Befehle (ehrlich); die Admin-Aktion `publish`
  schreibt jedes beliebige Topic/Payload für alles, was der Mapper
  nicht kennt.
- **Verfügbarkeit**: Geräte mit `availTopic` zeigen ihren echten
  Online-Zustand; alles andere zählt als online (das Plugin erfindet
  nie ein „offline“).
- **Entdeckung**: jedes unregistrierte Topic, dessen JSON-Payload
  erkennbare Geräte-Keys trägt (`state`, `brightness`, `position`,
  `color`, `color_temp`, `temperature`, `humidity`, `battery`, `power`,
  `energy`, `voltage`, `current`, `illuminance`, `pressure`, `contact`,
  `motion`, …), landet im Entdeckungspuffer (die 50 neuesten Topics)
  mit Beispiel-Payload, vorgeschlagenem Namen und Befehls-Topic. Er
  speist das Panel „Gefundene Topics“ der Plugin-Seite und die
  Admin-Aktion `learn`.
- **Auffrischungsschleife**: alle 60 s hält das Plugin die
  MQTT-Verbindung am Leben (der Client reconnectet selbst); alle
  5 Minuten wandern die frischen Messwerte aller Geräte in die Historie;
  tägliche Bereinigung nach 370 Tagen. Alles, was holai ändert,
  publiziert `mqtt.device` auf den Event-Bus.

## Einrichtung

1. **Plugin installieren** (Ordner `server/plugins/mqtt/`; das Core
   neu starten, damit der Loader es aufnimmt). Das Plugin legt eine
   optionale Compose-Sidecar-Datei (`docker-compose.yml`) mit
   **mosquitto** bei; der Installer mergt sie in den Stack. Läuft im
   Stack bereits ein Broker als Service `mosquitto`, verschmelzen die
   Definitionen — genau eine behalten. Bei Bedarf:
   `docker compose up -d mosquitto`.
2. **Geräte auf den Broker zeigen lassen** (Firmware-Einstellungen) und
   ihren Zustand als JSON aufs State-Topic publishen lassen.
3. **Geräte registrieren**: das Panel „Gefundene Topics“ auf der
   Plugin-Seite beobachten — **Hinzufügen** öffnet den Editor
   vorausgefüllt (Name + Befehls-Topic vorgeschlagen), anpassen,
   speichern. Oder **Gerät hinzufügen** und die Topics von Hand eintragen.
4. **Plugin konfigurieren**: Broker-URL (innerhalb des Compose-Netzes
   ist der Default `mqtt://mosquitto:1883` bereits richtig) und
   optionale Broker-Zugangsdaten; **Testen** drücken.
5. Ohne erreichbaren Broker lädt die Geräteliste trotzdem aus der
   Registry; nur Steuerung/Publish braucht die Verbindung und antwortet
   sonst mit einer konkreten Handlungsanleitung.

Ein Broker auf anderer Hardware (Raspberry Pi, NAS, …) ist genauso
in Ordnung — das Plugin braucht nur URL und Zugangsdaten.

## Admin-Seite (`#/pui/mqtt`)

- **Verbindung** — Broker-URL, Benutzername/Passwort (Passwort
  Write-only), **Testen** (verbindet und zählt die Registry-Geräte),
  **Entfernen** (die Geräteliste bleibt).
- **Gefundene Topics** — jedes unregistrierte Topic, das nach
  Gerätestatus aussieht, mit letztem Payload und **Hinzufügen**-Knopf
  (öffnet den vorausgefüllten Editor); Neu laden und Leeren.
- **Geräte** — ein Raster aus Karten (Filterfeld + „offline anzeigen“):
  ein echter Schalter für jedes schaltbare Gerät, Helligkeits- und
  Farbtemperatur-Regler, Rollladenposition + Öffnen/Schließen,
  Ver-/Entriegeln, Thermostat ±1°, Live-Messwerte (Temperatur,
  Luftfeuchtigkeit, Leistung, Energie, Beleuchtungsstärke, Luftdruck,
  Batterie, …) als Kartenzeilen, eine Eigenschaftsdetail-Ansicht pro
  Gerät und eine globale Aktualisierung; Auto-Refresh alle 15 s. Klick
  auf den Kartennamen benennt das Gerät um (✓ speichert den Alias,
  ✕/Esc bricht ab; leer setzt auf den Registry-Namen zurück). Der
  ✎-Knopf öffnet den **Geräte-Editor** (Topics, Payload-Format,
  Payloads, Skalen), ✕ entfernt das Gerät aus der Registry. Das
  Diagramm-Icon einer Karte öffnet das **Verlaufsdiagramm** (unten).

## Historie und Diagramme

Alle **5 Minuten** sampelt das Plugin die frischen numerischen
Eigenschaften jedes Geräts in die zentrale db — eine Plugin-Store-Zeile
pro Gerät und Tag, bereinigt nach **370 Tagen** (ein Jahr Diagramme).
Das Diagramm-Icon einer Karte öffnet einen Modal für dieses Gerät:
jede numerische Eigenschaft als Reihe, feste Zeiträume (7 T / 30 T /
3 / 6 / 12 Monate) oder ein eigener Bereich, automatische oder feste
Bucketing. Für `power` integriert das Diagramm die Buckets zu Energie
(`kWh`-Periodensumme, gestrichelte Kumulativlinie); für Zähler
(`energy`, bereits kWh) summiert es die Deltas über Zählerstände hinweg;
für normale Sensoren zeigt es die gemittelte Reihe mit min/Ø/max.

Historien-Route: `GET /device/:id/history?from=&to=&bucket=&code=`.

## Das `mqtt`-Tool

`POST /api/v1/tools/mqtt` (Rollen `user+`; Gäste können das Tool nicht
nutzen — wie in holais anderen Gerätescopes brauchen Kid-Tokens die
vom Admin vergebene Scope-Freigabe):

| Aktion | Argumente | Wirkung |
|---|---|---|
| `devices` | optional `query` | die Registry mit Typ, Online-Zustand, letztem Status und den unterstützten Befehlen (namensgefiltert) |
| `value` | `device`, optional `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | liest die Sensorwerte eines Geräts und antwortet in klaren Worten — „wie ist die Temperatur in der Küche?“; Werte werden in echten Einheiten gesprochen (°C/%, lx, hPa, V/A/W/kWh — Geräte liefern echte Einheiten, keine Skalierung) |
| `control` | `device`, `command`, optional `value` | schaltet ein Gerät über (fuzzy) Namen: `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, Rollos), `temp` (°C, Thermostat), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | alle Details inkl. Topics, Payload-Format und Key-Mapping |
| `learn` | — | der Entdeckungspuffer: unregistrierte Topics, die nach Gerätestatus aussehen (nur Admin) |
| `publish` | `topic`, `payload` | Roh-Publish für alles, was der Mapper nicht kennt — firmwareeigene Payloads, Neustart-Befehle, … (nur Admin; Strings, die wie Booleans/Zahlen aussehen, werden umgewandelt) |

Der typische Ablauf des Agenten: `devices {query:"Schlafzimmer"}` →
`control {device:"Schlafzimmerlicht", command:"off"}`. Mehrdeutige
Namen liefern die nächsten Treffer in der Fehlermeldung, damit die
verbalen Nachfragen funktionieren. Für Sensorfragen genügt
`value {device:"Küche"}` — der Antworttext wird gesprochen.

## Routen (Backend der Plugin-Seite)

| Methode/Pfad | Rolle | Wirkung |
|---|---|---|
| `GET /api/v1/plugins/mqtt/config` | admin | maskierte Konfiguration + Verbindungsstatus + Zähler |
| `PUT /api/v1/plugins/mqtt/config` | admin | `{url, username, password}` speichern — leeres `password` behält das gespeicherte; reconnectet |
| `DELETE /api/v1/plugins/mqtt/config` | admin | gespeicherte Verbindung entfernen (die Geräteliste bleibt) |
| `GET /api/v1/plugins/mqtt/test` | admin | Verbindungsprobe |
| `GET /api/v1/plugins/mqtt/discover` | admin | der Entdeckungspuffer |
| `DELETE /api/v1/plugins/mqtt/discover` | admin | Puffer leeren |
| `GET /api/v1/plugins/mqtt/devices` | user | Registry mit letztem Status |
| `POST /api/v1/plugins/mqtt/device` | admin | Gerätedefinition hinzufügen (validiert) |
| `PUT /api/v1/plugins/mqtt/device/:id` | admin | Gerätedefinition ändern |
| `DELETE /api/v1/plugins/mqtt/device/:id` | admin | aus der Registry entfernen |
| `GET /api/v1/plugins/mqtt/device/:id` | user | Details inkl. Topics und Rohdefinition |
| `GET /api/v1/plugins/mqtt/device/:id/history` | user | Diagrammreihen |
| `POST /api/v1/plugins/mqtt/control` | user | Steuerung `{device, command, value?}` |
| `PUT /api/v1/plugins/mqtt/device/:id/name` | user | lokalen Alias setzen/entfernen |
| `POST /api/v1/plugins/mqtt/refresh` | user | MQTT-Client neu verbinden |
| `POST /api/v1/plugins/mqtt/publish` | admin | Roh-Publish `{topic, payload}` |

## Testen

`server/tests/mqtt.js` läuft komplett offline gegen einen **falschen
MQTT-Client** (`node tests/mqtt.js`): es prüft Registry-CRUD und
Validierung, das Topic-Routing (State-Merge, nackte Skalare,
Plain-Payloads, Verfügbarkeit, Echo/Befehls-Topic-Ausschluss,
`$SYS`-Filter), den Entdeckungspuffer samt Vorschlägen, das
Befehls-Mapping für Licht/Steckdosen/Booleans/Rollos/Thermostate/Schlösser
(inkl. Skaleninferenz, Mireds vs. Prozent, HSV-Payloads), fuzzy
Namenszuordnung mit Trefferhinweisen, die `value`-Sprachausgabe
(mehrsprachige Wortlisten, en/ru), die Roh-Aktion `publish`,
Konfigurationsrouten (maskiertes Passwort, Write-only), Historie-
Sampling + Aggregation + Diagrammroute und die Rollenprüfung.

## Fehlerbehebung

- **`MQTT broker unreachable`** — falsche URL oder mosquitto läuft
  nicht: `docker compose up -d mosquitto`. Innerhalb des
  Compose-Netzes heißt der Broker `mosquitto:1883` — nicht `localhost`.
- **Gefundene Topics bleibt leer** — der Payload muss ein
  JSON-Objekt mit mindestens einem erkannten Geräte-Key sein (Debug-
  Werte, App-Heartbeats und `$SYS`-Internes werden ignoriert); das
  Gerät stattdessen über **Gerät hinzufügen** registrieren.
- **Ein Gerät antwortet „not reported state yet“** — JSON-Geräte
  holen ihre ON/OFF-Werte aus dem zuletzt gesehenen Zustand: auf die
  erste Zustandsmeldung warten (oder eine senden) vor dem Steuern.
- **Ein Gerät antwortet „command not available“** — sein Zustand hat
  diese Fähigkeit nie gezeigt (z. B. ein reiner Sensor): die
  `publish`-Aktion schreibt jedes Topic/Payload, das das Gerät annimmt.
- **Helligkeit schießt über** — das Gerät nutzt vermutlich eine
  Prozentskala: im Editor `brightnessMax: 100` setzen.
- **Gerät zeigt offline, obwohl es funktioniert** — das konfigurierte
  Availability-Topic wird nicht gefüttert (oder sagt etwas anderes als
  `online`/`true`); das Feld im Editor leeren.
- **Die Geräteliste ist nach einem Neustart leer** — die Registry
  liegt in der db und überlebt Neustarts; fehlt die Zeile, die Geräte
  neu anlegen (der Entdeckungspuffer hilft).
