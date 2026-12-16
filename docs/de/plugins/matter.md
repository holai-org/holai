# matter — Matter-Geräte über den Matter-Server-Controller

Ein fertiges Plugin, das **Matter-Geräte** (Lampen, Steckdosen,
Wandschalter, Rollläden/Vorhänge, Ventilatoren, Thermostate, Schlösser,
Sirenen und jeden Sensor, den das Fabric enthält — native Matter-Geräte
genauso wie alles, was Bridges in das Fabric bringen) an holai anbindet.
Das Gehirn der Integration ist der **[Matter
Server](https://github.com/matter-js/python-matter-server)** (der
zertifizierte Matter-Controller-Daemon der Open Home Foundation): er
nimmt die Geräte in sein eigenes Fabric auf und stellt eine offiziell
dokumentierte **WebSocket-API** auf Port 5580 bereit (`start_listening`
als Knoten-Snapshot, serverseitig gepushte Attribut-Ereignisse,
`device_command`/`write_attribute`-Schreibzugriffe,
`commission_with_code` für die Aufnahme). An Bord: ein Gerätecache aus
dem Knoten-Dump, Live-Zustände per Ereignis, ein Command-Mapper mit den
echten Matter-Skalen, Aufnahme per Pairing-Code, ein Status-Poller und
5-Minuten-Historie.

| | |
|---|---|
| Tool | `matter` (Rolle `kid`; Scopes `devices:matter:read` / `devices:matter:write`) |
| Dashboard | Geräteraster mit Schaltern/Reglern/Sensoren, Umbenennen, Aufnahme per Code, Verlaufsgrafiken, Widget-Karten |
| Einstellungen | WebSocket-URL des Matter-Server-Controllers |
| Zustand | db-Zeilen `plugin-matter-*` (`config`, `aliases`, `hist-…`) — keine Dateien auf der Platte |
| Externe Dienste | Der **Matter Server**-Controller (das Plugin liefert ein Compose-Sidecar mit) + ein erreichbares Matter-Netz (mDNS, IPv6) — degradiert mit Hinweisen, wenn es fehlt |

## Ein Haus, ein Controller

Das ist eine Integration **auf Hausebene**: jeder Endpoint im Fabric
des Controllers ist für jeden sichtbar, der die Rollen-/Scope-Prüfung
besteht. Gerätenamen sind die, die das Gerät (oder seine Bridge) im
`nodeLabel` trägt — der Umbenennungsknopf speichert einen lokalen Alias,
auf den der Sprachassistent matcht, ohne das Fabric anzufassen.

## Wie es funktioniert

- **Konfiguration: `url`** lebt in `ctx.sqlStore`; die
  Umgebungsvariable `MATTER_SERVER_URL` dient als Standardwert (der
  Store gewinnt). Standard-URL `ws://host.docker.internal:5580/ws` —
  dort veröffentlicht das mitgelieferte Sidecar sein WebSocket
  (Docker Desktop löst den Host von sich aus auf; auf einem
  Linux-Host dem Core-Service
  `extra_hosts: ["host.docker.internal:host-gateway"]` geben oder den
  Controller im Projektnetz laufen lassen und
  `ws://matter-server:5580/ws` benutzen).
- **Eine WebSocket-Verbindung.** Beim Verbinden antwortet der
  Controller mit seinen Infos (Fabric-Id, Schema- und SDK-Version);
  `start_listening` entlädt einmal alle aufgenommenen Knoten, danach
  pusht der Controller Live-Ereignisse: `attribute_updated`
  (`[Knoten, "Endpoint/Cluster/Attribut", Wert]`), `node_added` /
  `node_updated` / `node_removed`, `endpoint_removed`. Lesezugriffe
  berühren nie das Netz, Sprachantworten sind sofort da.
- **Endpoints sind Geräte.** Jeder Endpoint mit einem echten
  Gerätetyp (Lampen 0x0100…, Steckdosen, Schalter, Türschloss,
  Fensterabdeckung, Thermostat, Ventilator, Sensoren,
  Elektrosensor …) wird ein eigenes holai-Gerät mit der Adresse
  `Knoten:Endpoint` — ein doppelter Wandschalter sind zwei Geräte,
  Steckdosennummern sind unnötig. Root-/Aggregator-/Bridged-Node- und
  rein dienstliche Endpoints werden übersprungen. Namen stammen aus
  `nodeLabel` (Bridged-Geräte tragen ihres in
  BridgedDeviceBasicInformation), mit Fallback auf Produktname und
  `Knoten N Endpoint E`.
- **Befehle** werden in der Form gesendet, in der Matter sie spricht:
  `device_command` On/Off/Toggle (OnOff), MoveToLevelWithOnOff
  (Helligkeit, Level 0–254), MoveToHueAndSaturation plus eine
  Level-Schreibaktion (Farbe aus dem gesprochenen HSV; Ton/Sättigung
  auf der 0–254-Skala), MoveToColorTemperature (Farbtemperatur in
  Mireds, begrenzt auf den physikalischen Bereich der Lampe), eine
  `write_attribute`-Aktion auf TargetPositionLiftPercent100ths
  (Rollläden — Matter zählt 0 = offen, 10000 = geschlossen; das
  Plugin rechnet die gesprochenen 0–100 % „offen“ um),
  UpOrOpen/DownOrClose, eine PercentSetting-Schreibaktion
  (Ventilatorstufe: die Wörter low/medium/high oder Prozent),
  Occupied-Sollwert-Schreibaktionen für Heizen/Kühlen (°C × 100,
  gewählt nach dem SystemMode des Thermostats), eine
  SystemMode-Schreibaktion (heat/cool/auto/off …), Lock/Unlock
  (Schloss). Nach der Schreibaktion wartet das Plugin (bis ~2,5 s)
  auf das Echo des gemeldeten Attributs — Geräte melden
  asynchron, deshalb ist der Schreibzugriff vor der Antwort
  bestätigt.
- **Messwerte kommen in echten Einheiten.** Das Plugin rechnet die
  Matter-Skalen um: Temperatur und Luftfeuchtigkeit × 100 → °C/%,
  Druck (kPa × 10) → hPa, Beleuchtungsstärke (log10-Kodierung) → lx,
  Leistung/Strom/Spannung (mW/mA/mV) → W/A/V, Energie (mWh) → kWh,
  Batterie (0–200) → %, Rolllädenpositionen in „Prozent offen“. Die
  gesprochene `value`-Aktion klassifiziert Messwerte über ihren
  semantischen Schlüssel, sodass Matter-Cluster-Ids nach außen nie
  sichtbar werden.
- **Verfügbarkeit**: das `available`-Flag des Controllers ist der
  echte Onlinestatus; Knoten ohne ihn gelten als online (das Plugin
  erfindet nie „offline“).
- **Aufnahme neuer Geräte**: In Matter läuft die Richtung umgekehrt
  zum Radio-Pairing-Fenster — **das Gerät zeigt den Code**. `pair`
  sendet `commission_with_code` mit dem QR-String (`MT:…`) oder dem
  manuellen Pairing-Code eines Geräts im Pairing-Modus; die Suche
  läuft nur übers Netz (das Sidecar hat kein Bluetooth). Nach der
  Aufnahme wird der Knoten-Dump aktualisiert, neue Endpoints
  erscheinen im Raster.
- **Auffrischungsschleife**: alle 60 s hält das Plugin das WebSocket
  am Leben (automatisches Wiederverbinden nach einem Abbruch, nach
  dem Reconnect erneut `start_listening`); alle 5 Minuten wandern
  die frischen numerischen Messwerte aller Geräte in die Historie;
  tägliches Beschneiden nach 370 Tagen. Alles, was holai ändert,
  veröffentlicht `matter.device` auf dem Ereignisbus.

## Installation

1. **Plugin installieren** (lokaler Ordner `server/plugins/matter/`;
   den Core neu starten, damit der Loader es aufnimmt). Das Plugin
   liefert eine Compose-Sidecar-Datei (`docker-compose.yml`) mit dem
   **Matter Server**-Controller; der Installer verschmilzt sie mit
   dem Hauptstack. Der Controller braucht echten Netzwerkzugriff für
   mDNS: der mitgelieferte Service läuft mit `network_mode: host`
   (die offizielle Empfehlung — auf Docker Desktop vorher die
   Funktion „Host networking“ einschalten). Start:
   `docker compose up -d matter-server`. Das Fabric (Pairing-Keys)
   liegt in einem Docker-Volume — es in Backups einschließen.
2. **Geräte in das Fabric des Controllers aufnehmen.** Entweder den
   Pairing-Knopf am Gerät drücken und seinen Code ablesen
   (QR-Aufkleber / „Pair“-Bildschirm seiner eigenen App) oder — bei
   Geräten, die schon an einen anderen Controller gepaart sind —
   dort ein Commissioning-Fenster öffnen („Gerät teilen“) und den
   angezeigten Code übernehmen. Den Code auf der Plugin-Seite
   eingeben (**Gerät koppeln**) — den Rest macht der Controller.
3. **Den Geräten raumartige Namen geben** („Küchenlicht“) — der Name
   wandert ins `nodeLabel`, das das Plugin liest (Umbenennen in der
   App des Geräts oder im Bridge-Frontend funktioniert ebenfalls).
4. **Die Plugin-Seite auf den Controller richten**:
   `ws://host.docker.internal:5580/ws` ist für das mitgelieferte
   Sidecar schon richtig; **Test** drücken.
5. Ohne erreichbaren Controller degradiert alles zu brauchbaren
   Hinweisen mit exakt dem fehlenden Schritt, statt zu scheitern.

## Admin-Seite (`#/pui/matter`)

- **Verbindung** — Controller-URL, **Test** (verbindet, entlädt das
  Fabric und zählt die Geräte), **Entfernen**.
- **Neue Geräte aufnehmen** — ein Pairing-Code-Feld + Knopf: der
  Controller nimmt das Gerät übers Netz auf; die neuen Endpoints
  erscheinen im Raster darunter (dort umbenennen).
- **Geräte** — ein Raster aus Karten (Filterfeld + „offline
  zeigen“): ein echter Ein/Aus-Schalter für jedes schaltbare Gerät,
  ein Helligkeitsregler auf Dimmern, Rollladenposition + öffnen/
  schließen, Schloss, ±1° Thermostat, Live-Sensorwerte (Temperatur,
  Luftfeuchtigkeit, Leistung, Energie, Beleuchtungsstärke, Druck,
  Batterie, …) als Kartenzeilen, eine Detailansicht der Eigenschaften
  pro Gerät und eine globale Auffrischung; Auto-Auffrischung alle
  15 s. Ein Klick auf den Kartennamen benennt das Gerät inline um
  (✓ speichert den lokalen Alias, ✕/Esc bricht ab; leer stellt den
  Fabric-Namen wieder her) — der Alias ist das, worauf der
  Sprachassistent und die Suche matchen. Das Grafiksymbol einer Karte
  öffnet die **Historie** (unten).

## Historie und Grafiken

Alle **5 Minuten** samplet das Plugin die frischen numerischen
Eigenschaften jedes Geräts in die zentrale db — eine Zeile pro Gerät
und Tag, nach **370 Tagen** beschnitten (ein Jahr Grafiken). Das
Grafiksymbol öffnet ein Fenster für dieses Gerät: eine beliebige
numerische Eigenschaft als Serie, vordefinierte Zeiträume (7 T /
30 T / 3 / 6 / 12 Monate) oder ein eigener Bereich, automatische oder
feste Bucketing. Für `power` integriert die Grafik die Buckets in
Energie (Periodensumme in `kWh`, gepunktete kumulative Linie); bei
Zählern (`energy`, bereits in kWh) summiert sie die Deltas über
Resets hinweg; bei einfachen Sensoren zeigt sie die gemittelte Serie
mit min/avg/max.

Historienroute: `GET /device/:id/history?from=&to=&bucket=&code=`.

## Das Tool `matter`

`POST /api/v1/tools/matter` (Rollen `user+`; Gäste können nicht — wie
in holais anderen Device-Scopes brauchen kid-Tokens den Scope-Grant
des Admins):

| action | Argumente | Wirkung |
|---|---|---|
| `devices` | optionales `query` | Geräteliste mit Typ, Onlinestatus und letztem Status (nach Name gefiltert, wenn `query` gegeben ist) |
| `value` | `device`, optionales `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | liest die Sensorwerte eines Geräts und antwortet in Worten — Fragen wie „wie warm ist es in der Küche?“; Messwerte werden in echten Einheiten gesprochen (°C/%, lx, hPa, V/A/W/kWh — das Plugin rechnet die Matter-Skalen um). Die Raumtemperatur eines Thermostats antwortet auf „Temperatur“ |
| `control` | `device`, `command`, optionales `value` | schaltet ein Gerät über den (fuzzy-)gematchten Namen: `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `color_temp` (Kelvin), `position` (0–100, Rollläden), `speed` (`low`/`medium`/`high` oder Prozent), `temp` (°C, Thermostat), `mode` (heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | vollständige Details inkl. der rohen Attributliste (`dpCodes` mit Cluster, Attribut, Wert und dem Pfad `Endpoint/Cluster/Attribut`) |
| `pair` | `code` (nur Admin) | nimmt ein Gerät über seinen Pairing-Code auf (QR-String `MT:…` oder manueller Code); Suche nur übers Netz |
| `dp` | `device`, `dpCode`, `dpValue` (nur Admin) | roher Attributschreibzugriff `"<Endpoint>/<Cluster>/<Attribut>"` für alles, was der Mapper nicht abdeckt |

Der typische Agentenfluss: `devices {query:"Schlafzimmer"}` →
`control {device:"Schlafzimmerlicht", command:"off"}`. Mehrdeutige
Namen liefern die nächstliegenden Gerätenamen im Fehler, damit der
Sprach-Retry funktioniert. Für Sensorfragen genügt
`value {device:"Küche"}` — der Antworttext ist das, was der
Assistent spricht.

Matter hat keinen controllerseitigen Szenenspeicher — Szenen leben in
den Controller-Ökosystemen (den Phone-Apps), deshalb hat das Tool
keine scenes/trigger-Aktionen.

## Routen (Backend der Plugin-Seite)

| Methode/Pfad | Rolle | Wirkung |
|---|---|---|
| `GET /api/v1/plugins/matter/config` | admin | Konfiguration + Verbindungsstatus + Controller-/Fabric-Info |
| `PUT /api/v1/plugins/matter/config` | admin | speichert `{url}` — verbindet neu |
| `DELETE /api/v1/plugins/matter/config` | admin | entfernt die gespeicherte Konfiguration |
| `GET /api/v1/plugins/matter/test` | admin | Verbindungsprobe: Gerätezahl + Fabric + SDK-Version |
| `GET /api/v1/plugins/matter/devices` | user | Geräteliste mit letztem Status |
| `GET /api/v1/plugins/matter/device/:id` | user | Details inkl. der rohen Attributliste |
| `GET /api/v1/plugins/matter/device/:id/history` | user | Grafikserien |
| `POST /api/v1/plugins/matter/control` | user | gemappter Befehl `{device, command, value?}` |
| `PUT /api/v1/plugins/matter/device/:id/name` | user | lokalen Alias speichern/entfernen |
| `POST /api/v1/plugins/matter/refresh` | user | Client neu verbinden und das Fabric neu entladen |
| `POST /api/v1/plugins/matter/pair` | admin | `{code}` Gerät aufnehmen |
| `POST /api/v1/plugins/matter/device/:id/commands` | admin | roher Attributschreibzugriff `{path: "Cluster/Attribut", value}` auf dem Endpoint des Geräts |

## Tests

`server/tests/matter.js` läuft komplett offline gegen einen
**falschen WebSocket-Client**, der den Controller spielt (er
beantwortet jeden API-Befehl und kann Attribut-Ereignisse pushen):
`node tests/matter.js`. Er prüft den Verbindungsfluss
(Server-Info, `start_listening`-Dump), das Endpoint→Gerät-Modell
(Bridges, einzelne Knoten, übersprungene Utility-Endpoints,
Namen), die semantischen Statusschlüssel mit allen Einheitenumrechnungen,
Live-Updates per Ereignis (Attribut/Knoten/Endpoint), das Command-Mapping
für Dimmer/Schalter/Steckdosen/Rollläden/Ventilatoren/Thermostate/
Schlösser (inkl. HSV, Kelvin, invertierter Rollladen-Skala und
Sollwert-Skalierung), Fuzzy-Namensmatching mit Vorschlägen, die
`value`-Formulierungen (mehrsprachige Wortlisten, en/ru), die
Aufnahme (nur Admin, Netzwerk-Code), die Konfigurationsrouten,
Historie-Sampling + Aggregation + Grafikroute und die Rollenkontrolle.

## Fehlerbehebung

- **`controller unreachable`** — falsche URL oder Sidecar läuft
  nicht: `docker compose up -d matter-server`. In Docker Desktop ist
  `ws://host.docker.internal:5580/ws` bereits richtig; auf einem
  Linux-Host dem Core-Service die Host-Gateway-Zuordnung für
  `host.docker.internal` geben (oder den Controller im Projektnetz
  laufen lassen und `ws://matter-server:5580/ws` benutzen).
- **Aufnahme schlägt fehl** — das Gerät ist nicht im Pairing-Modus
  (seinen Knopf erneut drücken), der Code ist falsch getippt oder
  der Netzweg zum Gerät ist kaputt: Matter braucht mDNS + IPv6 im
  LAN; die Controller-Logs sagen, welche Seite schuld ist.
- **Test OK, aber keine Geräte** — im Fabric sind noch keine Geräte
  aufgenommen: sie aufnehmen (siehe Installation), dann **Auffrischen**
  drücken.
- **Ein Gerät antwortet „command not available“** — seine Cluster
  bieten keine passende Schreibaktion (z. B. ein reiner Sensor): die
  `dp`-Aktion schreibt jedes rohe Attribut, das das Gerät annimmt
  (die Detailansicht listet die Pfade).
- **Ein Gerät ist direkt nach der Aufnahme offline** — Batteriegeräte
  schlafen; der Controller markiert sie beim nächsten Report als
  verfügbar. Ohne Verfügbarkeitssignal zählt das Plugin Geräte als
  online.
- **Der Pairing-Code ist schon benutzt** — ein Gerät hält nur eine
  begrenzte Zahl von Fabrics; in der App des Geräts (oder der
  Fabric-Liste des Controllers) eines freigeben und es erneut
  versuchen.
- **Neue Geräte erscheinen nicht** — **Auffrischen** drücken (entlädt
  das Fabric neu) oder auf den nächsten Warmup-Tick warten.
