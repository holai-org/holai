# esphome — provisioning urządzeń z przeglądarki

Wprowadzanie nowego sprzętu ESP do domu musi być możliwe **bez SSH ani
wiersza poleceń**: użytkownik buduje/flashuje swoją płytkę ESP i podłącza ją
jako pełnoprawne urządzenie — a urządzenie **samo zgłasza się do holai**
po HTTP. Plugin esphome jest wzorcowym przykładem pluginu niebędącego kodem
rdzenia i dostarczającego własną stronę administracyjną.

## Instalacja

- Wybierz plugin w instalatorze; strona administracyjna jest dostępna pod
  `#/pui/esphome` od razu.
- **Lokalna usługa kompilacji** (~+2 GB — lekki kontener `esphome-build`)
  kompiluje konfiguracje YAML do bezpośredniego flashowania z przeglądarki:

  ```sh
  docker compose --profile flash up -d
  ```

  Instalator oferuje ją przy wyborze esphome; bez niej przycisk
  „Compile & flash" pozostaje wyłączony. Alternatywa dla bare-metal:
  ustaw `ESPHOME_CMD` (ekran zmiennych Env) na zainstalowane lokalnie
  CLI esphome (`pip install esphome`).

## Co zawiera plugin

- **Predefiniowane konfiguracje** — gotowe do flashowania konfiguracje YAML dla
  popularnych ról holai (satelita głosowy, przekaźnik lampy, czujnik klimatu dla
  klasycznego ESP32 i dla ESP32-C3). Każdy preset
  ma nazwę, opis i kod YAML; presety są tylko do odczytu.
- **Strona biblioteki konfiguracji**:
  1. Wybierz konfigurację predefiniowaną (bądź własną) — zobacz kod + opis.
  2. **Edytuj** — otwieranie *predefiniowanej* konfiguracji do edycji zawsze tworzy
     **nową kopię** (własny wpis); *własne* konfiguracje są edytowane w miejscu.
  3. **Usuń** własne konfiguracje (presetów nie można usunąć).
  4. **Pobierz** YAML jako plik.
  5. **Zainstaluj na urządzeniu** — patrz niżej.
- Własne konfiguracje są przechowywane w centralnej **bazie** (wiersz
  `plugin-esphome-configs` przez `ctx.sqlStore`, przeżywają aktualizacje
  pluginu), nigdy wewnątrz folderu pluginu.

## Instalowanie na urządzeniu

UI pluginu pokazuje **dwa przyciski instalacji** na każdą konfigurację; oba
dbają o „minimalne działania użytkownika” — wszystko dzieje się w przeglądarce
z panelu:

| Przycisk | Wymaganie | Jak działa |
|--------|-------------|--------------|
| **Compile & flash** (domyślny) | lokalna usługa kompilacji (lub `ESPHOME_CMD`) | Plugin kompiluje **na serwerze**, serwuje artefakty z manifestem ESP Web Tools, a strona pokazuje natywnego kreatora flashowania |

web.esphome.io jest tu celowo NIE oferowana: ta usługa nie potrafi
kompilować konfiguracji YAML pluginu — flashuje tylko gotowe pliki .bin
z zewnętrznego dashboardu ESPHome.

Endpointy kompilacji (tylko admin): `POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (manifest ESP Web Tools),
`GET .../parts/:file` — artefakty są kopiowane do katalogu danych pluginu, więc
przeglądarka podczas flashowania rozmawia wyłącznie z rdzeniem.

## Telemetria — urządzenia zgłaszają się do holai po HTTP

Wypalone urządzenia czujnikowe/przekaźnikowe przesyłają odczyty prosto do
rdzenia — bez brokera, bez zewnętrznych usług: **holai czyta swoje
urządzenia**.

- YAML urządzenia niesie blok `http_request`, który co 60 s wysyła POST
  `{"device": "holai-climate", "temperatureC": 21.4, "humidityPercent": 44}`
  na `POST /api/v1/plugins/esphome/telemetry` (przekaźnik lampy przesyła
  `lightOn`, czujniki klimatu temperaturę + wilgotność).
- Wysyłka uwierzytelnia się **tokenem przyjmowania**: urządzenia wysyłają go w nagłówku
  `X-Ingest-Token`. Obie wartości trafiają do `secrets.yaml` przy kompilacji —
  `holai_core_url` (pełny adres przyjmowania, np. `http://192.168.1.10:8080/api/v1/plugins/esphome/telemetry`, wyznaczany automatycznie po adresie, z którego otwarty jest panel`) oraz
  `ingest_token`. Instalator wpisuje z góry adres LAN hosta do `HOLAI_LAN_URL`, dzięki czemu wyznaczanie działa też przy otwarciu panelu z samego serwera.
- Trasa jest publiczna (urządzenie nie może się logować) — jej ochroną jest
  token, porównywany w czasie stałym. Wygenerowanie go ponownie (↻ w oknie Sekrety) unieważnia stare tokeny: zaktualizuj `secrets.yaml` urządzeń.
- holai przechowuje ostatnie wartości plus ostatnie 48 próbek na urządzenie
  (flota ograniczona do 32 urządzeń — nowe wypycha to, które milczy najdłużej).
- Panel **„Urządzenia — odczyty na żywo”** na stronie wymienia każde
  zgłaszające się urządzenie z wartościami i plakietką „widziano” (zielona =
  widziane w ostatnich 5 min); urządzenia milczące tydzień znikają z listy automatycznie.
- **Asystent czyta urządzenia**: narzędzie esphome zyskało akcję `readings`
  — zapytaj „jaka jest temperatura na holai-climate”, a agent odpowie
  z przesłanych wartości.
- Presety czujnika klimatu dla klasycznego ESP32 i dla ESP32-C3 dzielą ten
  sam przepływ — wybierz wariant pasujący do twojej płytki (zły `board:`
  daje firmware, którego kreator flashowania odmówi wgrania na prawdziwy
  układ).

## Wykresy — historia każdego odczytu

Każda przesyłka zapisuje się jako pomiar historii (retencja około roku),
więc i strona pluginu, i panel klienta rysują, jak wartość zmieniała się w
czasie:

- Na **stronie pluginu** kliknij 📊 przy urządzeniu: okno wykresu pokaże
  dowolny odczyt z 7 dni / miesiąca / 3 / 6 / 12 miesięcy lub własnych dat,
  z automatycznym albo stałym interwałem agregacji, podpowiedziami przy
  najechaniu i średnią/min/maks. Odczyt wybiera się z listy.
- **Widżet panelu** rysuje sparkline dla każdego odczytu; w jego � wybiera
  się okres wykresu (24 h / 7 d / 30 d) oraz pokazywane odczyty.
- Pomiarami są same przesyłki: urządzenie przesyłające co minutę daje
  rozdzielczość minutową, urządzenie w głębokim śnie — punkt na cykl (braki
  są prawdziwe). Historia gromadzi się od pojawienia się tej funkcji.

## Głęboki sen dla urządzeń bateryjnych

Sensor na baterii nie musi być cały czas online: włącz **„Oszczędzanie
baterii — głęboki sen”** w oknie sekretów konfiguracji, a urządzenie zyje
innym cyklem — obudzić się, odczytać czujniki, wysłać raz do holai i spać
wybraną liczbę minut (domyślnie 5). Śpiący ESP32 pobiera mikroamper zamiast
~80 mA — bateria żyje tygodniami zamiast godzin.

- Przepisanie dzieje się **w czasie kompilacji** — YAML w edytorze zostaje
  nietknięty. Czujniki wolniejsze niż ~30-sekundowe okno czuwania są
  przyspieszane do 15 s, wysyłka wykonuje się raz na przebudzenie, a okno
  zawsze kończy się `deep_sleep.enter` (brak Wi-Fi → urządzenie śpi, zamiast
  zużywać baterię).
- Panel urządzeń i widżet pozostają uczciwe: kropka śpiocha zostaje zielona
  między jego (normalnymi) wielominutowymi przerwami, a asystent wspominata
  ten rytm, zamiast zgłaszać zniknięcie urządzenia.
- Nie dla wszystkiego: satelita głosowy streamuje dźwięk na żywo, a światło
  przekaźnikowe musi czuwać, by reagować — okno ukrywa opcję, a serwer
  odrzuca patch (HTTP 400).
- Patch wzmacnia też **Wi-Fi na czas cyklu wybudzenia**: czeka na sieć do
  2 minut (punkt dostępowy może odrzucać pierwsze szybkie ponowne
  uwierzytelnienia z `Auth Expired`), ustawia `power_save_mode` na
  `none` oraz `fast_connect` (dane połączenia mieszkają w pamięci RTC —
  wybudzenie pomija skanowanie i sondowanie; gdy szybkie połączenie
  zawiedzie, i tak następuje skan) i zrywa skojarzenie czysto przed snem:
  przy cichym wyłączeniu punkt dostępowy trzyma nieaktualny wpis klienta
  i następne uwierzytelnienie jest odrzucane.
- **Ponowne wgrywanie**: urządzenie czuwa ~2 min w każdym cyklu — złap okno
  albo przytrzymaj przycisk BOOT przy podłączaniu USB (zawsze działa).

Asystent rozumie **aliasy**: w panelu urządzeń kliknij ✏ przy urządzeniu i
dodaj aliasy w dowolnym języku (np. „kotłownia" dla
boiler-room-temprature). Pytania z aliasem — także z odmianą — trafiają do
urządzenia; polecenia wyłączania zostają przy narzędziach przełączania.
Alias staje się też nazwą wyświetlaną w panelu i na widżecie.

## Widżet na panelu klienta

Każde urządzenie, które przesłało odczyty, pojawia się jako kafelek na
głównym panelu **aplikacji klienckiej holai**: karta pokazuje nazwę
urządzenia, żywą kropkę (zielona = widziane w ciągu ostatnich 5 min), wszystkie
bieżące odczyty z jednostkami i sparkline z ostatnich ~48 minut (48
pomiarów, po jednym na minutę). Kafelek pojawia się na panelu automatycznie, gdy tylko urządzenie zacznie
przesyłać dane; jeśli go usunięto, dodaj ponownie z menu
**„Dodaj widżet”** — każde urządzenie ma własną kartę. Przycisk ⚙ na kafelku wybiera,
które odczyty pokazywać; język podąża za językiem aplikacji klienta.

## Zakres i bezpieczeństwo

- Plugin nigdy sam nie rozmawia z prawdziwym urządzeniem; **przeglądarką** jest
  flasher (Web Serial). Jedynym wejściem po stronie serwera jest przyjęcie
  telemetrii, chronione tokenem przyjmowania (porównanie w czasie stałym).
- Trasy zapisu/usunięcia konfiguracji wymagają `admin`; część narzędzia głosowego
  może tylko czytać (agent odpowiada „które konfiguracje urządzeń mamy” i czyta
  przesłane odczyty).
