# zwave — Z-Wave-Geräte über Z-Wave JS UI

Ein fertiges Plugin, das **Z-Wave-Geräte** (Lichter, Steckdosen,
Wandschalter, Rollos/Jalousien, Ventilatoren, Thermostate, Schlösser,
Sirenen und jeden Sensor, den der Controller interviewt) an holai
anbindet. Das Hirn der Integration ist
**[Z-Wave JS UI](https://zwave-js.github.io/zwave-js-ui/)** (das
Standard-Z-Wave-Gateway): es spricht mit dem USB-Controller und
publiziert alles an einen **MQTT-Broker**; das Plugin redet mit diesem
Broker über die offiziell dokumentierte Topic-API
(`<prefix>/<Node>/…/set` zum Schreiben von Werten, die Gateway-APIs
`getNodes`/`startInclusion`/Szenen, `<Node>/status` für Verfügbarkeit,
`<Node>/nodeinfo` für Details). An Bord: Gerätecache aus der
`getNodes`-Antwort, Live-Zustände per Subscription, ein
Befehls-Mapper, Szenenaufruf, Inklusionsverwaltung, ein Status-Poller
und 5-Minuten-Historie.

| | |
|---|---|
| Tool | `zwave` (Rolle `kid`; Scopes `devices:zwave:read` / `devices:zwave:write`) |
| Dashboard | Geräteraster mit Schaltern/Reglern/Sensoren, Umbenennen, Inklusionsbutton, Szenen, Verlaufsdiagramme, Laufzeit-Widget-Karten |
| Einstellungen | MQTT-Broker-URL, Basis-Topic, Gateway-Name, Benutzername/Passwort |
| Zustand | db-Zeilen `plugin-zwave-*` (`config`, `aliases`, `hist-…`) — keine Dateien auf der Platte |
| Externe Dienste | Ein **MQTT-Broker** (das Plugin bringt einen `mosquitto`-Sidecar mit) + **Z-Wave JS UI** (Sidecar, braucht den USB-Controller) — beide degradieren mit Hinweisen, wenn sie fehlen |

## Ein Haus, ein Broker

Das ist eine **Integration auf Hausebene**: jedes Gerät des
Z-Wave-Netzwerks ist für jeden sichtbar, der die Rollen-/Scope-Prüfung
besteht. Gerätenamen sind die, die du im Gateway vergeben hast (der
Umbenennen-Button speichert einen lokalen Alias, auf den der
Sprachassistent matcht, ohne den Controller anzufassen).

## Wie es funktioniert

- **Konfig: `url` / `base` / `name` / `username` / `password`** liegen in
  `ctx.sqlStore`; die Umgebungsvariablen `ZWAVE_MQTT_URL`,
  `ZWAVE_MQTT_BASE`, `ZWAVE_MQTT_NAME`, `ZWAVE_MQTT_USERNAME`,
  `ZWAVE_MQTT_PASSWORD` gelten als Defaults (Store gewinnt). Default-URL
  ist `mqtt://mosquitto:1883` (der mitgelieferte Sidecar), Default-Basis
  `zwave`, Default-Gateway-Name `zwave-js-ui` (das „name“-Feld der
  MQTT-Einstellungen des Gateways).
- **Eine MQTT-Verbindung** abonniert `<base>/#`. Die Geräteliste kommt
  aus dem **`getNodes`-API-Aufruf des Gateways** (Namen, Räume,
  Produktinfo und jeder ValueId mit seinen Fähigkeiten); retained
  Value-Topics füllen den Live-Zustandscache, so dass Lesezugriffe nie
  ins Netz gehen und Sprachantworten sofort kommen. `…/status`-Topics
  tragen das Bereit/Tot-Flag, `…/nodeinfo` mergt Umbenennungen und
  Produktänderungen.
- **Topic-Modi**: das Gateway publiziert Werte entweder als
  `<Raum>/<Name>/<Klassenname>/endpoint_N/<Eigenschaft>` (named) oder
  `<Raum>/<id>/<cc>/<endpoint>/<property>` (valueId), plus
  zusammengezogene Raum-Name-Formen für status/nodeinfo. Das Plugin
  registriert alle Formen pro Node aus der `getNodes`-Antwort und
  attributiert jedes eingehende Topic exakt — ein Messwert registriert
  sich unter beiden Property-Keys, ein Mehrkanalschalter unter seinen
  Endpoints.
- **Steuerung** publiziert `{"value": …}` an das Value-Topic + `/set`:
  `targetValue` `true/false` (Binärschalter), Pegel `0–99` (Dimmer:
  on/off fährt auf Maximum/Minimum), `targetColor` `"#rrggbb"`
  (umgerechnet aus dem gesprochenen HSV), `setpoint` °C (Thermostate,
  auf den Wertebereich geklemmt), `mode` nach State-Label, `targetMode`
  `true/false` (Schlösser). Mehrkanalgeräte nehmen eine Steckdosennummer,
  die auf den Endpoint gemappt wird. Nach dem Publish wartet das Plugin
  (bis ~3 s) auf das Echo des gemeldeten Werts (`currentValue`), bevor
  es antwortet — Z-Wave-Geräte melden asynchron.
- **Verfügbarkeit**: Nodes mit Status-Reporting zeigen ihren echten
  Online-Zustand; ohne zählen sie als online (das Plugin erfindet nie
  „offline“).
- **Inklusion**: `permit` startet die Inklusion (`startInclusion`-API)
  und stoppt sie nach dem Fenster selbst (10–300 s, Default 60); die
  Admin-Seite zeigt den Countdown. Sichere (S2)-Geräte bestätigen ihren
  Key im Gateway-Frontend; das Pairing selbst ist die Kopplungstaste
  des Geräts.
- **Refresh-Schleife**: alle 60 s stellt das Plugin die
  MQTT-Verbindung sicher (der Client verbindet automatisch neu) und lädt
  die Node-Liste nach einem Reconnect neu; alle 5 Minuten wandern die
  frischen numerischen Messwerte aller Geräte in die Historie; täglich
  Pruning nach 370 Tagen. Alles, was holai ändert, publiziert
  `zwave.device` auf den Event-Bus.

## Einrichtung

1. **Plugin installieren** (Ordner `server/plugins/zwave/`; das Core
   neu starten, damit der Loader es aufnimmt). Das Plugin bringt eine
   optionale Compose-Sidecar-Datei (`docker-compose.yml`) mit
   **mosquitto + zwave-js-ui** mit; der Installer merged sie in den
   Hauptstack. Z-Wave JS UI braucht den **USB-Controller**: passe das
   `devices:`-Mapping im Service an (der stabile
   `/dev/serial/by-id/…`-Pfad deines Sticks, gemappt auf `/dev/zwave`)
   und starte: `docker compose up -d mosquitto zwave-js-ui`.
2. **Ersteinrichtung im Gateway-Frontend** (Port `8091` im Container,
   veröffentlicht auf `127.0.0.1:8098`): Einstellungen → Z-Wave →
   Serial Port `/dev/zwave`; dann Einstellungen → MQTT: Gateway
   aktivieren, Broker-URL `mqtt://mosquitto:1883`, Topic-Präfix
   `zwave` (die Default-Basis des Plugins). Diese einmalige
   Konfiguration passiert in der eigenen UI des Gateways — eine
   Env-basierte Einrichtung gibt es dort nicht.
3. **Geräte inkludieren** (Gateway-Frontend → „Add node“/Inklusion oder
   der **Netzwerk öffnen**-Button der Plugin-Seite → Kopplungstaste des
   Geräts drücken) und ihnen **raumartige Namen** geben („kitchen
   light“).
4. **Plugin konfigurieren** auf seiner Seite: Broker-URL (innerhalb des
   Compose-Netzwerks ist `mqtt://mosquitto:1883` bereits richtig),
   Basis-Topic, Gateway-Name (wie in den MQTT-Einstellungen des
   Gateways) und optionale Broker-Zugangsdaten; **Testen** drücken.
5. Ohne erreichbaren Broker degradiert alles zu brauchbaren Hinweisen
   mit dem exakt fehlenden Schritt, statt zu scheitern.

Z-Wave JS UI woanders zu betreiben (ein Raspberry Pi, Home Assistants
Z-Wave-JS-Addon mit eigenem MQTT-Gateway, …) geht genauso — das Plugin
braucht nur Broker-URL, Basis-Topic und Gateway-Name.

## Admin-Seite (`#/pui/zwave`)

- **Verbindung** — Broker-URL, Basis-Topic, Gateway-Name,
  Benutzername/Passwort (Passwort write-only), **Testen** (verbindet,
  lädt die Node-Liste und zählt Geräte), **Entfernen**.
- **Neue Geräte aufnehmen** — ein Inklusionsbutton mit
  Countdown-Chip: öffnet das Netz für 60 s (oder die gewählte Dauer),
  stoppt automatisch; sichere Geräte bestätigen ihren Key im
  Gateway-Frontend.
- **Geräte** — ein Raster aus Karten (Filterfeld + „auch offline
  zeigen“): ein echter An/Aus-Schalter für jedes schaltbare Gerät
  (inkl. Steckdosen an Mehrkanalgeräten), ein Helligkeitsregler auf
  Dimmern, Rollopisition + Öffnen/Schließen, Schloss, ±1°-Thermostat,
  Live-Sensorwerte (Temperatur, Luftfeuchte, Leistung, Energie,
  Beleuchtungsstärke, Druck, Batterie, …) als Kartenzeilen, eine
  Eigenschafts-Detailansicht pro Gerät und eine globale
  Aktualisierung; Auto-Refresh alle 15 s. Ein Klick auf den
  Kartennamen benennt das Gerät inline um (✓ speichert den lokalen
  Alias, ✕/Esc bricht ab; leer setzt auf den Gateway-Namen zurück) —
  der Alias ist es, auf den Sprachassistent und Suche matchen. Das
  Diagramm-Symbol der Karte öffnet den **Verlaufschart** (unten).
- **Szenen** — jede im Gateway gespeicherte Szene mit Start-Button.

## Historie und Diagramme

Alle **5 Minuten** samplt das Plugin die frischen numerischen
Eigenschaften jedes Geräts in die zentrale db — eine Store-Zeile pro
Gerät und Tag, Pruning nach **370 Tagen** (ein Jahr Charts). Das
Diagramm-Symbol einer Karte öffnet einen Modal für dieses Gerät: eine
beliebige numerische Eigenschaft als Serie, vordefinierte Zeiträume
(7 T / 30 T / 3 / 6 / 12 Monate) oder ein eigener Bereich, Auto- oder
festes Bucketing. Für `power` integriert der Chart die Buckets zu
Energie (Periodensumme in `kWh`, gestrichelte kumulative Linie); für
Zähler (`energy`, bereits in kWh) summiert er die Deltas über
Zählerstände-Resets; für reine Sensoren zeigt er die gemittelte Serie
mit min/avg/max.

Verlaufsroute: `GET /device/:id/history?from=&to=&bucket=&code=`.

## Das Tool `zwave`

`POST /api/v1/tools/zwave` (Rollen `user+`; Gäste dürfen nicht — wie in
holais anderen Device-Scopes brauchen kid-Tokens den Scope-Grant des
Admins):

| action | Argumente | Wirkung |
|---|---|---|
| `devices` | optionales `query` | Geräteliste mit Typ, Online-Zustand und letztem Status (bei `query` namensgefiltert) |
| `value` | `device`, optional `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | liest die Sensorwerte eines Geräts und antwortet in Worten — „wie warm ist es in der Küche?“-Fragen; Werte werden in echten Einheiten gesprochen (°C/%, lx, hPa, V/A/W/kWh — Z-Wave liefert echte Einheiten, keine Skalierung). Klassifizierung über die Einheit: das Watt-Register eines Zählers ist `power`, das kWh-Register `energy` |
| `control` | `device`, `command`, optional `value`, `outlet` | schaltet ein Gerät über (fuzzy) Namen: `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `position` (0–100, Rollos), `speed` (`low`/`medium`/`high` oder Prozent), `temp` (°C, Thermostat), `mode` (nach State-Label: heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | volle Gerätedetails inkl. roher ValueId-Liste (`dpCodes` mit Eigenschaft, Kommandoklasse, Endpoint, Einheit, Lesen/Schreiben) |
| `scenes` | — | die im Gateway gespeicherten Szenen |
| `trigger` | `sceneId` | ruft eine Szene auf (per ID oder Name) |
| `permit` | optional `value` (Sekunden, Default 60) | öffnet das Netz für neue Geräte (nur Admin) |
| `dp` | `device`, `dpCode`, `dpValue`, optional `outlet` | roher Eigenschafts-Schreibzugriff `{"<dpCode>": <dpValue>}` für nicht abgedeckte Geräte (nur Admin) |

Der typische Agenten-Ablauf: `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Mehrdeutige Namen liefern die
nächstliegenden Gerätenamen im Fehler, damit die sprachliche
Nachfrage funktioniert. Für Sensorfragen reicht `value
{device:"kitchen"}` — der Antworttext ist das, was der Assistent spricht.

## Routen (Plugin-Page-Backend)

| Methode/Pfad | Rolle | Wirkung |
|---|---|---|
| `GET /api/v1/plugins/zwave/config` | admin | maskierte Konfig + Verbindungsstatus + Gateway-Version |
| `PUT /api/v1/plugins/zwave/config` | admin | speichert `{url, base, name, username, password}` — leeres `password` behält das alte; verbindet neu |
| `DELETE /api/v1/plugins/zwave/config` | admin | gespeicherte Konfig entfernen |
| `GET /api/v1/plugins/zwave/test` | admin | Verbindungsprobe: Node-Anzahl + Gateway-Client-Name + Version |
| `GET /api/v1/plugins/zwave/devices` | user | Geräteliste mit letztem Status |
| `GET /api/v1/plugins/zwave/device/:id` | user | Details inkl. roher ValueId-Liste |
| `GET /api/v1/plugins/zwave/device/:id/history` | user | Chart-Serien |
| `POST /api/v1/plugins/zwave/control` | user | gemappte Steuerung `{device, command, value?, outlet?}` |
| `PUT /api/v1/plugins/zwave/device/:id/name` | user | lokalen Alias speichern/entfernen |
| `POST /api/v1/plugins/zwave/refresh` | user | MQTT-Client neu verbinden und die Node-Liste neu holen |
| `POST /api/v1/plugins/zwave/permit` | admin | `{seconds?}` Inklusionsfenster starten |
| `GET /api/v1/plugins/zwave/scenes` | user | die Szenen des Gateways |
| `POST /api/v1/plugins/zwave/trigger` | user | `{sceneId}` Szene aufrufen (publiziert `zwave.scene`) |
| `POST /api/v1/plugins/zwave/device/:id/commands` | admin | roher Schreibzugriff `{property, value, endpoint?}` |

## Testing

`server/tests/zwave.js` läuft komplett offline gegen einen **Fake-MQTT-
Client**, der das Gateway spielt (beantwortet jeden
`api/<name>/set`-Aufruf): `node tests/zwave.js`. Es prüft das
Topic-Routing in beiden Gateway-Modi (named/valueId, mit und ohne Raum,
Messwerte nach Property-Keys, Node-Status/Nodeinfo, Echo-Filterung),
das Befehlsmapping für Dimmer/Schalter/Steckdosen/Rollos/Ventilatoren/
Thermostate/Schlösser (inkl. HSV→RGB und Wertbereichs-Klemmung),
Fuzzy-Namen-Matching mit Nähestes-Treffern, die Sensor-`value`-Formulierungen
(mehrsprachige Wortlisten, Einheitenklassifizierung, en/ru),
Szenenaufruf über die Gateway-API, Inklusion (nur Admin, geklemmtes
Fenster), Konfig-Routen (maskiertes Passwort, write-only), Historie-
Sampling + Aggregation + Chart-Route sowie die Rollenprüfung.

## Troubleshooting

- **`MQTT broker unreachable`** — falsche URL oder mosquitto läuft
  nicht: `docker compose up -d mosquitto`. Innerhalb des
  Compose-Netzwerks ist der Broker als `mosquitto:1883` erreichbar —
  nicht `localhost`.
- **`the gateway did not answer the getNodes API call`** — das
  MQTT-Gateway ist in Z-Wave JS UI nicht aktiviert (Einstellungen →
  MQTT) oder sein Topic-Präfix weicht von der Plugin-Basis ab. Der
  Test-Button sagt genau, welche Seite zu fixen ist.
- **Test OK, aber keine Geräte** — der Controller hat noch keine
  inkludierten Nodes oder die Liste ist alt: **Aktualisieren** drücken
  (verbindet neu und holt `getNodes` erneut).
- **Ein Gerät antwortet „command not available“** — seine ValueIds
  bieten keine schreibbare Übereinstimmung (z. B. ein reiner Sensor):
  die `dp`-Action schreibt jede rohe Eigenschaft, die das Gateway
  annimmt.
- **Ein Gerät ist direkt nach der Inklusion offline** — Batteriegeräte
  schlafen; das Status-Reporting folgt dem Node-Status des Gateways.
  Ohne jedes Status-Topic zählt das Plugin Geräte als online.
- **Inklusion findet das Gerät nicht** — das Fenster ist kurz: die
  Kopplungstaste drücken, solange der Countdown-Chip sichtbar ist;
  sichere (S2)-Geräte bestätigen ihren Key im Gateway-Frontend.
- **Szenen leer** — im Gateway sind noch keine Szenen gespeichert (im
  Frontend anlegen).
- **Neue Geräte erscheinen nicht** — die Node-Liste kommt aus
  `getNodes`: **Aktualisieren** drücken oder auf den nächsten
  Warmup-Tick warten.
