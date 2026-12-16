# zigbee — Geräte über Zigbee2MQTT

Das Plugin `zigbee` verbindet **Zigbee-Geräte** (Lampen, Steckdosen,
Wandschalter, Rollläden, Ventilatoren, Thermostate, Schlösser, Sirenen
und alle Sensoren, die Zigbee2MQTT kennt) mit holai. Das Gehirn der
Integration ist **[Zigbee2MQTT](https://www.zigbee2mqtt.io)**: es spricht
mit dem USB-Koordinator und veröffentlicht alles an einen **MQTT-Broker**;
das Plugin redet über die offizielle Topic-API mit ihm
(`zigbee2mqtt/<name>/set`, `bridge/devices`, `bridge/info`,
`bridge/request/…`). Enthalten: Gerätecache aus den retained-Announcements,
Live-Status per Subscription, ein Befehls-Mapper, Gruppenszenen,
Koppelfenster-Verwaltung und 5-Minuten-Historie.

| | |
|---|---|
| Tool | `zigbee` (Rolle kid; Scopes `devices:zigbee:read` / `devices:zigbee:write`) |
| Dashboard | Geräte-Raster mit Schaltern/Reglern/Sensorwerten, Umbenennen, Netz-öffnen-Knopf, Gruppenszenen, Verlaufsdiagramme |
| Einstellungen | Broker-URL, Basistopic, Benutzername/Passwort |
| Zustand | db-Zeilen `plugin-zigbee-*` — keine Dateien auf der Platte |
| Externe Dienste | **MQTT-Broker** (Mosquitto-Sidecar im Lieferumfang) + **Zigbee2MQTT** (Sidecar, braucht den USB-Koordinator) — ohne sie Degradierung mit Hinweisen |

## Funktionsweise

- **Konfig: `url` / `base` / `username` / `password`** in `ctx.sqlStore`;
  die Umgebungsvariablen `ZIGBEE_MQTT_URL`, `ZIGBEE_MQTT_BASE`,
  `ZIGBEE_MQTT_USERNAME`, `ZIGBEE_MQTT_PASSWORD` gelten als Defaults
  (Store gewinnt). Standard: `mqtt://mosquitto:1883` (mitgelieferter
  Sidecar), Basistopic `zigbee2mqtt`.
- **Eine MQTT-Verbindung** abonniert `<base>/#`. Die retained-Announcements
  füllen die Caches: `bridge/devices` (Geräteliste mit exposes), `bridge/groups`
  (Gruppen + Szenen), `bridge/info` (Version, Koppelzustand). Der Live-Status
  kommt auf `<base>/<name>` (und `<base>/<name>/availability`), daher
  laufen Lesezugriffe nie ins Netz und die Sprachantworten bleiben sofort.
- **Steuerung** veröffentlicht JSON an `<base>/<name>/set`:
  `{"state":"ON"}`, `{"brightness":180}`, `{"color_temp":370}`,
  `{"color":{"x":…,"y":…}}` (aus dem gesprochenen HSV umgerechnet),
  `{"position":60}`, `{"fan_mode":"medium"}`,
  `{"current_heating_setpoint":21.5}`, `{"state":"LOCK"}`. Mehrkanal-Geräte
  nehmen `state_l2`-artige Schlüssel je Steckplatz. Nach dem Publish wartet
  das Plugin (bis ~3 s) auf das Echo auf dem Status-Topic.
- **Neue Geräte**: `permit` öffnet das Netz für 10–254 s
  (`bridge/request/permit_join`); die Plugin-Seite zeigt einen
  Countdown-Knopf. Gekoppelt wird im Z2M-Frontend oder am Gerät.
- **Zyklus**: alle 60 s Verbindungscheck (Auto-Reconnect), alle 5 Minuten
  Historien-Sampling, Bereinigung nach 370 Tagen. Änderungen erscheinen
  als `zigbee.device` auf dem Event-Bus.

## Einrichtung

1. **Plugin installieren** (Ordner `server/plugins/zigbee/`; Kern neu
   starten). Der mitgelieferte Compose-Sidecar bringt **mosquitto +
   zigbee2mqtt** mit (Installer fügt ihn dem Stack hinzu). Zigbee2MQTT
   braucht den **USB-Koordinator**: die `devices:`-Zuordnung im Sidecar
   anpassen (`/dev/serial/by-id/…` deines Sticks — siehe „Supported
   adapters" in der Z2M-Doku) und starten:
   `docker compose up -d mosquitto zigbee2mqtt`.
2. **Geräte koppeln** im Z2M-Frontend (Permit join → Kopplungstaste) und
   zimmerweise benennen („kitchen light").
3. **Plugin konfigurieren** auf seiner Seite: Broker-URL (innerhalb des
   Compose-Netzes passt der Standard), Basistopic, ggf. Zugangsdaten;
   **Test** drücken.
4. Ohne erreichbaren Broker degradiert alles in konkrete Hinweise.

Zigbee2MQTT irgendwo sonst (Raspberry Pi, Home-Assistant-Add-on) ist
genauso in Ordnung — das Plugin braucht nur Broker-URL und Basistopic.

## Stimme / Agent

Tool `zigbee` (Rolle kid; Scopes `devices:zigbee:read` / `devices:zigbee:write`): `devices` (Liste, optional
`query`), `value` (Sensorwerte eines Geräts — „wie warm ist die Küche?",
in echten Einheiten: °C, %, lx, hPa, V/A/W/kWh — Z2M liefert reale
Einheiten), `control` (`on/off/toggle/brightness/color_temp/color/
position/speed/temp/mode/lock/unlock/open/close`), `status`, `scenes`,
`trigger` (Gruppenszene), `permit` (Netz öffnen, nur Admin), `dp`
(rohe Eigenschaft, nur Admin). Fuzzy-Namensuche (inkl. Kyrillisch) mit
Vorschlägen nächstliegender Namen im Fehler.

## Routen (Seiten-Backend)

`GET/PUT/DELETE /config` (Admin), `GET /test`, `GET /devices`,
`GET /device/:id`, `GET /device/:id/history?from=&to=&bucket=&code=`,
`POST /control`, `PUT /device/:id/name` (lokaler Alias), `POST /refresh`,
`POST /permit` (Admin), `GET /groups`, `POST /trigger` — alles unter
`/api/v1/plugins/zigbee/…`.

## Tests

`node tests/zigbee.js` — komplett offline gegen einen **Fake-MQTT-Client**:
Topic-Routing, Befehls-Mapping (Licht/Schalter/Steckplätze/Rollladen/
Ventilator/Thermostat/Schloss inkl. HSV→xy und Mired), Fuzzy-Suche,
`value`-Formulierungen (ru/en), Szenen, Permit, Konfig-Routen, Historie +
Aggregation, Rollen.

## Fehlerfälle

- **`MQTT broker unreachable`** — falsche URL oder Mosquitto läuft nicht
  (`docker compose up -d mosquitto`); im Compose-Netz heißt der Broker
  `mosquitto:1883`, nicht `localhost`.
- **Test OK, aber keine Geräte** — Z2M läuft nicht oder publiziert unter
  anderem Basistopic: `mqtt.base_topic` in seiner Config abgleichen.
- **„Befehl nicht verfügbar"** — die exposes des Geräts kennen die
  Eigenschaft nicht (z. B. reiner Sensor): Roheigenschaft per `dp`.
- **Neue Geräte erscheinen nicht** — die Liste kommt aus
  retained-Announcements: „Aktualisieren" (verbindet neu) oder den
  nächsten Warmup-Tick abwarten.
- **Szenen leer** — die Z2M-Gruppen haben noch keine Szenen (entstehen
  im Z2M-Frontend oder durch gekoppelte Fernbedienungen).
