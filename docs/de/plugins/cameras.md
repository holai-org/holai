# cameras — RTSP-Objekterkennung

Mehrere IP-Kameras verbinden sich über RTSP; ein eigener
Erkennungs-Container beobachtet die Streams, erkennt Objekte (YOLO), legt
Clips/Snapshots in den konfigurierten Storage-Zielen ab und schickt
Benachrichtigungen aufs Telefon.

Ein Plugin, ein Tool: `cameras` (Manifest-`action`-Enum).

## Installation

- Das Plugin selbst wird mit dem Core ausgeliefert; der **Erkennungs-Container**
  ist der opt-in-Service `server/cameras-worker/` (ffmpeg/OpenCV + YOLO):

  ```sh
  docker compose --profile cameras up -d --build
  ```

- Der Installer bietet das Profil automatisch an, wenn cameras gewählt wird.
- CPU als Standard; **GPU** (Compose-GPU-Reservierungszeilen, über die
  GPU-Override-Datei) und **Google Coral USB** (`/dev/bus/usb`-Device-Block +
  `CAMERAS_MODEL=…_edgetpu.tflite`-Modell) sind optional. Die EdgeTPU-Runtime
  ist NICHT vorinstalliert (Google hat das Paket-Repo entfernt) — stelle das
  libedgetpu-deb selbst bereit; siehe die Notiz in
  `server/cameras-worker/Dockerfile`.
- Das Modell (`CAMERAS_MODEL`, Standard `yolov8n.pt`) lädt beim ersten Start
  des Workers.

Das Plugin *prüft* den Worker (Health in der Status-UI) und *verwaltet* ihn
zur Laufzeit: Jede Konfigurationsänderung wird GEPUSHT zum laufenden Worker
(Kameras erscheinen/verschwinden ohne Restart). Was er nicht aus seinem
eigenen Container heraus kann, ist der Docker-Build selbst — der
Status-Endpunkt berichtet genau diese Anweisung.
Derselbe Push lauft auch beim KERNSTART (Warm-up-Abgleich): nach einem
Neustart kommt der Detektor-Container leer hoch, und die gespeicherte
Konfiguration wird automatisch erneut angewendet — ein Seitenbesuch ist
nicht notig.

## Kamera-Einrichtung (Admin-Seite `#/pui/cameras`)

Alle Credentials werden von der Admin-Seite eingegeben, nie im Code:

1. **Kameras** — CRUD mit Name, RTSP-URL
   (`rtsp://user:pass@host:554/...`), Enabled-Schalter.
   Jede Kamera trägt einen Live-Statuspunkt: eine Kamera, die nicht mehr antwortet, zeigt rot **offline**, der Streaming-Zähler in der Kopfzeile zählt die Kameras, zu denen der Detektor WIRKLICH verbunden ist (nicht nur die, die er versucht), und die Live-Ansicht zeigt eine Offline-Karte statt des eingefrorenen letzten Bildes. Bleibt eine Kamera 5 Minuten unerreichbar, geht EINE Benachrichtigung an die Telefone (und eine weitere, wenn sie zurück ist) — kurze Aussetzer wie ein Kamera-Neustart bleiben stumm. Die Benachrichtigung landet in der Benachrichtigungsleiste des Telefons, nicht nur im App-Feed.
   der Kameraname wird direkt umbenannt: auf den Namen klicken, ändern, ✓ speichert / ✕ (oder Esc) bricht ab.
2. **Erkennungseinstellungen** — `precision` (minimale
   Erkennungsquote in %, Standard 25), `detectionTime` (minimale Sekunden
   auf dem Bildschirm, Standard 0), das **Erkennungsmodell** (`yolov8n.pt` —
   schnell, Standard; `yolov8s.pt` — genauer, rund doppelter
   Inferenzaufwand; der Worker lädt die Gewichtungen beim ersten Gebrauch
   herunter und startet seine Streams beim Wechsel neu), `minArea`
   (minimale Objektgröße, % der Bildfläche — kleinere Boxen werden völlig
   ignoriert: fallender Schnee, Insekten, eine Katze in der Ferne; Standard
   0.3, 0 schaltet das Tor aus) und `ignoreStatic` (Standard an — ein
   Objekt muss sich zwischen zwei Messungen BEWEGEN, um auszulösen: mindestens
   1 % der Bild-diagonale UND 12 % der eigenen Box-diagonale — so passiert
   das IR-Nachtflimmern auf einem großen geparkten Fahrzeug nie, während ein
    gehender Mensch passiert; ein erstmals gesehenes Objekt wartet eine
    Messung, um seine Bewegung zu zeigen; eine nicht bewertbare Box (keine
    Track-id durch Tracker-Churn oder keine Koordinaten) gilt ebenfalls als
    statisch — nur im trackerlosen Modus bleiben solche Boxen), plus eine
   `excludeLabels`-Liste pro Kamera (Labels, deren Erkennungen aus dem Storage verworfen werden — der
       Stream wird trotzdem live beobachtet). `persist` (Track-Bestandigkeit, Sekunden) ist der Schneefall-Dampfer: eine Track-ID muss SO LANGE leben, bevor ein Ereignis offnet — Niederschlagsflocken fallen schnell, der Bewegungsfilter halt sie nicht, aber ihre IDs sterben nach einem Sample oder zwei, ein echter Besuchter bleibt langer auf dem Bild; Default 0 = aus, 2–3 s zahmen einen Schneefall.
3. **ROI — Interessensbereich** (pro Kamera, bearbeitet in der Live-Ansicht):
   der kleine Ein-/Ausblende-Knopf auf dem Video öffnet ein transparentes
   Overlay mit dem Polygon des überwachten Bereichs — es startet als
   VOLLBILD (4 Punkte). Gesten, keine Werkzeuge: **Punkt ziehen =
   verschieben**; **Doppelklick in die Fläche fügt einen Punkt hinzu** (die
   Grenze biegt sich dorthin — der Bereich hinter dem neuen Punkt fällt aus
   dem Polygon heraus); **Doppelklick auf einen Punkt löscht ihn**. Unter
   dem Video: **✕** setzt auf Vollbild zurück, **✓** speichert das Polygon
   mit der Kamera. Überwacht werden überhaupt nur Erkennungen, deren
   BOX-MITTELPUNKT im Polygon liegt — alles hinter dem Zaun existiert für
   diese Kamera schlicht nicht (die Live-Ansicht selbst bleibt Vollbild).
4. **Storage-Ziele + Aufbewahrung** — `retentionDays` (Standard 90) regelt
   jedes Ziel; der Worker putzt täglich:
   - **Google Drive** (Standard) — verbunden mit demselben Ein-Knopf-OAuth-
     Flow wie google_docs (Pop-up-Zustimmung, EINE gemeinsame Redirect-URI,
     `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` vom Env-Screen; siehe
     [plugins/google_docs.md](google_docs.md)). Ein optionaler Ordnername /
     eine Ordner-ID pinnt das Ziel. Ein eingefügtes Service-Account-JSON
     wird weiterhin als Legacy-Fallback akzeptiert.
   - **FTP** — Host/Nutzer/Passwort/Verzeichnis.
   - **S3** — Endpoint/Region/Bucket/Key/Secret; funktioniert mit AWS S3 und
     S3-kompatiblen Diensten (MinIO, Backblaze, …). Optionaler Key `prefix`.
   - **Lokales Buffering** (Standard AN, `settings.bufferLocal`) — schlägt
     ein Upload fehl, bleibt der Clip im lokalen Media-Volume und ein
     2-Minuten-Sweep wiederholt, bis das Ziel antwortet; jeder Fehler, jede
     Wiederherstellung und jede Retention-Wegwerfung einer gepufferten
     Datei wird als Incident ins Audit-Log gemeldet. Das Admin-UI zeigt
     einen Hinweis „N Dateien gepuffert".
5. **Dateibenennung & Transcode** — Dateien heißen
   `<camera>-<date>-<firstDetection>.webm|.mp4|.webp` (first = Objekt mit der
   höchsten Quote), allein aus dem Namen lesbar. Events werden mit einem
   ffmpeg-Kindprozess im Stream-copy-Modus (Matroska) aufgezeichnet — das
   erhält die eigene Audiospur der Kamera (falls der Stream eine hat) und
   macht die Clip-Länge exakt zum Echtzeitfenster des Besuchs. Vor dem
   Storage wird die Aufnahme neu enkodiert: erster Versuch ist
   **VP9 + Opus WebM** (wann immer das tatsächlich kleiner ausfällt);
   schlägt das Re-Encoding fehl, wird der Clip als **H.264 + AAC MP4**
   gespeichert, der in jedem Browser läuft; klappt selbst das nicht, behält
   der Clip den Original-Container der Kamera bei — die Aufnahme wird immer
   gespeichert, nur das Format weicht. Detektions-Schnappschüsse sind
   **WebP**, oder **JPEG**, wenn das nicht verfügbar ist.

### Event-Aufzeichnungsmodell

Die Aufnahme deckt immer den GANZEN Besuch ab — vom Erscheinen des Objekts
bis zu seinem Verschwinden — nicht Sekunden-Fragmente: kurze Verdeckungen
oder Bewegungsunschärfe schneiden die Aufnahme nicht mitten im Besuch ab.
Eine zu kurze Bewegung wird nicht gespeichert. Ein langer, zusammenhängender
Besuch wird nie zu einer endlosen Datei: erreicht ein Clip die Längengrenze
(~5 Minuten), setzt ein Objekt, das SICH in diesem Moment NOCH bewegt, im
nächsten Clip fort. Direkt nach der (Wieder-)Verbindung des Streams bleiben
Detektionen ein paar Sekunden stumm, während sich der Tracker beruhigt —
Verbindungsrauschen sähe wie Bewegung aus. Der Clip wird mit dem eigenen
Ton der Kamera aufgezeichnet (wenn der Stream einen hat) und beginnt mit der
Detektion, nicht davor.

## Erkennungs-Galerie & Live-View

- **Galerie** — Clips/Snapshots durch den Core als authentifizierter Proxy
  ausgeliefert; Datumsfilter + Pagination (6 pro Seite); **manuelles
  Löschen**: eine Checkbox oben rechts in jeder Karte wählt eine oder
  mehrere Erkennungen aus, neben dem Paginator erscheint ein Löschen-Button
  und fragt in einem Modal nach Bestätigung; bestätigte Elemente löschen
  Clip + Snapshot aus dem Media-Volume des Workers und werfen ihre
  Event-Zeilen weg — bereits nach Drive/FTP/S3 hochgeladene Kopien bleiben.
- **Storage-Nutzung** — die Seite meldet die Dateianzahl, die Mediengröße
  und Belegt/Frei auf der Platte in GB (Prozente in Klammern).
- **Live view** — pro Kamera ein vom Core proxyter MJPEG-Stream
  (`/cameras/:id/stream.mjpg`, Snapshots unter `…/snap.jpg`).

## Media-Storage

Media lebt im Media-Volume des Workers (im Standard-Deployment
bindmounted nach `server/data/media/`); Credentials/Konfiguration liegen in
der zentralen SQLite-DB (Zeilen `plugin-cameras-*` via `ctx.sqlStore`) und
werden nur über den internen Kanal zum Worker durchgereicht.

## Agent-Tool

`POST /api/v1/tools/cameras` (Rolle user):

| action | params | Was |
|---|---|---|
| `list` | — | Kameras + Worker-Health |
| `events` | `camera?`, `from?`, `to?`, `page?`, `limit?` | Letzte Erkennungen, neueste zuerst; `from`/`to` als `YYYY-MM-DD` |

Jede Erkennung wird auch **gepusht** auf den Home-Event-Bus
(`notify: "Front door: person detected"` — Phone-Push via
[hub.md](../hub.md)).
