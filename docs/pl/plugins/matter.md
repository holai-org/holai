# matter — urządzenia Matter przez kontroler Matter Server

Gotowy plugin, który podłącza **urządzenia Matter** (lampy, gniazdka,
łączniki ścienne, rolety/zasłony, wentylatory, termostaty, zamki,
syreny i każdy czujnik obecny w tkaninie — natywne urządzenia Matter
jak i wszystko, co mosty wnoszą do tkaniny) do holai. Mózgiem
integracji jest **[Matter
Server](https://github.com/matter-js/python-matter-server)**
(certyfikowany demon kontrolera Matter od Open Home Foundation):
łączy urządzenia we własną tkaninę i udostępnia oficjalnie
udokumentowane **API WebSocket** na porcie 5580 (`start_listening`
jako zrzut węzłów, zdarzenia atrybutów pchane przez serwer, zapisy
`device_command` / `write_attribute`, parowanie kodem
`commission_with_code`). Na pokładzie: cache urządzeń ze zrzutu
węzłów, stany na żywo po zdarzeniach, mapper komend z prawdziwymi
skalami Matter, parowanie kodem, sonda stanów i historia co 5 minut.

| | |
|---|---|
| Narzędzie | `matter` (rola `kid`; scope'y `devices:matter:read` / `devices:matter:write`) |
| Dashboard | Siatka urządzeń z przełącznikami/suwakami/czujnikami, zmiana nazw, parowanie kodem, wykresy historii, karty widgetów |
| Ustawienia | URL WebSocket kontrolera Matter Server |
| Stan | wiersze db `plugin-matter-*` (`config`, `aliases`, `hist-…`) — żadnych plików na dysku |
| Usługi zewnętrzne | Kontroler **Matter Server** (plugin dowozi sidecar compose) + osiągalna sieć Matter (mDNS, IPv6) — degradacja z podpowiedziami, gdy ich brak |

## Jeden dom, jeden kontroler

To integracja **na poziomie domu**: każdy endpoint tkaniny kontrolera
jest widoczny dla każdego, kto przejdzie weryfikację roli/scope'a.
Nazwy urządzeń to te, które urządzenie (albo jego most) niesie w
`nodeLabel` — przycisk zmiany nazwy zapisuje lokalny alias, na który
matchuje asystent głosowy, bez ruszania tkaniny.

## Jak to działa

- **Konfig: `url`** mieszka w `ctx.sqlStore`; zmienna środowiskowa
  `MATTER_SERVER_URL` służy jako wartość domyślna (store wygrywa).
  Domyślny URL `ws://host.docker.internal:5580/ws` — tam publikuje
  swój WebSocket dołączony sidecar (Docker Desktop rozwiązuje host z
  marszu; na hoście Linux dodaj
  `extra_hosts: ["host.docker.internal:host-gateway"]` do usługi core
  albo uruchom kontroler w sieci projektu i użyj
  `ws://matter-server:5580/ws`).
- **Jedno połączenie WebSocket.** Przy połączeniu kontroler odpowiada
  swoimi informacjami (id tkaniny, wersja schematu i SDK);
  `start_listening` raz wyrzuca wszystkie sparowane węzły, a od tego
  momentu kontroler pcha żywe zdarzenia: `attribute_updated`
  (`[węzeł, "endpoint/klaster/atrybut", wartość]`), `node_added` /
  `node_updated` / `node_removed`, `endpoint_removed`. Odczyty nigdy
  nie dotykają sieci, odpowiedzi głosowe są natychmiastowe.
- **Endpointy = urządzenia.** Każdy endpoint z prawdziwym typem
  urządzenia (lampy 0x0100…, gniazdka, łączniki, zamek drzwiowy,
  okiennice, termostat, wentylator, czujniki, czujnik elektryczny …)
  staje się osobnym urządzeniem holai o adresie `węzeł:endpoint` —
  łącznik dwuklawiszowy to dwa urządzenia, numery gniazdek są
  zbędne. Endpointy root / agregator / mostowany i czysto usługowe
  są pomijane. Nazwy pochodzą z `nodeLabel` (urządzenia mostowane
  niosą swoje w BridgedDeviceBasicInformation), z fallbackiem na
  nazwę produktu i `węzeł N endpoint E`.
- **Sterowanie** wysyła to, co Matter mówi natywnie: `device_command`
  On/Off/Toggle (OnOff), MoveToLevelWithOnOff (jasność, poziom
  0–254), MoveToHueAndSaturation + zapis poziomu (kolor z
  wypowiadanego HSV; odcień/nasycenie na skali 0–254),
  MoveToColorTemperature (temperatura barwowa w miredach, ograniczona
  do fizycznego zakresu lampy), zapis `write_attribute`
  TargetPositionLiftPercent100ths (rolety — Matter liczy 0 = otwarte,
  10000 = zamknięte; plugin przelicza wypowiadane 0–100 %
  „otwarcia”), UpOrOpen/DownOrClose, zapis PercentSetting (prędkość
  wentylatora: słowa low/medium/high albo procenty), zapisy
  zadanej temperatury grzania/chłodzenia (°C × 100, wybierane po
  SystemMode termostatu), zapis SystemMode (heat/cool/auto/off …),
  Lock/Unlock (zamek). Po zapisie plugin czeka (do ~2,5 s) na echo
  zgłoszonego atrybutu — urządzenia raportują asynchronicznie,
  dlatego zapis jest potwierdzony przed odpowiedzią.
- **Odczyty przychodzą w prawdziwych jednostkach.** Plugin przelicza
  skale Matter: temperatura i wilgotność × 100 → °C/%, ciśnienie
  (kPa × 10) → hPa, natężenie oświetlenia (kodowanie log10) → lx,
  moc/prąd/napięcie (mW/mA/mV) → W/A/V, energia (mWh) → kWh,
  bateria (0–200) → %, pozycje rolet na „procent otwarcia”.
  Wypowiadana akcja `value` klasyfikuje odczyty po kluczu
  semantycznym, więc numeryczne id klasterów Matter nigdy nie
  wychodzą na wierzch.
- **Dostępność**: flaga `available` kontrolera to prawdziwy stan
  online urządzenia; węzły bez niej liczą się jako w sieci (plugin
  nigdy nie wymyśla „offline”).
- **Dodawanie urządzeń**: w Matter kierunek jest odwrotny niż przy
  radiowym oknie parowania — **kod pokazuje samo urządzenie**. `pair`
  wysyła `commission_with_code` z napisem QR (`MT:…`) albo ręcznym
  kodem parowania urządzenia w trybie parowania; wyszukiwanie tylko
  po sieci (sidecar nie ma Bluetooth). Po sparowaniu zrzut węzłów
  się odświeża, nowe endpointy pojawiają się w siatce.
- **Pętla odświeżania**: co 60 s plugin utrzymuje WebSocket przy
  życiu (automatyczne ponowne łączenie po zerwaniu, po rekonnect
  znowu `start_listening`); co 5 minut świeże odczyty liczbowe
  wszystkich urządzeń idą do historii; codzienne przycinanie po 370
  dniach. Wszystko, co zmienia holai, publikuje `matter.device` na
  szynie zdarzeń.

## Instalacja

1. **Zainstaluj plugin** (lokalny folder `server/plugins/matter/`;
   zrestartuj core, by loader go podjął). Plugin dowozi plik compose
   sidecara (`docker-compose.yml`) z kontrolerem **Matter Server**;
   instalator zlewa go ze stackiem głównym. Kontroler potrzebuje
   prawdziwego dostępu sieciowego dla mDNS: dołączona usługa działa
   z `network_mode: host` (oficjalna rekomendacja — na Docker
   Desktop najpierw włącz jej funkcję host networking). Start:
   `docker compose up -d matter-server`. Tkanina (klucze parowania)
   leży w wolumenie Dockera — włącz ją do backupów.
2. **Sparuj urządzenia w tkaninie kontrolera.** Naciśnij przycisk
   parowania na urządzeniu i odczytaj jego kod (naklejka QR / ekran
   „parowanie” w jego aplikacji) albo — dla urządzeń już sparowanych
   z innym kontrolerem — otwórz w nim okno parowania („udostępnij”
   urządzenie) i wklej pokazany kod. Wprowadź kod na stronie pluginu
   (**Sparuj urządzenie**) — resztę robi kontroler.
3. **Nadaj urządzeniom nazwy w stylu pomieszczeń** („światło
   kuchenne”) — nazwa trafia do `nodeLabel`, który czyta plugin
   (zmiana nazwy w aplikacji urządzenia czy frontendzie mostu też
   działa).
4. **Skrój stronę pluginu z kontrolerem**: `ws://host.docker.internal:5580/ws`
   dla dołączonego sidecara jest już poprawne; naciśnij **Test**.
5. Bez osiągalnego kontrolera wszystko degraduje się do konkretnych
   podpowiedzi z dokładnie brakującym krokiem, zamiast padać.

## Strona admina (`#/pui/matter`)

- **Połączenie** — URL kontrolera, **Test** (łączy się, wyrzuca
  tkaninę i liczy urządzenia), **Usuń**.
- **Dodaj nowe urządzenia** — pole kodu parowania + przycisk:
  kontroler paruje urządzenie po sieci; nowe endpointy pojawiają się
  w siatce poniżej (tam je zmień nazwy).
- **Urządzenia** — siatka kart (pole filtra + „pokazuj offline”):
  prawdziwy przełącznik on/off przy każdym przełączalnym urządzeniu,
  suwak jasności na ściemniaczach, pozycja rolety + otwórz/zamknij,
  zamek, ±1° termostatu, żywe odczyty czujników (temperatura,
  wilgotność, moc, energia, natężenie oświetlenia, ciśnienie,
  bateria, …) wierszami karty, szczegółowy widok właściwości każdego
  urządzenia i ogólne odświeżenie; auto-odświeżanie co 15 s. Klik na
  nazwie karty zmienia nazwę urządzenia inline (✓ zapisuje lokalny
  alias, ✕/Esc anuluje; puste przywraca nazwę z tkaniny) — alias to
  to, na co matchują asystent głosowy i wyszukiwanie. Ikona wykresu
  karty otwiera **historię** (niżej).

## Historia i wykresy

Co **5 minut** plugin sampluje świeże liczbowe właściwości każdego
urządzenia do centralnej bazy — po wierszu na urządzenie i dzień,
przycinane po **370 dniach** (rok wykresów). Ikona wykresu otwiera
okno tego urządzenia: dowolna liczbową właściwość jako seria,
gotowe okresy (7 d / 30 d / 3 / 6 / 12 mies.) albo własny zakres,
auto lub stałe bucketing. Dla `power` wykres całkuje bucketki w
energię (suma okresu w `kWh`, kropkowana linia narastająca); dla
liczników (`energy`, już w kWh) sumuje delty ponad resetami; dla
zwykłych czujników pokazuje uśrednioną serię z min/avg/max.

Trasa historii: `GET /device/:id/history?from=&to=&bucket=&code=`.

## Narzędzie `matter`

`POST /api/v1/tools/matter` (role `user+`; goście nie mogą — jak w
innych scope'ach urządzeń holai, tokeny kid potrzebują grantu
scope'a od admina):

| action | argumenty | efekt |
|---|---|---|
| `devices` | opcjonalny `query` | lista urządzeń z typem, stanem online i ostatnim statusem (filtrowana po nazwie, gdy `query` podany) |
| `value` | `device`, opcjonalny `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | czyta odczyty czujników urządzenia i odpowiada słowami — pytania „jaka temperatura w kuchni?”; odczyty wypowiadane są w prawdziwych jednostkach (°C/%, lx, hPa, V/A/W/kWh — plugin przelicza skale Matter). Temperatura pokojowa termostatu odpowiada na „temperaturę” |
| `control` | `device`, `command`, opcjonalny `value` | przełącza urządzenie po (rozmycie dopasowanej) nazwie: `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `color_temp` (kelwiny), `position` (0–100, rolety), `speed` (`low`/`medium`/`high` albo procenty), `temp` (°C, termostat), `mode` (heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | pełne detale, łącznie z surową listą atrybutów (`dpCodes` z klastrem, atrybutem, wartością i ścieżką `endpoint/klaster/atrybut`) |
| `pair` | `code` (tylko admin) | sparowuje urządzenie z jego kodu parowania (napis QR `MT:…` albo kod ręczny); wyszukiwanie tylko po sieci |
| `dp` | `device`, `dpCode`, `dpValue` (tylko admin) | surowy zapis atrybutu `"<endpoint>/<klaster>/<atrybut>"` dla wszystkiego, czego mapper nie pokrywa |

Typowy przepływ agenta: `devices {query:"sypialnia"}` → `control
{device:"światło w sypialni", command:"off"}`. Niejednoznaczne nazwy
zwracają najbliższe nazwy urządzeń w błędzie, by głosowe powtórka
zadziałała. Dla pytań o czujniki wystarczy `value {device:"kuchnia"}`
— tekst odpowiedzi wypowiada asystent.

Matter nie ma po stronie kontrolera magazynu scen — sceny żyją w
ekosystemach kontrolerów (aplikacjach na telefonie), więc narzędzie
nie ma akcji scenes/trigger.

## Trasy (backend strony pluginu)

| Metoda/Ścieżka | Rola | Efekt |
|---|---|---|
| `GET /api/v1/plugins/matter/config` | admin | konfig + stan połączenia + informacja o kontrolerze/tkaninie |
| `PUT /api/v1/plugins/matter/config` | admin | zapisuje `{url}` — ponownie łączy |
| `DELETE /api/v1/plugins/matter/config` | admin | usuwa zapisany konfig |
| `GET /api/v1/plugins/matter/test` | admin | sonda połączenia: liczba urządzeń + tkanina + wersja SDK |
| `GET /api/v1/plugins/matter/devices` | user | lista urządzeń z ostatnim statusem |
| `GET /api/v1/plugins/matter/device/:id` | user | detale, łącznie z surową listą atrybutów |
| `GET /api/v1/plugins/matter/device/:id/history` | user | serie wykresów |
| `POST /api/v1/plugins/matter/control` | user | zmapowana komenda `{device, command, value?}` |
| `PUT /api/v1/plugins/matter/device/:id/name` | user | zapis/usunięcie lokalnego aliasu |
| `POST /api/v1/plugins/matter/refresh` | user | ponownie łączy klienta i wyrzuca tkaninę na nowo |
| `POST /api/v1/plugins/matter/pair` | admin | `{code}` paruje urządzenie |
| `POST /api/v1/plugins/matter/device/:id/commands` | admin | surowy zapis atrybutu `{path: "klaster/atrybut", value}` na endpoincie urządzenia |

## Testy

`server/tests/matter.js` działa w pełni offline przeciw **udawanemu
klientowi WebSocket**, który gra kontrolera (odpowiada na każdą
komendę API i potrafi pchać zdarzenia atrybutów): `node
tests/matter.js`. Sprawdza przepływ połączenia (informacja serwera,
zrzut `start_listening`), model endpoint→urządzenie (mosty, pojedyncze
węzły, pomijane endpointy usługowe, nazwy), semantyczne klucze stanów
ze wszystkimi przeliczeniami jednostek, żywe aktualizacje po
zdarzeniach (atrybut/węzeł/endpoint), mapowanie komend dla
ściemniaczy/łączników/gniazdek/rolet/wentylatorów/termostatów/zamków
(w tym HSV, kelwiny, odwrócona skala rolet i skalowanie zadanych
temperatur), rozmyty match nazw z podpowiedziami, wypowiadane
formulacje `value` (wielojęzyczne listy słów, en/ru), parowanie
(tylko admin, kod sieciowy), trasy konfigu, próbkowanie + agregacja
historii + trasa wykresu oraz kontrola ról.

## Rozwiązywanie problemów

- **`controller unreachable`** — zły URL albo sidecar nie działa:
  `docker compose up -d matter-server`. Wewnątrz Docker Desktop
  `ws://host.docker.internal:5580/ws` jest już poprawne; na hoście
  Linux dodaj usłudze core mapowanie host-gateway dla
  `host.docker.internal` (albo uruchom kontroler w sieci projektu i
  użyj `ws://matter-server:5580/ws`).
- **Parowanie pada** — urządzenie nie jest w trybie parowania
  (naciśnij jego przycisk ponownie), kod wpisany z błędem albo
  sieciowa droga do urządzenia jest zepsuta: Matter wymaga mDNS +
  IPv6 w LAN-ie; logi kontrolera powiedzą, która strona winna.
- **Test OK, ale brak urządzeń** — w tkaninie nie ma jeszcze
  sparowanych urządzeń: sparuj je (zobacz Instalacja) i naciśnij
  **Odśwież**.
- **Urządzenie odpowiada „command not available”** — jego klastry nie
  dają pasującego zapisu (np. czysty czujnik): akcja `dp` zapisuje
  każdy surowy atrybut, który urządzenie przyjmuje (ścieżki wymienia
  szczegółowy widok właściwości).
- **Urządzenie offline tuż po sparowaniu** — urządzenia bateryjne
  śpią; kontroler oznaczy je dostępnymi przy najbliższym raporcie.
  Bez sygnału dostępności plugin liczy urządzenia jako w sieci.
- **Kod parowania już użyty** — urządzenie trzyma ograniczoną liczbę
  tkanin; zwolnij jedną w aplikacji urządzenia (albo na liście
  tkanin kontrolera) i spróbuj ponownie.
- **Nowe urządzenia się nie pojawiają** — naciśnij **Odśwież** (nowy
  zrzut tkaniny) albo zaczekaj na najbliższy tick warmup.
