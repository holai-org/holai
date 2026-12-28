# cameras — detekcja obiektów RTSP

Kilka kamer IP łączy się po RTSP; dedykowany kontener detekcji ogląda
strumienie, wykrywa obiekty (YOLO), zapisuje klipy/zrzuty w skonfigurowanych
miejscach i wypycha powiadomienia na telefon.

Jeden plugin, jedno narzędzie: `cameras` (enum `action` w manifeście).

## Instalacja

- Sam plugin przychodzi z rdzeniem; **kontener detekcji** to usługa opt-in `server/cameras-worker/` (ffmpeg/OpenCV + YOLO):

  ```sh
  docker compose --profile cameras up -d --build
  ```

- Instalator oferuje profil automatycznie, gdy wybrano camery.
- Domyślnie CPU; **GPU** (linie rezerwacji GPU w compose, przez plik
  override GPU) i **Google Coral USB** (blok urządzenia `/dev/bus/usb` +
  model `CAMERAS_MODEL=…_edgetpu.tflite`) są opcjonalne. Runtime EdgeTPU
  NIE jest preinstalowany (Google usunął repo pakietów) — sam dostarcz deb
  libedgetpu; patrz notka w `server/cameras-worker/Dockerfile`.
- Model (`CAMERAS_MODEL`, domyślnie `yolov8n.pt`) pobiera się przy
  pierwszym starcie workera.

Plugin *sprawdza* workera (zdrowie w UI statusu) i *zarządza* nim w
czasie pracy: każda zmiana konfiguracji jest PUSHOWANA do żywego workera (kamery
pojawiają się/znikają bez restartu). Czego nie może zrobić z własnego kontenera, to sama budowa dockera — endpoint statusu raportuje dokładnie
tę instrukcję.
Ten sam push wykonuje sie tez przy STARCIE RDZENIA (reconcile warm-up): po
restarcie kontener detektora wstaje pusty, a zapisana konfiguracja jest
nakladana automatycznie — nie trzeba otwierac strony.

## Konfiguracja kamer (strona administracyjna `#/pui/cameras`)

Wszystkie poświadczenia są wprowadzane z panelu administracyjnego, nigdy w kodzie:

1. **Kamery** — CRUD z nazwą, RTSP URL
   (`rtsp://user:pass@host:554/...`), przełącznikiem włączenia.
   Każda kamera ma żywy wskaźnik stanu: kamera, która przestała odpowiadać, pokazuje czerwone **offline**, licznik transmisji w nagłówku zlicza kamery, z którymi detektor jest NAPRAWDĘ połączony (nie tylko te, z którymi próbuje), a widok na żywo pokazuje kartę „brak łączności” zamiast zamarzniętej ostatniej klatki. Gdy kamera pozostaje nieosiągalna 5 minut, na telefony trafia JEDNO powiadomienie (i kolejne, gdy wróci) — krótkie przerwy jak restart kamery pozostają ciche. Powiadomienie trafia na pasek powiadomień telefonu, nie tylko do feedu aplikacji.
   nazwę kamery zmienia się w miejscu: kliknij nazwę, edytuj, ✓ zapisuje / ✕ (lub Esc) anuluje.
2. **Ustawienia detekcji** — `precision` (minimalny wynik detekcji %, domyślnie 25),
   `detectionTime` (min sekund na ekranie, domyślnie 0), **model detekcji**
   (`yolov8n.pt` — szybki, domyślny; `yolov8s.pt` — dokładniejszy, mniej
   więcej dwukrotny koszt inferencji; worker pobiera wagi przy pierwszym
   użyciu i restartuje swoje strumienie przy przełączeniu), `minArea`
   (minimalny rozmiar obiektu, % powierzchni klatki — mniejsze ramki są
   całkowicie ignorowane: padający śnieg, owady, kot w oddali; domyślnie
   0.3, 0 wyłącza filtr) i `ignoreStatic` (domyślnie włączone — obiekt musi
   RUSZAĆ SIĘ między dwoma pomiarami, żeby zadziałać: co najmniej 1 %
   przekątnej klatki ORAZ 12 % własnej przekątnej ramki — nocne drganie IR
   na dużym zaparkowanym pojeździe nigdy nie przechodzi, a idący człowiek
    tak; obiekt widziany po raz pierwszy czeka jeden pomiar, żeby pokazać
    ruch; ramka, której nie da się ocenić (brak id śladu przez zrywy trackera
    albo brak współrzędnych), też liczy się jako statyczna — dopiero w trybie
    bez trackera takie ramki zostają), plus per kamera
   lista `excludeLabels` (etykiety, których detekcje są odrzucane przy przechowywaniu —
       strumień nadal jest oglądany na żywo). `persist` (trwalosc sladu, sekundy) to hamulec na sniezycy: id sladu musi PRZEZYC tyle, zanim otworzy sie zdarzenie — platki opadow spadaja szybko, bramka ruchu ich nie powstrzyma, ale ich id umieraja po probie-dwie, prawdziwy gosc zostaje na ekranie dluzej; domyslnie 0 = wyl, 2–3 s okieznaja sniezycy.
3. **ROI — obszar zainteresowania** (per kamera, edytowany na podglądzie na
   żywo): mały przycisk pokazywania/ukrywania na wideo otwiera przezroczysty
   overlay z wielokątem obserwowanego obszaru — na starcie to PEŁNA KLATKA
   (4 punkty). Gesty, bez narzędzi: **przeciągnij punkt, aby go
   przenieść**; **dwuklik na obszarze dodaje punkt** (granica wygina się
   tam — obszar za nowym punktem wypada z wielokąta); **dwuklik na punkcie
   usuwa go**. Pod wideo: **✕** przywraca pełną klatkę, **✓** zapisuje
   wielokąt wraz z kamerą. Obserwowane w ogóle są tylko te detekcje,
   których ŚRODEK RAMKI leży w wielokącie — wszystko za ogrodzeniem dla
   tej kamery po prostu nie istnieje (sam podgląd na żywo pozostaje pełną
   klatką).
4. **Miejsca przechowywania + retencja** — `retentionDays` (domyślnie 90)
   rządzi każdym miejscem; worker oczyszcza codziennie:
   - **Google Drive** (domyślnie) — podłączany tym samym OAuth
     przepływem jednym przyciskiem co google_docs (zgoda w popupie, JEDEN wspólny redirect URI,
     `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` z ekranu Env; patrz
     [plugins/google_docs.md](google_docs.md)). Opcjonalna nazwa folderu /
     id folderu przypina miejsce. Wklejony JSON service-account jest nadal
     przyjmowany jako awaryjny legacy.
   - **FTP** — host/użytkownik/hasło/katalog.
   - **S3** — endpoint/region/bucket/key/secret; działa z AWS S3 i usługami
     kompatybilnymi z S3 (MinIO, Backblaze, …). Opcjonalny klucz `prefix`.
   - **Buforowanie lokalne** (domyślnie WŁĄCZONE, `settings.bufferLocal`) — gdy
     upload zawiedzie, klip zostaje na lokalnym wolumenie mediów i zamiatanie co 2 minuty
     ponawia próbę, aż miejsce odpowie; każda awaria, odzyskanie i wyrzucenie
     spod retencji pliku z bufora jest raportowane do dziennika audytu jako
     incydent. UI administracyjne pokazuje podpowiedź „N files buffered”.
5. **Nazywanie plików i transkodowanie** — pliki nazywają się
   `<camera>-<date>-<firstDetection>.webm|.mp4|.webp` (pierwsza = obiekt z
   najwyższym wynikiem), czytelne z samej nazwy. Zdarzenia nagrywa proces
   potomny ffmpeg w trybie stream-copy (Matroska) — zachowuje to własną
   ścieżkę audio kamery (jeśli strumień ją ma) i daje długość klipu
   dokładnie równą oknu wizyty w czasie rzeczywistym. Przed przechowywaniem nagranie jest ponownie kodowane: pierwsza próba to
   **VP9 + Opus WebM** (gdy kodowanie faktycznie daje mniejszy plik); jeśli
   się nie uda, klip zapisywany jest jako **H.264 + AAC MP4**, odtwarzalny w
   każdej przeglądarce; a gdy i to zawiedzie, klip zostaje w oryginalnym
   kontenerze kamery takim, jakim jest — nagranie jest zawsze zapisywane,
   zmienia się tylko format. Zrzuty detekcji to **WebP**, a gdy jest
   niedostępny — **JPEG**.

### Model nagrywania zdarzeń

Nagranie zawsze obejmuje PEŁNĄ wizytę obiektu — od pojawienia się do
zniku — nie sekundowe fragmenty: krótkie zasłonięcie czy rozmycie nie
utnie nagrania w połowie wizyty. Zbyt krótka błysk ruchu nie jest
zapisywana. Długa ciągła wizyta nie staje się jednym nieskończonym plikiem:
gdy klip osiąga limit długości (~5 minut), obiekt wciąż poruszający się w
tym momencie kontynuuje w następnym klipie. Zaraz po (ponownym) podłączeniu
strumienia detekcje na kilka sekund śpią, aż tracker się ustabilizuje —
szumy połączenia wyglądałyby jak ruch. Klip jest nagrywany z dźwiękiem
kamery (jeśli strumień go ma) i zaczyna się w momencie detekcji, nie przed
nią.

## Galeria detekcji i podgląd na żywo

- **Galeria** — klipy/zrzuty serwowane przez rdzeń jako uwierzytelnione
  proxy; filtry dat + stronicowanie (6 na stronę); **ręczne usuwanie**: checkbox
  w prawym górnym rogu każdej karty zaznacza jedną lub kilka
  detekcji, obok paginatora pojawia się przycisk Delete i prosi o
  potwierdzenie w modalu; potwierdzone pozycje usuwają klip + zrzut
  z wolumenu mediów workera i zrzucają ich wiersze zdarzeń — kopie już
  uploadowane do Drive/FTP/S3 pozostają.
- **Zużycie miejsca** — strona raportuje liczbę plików, rozmiar mediów i
  dysk zajęty/wolny w GB (procenty w nawiasach).
- **Podgląd na żywo** — per kamera strumień MJPEG proxy'owany przez rdzeń
  (`/cameras/:id/stream.mjpg`, zrzuty pod `…/snap.jpg`).

## Przechowywanie mediów

Media żyją w wolumenie mediów workera (we wdrożeniu domyślnym
bind-mountowanym do `server/data/media/`); poświadczenia/konfiguracja żyją
w centralnej bazie SQLite (wiersze `plugin-cameras-*` przez `ctx.sqlStore`),
pushowane do workera wyłącznie wewnętrznym kanałem.

## Narzędzie agenta

`POST /api/v1/tools/cameras` (rola user):

| action | params | co |
|---|---|---|
| `list` | — | kamery + zdrowie workera |
| `events` | `camera?`, `from?`, `to?`, `page?`, `limit?` | ostatnie detekcje, od najnowszych; `from`/`to` jako `YYYY-MM-DD` |

Każda detekcja jest też **pushowana** na magistralę zdarzeń domu
(`notify: "Front door: person detected"` — push na telefon przez
[hub.md](../hub.md)).
