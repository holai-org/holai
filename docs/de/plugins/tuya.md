# tuya — Smart-Geräte aus dem Tuya-Ökosystem

Ein fertig gebautes Plugin, das **Geräte des Tuya-Ökosystems** (die
Apps Tuya Smart / Smart Life: Lichter, Steckdosen, Schalter,
Rollos/Vorhänge, Ventilatoren, Klimaanlagen, Schlösser, Sirenen,
Luftreiniger …) an holai anbindet: die **Tuya IoT Cloud** ist das
Gehirn, und das Plugin spricht beide Kanäle von Tuya — das signierte
OpenAPI (Projekt-Credentials) und den Sharing-App-Link-Kanal
(QR-Kopplung über die Tuya-App). Es bringt einen DP-Code-Mapper,
einen Geräte-Cache, Szene-Links und einen Status-Poller mit.

## Ein Haus-Account

Dies ist eine **Integration auf
Home-Ebene**: nach der Kopplung ist ein Tuya-App-Account verknüpft,
und jedes Gerät dieses Accounts ist für jeden sichtbar, der den
Rollen-/Scope-Gate des Tools passiert. Es gibt keine Identitäts-Ebene
pro Person — der App-Account besitzt das gesamte Home.

## Zwei Zugänge

- **App-Kopplung per QR** — gib den **User Code** deiner Tuya Smart / Smart Life App ein (App →
  **Ich** → ⚙ → **Account und Sicherheit** → **User Code**, ganz
  unten), drücke *Generate QR* und scanne den Code mit der App
  (**+** → **Scannen**). Dahinter steht Tuyas gemeinsamer
  Login-Kanal (Client `HA_3y9q4ak7g4ephrvke`, Schema `haauthorize`,
  über die Env-Variablen `TUYA_QR_CLIENT_ID` / `TUYA_QR_SCHEMA`
  überschreibbar): der Scan liefert uid,
  Endpoint und ein Set von Sharing-Tokens zurück, und das Plugin
  spricht danach Tuyas „sharing transport“ (AES-GCM-verschlüsselte
  Payloads mit HMAC-Header-Signierung) — ein IoT-Projekt auf
  iot.tuya.com ist gar nicht nötig.
- **Projekt-Credentials** — access id + secret aus deinem eigenen
  Cloud-Projekt plus der uid des verknüpften App-Accounts (der
  klassische Weg unten). Ein Grund, es zu bevorzugen: voller roher
  DP-Zugriff kann je nach Kanal anders ausfallen, und nur
  Projekt-Credentials spielen mit deinen eigenen API-Keys zusammen.

Der aktive Modus erscheint auf der Plugin-Seite
(`{mode: 'qr' | 'project'}`); ein QR-Unlink stellt die
Projekt-Credentials als Datenpfad wieder her. Geräte mit
LAN-Steuerung lassen sich zusätzlich auf **direkte LAN-Steuerung**
umstellen (siehe „Lokaler LAN-Modus" unten), damit sie ohne Internet
weiterarbeiten.

## Lokaler LAN-Modus (tinytuya-Stil)

Geräte mit **LAN-Steuerung** lassen sich **direkt über das lokale
Netz** bedienen — derselbe Ansatz wie tinytuya/tuya-local: TCP-Port
6668, AES-ECB (Protokoll 3.1–3.4) oder AES-GCM (3.5) mit dem
`local_key` des Geräts, der 3-Schritt-Session-Key-Handshake für
3.4/3.5 und CRC32/HMAC/GCM-Integrität je Protokollrevision. Was jedes
Gerät braucht:

- **`local_key`** — kommt aus der Cloud-Geräteliste (der Projektmodus
  führt sie; der QR-Sharing-Kanal normalerweise nicht — der lokale
  Modus ist also eine Projekt-Credentials-Funktion, sofern der Schlüssel
  nicht schon gespeichert war).
- **Das Gerät im selben Netz wie der Server** und **aktivierte
  LAN-Steuerung** in der Tuya-App (Geräteeinstellungen → Geräte-Update /
  LAN-Steuerung). Protokoll 3.5 mit seinem Handshake wird unterstützt;
  batteriebetriebene Zigbee-Endgeräte hinter einem Hub nicht.
- **Welche Geräte in Frage kommen** — der Katalog
  [make-all/tuya-local `DEVICES.md`](https://github.com/make-all/tuya-local/blob/main/DEVICES.md)
  (~1500 Modelle: Heizungen, Klimaanlagen, Thermostate, Ventilatoren,
  Luftreiniger, Haushaltsgeräte, Zähler/Automaten, Steckdosen,
  Wandschalter, Beleuchtung, Rollos, Staubsauger, Schlösser, Sirenen,
  Klingeln, Alarmanlagen, Ventile …) ist die Referenz; holai entscheidet
  **pro Gerät** durch echtes Antesten (der Probelauf) — alles, was über
  das LAN antwortet, funktioniert, mit oder ohne Liste.

Ablauf pro Gerät auf der Plugin-Seite (Probelauf → Umschalten, voll
reversibel):

1. **LAN scannen** — UDP-Broadcasts (6666/6667) plus ein TCP-Sweep des
   lokalen /24 auf Port 6668; der Sweep ist es, der aus einem
   Docker-Bridge heraus funktioniert (Broadcasts aus dem LAN kommen dort
   nie an). Kandidaten kommen aus der Cloud-Geräteliste; gefundene IP
   und Protokollversion werden gespeichert.
2. **Testen (Probelauf)** — liest den Gerätestatus über das LAN mit dem
   gespeicherten `local_key` und baut die **DP-Map** (Cloud-DP-Code →
   lokale numerische dp id) aus den Cloud-Spezifikationen
   (`v1.1 …/specifications` führt `dp_id`); fehlen sie, löst eine exakte
   Wertübereinstimmung zwischen Cloud-Status und Live-Lokalstatus die
   eindeutigen Codes auf (Mehrsteckdosenleisten mit gleichen Werten
   bleiben u. U. nur in der Cloud).
3. **LAN nutzen / Zurück zur Cloud** — der Schalter. Aktivieren testet
   das Gerät zuerst erneut; danach bekommt es den grünen **LAN**-Chip,
   und sein gesamter Steuer-/Status-/Wert-/Verlaufsverkehr läuft
   LAN-first mit der Cloud als automatischem Rückfallebene bei jedem
   LAN-Fehler. **Vergessen** entfernt die gespeicherte Konfiguration.

Verfügbarkeit: der Geräte-Cache bleibt bei unerreichbarer Cloud
erhalten, LAN-Modus-Geräte bleiben also steuerbar und ihr Status/Verlauf
wird **ohne Internet** weiter gesampelt; für den Sprachassistenten ändert
sich nichts (auch nicht der Schalter und die Consent-Sperre für
Aktuatorik) — `control` antwortet nur schneller und funktioniert offline.

Routen (admin): `GET /local` (Gerätestatus + erkannte Subnetze),
`POST /local/scan` (`{subnet?}` — Standard die Umgebungsvariable
`LAN_SUBNET`, sonst das eigene /24),
`POST /local/test` (`{id, ip?}` — der Probelauf), `PUT /local/:id`
(`{enabled}`), `DELETE /local/:id`.

## Wie es funktioniert

- Credentials: `accessId`/`accessSecret`/`uid`/`region`
  (Projekt-Modus) leben im `ctx.sqlStore`, die Env-Variablen
  `TUYA_ACCESS_ID`, `TUYA_ACCESS_SECRET`, `TUYA_USER_ID`,
  `TUYA_REGION` dienen als Defaults (der Store gewinnt);
  `TUYA_BASE_URL` und `TUYA_QR_BASE` überschreiben die Endpoints (der
  Offline-Test nutzt sie).
- Tokens: `GET /v1.0/token?grant_type=1`, aufgefrischt via
  `grant_type=3` + Refresh-Token vor dem Ablauf, nach einem Cloud-401
  neu angefragt. Die Request-Signierung folgt den OpenAPI-Regeln:
  HMAC-SHA256 über `client_id + access_token + t` (+ MD5 des
  JSON-Body bei POST/PUT).
- Hintergrundzyklus: alle 60 s werden Token und Geräte-Cache
  aufgefrischt; alles, was holai selbst ändert, publiziert
  `tuya.device` auf den Event-Bus.
- Gerätedaten: im Projekt-Modus `GET /v1.0/users/{uid}/devices`; im
  QR-Modus die Sharing-SDK-Pfade (`/v1.0/m/life/users/homes` →
  `/v1.0/m/life/ha/home/devices`, die Geräte-Spezifikationen
  `/v1.1/m/life/:id/specifications` werden lazy für die Steuerung
  nachgeholt). Beide werden gecacht (Status auf DP-Codes geflattet);
  die Steuerung postet gemappte DP-Commands
  (`/v1.0/devices/:id/commands` / `/v1.1/m/thing/:id/commands`).
- Szenen: `GET /v1.0/homes/{home_id}/scenes` des Homes (das erste
  Home des Accounts, außer `homeId` ist in der UI konfiguriert) mit
  `POST .../trigger`.

## Einrichtung

1. **Installiere das Plugin** (lokaler Ordner `server/plugins/tuya/`;
   starte den Core neu, damit der Loader es aufnimmt).
2. **Bevorzugt, QR**: auf der Plugin-Seite den **User Code** der App
   eingeben (siehe "Zwei Zugänge") → *Generate QR* → mit der App
   scannen → die Seite schaltet in den gekoppelten Zustand, die Liste
   und die Steuerung gehen live. Der Scan-Token lebt ~24 h und wird
   vom Plugin automatisch aufgefrischt.
3. Alternativ, **Projekt-Credentials**: registriere dich auf
   [iot.tuya.com](https://iot.tuya.com) (der Free-Tier reicht für
   private Homes), lege ein **Cloud-Projekt** an (beliebiger Name,
   Branche "Smart Home"), notiere **Client ID** und **Client
   secret**; im Projekt *Devices → Linked Tuya-App Accounts* öffnen
   und den Account deiner App "Tuya Smart"/"Smart Life" verknüpfen
   (den erzeugten QR mit deiner App scannen oder den
   **Member/uid**-Wert kopieren); das Credentials-Panel ausfüllen und
   **Test** drücken.
4. Ohne jegliche Kopplung degradiert alles zu handlungsreichen
   Hinweisen mit dem exakt fehlenden Schritt, statt zu scheitern.

## Admin-Seite (`#/pui/tuya`)

- **App-Kopplung per QR** (das primäre Panel) — User-Code-Eingabe,
  *Generate QR* rendert den `tuyaSmart--qrLogin`-Code, ein
  automatisches Polling schaltet auf "gekoppelt als ...", sobald die
  App bestätigt hat; *Unlink* lässt das Sharing-Terminal ablaufen und
  zurück in den Projekt-Modus.
- **Credentials (Admin)** — für den QR-first-Flow standardmäßig
  eingeklappt (Experten klappen es aus): client id, client secret
  (write-only, danach maskiert gespeichert), uid, Region-Auswahl +
  optionaler eigener Endpoint + bevorzugtes Home; **Test** prüft den
  Signier-/Token-Pfad und zählt erreichbare Geräte. Eine Installation
  nur im Projekt-Modus klappt das Panel automatisch aus.
- **Geräte** — ein Raster aus Karten (Filterbox über die Räume + ein
  "Offline anzeigen"-Toggle): ein echter On/Off-Schalter für jedes
  schaltbare Gerät (`switch_led`/`switch_1..6`/`power`),
  Helligkeits- und Rollo-Positions-Slider, Öffnen/Schließen- +
  Ver-/Entsperren-Buttons, Fan-Geschwindigkeits-Buttons,
  ±1°-Temperatursteuerung, live Sensorwerte (Temperatur,
  Luftfeuchtigkeit, Leistung, Spannung, Akku, …) als Kartenzeilen,
  eine Roh-DP-Detailansicht pro Gerät und ein globaler Refresh;
  Auto-Refresh alle 15 s.
  DP-Codes werden mit gut lesbaren Bezeichnungen dargestellt
  (Schalter, Helligkeit, Farbtemperatur, Energiemessung,
  Kalibrierkoeffizienten, Umgebungssensoren …) nach Tuyas
  Standard-DP-Code-Sätzen; Codes ohne Zuordnung bleiben roh.
  Ein Klick auf den Kartennamen benennt das
  Gerät inline um (✓ speichert den lokalen Alias, ✕/Esc bricht ab;
  eine leere Eingabe setzt auf den eigenen Namen der App zurück) —
  auf den Alias matchen Sprachassistent und Suche. Das Diagramm-Icon
  der Karte öffnet das **Verlaufsdiagramm** (siehe unten).
  Geräte mit einer lokalen Modus-Konfiguration zeigen auf der Karte
  einen **LAN**-Chip (grün = LAN-Modus aktiv), der das Modal des
  lokalen Modus öffnet: Probelauf (optional mit manuell eingegebener
  IP), „LAN nutzen“ / „Zurück zur Cloud“, „Vergessen“. Unter dem
  Geräte-Raster liegt das Panel **Lokaler LAN-Modus** (nur Admin) mit
  dem Button „LAN scannen“ und einem Subnetz-Feld.

## Verlauf und Diagramme

Alle **5 Minuten** sampelt das Plugin die frischen numerischen
DP-Werte jedes Online-Geräts (im Projekt- wie im QR-Modus) in die
zentrale db — eine Plugin-Store-Zeile pro Gerät und Tag, nach
**370 Tagen** abgeschnitten (ein Jahr Diagramme). Auch
kalibrierungsartige DPs landen dort (`voltage_coe`, `electric_coe`, `power_coe`,
`electricity_coe` — die eigenen Konstanten der Zähler, praktisch, um
die rohen Messwerte z. B. eines Smart-Leistungsschalters 63 A zu
interpretieren).

Das Diagramm-Icon jeder Karte öffnet ein Modal für dieses Gerät:

- **Datenpunkt** — jeder numerische DP, den das Gerät gemeldet hat
  (`power`, `add_ele`, Koeffizienten, …; `power` ist die
  Voreinstellung).
- **Vordefinierte Zeiträume** — 7 Tage / letzter Monat / 3 Monate /
  6 Monate / letztes Jahr, oder ein **eigener** Datumsbereich.
- **Intervall** — auto (15 min → 1 Tag je nach Spanne) oder fest
  5 / 15 / 30 / 60 Minuten, 1 Tag, 1 Monat.
- Das Diagramm zeichnet die gemittelte Serie plus eine
  **gestrichelte kumulative Linie**: für `power`-artige DPs integriert
  sie die Buckets in Energie (`kWh` als Periodensumme angezeigt), bei
  aufaddierenden Zählern (`add_ele`, …) fängt sie Zähler-Resets ab und
  summiert die Deltas, bei simplen Sensoren zeigt sie eine laufende
  Summe. Min/avg/max des Zeitraums stehen in der Kopfzeile.

Verlaufs-Route:
`GET /device/:id/history?from=&to=&bucket=&code=` liefert
`{code, kind (power|counter|sensor), series, cumulative, total, min,
avg, max, bucketMs, sampleCount, codes}` — `empty: true` mit den
bekannten `codes`, solange im Fenster noch nichts gelandet ist (z. B.
direkt nach der Plugin-Installation: der Sampler füllt ab jetzt).
- **Szenen** — die Szene-Links des konfigurierten Homes mit einem
  Trigger-Button.

## Das `tuya`-Tool

`POST /api/v1/tools/tuya` (Rollen `user+`; Scopes
`devices:tuya:read` / `devices:tuya:write`; Gäste können das Tool
nicht nutzen — wie bei holais anderen Device-Scopes brauchen
kid-Tokens den Scope-Grant des Admins):

| action | args | Was |
|---|---|---|
| `devices` | optional `query` | Liste der Geräte mit Typ, Online-Status und geflattetem Status (nach Namen gefiltert, wenn `query` gegeben ist) |
| `value` | `device`, optional `reading` (`temperature`/`humidity`/`voltage`/`current`/`power`/`energy`/`illuminance`/`battery`), `dpCode` | die Sensorwerte eines Geräts lesen und in normalen Worten antworten — Fragen im Stil „wie warm ist es in der Küche?“: der Assistent matcht den Gerätenamen (Raum), die Messwerte werden in echten Einheiten gesprochen (°C/%RH, V/A/W; skalierte Sensor-Ints sind schon konvertiert). `power` antwortet mit dem Verbrauch im Moment (W, gemäß Gerätespez skaliert); `energy` antwortet mit dem aufgelaufenen Zählerstand (roh — die Umrechnung in kWh braucht die eigenen `_coe`-Kalibrierungskoeffizienten des Geräts); wenn eine der beiden Familien fehlt, antwortet das Tool aus der anderen mit ehrlicher Formulierung, statt eine Einheit zu erfinden |
| `control` | `device`, `command`, optional `value`, `outlet` (Mehrfach-Steckdosenleisten 1–6) | ein Gerät über (fuzzy-gematchten) Namen schalten: `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, Rollos), `speed` (Ventilator: `low`/`medium`/`high`), `temp` (°C, Klima), `mode` (Klima-/Ventilator-Modus), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | volle Geräte-Details inkl. roher Liste von DP-Code/Wert |
| `scenes` | — | Szene-Links des Homes (Name + aktiviert) |
| `trigger` | `sceneId` | einen Szene-Link ausführen |
| `dp` | `device`, `dpCode`, `dpValue` | roher DP-Code-Schreibzugriff für nicht gemappte Geräte (nur Admin) |

Typischer Agent-Flow: `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Mehrdeutige Namen geben die
nächsten Gerätenamen im Fehler zurück, damit die Voice-Nachfrage
funktioniert.
Bei Sensorfragen ist der Flow einfach `value {device:"kitchen"}` — der
Antworttext ist das, was der Assistent spricht; der Ollama-Provider
beantwortet das mit derselben Ein-Tool-Entscheidung wie die anderen
Provider, und der Keyword-Matcher fällt automatisch auf `value` zurück,
wenn ein Gerätename ohne explizite Aktion vorhanden ist.

Geräte ohne erkanntes DP-Set werden trotzdem gelistet (Typ `other`) —
`status` zeigt ihre rohen Codes für die `dp`-Aktion.

## Routen (Backend der Plugin-Seite)

| Methode/Pfad | Rolle | Was |
|---|---|---|
| `GET /api/v1/plugins/tuya/config` | admin | maskierte Credentials + aufgelöster Endpoint/Home |
| `PUT /api/v1/plugins/tuya/config` | admin | speichern von `{accessId, accessSecret, uid, region, baseUrl?, homeId?}` — ein leerer `accessSecret` behält den gespeicherten |
| `DELETE /api/v1/plugins/tuya/config` | admin | gespeicherte Credentials entfernen |
| `POST /api/v1/plugins/tuya/qr-link` | admin | `{userCode}` → eine ausstehende QR-Kopplung anlegen (Login-Kanal-Token) |
| `GET /api/v1/plugins/tuya/qr-svg` | admin | die ausstehende QR als SVG (`tuyaSmart--qrLogin?token=…`) |
| `GET /api/v1/plugins/tuya/qr-status` | admin | die ausstehende Kopplung pollen; sobald die App gescannt hat, werden die Sharing-Token-Infos gespeichert und `bound` gemeldet |
| `DELETE /api/v1/plugins/tuya/qr-link` | admin | lässt das Sharing-Terminal ablaufen und koppelt ab |
| `GET /api/v1/plugins/tuya/test` | admin | echte Auth + Geräte-Listen-Probe (zählt Geräte, meldet Fehler) |
| `GET /api/v1/plugins/tuya/devices` | user | frische Geräteliste mit geflattetem Status |
| `GET /api/v1/plugins/tuya/device/:id` | user | Details inkl. roher DP-Codes |
| `GET /api/v1/plugins/tuya/device/:id/history` | user | Diagramm-Serie: `from`/`to`/`bucket`/`code`, aggregiert + kumulativ + Periodensumme |
| `POST /api/v1/plugins/tuya/control` | user | gemappte Steuerung `{device, command, value?, outlet?}` (derselbe Pfad, den die Schnell-Buttons nutzen) |
| `PUT /api/v1/plugins/tuya/device/:id/name` | user | lokalen Alias für ein Gerät speichern/entfernen (`{name}`; leer = zurück zum eigenen Namen der App) |
| `POST /api/v1/plugins/tuya/refresh` | user | Cache verwerfen und neu holen |
| `POST /api/v1/plugins/tuya/device/:id/commands` | admin | rohe DP-Commands `[{code,value}]` |
| `GET /api/v1/plugins/tuya/scenes` | user | Szenen des Homes |
| `POST /api/v1/plugins/tuya/scene/:id/trigger` | user | eine Szene ausführen (publiziert `tuya.scene`) |
| `GET /api/v1/plugins/tuya/local` | admin | LAN-Modus-Status pro Gerät + erkannte Subnetze |
| `POST /api/v1/plugins/tuya/local/scan` | admin | LAN-Geräte finden (`{subnet?}`) — UDP-Broadcast + TCP-Sweep des /24 |
| `POST /api/v1/plugins/tuya/local/test` | admin | Probelauf `{id, ip?}` — Gerät über das LAN antasten und die DP-Map bauen |
| `PUT /api/v1/plugins/tuya/local/:id` | admin | Umschalter `{enabled}` (testet vor dem Aktivieren erneut) |
| `DELETE /api/v1/plugins/tuya/local/:id` | admin | gespeicherte LAN-Konfiguration vergessen |

## Testen

`server/tests/tuya.js` läuft komplett offline gegen ein **falsches
Tuya OpenAPI** und einen **falschen Sharing-Kanal**
(`node tests/tuya.js`): 67 Checks — es prüft die Request-Signierung
auf beiden Transporten (die Fakes rechnen jeden HMAC/X-sign und die
AES-GCM-Hülle nach), Token-Ablauf-/Refresh-Pfade, den Geräte-Cache,
das Command-Mapping für Lichter/Schalter/Rollos/Ventilatoren, fuzzy
Namenszuordnung mit nächste-Treffer-Hinweisen, die
Szenen-Liste/Trigger, die Config-Routen (maskierter Secret,
write-only), den QR-Kopplungs-Flow von Ende zu Ende und das
Role-Gating. `TUYA_BASE_URL` + `TUYA_QR_BASE` zeigen das Plugin auf
die Fakes.

`server/tests/tuya-local.js` (`node tests/tuya-local.js`) deckt den
lokalen LAN-Modus gegen **Mock-Geräte ab, die das echte Drahtprotokoll
sprechen** (3.3, 3.4 mit Session-Key-Handshake, 3.5 mit GCM und den
device22-Override „data unvalid“): Codec-Roundtrips, Entschlüsselung der
Discovery-Broadcasts (alle drei Formate), das DP-Mapping (Spec `dp_id`
und der Value-Match-Fallback), Protokoll-Autoerkennung (`probeVersion`
inkl. Zurückweisung falscher Keys) und den Plugin-Flow von Ende zu Ende —
Probelauf, Aktivierung, LAN-first-Steuerung (ohne Cloud-Aufruf),
Statuslesen, Cloud-Fallback, wenn das Gerät aus dem LAN fällt,
Deaktivierung und Vergessen.

## Fehlersuche

- **`token failed (status 100/...)`** — falsches
  Access-Id/Secret-Paar oder das Projekt wurde nie aktiviert; der
  Status-Code ist Tuyas eigener.
- **"QR code not scanned yet"** — der QR wurde nicht rechtzeitig
  gescannt. Erzeuge einen neuen; der Scan muss innerhalb weniger
  Minuten passieren.
- **`nickname/username empty` nach einem Scan** — der App-Account hat
  bestätigt, aber der Sharing-Kanal hat ohne das Nutzerprofil
  geantwortet; drücke Unlink und koppel neu (das Token-Set ist noch
  gültig, aber der Seite fehlt der Profil-Switch).
- **QR-Scan landet bei "device not found"** — der User Code gehörte
  zu einer anderen Tuya-App-Region als der Plugin-Endpoint; am Server
  gibt es nichts zu reparieren — der QR trägt seinen eigenen Kanal.
- **`uid ... has no devices`** — der App-Account ist mit dem
  Cloud-Projekt nicht verknüpft (Schritt 3 der Einrichtung); in der
  IoT-Plattform verknüpfen, dann refreshen.
- **`Tuya request failed (status 1106)`** — die uid gehört zu einer
  anderen App-Region als der konfigurierte Endpoint (ein "server
  near Europe / China mainland"-Mismatch).
- **Gerät macht nichts** — es ist online, aber seine DP-Codes werden
  nicht erkannt (Typ `other`); `status` öffnen und `dp` mit dem
  exakten Code/Wert für kategoriespezifische Spielzeuge nutzen, oder
  die Gerätekategorie in der Tuya-Plattform prüfen.
- **Hero-Geräte mit Countdown-/Feuchtigkeits-DPs ignorieren
  `control`** — nur die Core-Codes sind gemappt; rohe Codes
  funktionieren immer via `dp`.
- **Szenen leer** — der verknüpfte Account hat kein Home mit
  Szene-Links, oder das konfigurierte `homeId` zeigt woanders hin.
- **LAN-Scan findet nichts** — der Server-Container erreicht das LAN
  nur über NAT: Broadcasts kommen dort nie an, deshalb scannt das Plugin
  per TCP-Sweep des konfigurierten Subnetzes (Standard die
  Umgebungsvariable `LAN_SUBNET`, sonst das eigene /24 des Servers — in
  Docker das Bridge-Netz; setze `LAN_SUBNET=192.168.1.0/24` im
  Compose-Environment oder trage dein Heimsubnetz im Panel ein). Prüfe
  außerdem, ob die Geräte online sind und die LAN-Steuerung in der App
  aktiviert ist.
- **Der lokale Test schlägt für ein Gerät fehl** — falscher/fehlender
  `local_key` (Neu-Koppeln des Geräts macht ihn ungültig: Geräteliste
  neu laden), LAN-Steuerung in der App aus, oder ein Protokoll, das das
  Gerät nicht spricht.
- **Gerät im LAN-Modus antwortet nicht mehr** — holai fällt für Steuerung
  und Status automatisch auf die Cloud zurück; der grüne LAN-Chip bleibt,
  das Log zeigt den Fallback. Bringe das Gerät wieder in Wi-Fi-Reichweite
  oder deaktiviere seinen LAN-Modus.
