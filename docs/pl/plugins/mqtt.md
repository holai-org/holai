# mqtt — urządzenia przez brokera MQTT

Gotowy plugin, który podłącza do holai **dowolne urządzenia MQTT** (DIY
światła, gniazdka, rolety, wentylatory, termostaty, zamki, czujniki i
liczniki, których firmware już mówi po MQTT). Bez bramki pośredniej:
sam plugin jest klientem MQTT — subskrybuje cały broker, trzyma żywy
stan urządzeń z **rejestru urządzeń**, zamienia polecenia głosowe na
publikowane payloady i przy okazji wykrywa nowe tematy urządzeń. W
środku: mapper poleceń z odczytami w realnych jednostkach, śledzenie
dostępności, odpytywanie stanu i 5-minutowa historia.

| | |
|---|---|
| Narzędzie | `mqtt` (rola `kid`; scope'y `devices:mqtt:read` / `devices:mqtt:write`) |
| Dashboard | Edytor rejestru, panel odkrytych tematów, siatka urządzeń z przełącznikami/suwakami/czujnikami, zmiana nazwy, wykresy historii, widgety runtime |
| Ustawienia | URL brokera MQTT, użytkownik/hasło |
| Stan | wiersze db `plugin-mqtt-*` (`config`, `devices`, `aliases`, `hist-…`) — żadnych plików na dysku |
| Usługi zewnętrzne | **Broker MQTT** (plugin dołącza sidecar `mosquitto`) — degraduje z podpowiedziami, gdy go brak |

## Jeden dom, jeden broker

To **integracja poziomu całego domu**: każde zarejestrowane urządzenie
widzi każdy, kto przejdzie bramkę roli/scope'u narzędzia. Nazwy urządzeń
są takie, jakie nadałeś im w rejestrze (przycisk zmiany nazwy zapisuje
lokalny alias, po którym dopasowuje asystent głosowy — broker przy tym
nie jest ruszany).

## Jak to działa

- **Rejestr zamiast bramki.** „Goły” broker niczego nie anonsuje, więc
  lista urządzeń mieszka w db (`plugin-mqtt-devices`). Każdy wpis
  opisuje jedno urządzenie:
  - `name` — jak nazywacie je ty i asystent;
  - `stateTopic` — gdzie urządzenie publikuje stan (wymagany);
  - `commandTopic` — dokąd publikowane są polecenia (opcjonalny —
    czujnik tylko do odczytu go nie potrzebuje);
  - `availTopic` — opcjonalny temat dostępności
    (`online`/`offline`, tekstem lub `{"state":…}`);
  - `format` — `json` (domyślnie; gołe `true`/`false`/liczba też
    działa i trafia do klucza stanu) albo `plain` (tekst/liczba);
  - `keys` — nadpisanie kluczy JSON (`state`, `brightness`,
    `position`, `color`, `color_temp`, `setpoint` — domyślnie proste
    nazwy, setpoint domyślnie `target_temperature`);
  - `onPayload` / `offPayload` — własne payloady ON/OFF dla urządzeń
    `plain` (domyślnie `ON`/`OFF`);
  - `brightnessMax` — skala jasności urządzenia (domyślnie 255;
    dla urządzeń procentowych ustaw 100);
  - `colorTempRange` — opcjonalny zakres miredów `[min, max]`
    (domyślnie 153–500, gdy widziane wartości to miredy; przy
    procentowych wartości procent przechodzą bez zmian).
- **Jedno połączenie MQTT** subskrybuje `#` (wewnętrzne tematy brokera
  `$SYS…` są ignorowane). Każda wiadomość na state-topicie
  zarejestrowanego urządzenia jest parsowana i scalana z żywym stanem w
  pamięci — odczyty nie chodzą po sieci, odpowiedzi głosowe są
  natychmiastowe. Sama lista urządzeń bierze się z rejestru i
  przetrwa martwego brokera.
- **Sterowanie** publikuje na command-topic urządzenia. Wartości ON/OFF
  wynikają z ostatnio widzianego stanu (`ON`/`OFF`, boole, `1`/`0`);
  jasność tłumaczy wypowiedziany procent na skalę urządzenia,
  temperatura barwowa na miredy (przy procentowych urządzeniach
  procent idzie jak jest), kolor publikuje się jako `{h,s,v}`, rolety
  przyjmują `position`, setpoint termostatu jest zaokrąglany do
  pół stopnia i ograniczony do 5–40 °C. Po publikacji plugin czeka
  (do ~2 s), aż state-topic odzwierciedli zmianę. Urządzenie, które
  nigdy nie zgłosiło stanu, nie obiecuje żadnych poleceń (uczciwie), a
  akcja `publish` (admin) pisze w dowolny temat/payload na wszystko, na
  co mapper nie zna mapowania.
- **Dostępność**: urządzenia z `availTopic` pokazują realny stan
  online; reszta liczy się jako online (plugin nie wymyśla „offline”).
- **Wykrywanie**: każdy niezarejestrowany temat, którego payload JSON
  niesie rozpoznawalne klucze urządzenia (`state`, `brightness`,
  `position`, `color`, `color_temp`, `temperature`, `humidity`,
  `battery`, `power`, `energy`, `voltage`, `current`, `illuminance`,
  `pressure`, `contact`, `motion`, …), trafia do bufora wykrywania
  (50 ostatnich tematów) z przykładowym payloadem, podpowiedzianą nazwą
  i tematem poleceń. Bufor zasila panel „Odkryte tematy” na stronie
  pluginu i akcję `learn` (admin).
- **Pętla odświeżania**: co 60 s plugin pilnuje, by połączenie MQTT
  żyło (klient sam się wznawia); co 5 minut świeże odczyty numeryczne
  wszystkich urządzeń trafiają do historii; codzienne przycinanie po
  370 dniach. Wszystko, co zmieni holai, publikuje `mqtt.device` na
  magistralę zdarzeń.

## Uruchomienie

1. **Zainstaluj plugin** (folder `server/plugins/mqtt/`; zrestartuj
   rdzeń, by loader go podjął). Plugin dołącza opcjonalny plik
   compose-sidecar (`docker-compose.yml`) z **mosquitto**; instalator
   scala go ze stosem. Jeśli w stosie już działa broker jako serwis
   `mosquitto`, definicje się scalą — zostaw dokładnie jedną. Gdy
   trzeba: `docker compose up -d mosquitto`.
2. **Skieruj urządzenia na brokera** (ustawienia ich firmware) i każ im
   publikować stan JSON na state-topic.
3. **Zarejestruj urządzenia**: obserwuj panel „Odkryte tematy” na
   stronie pluginu — **Dodaj** otwiera edytor z wypełnionymi polami
   (nazwa i temat poleceń podpowiedziane), popraw i zapisz. Albo
   **Dodaj urządzenie** i wpisz tematy ręcznie.
4. **Skonfiguruj plugin** na jego stronie: URL brokera (wewnątrz
   sieci compose domyślne `mqtt://mosquitto:1883` jest już dobre) i
   opcjonalne dane logowania; naciśnij **Testuj**.
5. Bez osiągalnego brokera lista urządzeń i tak czyta się z rejestru;
   tylko sterowanie/publikacja wymaga łączności i odpowiada wtedy
   konkretną podpowiedzią.

Broker na innym sprzęcie (Raspberry Pi, NAS, …) jest równie dobry —
plugin potrzebuje tylko URL i danych logowania.

## Strona administratora (`#/pui/mqtt`)

- **Połączenie** — URL brokera, użytkownik/hasło (hasło tylko do
  zapisu), **Testuj** (łączy się i liczy urządzenia rejestru),
  **Usuń** (rejestr urządzeń zostaje).
- **Odkryte tematy** — każdy niezarejestrowany temat podobny do stanu
  urządzenia, z ostatnim payloadem i przyciskiem **Dodaj**, otwierającym
  wypełniony edytor; przyciski odświeżenia i czyszczenia.
- **Urządzenia** — siatka kart (filtr + „pokaż offline”): prawdziwy
  przełącznik dla każdego sterowalnego urządzenia, suwaki jasności i
  temperatury barwowej, pozycja rolety + otwórz/zamknij, zamek
  zablokuj/odblokuj, termostat ±1°, żywe odczyty (temperatura,
  wilgotność, moc, energia, natężenie światła, ciśnienie, bateria, …)
  jako wiersze karty, widok szczegółów właściwości i ogólne
  odświeżenie; auto-odświeżanie co 15 s. Kliknięcie nazwy zmienia nazwę
  urządzenia (✓ zapisuje alias, ✕/Esc anuluje; puste wraca do nazwy z
  rejestru). Przycisk ✎ otwiera **edytor urządzenia** (tematy, format
  payloadu, własne payloady, skale), ✕ usuwa urządzenie z rejestru.
  Ikona wykresu otwiera **wykres historii** (niżej).

## Historia i wykresy

Co **5 minut** plugin zapisuje świeże odczyty numeryczne każdego
urządzenia do centralnej db — jeden wiersz store na urządzenie i dzień,
czyszczone po **370 dniach** (rok wykresów). Ikona wykresu otwiera modal
dla urządzenia: dowolna właściwość numeryczna jako szereg, gotowe okresy
(7 d / 30 d / 3 / 6 / 12 miesięcy) albo własny zakres, automatyczne lub
stałe wiaderkowanie. Dla `power` wykres integruje wiaderka w energię
(suma za okres w `kWh`, kreskowana linia skumulowana); dla liczników
(`energy`, już w kWh) sumuje delty, tolerując reset licznika; dla
zwykłych czujników pokazuje uśredniony szereg z min/śr/maks.

Trasa historii: `GET /device/:id/history?from=&to=&bucket=&code=`.

## Narzędzie `mqtt`

`POST /api/v1/tools/mqtt` (role `user+`; goście nie mogą używać
narzędzia — jak w pozostałych domowych scope'ach holai, tokeny kid
wymagają przyznania scope'u przez admina):

| akcja | argumenty | co robi |
|---|---|---|
| `devices` | opcjonalnie `query` | rejestr z typem, stanem online, ostatnim statusem i wspieranymi poleceniami (filtr po nazwie) |
| `value` | `device`, opcjonalnie `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | czyta odczyty jednego urządzenia i odpowiada zwykłą mową — „jaka jest temperatura w kuchni?”; odczyty wypowiadane w realnych jednostkach (°C/%, lx, hPa, V/A/W/kWh — urządzenia raportują realne jednostki, bez skalowania) |
| `control` | `device`, `command`, opcjonalnie `value` | przełącza urządzenie po (rozmyto dopasowanej) nazwie: `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, rolety), `temp` (°C, termostat), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | pełne szczegóły, łącznie z tematami, formatem payloadu i mapą kluczy |
| `learn` | — | bufor wykrywania: niezarejestrowane tematy wyglądające jak stan urządzenia (tylko admin) |
| `publish` | `topic`, `payload` | publikacja surowa na wszystko, czego mapper nie zna — firmwareowe payloady, polecenia restartu, … (tylko admin; teksty wyglądające na bool/liczbę są konwertowane) |

Typowy bieg agenta: `devices {query:"sypialnia"}` → `control
{device:"światło w sypialni", command:"off"}`. Niejednoznaczne nazwy
zwracają najbliższe w błędzie, żeby podjęzykowe doprecyzowanie działało.
Dla odczytów wystarczy `value {device:"kuchnia"}` — tekst odpowiedzi to
to, co wypowiada asystent.

## Trasy (backend strony pluginu)

| Metoda/Ścieżka | Rola | Co |
|---|---|---|
| `GET /api/v1/plugins/mqtt/config` | admin | zamaskowany config + stan połączenia + liczniki rejestru/wykrywania |
| `PUT /api/v1/plugins/mqtt/config` | admin | zapisać `{url, username, password}` — puste `password` zostawia zapisane; ponowne łączenie |
| `DELETE /api/v1/plugins/mqtt/config` | admin | usunąć zapisane połączenie (rejestr urządzeń zostaje) |
| `GET /api/v1/plugins/mqtt/test` | admin | próba połączenia |
| `GET /api/v1/plugins/mqtt/discover` | admin | bufor wykrywania |
| `DELETE /api/v1/plugins/mqtt/discover` | admin | wyczyścić bufor |
| `GET /api/v1/plugins/mqtt/devices` | user | rejestr z ostatnim statusem |
| `POST /api/v1/plugins/mqtt/device` | admin | dodać definicję urządzenia (walidowana) |
| `PUT /api/v1/plugins/mqtt/device/:id` | admin | zmienić definicję |
| `DELETE /api/v1/plugins/mqtt/device/:id` | admin | usunąć z rejestru |
| `GET /api/v1/plugins/mqtt/device/:id` | user | szczegóły łącznie z tematami i surową definicją |
| `GET /api/v1/plugins/mqtt/device/:id/history` | user | szeregi dla wykresów |
| `POST /api/v1/plugins/mqtt/control` | user | sterowanie `{device, command, value?}` |
| `PUT /api/v1/plugins/mqtt/device/:id/name` | user | zapisać/zdjąć lokalny alias |
| `POST /api/v1/plugins/mqtt/refresh` | user | ponownie połączyć klienta MQTT |
| `POST /api/v1/plugins/mqtt/publish` | admin | publikacja surowa `{topic, payload}` |

## Testowanie

`server/tests/mqtt.js` działa w pełni offline na **fałszywym kliencie
MQTT** (`node tests/mqtt.js`): sprawdza CRUD i walidację rejestru,
routing tematów (scalanie stanu, gołe skalary, payloady plain,
dostępność, wykluczenie echa i tematów poleceń, filtr `$SYS`), bufor
wykrywania z podpowiedziami, mapowanie poleceń dla światła/gniazdek/
boolów/rolet/termostatów/zamków (w tym wnioskowanie skali, miredy vs
procent, payloady HSV), rozmyte dopasowanie nazw z podpowiedziami,
wypowiadanie odczytów `value` (wielojęzyczne listy słów, en/ru), akcję
`publish`, trasy konfiguracji (zamaskowane hasło, tylko zapis), sampling
i agregację historii + trasę wykresów oraz bramkę ról.

## Rozwiązywanie problemów

- **`MQTT broker unreachable`** — zły URL albo mosquitto nie działa:
  `docker compose up -d mosquitto`. Wewnątrz sieci compose broker jest
  osiągalny jako `mosquitto:1883` — nie `localhost`.
- **Pusto w Odkrytych tematach** — payload musi być obiektem JSON z co
  najmniej jednym rozpoznanym kluczem urządzenia (wartości debugowe,
  heartbeaty aplikacji i wnętrzności `$SYS` są ignorowane);
  zarejestruj urządzenie ręcznie przez **Dodaj urządzenie**.
- **Urządzenie odpowiada „not reported state yet”** — urządzenia JSON
  biorą wartości ON/OFF z ostatnio widzianego stanu: poczekaj na
  pierwszą wiadomość stanu (albo ją wyślij) przed sterowaniem.
- **Urządzenie odpowiada „command not available”** — jego stan nigdy
  nie pokazał tej zdolności (np. czysty czujnik): akcja `publish` pisze
  dowolny temat/payload, który urządzenie przyjmie.
- **Jasność przestrzeliwuje** — urządzenie pewnie używa skali
  procentowej: ustaw `brightnessMax: 100` w edytorze.
- **Urządzenie pokazuje offline, choć działa** — skonfigurowany temat
  dostępności nie jest zasilany (albo mówi coś innego niż
  `online`/`true`); wyczyść pole w edytorze.
- **Lista urządzeń pusta po restarcie** — rejestr leży w db i
  przetrwa restarty; jeśli wiersz usunięto, dodaj urządzenia od nowa
  (bufor wykrywania pomaga).
