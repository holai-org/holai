# cameras — RTSP-objectdetectie

Meerdere IP-camera's verbinden via RTSP; een speciale detectiecontainer
bekijkt de streams, detecteert objecten (YOLO), slaat clips/snapshots op in
de geconfigureerde opslagbestemmingen en pusht notificaties naar de
telefoon.

Eén plugin, één tool: `cameras` (manifest-`action`-enum).

## Installatie

- De plugin zelf wordt met de core meegeleverd; de **detectiecontainer** is
  de opt-in service `server/cameras-worker/` (ffmpeg/OpenCV + YOLO):

  ```sh
  docker compose --profile cameras up -d --build
  ```

- Het installatieprogramma biedt het profiel automatisch aan wanneer
  cameras is gekozen.
- CPU standaard; **GPU** (compose-GPU-reserveringen, via het
  GPU-override-bestand) en **Google Coral USB** (`/dev/bus/usb`-deviceblok +
  `CAMERAS_MODEL=…_edgetpu.tflite`-model) zijn optioneel. De EdgeTPU-runtime
  is NIET voorgeïnstalleerd (Google heeft de packages-repo verwijderd) —
  lever zelf de libedgetpu-deb aan; zie de notitie in
  `server/cameras-worker/Dockerfile`.
- Het model (`CAMERAS_MODEL`, standaard `yolov8n.pt`) wordt gedownload bij
  de eerste start van de worker.

De plugin *controleert* de worker (health in de status-UI) en *beheert* hem
bij de runtime: elke configuratiewijziging wordt GEPUSHT naar de draaiende
worker (camera's verschijnen/verdwijnen zonder restart). Wat hij van
binnen uit zijn eigen container niet kan, is de docker-build zelf — dat
meldt het statusendpoint precies als aanwijzing.
Dezelfde push draait ook bij het OPSTARTEN VAN DE KERN (warm-up-reconcile):
na een herstart komt de detectorcontainer leeg op, en de opgeslagen config
wordt automatisch opnieuw toegepast — de pagina openen is niet nodig.

## Camera-setup (admin-pagina `#/pui/cameras`)

Alle credentials worden aan de admin-kant ingevuld, nooit in code:

1. **Camera's** — CRUD met naam, RTSP-URL
   (`rtsp://user:pass@host:554/...`), enabled-toggle.
   Elke camera draagt een live statuspunt: een camera die niet meer antwoordt toont rood **offline**, de streamingteller in de kop telt de camera's waarmee de detector WERKELIJK verbonden is (niet alleen die hij probeert), en de live weergave toont een offline-kaart in plaats van het bevroren laatste beeld. Blijft een camera 5 minuten onbereikbaar, dan gaat ÉÉN melding naar de telefoons (en nog een als hij terug is) — korte haperingen zoals een cameraherstart blijven geruisloos. De melding komt in de meldingsbalk van de telefoon, niet alleen in de app-feed.
   de cameranaam wordt inline hernoemd: klik op de naam, wijzig, ✓ slaat op / ✕ (of Esc) annuleert.
2. **Detectie-instellingen** — `precision` (minimum detectionscore %,
   standaard 25), `detectionTime` (minimum seconden in beeld, standaard
   0), het **detectiemodel** (`yolov8n.pt` — snel, standaard; `yolov8s.pt`
   — nauwkeuriger, ruwweg dubbele inferentiekost; de worker downloadt de
   gewichten bij eerste gebruik en herstart zijn streams bij een wissel),
   `minArea` (minimale objectgrootte, % van het beeldoppervlak — kleinere
   boxen worden volledig genegeerd: vallende sneeuw, insecten, een kat in
   de verte; standaard 0.3, 0 schakelt de poort uit) en `ignoreStatic`
   (standaard aan — een object moet tussen twee metingen BEWEGEN om te
   triggeren: minstens 1 % van de beelddiagonaal EN 12 % van de eigen
   boxdiagonaal — nachtelijk IR-flikkeren op een groot geparkeerd voertuig
    passeert nooit, een wandelende persoon wel; een voor het eerst gezien
    object wacht één meting om zijn beweging te tonen; een box die niet te
    beoordelen is (geen track-id door tracker-churn, of geen coördinaten)
    telt ook als statisch — alleen in de trackerloze modus blijven zulke
    boxen),
    plus een per-camera `excludeLabels`-lijst (labels waarvan de
       detecties worden weggegooid — de stream blijft live bekeken worden). `persist` (track-persistentie, seconden) is de sneeuwbui-demper: een track-id moet ZO LANG leven voordat een event opent — neerslagvlokken vallen snel, de bewegingsfilter kan ze niet tegenhouden, maar hun ids sterven na een monster of twee, een echte bezoeker blijft langer op het beeld; default 0 = uit, 2–3 s temt een sneeuwbui.
3. **ROI — interessegebied** (per camera, bewerkt op de live view): het
   kleine tonen/verbergen-knopje op de video opent een transparante overlay
   met de polygoon van het bewaakte gebied — het begint als het VOLLEDIGE
   BEELD (4 punten). Gebaren, geen tools: **sleep een punt om te
   verplaatsen**; **dubbelklik op het gebied voegt een punt toe** (de grens
   buigt daarheen — het gebied achter het nieuwe punt valt uit de
   polygoon); **dubbelklik op een punt verwijdert het**. Onder de video:
   **✕** zet terug naar volledig beeld, **✓** slaat de polygoon op bij de
   camera. Alleen detecties waarvan het MIDDELPUNT VAN DE BOX binnen de
   polygoon ligt worden überhaupt in de gaten gehouden — alles achter het
   hek bestaat voor deze camera simpelweg niet (de live view zelf blijft
   het volledige beeld).
4. **Opslagbestemmingen + retentie** — `retentionDays` (standaard 90)
   regelt elke bestemming; de worker ruimt dagelijks op:
   - **Google Drive** (standaard) — gekoppeld met dezelfde één-knop
     OAuth-flow als google_docs (popup-toestemming, ÉÉN gedeelde redirect
     URI, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` van het Env-scherm; zie
     [plugins/google_docs.md](google_docs.md)). Een optionele mapnaam /
     map-id pint de bestemmingsmap. Een geplakte service-account-JSON wordt
     nog steeds geaccepteerd als legacy-fallback.
   - **FTP** — host/gebruiker/wachtwoord/map.
   - **S3** — endpoint/regio/bucket/key/secret; werkt met AWS S3 en
     S3-compatibele services (MinIO, Backblaze, …). Optionele key
     `prefix`.
   - **Lokaal bufferen** (standaard AAN, `settings.bufferLocal`) — als een
     upload faalt, blijft de clip in het lokale mediavolume en probeert een
     tweeminutensweep opnieuw totdat de bestemming antwoordt; elke failure,
     recovery en retention-drop van een gebufferd bestand wordt als
     incident gemeld in de audit log. De admin-UI toont een hint "N bestanden
     gebufferd".
5. **Bestandsnaamgeving & transcode** — bestanden heten
   `<camera>-<date>-<firstDetection>.webm|.mp4|.webp` (eerste = object met
   de hoogste score), leesbaar uit de naam alleen al. Events worden
   opgenomen door een ffmpeg-kindproces in stream-copy-modus (Matroska) —
   dat houdt de eigen audiotrack van de camera vast (als de stream die
   heeft) en maakt de cliplengte exact het wandklokvenster van het bezoek.
   Vóór opslag wordt de opname opnieuw gecodeerd: eerste poging is
   **VP9 + Opus WebM** (wanneer dat echt kleiner uitvalt); lukt het
   hercoderen niet, dan wordt de clip opgeslagen als **H.264 + AAC MP4**, in
   elke browser af te spelen; lukt zelfs dat niet, dan houdt de clip de
   originele container van de camera — de opname wordt altijd bewaard,
   alleen het formaat wijkt. Detectie-snapshots zijn **WebP**, of **JPEG**
   als dat niet beschikbaar is.

### Model voor het opnemen van events

De opname dekt altijd het VOLLEDIGE bezoek af — van het verschijnen van het
object tot het verdwijnen — geen seconden-fragmenten: een korte afscherming
of bewegingsonscherpte hakt de opname niet midden in het bezoek om. Een te
korte bewegingsflits wordt niet opgeslagen. Een lang doorlopend bezoek
wordt nooit één eindloos bestand: zodra een clip de lengtelimiet bereikt
(~5 minuten), gaat een object dat op dat moment NOG beweegt verder in het
volgende clipje. Vlak na de (her)verbinding van de stream blijven
detecties een paar seconden stil terwijl de tracker stabiliseert —
verbindingsruis zou als beweging ogen. De clip wordt opgenomen met het eigen
geluid van de camera (als de stream die heeft) en begint bij de detectie,
niet ervoor.

## Detections-galerij & live view

- **Galerij** — clips/snapshots die via de core worden geserveerd als
  geauthenticeerde proxy; datumfilters + paginering (6 per pagina);
  **handmatig verwijderen**: een checkbox in de rechterbovenhoek van elke
  kaart selecteert één of meerdere detecties, naast de paginator verschijnt
  een Delete-knop die om bevestiging vraagt in een modal; bevestigde items
  verwijderen de clip + snapshot uit het mediavolume van de worker en
  laten hun event-rijen vallen — kopieën die al geüpload waren naar
  Drive/FTP/S3 blijven staan.
- **Opslagverbruik** — de pagina meldt het aantal bestanden, de mediagrootte
  en schijf gebruikt/vrij in GB (procenten tussen haakjes).
- **Live view** — per camera een MJPEG-stream, geproxied door de core
  (`/cameras/:id/stream.mjpg`, snapshots op `…/snap.jpg`).

## Media-opslag

Media leeft in het mediavolume van de worker (in het default-deployment
bind-mounted naar `server/data/media/`); credentials/configuratie leeft in
de centrale SQLite-db (rijen `plugin-cameras-*` via `ctx.sqlStore`),
alleen over het interne kanaal naar de worker gepusht.

## Agent-tool

`POST /api/v1/tools/cameras` (rol gebruiker):

| action | parameters | wat |
|---|---|---|
| `list` | — | camera's + worker-health |
| `events` | `camera?`, `from?`, `to?`, `page?`, `limit?` | recente detecties, nieuwste eerst; `from`/`to` als `YYYY-MM-DD` |

Elke detectie wordt ook **gepusht** naar de home event bus
(`notify: "Front door: person detected"` — telefoonpush via
[../hub.md](../hub.md)).
