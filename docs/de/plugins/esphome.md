# esphome — Device-Provisionierung aus dem Browser

Neue ESP-Hardware ins Haus zu bringen muss OHNE SSH oder Kommandozeile
möglich sein: der Nutzer baut/flashet sein ESP-Board und verbindet es als
erstklassiges Gerät — und das Gerät **meldet sich selbst bei holai**, per
HTTP. Das esphome-Plugin ist das Referenzbeispiel eines Plugins, das kein
Core-Code ist und seine eigene Admin-Seite mitbringt.

## Installation

- Wähle das Plugin im Installer; die Admin-Seite ist sofort unter
  `#/pui/esphome` verfügbar.
- Der **lokale Compile-Dienst** (~+2 GB — der schlanke `esphome-build`-
  Container) kompiliert die YAML-Konfigurationen für das direkte Flashen im
  Browser:

  ```sh
  docker compose --profile flash up -d
  ```

  Der Installer bietet ihn bei der Auswahl von esphome an; ohne ihn bleibt
  der „Compile & flash"-Button deaktiviert. Alternative für Bare-Metal:
  setze `ESPHOME_CMD` (Env-Variables-Screen) auf eine lokal installierte
  esphome-CLI (`pip install esphome`).

## Was das Plugin enthält

- **Vordefinierte Konfigurationen** — flash-fertige YAML-Konfigurationen für
  beliebte holai-Rollen (Voice-Satellit, Relais-Licht, Klimasensor für den
  klassischen ESP32 und für den ESP32-C3). Jedes Preset hat einen Namen,
  eine Beschreibung und den YAML-Code; Presets sind schreibgeschützt.
- **Konfig-Bibliothek-Screen**:
  1. Eine vordefinierte (oder eigene) Konfiguration wählen — Code +
     Beschreibung ansehen.
  2. **Bearbeiten** — das Öffnen einer *vordefinierten* Konfiguration zum
     Bearbeiten erzeugt immer eine **neue Kopie** (eigener Eintrag);
     *eigene* Konfigurationen werden in-place bearbeitet.
  3. **Löschen** eigener Konfigurationen (Presets können nicht gelöscht
     werden).
  4. **Herunterladen** des YAML als Datei.
  5. **Auf einem Gerät installieren** — siehe unten.
- Eigene Konfigurationen liegen in der zentralen **DB** (Zeile
  `plugin-esphome-configs` via `ctx.sqlStore`, überlebt Plugin-Updates), nie
  im Plugin-Ordner.

## Auf einem Gerät installieren

Das Plugin-UI zeigt einen Installationsweg pro Konfiguration — alles
passiert im Browser aus dem Dashboard:

| Button | Voraussetzung | Wie es funktioniert |
|--------|-------------|--------------|
| **Compile & flash** (Standard) | der lokale Compile-Dienst (oder `ESPHOME_CMD`) | Das Plugin kompiliert **auf dem Server**, serviert die Artefakte mit einem ESP-Web-Tools-Manifest und die Seite zeigt den nativen Flash-Assistenten |

web.esphome.io wird hier bewusst NICHT angeboten: der Dienst kann die
YAML-Konfigurationen des Plugins nicht kompilieren — er flashet nur fertige
.bin-Dateien aus einem externen ESPHome-Dashboard.

Compile-Endpunkte (nur admin): `POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (ESP Web Tools Manifest),
`GET .../parts/:file` — Artefakte werden in das Datenverzeichnis des
Plugins kopiert, damit der Browser beim Flashen nur mit dem Core spricht.

## Telemetrie — Geräte melden sich per HTTP bei holai

Die geflashten Sensor-/Schalt-Geräte schicken ihre Messwerte direkt an den
Core — kein Broker, kein Drittanbieter: **holai liest seine Geräte**.

- Das Geräte-YAML enthält einen `http_request`-Block, der alle 60 s ein POST
  `{"device": "holai-climate", "temperatureC": 21.4, "humidityPercent": 44}`
  an `POST /api/v1/plugins/esphome/telemetry` schickt (das Relais-Licht
  meldet `lightOn`, die Klimasensoren Temperatur + Luftfeuchtigkeit).
- Der Push authentifiziert sich mit dem **Ingest-Token**: Geräte senden ihn als
  `X-Ingest-Token`-Header. Beide Werte landen beim Kompilieren in der `secrets.yaml` — `holai_core_url` (die volle Ingest-Adresse des Core, z. B.
  `http://192.168.1.10:8080/api/v1/plugins/esphome/telemetry`, automatisch abgeleitet aus der Adresse, über die das Dashboard geöffnet wird`) und `ingest_token`. Der Installer trägt die LAN-Adresse des Hosts in `HOLAI_LAN_URL` ein, damit die Ableitung auch funktioniert, wenn das Dashboard vom Server selbst geöffnet wird.
- Die Route ist öffentlich (ein Gerät kann sich nicht einloggen) — ihr
  Schutz ist der Token, verglichen in konstanter Zeit. Eine Neuerzeugung (↻ im Secrets-Dialog) macht alte Tokens ungültig: die `secrets.yaml` der Geräte
  aktualisieren.
- holai speichert die letzten Werte plus die letzten 48 Messpunkte pro
  Gerät (Flotte auf 32 Geräte begrenzt — ein neues Gerät verdrängt das,
  das am längsten schweigt).
- Das Panel **„Geräte — Live-Messwerte"** auf der Seite listet jedes
  meldende Gerät mit Werten und „zuletzt gesehen"-Badge (grün = in den
  letzten 5 Min gesehen); Geräte, die eine Woche schweigen, verschwinden automatisch aus der Liste.
- **Der Assistent liest die Geräte**: das esphome-Tool hat eine
  `readings`-Aktion bekommen — frage „wie hoch ist die Temperatur an
  holai-climate", und der Agent antwortet aus den gepushten Werten.
- Die Klimasensor-Presets für den klassischen ESP32 und den ESP32-C3
  nutzen denselben Ablauf — wähle die Variante passend zum Board (ein
  falsches `board:` erzeugt Firmware, die der Flash-Assistent auf dem
  echten Chip nicht installiert).

## Diagramme — die Geschichte jedes Messwerts

Jede Meldung wird als Verlaufsmesspunkt gespeichert (rund ein Jahr
Aufbewahrung) — die Plugin-Seite und das Client-Dashboard zeichnen, wie
sich ein Wert über die Zeit verändert:

- Auf der **Plugin-Seite** klicken Sie neben einem Gerät auf 📊: der
  Diagramm-Dialog zeigt jeden Messwert über 7 Tage / Monat / 3 / 6 / 12
  Monate oder eigene Daten, mit automatischem oder festem Aggregations-
  intervall, Hover-Tooltips und Ø/min/max. Der Messwert wechselt per Select.
- Das **Dashboard-Widget** zeichnet je Messwert eine Sparkline; in seinen ⚙
  stehen Diagrammzeitraum (24 h / 7 d / 30 d) und die Messwerte zur Wahl.
- Die Messpunkte sind die Meldungen selbst: ein Gerät, das jede Minute
  meldet, liefert Minutengenauigkeit, ein Tiefschlaf-Gerät einen Punkt je
  Zyklus (die Lücken sind echt). Die Geschichte sammelt sich ab dem Update.

## Tiefschlaf für Batteriegeräte

Ein batteriebetriebener Sensor node muss nicht dauerhaft online sein:
aktivieren Sie **„Batteriesparen — Tiefschlaf“** im Secrets-Dialog der
Konfiguration, und das Gerät lebt einen anderen Zyklus — aufwachen,
Sensoren lesen, einmal an holai melden, für die gewählte Anzahl Minuten
schlafen (Standard 5). Ein schlafender ESP32 zieht Mikroampere statt
~80 mA — der Akku hält Wochen statt Stunden.

- Das Umschreiben passiert **zur Kompilierzeit** — das YAML im Editor
  bleibt unangetastet. Sensoren, die langsamer als das ~30 s Wachfenster
  sind, werden auf 15 s beschleunigt, die Meldung läuft einmal je Aufwachen,
  und das Fenster endet immer mit `deep_sleep.enter` (kein WLAN → das Gerät
  schläft, statt den Akku zu leeren).
- Das Geräte-Panel und das Dashboard-Widget bleiben ehrlich: die Leuchte
  eines Tiefschlaf-Geräts bleibt über seine (normalen) minutenlangen Pausen
  grün, und der Assistent erwähnt den Takt, statt das Gerät als verschwunden
  zu melden.
- Nicht für alles: das Voice-Satellite streamt live Audio, das Relaislicht
  muss wach bleiben, um zu reagieren — der Dialog blendet die Option aus,
  und der Server lehnt den Patch ab (HTTP 400).
- Der Patch härtet auch das **WLAN für den Aufwachzyklus**: er wartet bis
  zu 2 Minuten auf das Netz (ein Router kann die ersten schnellen
  Neu-Authentifizierungen mit `Auth Expired` abweisen), setzt
  `power_save_mode: none` und `fast_connect` (die Verbindungsdetails
  liegen im RTC-Speicher — das Aufwachen überspringt Scan und Probe;
  scheitert der schnelle Verbindungsversuch, folgt trotzdem ein Scan) und
  trennt die Verbindung vor dem Schlaf sauber: ein stilles Abschalten
  hinterlässt am Access Point einen veralteten Client-Eintrag, und die
  nächste Authentifizierung wird abgelehnt.
- **Neu flashen**: das Gerät ist je Zyklus ~2 Min. wach — fenster abpassen
  oder die BOOT-Taste beim USB-Anschluss gedrückt halten (klappt immer).

Der Assistent versteht **Aliase**: klicken Sie im Geräte-Panel auf ✏ und
fügen Sie Aliase in jeder Sprache hinzu (z. B. „котельная" für
boiler-room-temprature). Fragen mit einem Alias — auch mit Kasusendungen —
erreichen das Gerät; Schaltbefehle („mach das Licht in … aus") bleiben bei
den Schaltwerkzeugen. Der Alias wird auch zum Anzeigenamen im Panel und im
Dashboard-Widget.

## Dashboard-Widget im Client

Jedes Gerät, das Messwerte gemeldet hat, erscheint als Kachel im
Start-Dashboard der **holai-Client-App**: die Karte zeigt Gerätenamen, eine
Live-Leuchte (grün = in den letzten 5 Minuten gesehen), alle aktuellen
Messwerte mit Einheiten und einen Sparkline-Verlauf der letzten ~48 Minuten
(48 Messpunkte, einer pro Minute). Die Kachel erscheint automatisch im Dashboard, sobald ein Gerät
meldet; falls Sie sie entfernt haben, fügen Sie sie über
**„Widget hinzufügen“** wieder hinzu — jedes Gerät bekommt eine eigene Karte. Der ⚙-Knopf auf der
Kachel wählt, welche Messwerte angezeigt werden; die Sprache folgt der
App-Sprache des Clients.

## Scope & Sicherheit

- Das Plugin spricht nie selbst mit einem echten Gerät; der **Browser** ist
  der Flasher (Web Serial). Die einzige serverseitige Eingabe ist der
  Telemetrie-Empfang, geschützt durch den Ingest-Token (Vergleich in
  konstanter Zeit).
- Konfig-Schreib-/Lösch-Routen verlangen `admin`; der Voice-Tool-Teil darf
  nur lesen (der Agent beantwortet „welche Geräte-Konfigurationen haben
  wir" und liest die gemeldeten Messwerte).
