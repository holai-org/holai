# zwave — urządzenia Z-Wave przez Z-Wave JS UI

Gotowy plugin podłączający **urządzenia Z-Wave** (światła, gniazdka,
łączniki ścienne, rolety/żaluzje, wentylatory, termostaty, zamki, syreny
i każdy sensor, którego odpyta kontroler) do holai. Mózgiem integracji
jest **[Z-Wave JS UI](https://zwave-js.github.io/zwave-js-ui/)** (standardowa
brama Z-Wave): rozmawia z kontrolerem USB i publikuje wszystko do
**brokera MQTT**; plugin mówi z tym brokerem wg oficjalnego API topików
(`<prefix>/<węzeł>/…/set` do zapisu wartości, API bramy
`getNodes`/`startInclusion`/sceny, `<węzeł>/status` dla dostępności,
`<węzeł>/nodeinfo` dla szczegółów). W środku: cache urządzeń z odpowiedzi
`getNodes`, stany na żywo przez subskrypcję, mapper komend, wywoływanie
scen, zarządzanie inkluzją, odpytywanie stanu i 5-minutowa historia.

| | |
|---|---|
| Narzędzie | `zwave` (rola `kid`; scope'y `devices:zwave:read` / `devices:zwave:write`) |
| Dashboard | Siatka urządzeń z przełącznikami/suwakami/czujnikami, przemianowanie, przycisk inkluzji, sceny, wykresy historii, karty-widżety |
| Ustawienia | URL brokera MQTT, temat bazowy, nazwa bramy, login/hasło |
| Stan | wiersze bazy `plugin-zwave-*` (`config`, `aliases`, `hist-…`) — żadnych plików na dysku |
| Usługi zewnętrzne | **Broker MQTT** (plugin niesie sidecar mosquitto) + **Z-Wave JS UI** (sidecar, potrzebuje podpiętego kontrolera USB) — bez nich degradują z podpowiedziami |

## Jeden dom, jeden broker

To integracja **na poziomie domu**: wszystkie urządzenia sieci Z-Wave
są widoczne dla każdego, kto przejdzie bramkę roli/scope'a. Nazwy
urządzeń to te, które nadałeś im w bramie (przycisk przemianowania
zapisuje lokalny alias, po którym dopasowuje asystent głosowy, bez
dotykania kontrolera).

## Jak to działa

- **Konfig: `url` / `base` / `name` / `username` / `password`** leżą w
  `ctx.sqlStore`; zmienne środowiskowe `ZWAVE_MQTT_URL`,
  `ZWAVE_MQTT_BASE`, `ZWAVE_MQTT_NAME`, `ZWAVE_MQTT_USERNAME`,
  `ZWAVE_MQTT_PASSWORD` działają jako wartości domyślne (baza wygrywa).
  Domyślny URL to `mqtt://mosquitto:1883` (fabryczny sidecar), domyślny
  temat bazowy `zwave`, domyślna nazwa bramy `zwave-js-ui` (pole „name”
  ustawień MQTT bramy).
- **Jedno połączenie MQTT** jest subskrybowane na `<baza>/#`. Lista
  urządzeń przychodzi z **wywołania API `getNodes` bramy** (nazwy,
  pokoje, dane produktu i każdy valueId z jego możliwościami);
  retained-topiki wartości napełniają cache stanów na żywo, więc odczyty
  nie chodzą po sieci, a głos odpowiada natychmiast. Topiki `…/status`
  niosą flagę gotowy/martwy, `…/nodeinfo` wlewa przemianowania i zmiany
  produktu.
- **Tryby topików**: brama publikuje wartości albo jako
  `<pokój>/<nazwa>/<Klasa>/endpoint_N/<Właściwość>` (tryb named), albo
  `<pokój>/<id>/<cc>/<endpoint>/<property>` (tryb valueId), plus formy
  pokój-nazwa sklejone myślnikiem dla status/nodeinfo. Plugin rejestruje
  wszystkie formy per węzeł z odpowiedzi `getNodes` i atrybutuje każdy
  przychodzący topik dokładnie — rejestr licznika rejestruje się pod
  oboma swoimi kluczami, wielogniazdkowy łącznik pod endpointami.
- **Sterowanie** publikuje `{"value": …}` do topiku wartości + `/set`:
  `targetValue` `true/false` (łączniki binarne), poziomy `0–99` (ściszacze:
  on/off pędzi na maksimum/minimum), `targetColor` `"#rrggbb"`
  (przeliczony z mówionego HSV), `setpoint` w °C (termostaty, przycięte
  do zakresu wartości), `mode` po etykiecie stanu, `targetMode`
  `true/false` (zamki). Urządzenia wielogniazdkowe przyjmują numer
  gniazdka → endpoint. Po publikacji plugin czeka (do ~3 s) na echo
  zgłoszonej wartości (`currentValue`) — urządzenia Z-Wave zgłaszają
  asynchronicznie, więc zapis jest potwierdzany przed odpowiedzią.
- **Dostępność**: węzły ze zgłaszaniem statusu pokazują realny stan
  online; bez niego liczą się jako online (plugin nigdy nie wymyśla
  „offline”).
- **Inkluzja**: `permit` rozpoczyna inkluzję (API `startInclusion`) i
  sam ją zamyka po oknie (10–300 s, domyślnie 60); strona admina pokazuje
  odliczanie. Bezpieczne (S2) urządzenia potwierdzają klucz w frontendzie
  bramy; samo parowanie to przycisk na urządzeniu.
- **Pętla odświeżania**: co 60 s plugin pilnuje połączenia MQTT (klient
  łączy się ponownie sam) i po ponownym połączeniu na nowo ładuje listę
  węzłów; co 5 minut świeże odczyty liczbowe wszystkich urządzeń
  trafiają do historii; codziennie porządkowanie po 370 dniach. Wszystko,
  co zmienił holai, publikuje `zwave.device` do magistrali zdarzeń.

## Instalacja

1. **Zainstaluj plugin** (folder `server/plugins/zwave/`; zrestartuj
   rdzeń, żeby loader go podjął). Plugin niesie opcjonalny plik compose
   sidecarów (`docker-compose.yml`) z **mosquitto + zwave-js-ui**;
   instalator wtapia go w główny stack. Z-Wave JS UI potrzebuje
   **kontrolera USB**: popraw mapowanie `devices:` w serwisie (stabilna
   ścieżka `/dev/serial/by-id/…` twojego dongla, zmapowana na
   `/dev/zwave`) i uruchom: `docker compose up -d mosquitto zwave-js-ui`.
2. **Wstępna konfiguracja w frontendzie bramy** (port `8091` w
   kontenerze, opublikowany na `127.0.0.1:8098`): Ustawienia → Z-Wave →
   Serial Port `/dev/zwave`; potem Ustawienia → MQTT: włącz bramę, URL
   brokera `mqtt://mosquitto:1883`, prefiks topików `zwave` (temat
   bazowy pluginu domyślnie). Ta jednorazowa konfiguracja dzieje się we
   własnym interfejsie bramy — konfiguracji przez zmienne środowiskowe
   tam nie ma.
3. **Dodaj urządzenia do sieci** (frontend bramy → „Add node”/inkluzja,
   albo przycisk **Otwórz sieć** na stronie pluginu → przycisk parowania
   na urządzeniu) i nadaj im **nazwy-pokoje** („światło w kuchni”).
4. **Skonfiguruj plugin** na jego stronie: URL brokera (wewnątrz sieci
   compose `mqtt://mosquitto:1883` jest już właściwy), temat bazowy,
   nazwa bramy (ta z ustawień MQTT bramy) i opcjonalne dane logowania
   brokera; naciśnij **Test**.
5. Bez dostępnego brokera wszystko degraduje do zrozumiałych podpowiedzi
   z dokładnie brakującym krokiem, zamiast padać.

Uruchomienie Z-Wave JS UI gdzie indziej (Raspberry Pi, addon Z-Wave JS
w Home Assistant z własną bramą MQTT, …) równie dobrze pasuje — plugin
potrzebuje tylko URL brokera, tematu bazowego i nazwy bramy.

## Strona admina (`#/pui/zwave`)

- **Połączenie** — URL brokera, temat bazowy, nazwa bramy,
  login/hasło (hasło write-only), **Test** (łączy się, ładuje listę
  węzłów i liczy urządzenia), **Usuń**.
- **Dodaj nowe urządzenia** — przycisk inkluzji z licznikiem: otwiera
  sieć na 60 s (lub wybrany czas), zamyka się sam; bezpieczne urządzenia
  potwierdzają klucz w frontendzie bramy.
- **Urządzenia** — siatka kart (pole filtra + „pokazuj offline”): prawdziwy
  przełącznik on/off dla każdego przełączalnego urządzenia (w tym
  gniazdka urządzeń wielogniazdkowych), suwak jasności na ściszaczach,
  pozycja rolety + otwórz/zamknij, zamek, ±1° termostat, żywe odczyty
  (temperatura, wilgotność, moc, energia, natężenie światła, ciśnienie,
  bateria, …) liniami w karcie, widok szczegółów właściwości per
  urządzenie i globalne odświeżenie; auto-odświeżanie co 15 s. Klik na
  nazwie karty przemianowuje urządzenie (✓ zapisuje lokalny alias,
  ✕/Esc anuluje; puste przywraca nazwę bramy) — po aliasie szukają
  asystent i wyszukiwanie. Ikona wykresu otwiera **historię** (niżej).
- **Sceny** — każda scena zapisana w bramie z przyciskiem uruchomienia.

## Historia i wykresy

Co **5 minut** plugin próbkowane świeże liczbowe właściwości każdego
urządzenia do wspólnej bazy — po wierszu na urządzenie i dzień,
porządkowane po **370 dniach** (rok wykresów). Ikona wykresu otwiera
okno dla urządzenia: dowolna liczbowość jako seria, gotowe okresy
(7 d / 30 d / 3 / 6 / 12 miesięcy) albo własny zakres, automatyczne lub
stałe kubełkowanie. Dla `power` wykres integruje kubełki w energię
(suma okresu w `kWh`, przerywana linia narastająca); dla liczników
(`energy`, już w kWh) sumuje delty przez resety licznika; dla zwykłych
czujników pokazuje uśrednioną serię z min/avg/max.

Routing historii: `GET /device/:id/history?from=&to=&bucket=&code=`.

## Narzędzie `zwave`

`POST /api/v1/tools/zwave` (role `user+`; goście nie mogą — jak w
pozostałych scope'ach urządzeń holai, tokeny kid potrzebują granta
scope'a od admina):

| action | argumenty | co robi |
|---|---|---|
| `devices` | opc. `query` | lista urządzeń z typem, stanem online i ostatnim stanem (z filtrem po nazwie) |
| `value` | `device`, opc. `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | czyta odczyty czujników urządzenia i odpowiada słowami — pytania „jaka temperatura w kuchni?”; odczyty mówione w realnych jednostkach (°C/%, lx, hPa, V/A/W/kWh — Z-Wave podaje realne jednostki, bez przeliczania). Klasyfikacja po jednostce: rejestr watów licznika to `power`, rejestr kWh to `energy` |
| `control` | `device`, `command`, opc. `value`, `outlet` | przełącza urządzenie po (rozmyto dopasowanej) nazwie: `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `position` (0–100, rolety), `speed` (`low`/`medium`/`high` albo procenty), `temp` (°C, termostat), `mode` (po etykiecie: heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | pełne szczegóły urządzenia włącznie z surową listą valueId (`dpCodes`: właściwość, klasa komendy, endpoint, jednostka, odczyt/zapis) |
| `scenes` | — | sceny zapisane w bramie |
| `trigger` | `sceneId` | przywołuje scenę (po id albo nazwie) |
| `permit` | opc. `value` (sekundy, domyślnie 60) | otwiera sieć dla nowych urządzeń (tylko admin) |
| `dp` | `device`, `dpCode`, `dpValue`, opc. `outlet` | surowy zapis właściwości `{"<dpCode>": <dpValue>}` dla nieobjętych urządzeń (tylko admin) |

Typowy bieg agenta: `devices {query:"sypialnia"}` → `control
{device:"światło w sypialni", command:"off"}`. Niejednoznaczne nazwy
zwracają w błędzie najbliższe nazwy urządzeń, żeby dopowiedzenie
głosowe działało. Dla pytań o czujniki wystarczy `value
{device:"kuchnia"}` — tekst odpowiedzi to to, co wypowiada asystent.

## Routy (backend strony pluginu)

| Metoda/Ścieżka | Rola | Co |
|---|---|---|
| `GET /api/v1/plugins/zwave/config` | admin | zamaskowana konfiguracja + stan połączenia + wersja bramy |
| `PUT /api/v1/plugins/zwave/config` | admin | zapis `{url, base, name, username, password}` — puste `password` zachowuje stare; ponowne łączenie |
| `DELETE /api/v1/plugins/zwave/config` | admin | usunięcie zapisanej konfiguracji |
| `GET /api/v1/plugins/zwave/test` | admin | sonda połączenia: liczba węzłów + nazwa klienta bramy + wersja |
| `GET /api/v1/plugins/zwave/devices` | user | lista urządzeń z ostatnim stanem |
| `GET /api/v1/plugins/zwave/device/:id` | user | szczegóły włącznie z surową listą valueId |
| `GET /api/v1/plugins/zwave/device/:id/history` | user | serie wykresów |
| `POST /api/v1/plugins/zwave/control` | user | sterowanie przez mapper `{device, command, value?, outlet?}` |
| `PUT /api/v1/plugins/zwave/device/:id/name` | user | zapis/usunięcie lokalnego aliasu |
| `POST /api/v1/plugins/zwave/refresh` | user | ponowne połączenie klienta MQTT i ponowne pobranie listy węzłów |
| `POST /api/v1/plugins/zwave/permit` | admin | `{seconds?}` otwarcie okna inkluzji |
| `GET /api/v1/plugins/zwave/scenes` | user | sceny bramy |
| `POST /api/v1/plugins/zwave/trigger` | user | `{sceneId}` uruchomienie sceny (publikuje `zwave.scene`) |
| `POST /api/v1/plugins/zwave/device/:id/commands` | admin | surowy zapis `{property, value, endpoint?}` |

## Testowanie

`server/tests/zwave.js` działa w pełni offline przeciw **udawanemu
klientowi MQTT**, który gra rolę bramy (odpowiada na każde wywołanie
`api/<name>/set`): `node tests/zwave.js`. Sprawdza routing topików w
obu trybach bramy (named/valueId, z pokojem i bez, rejestry licznika po
kluczach właściwości, node status/nodeinfo, filtrowanie echa), mapowanie
komend dla ściszaczy/łączników/gniazdek/rolet/wentylatorów/termostatów/
zamków (włącznie z HSV→RGB i przycinaniem zakresów), rozmyte dopasowanie
nazw z podpowiedziami, sformułowania `value` (wielojęzyczne listy słów,
klasyfikacja po jednostkach, en/ru), wywoływanie scen przez API bramy,
inkluzję (tylko admin, okno z ograniczeniem), routy konfiguracji
(maskowane hasło, write-only), próbkowanie + agregację historii i rout
wykresu oraz kontrolę ról.

## Rozwiązywanie problemów

- **`MQTT broker unreachable`** — zły URL albo mosquitto nie działa:
  `docker compose up -d mosquitto`. Wewnątrz sieci compose broker jest
  osiągalny jako `mosquitto:1883`, nie `localhost`.
- **`the gateway did not answer the getNodes API call`** — brama MQTT
  nie jest włączona w Z-Wave JS UI (Ustawienia → MQTT) albo jej prefiks
  topików nie zgadza się z tematem bazowym pluginu. Przycisk Test powie
  dokładnie, którą stronę naprawić.
- **Test OK, ale brak urządzeń** — kontroler nie ma jeszcze dodanych
  węzłów albo lista jest stara: naciśnij **Odśwież** (ponowne łączenie i
  powtórny `getNodes`).
- **Urządzenie odpowiada „command not available”** — jego valueId nie
  mają zapisywalnego dopasowania (np. czysty czujnik): akcja `dp` zapisze
  każdą surową właściwość, którą brama przyjmie.
- **Urządzenie offline zaraz po dodaniu** — urządzenia bateryjne śpią;
  zgłaszanie statusu idzie za statusem węzła w bramie. Bez topiku
  statusu plugin liczy urządzenia jako online.
- **Inkluzja nie znajduje urządzenia** — okno jest krótkie: wciśnij
  przycisk parowania, dopóki widoczny jest licznik; bezpieczne (S2)
  urządzenia potwierdzają klucz w frontendzie bramy.
- **Sceny puste** — w bramie nie ma jeszcze zapisanych scen (utwórz je w
  jej frontendzie).
- **Nowe urządzenia się nie pojawiają** — lista węzłów pochodzi z
  `getNodes`: naciśnij **Odśwież** albo poczekaj na kolejny tik warmupu.
