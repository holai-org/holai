# tuya — urządzenia smart z ekosystemu Tuya

Gotowy plugin, który podłącza **urządzenia z ekosystemu Tuya** (aplikacje
Tuya Smart / Smart Life: światła, gniazdka, włączniki, rolety/zasłony,
wentylatory, klimatyzatory, zamki, syreny, oczyszczacze powietrza …)
do holai: **chmura Tuya IoT** jest mózgiem, a plugin mówi dwoma
kanałami Tuya — podpisanym OpenAPI (dane projektu) i sharingowym
kanałem łączenia aplikacji (wiązanie przez QR z aplikacji Tuya). W
zestawie maper kodów DP, cache urządzeń, łącza scen i poller statusu.

## Jedno konto domu

To **integracja na poziomie domu**:
po wiązaniu jest połączone jedno konto aplikacji Tuya, a każde
urządzenie tego konta jest widoczne dla każdego, kto przejdzie bramkę
roli/scope narzędzia. Nie ma warstwy tożsamości per osoba — konto
aplikacji jest właścicielem całego domu.

## Dwa sposoby wejścia

- **Łączenie aplikacji przez QR** — wprowadź **user code** swojej aplikacji Tuya Smart / Smart Life
  (w aplikacji: **Ja** → ⚙ → **Konto i bezpieczeństwo** → **User
  Code**, na samym dole), naciśnij *Generate QR* i zeskanuj kod
  aplikacją (**+** → **Skanuj**). Za tym stoi wspólny kanał logowania
  Tuya (klient `HA_3y9q4ak7g4ephrvke`, schemat `haauthorize`,
  nadpisywalny przez zmienne env `TUYA_QR_CLIENT_ID` /
  `TUYA_QR_SCHEMA`): skan zwraca uid,
  endpoint i zestaw sharing tokenów, a potem plugin mówi "sharing
  transportem" Tuya (payloady szyfrowane AES-GCM z podpisem HMAC w
  nagłówkach) — projekt IoT na iot.tuya.com w ogóle nie jest
  potrzebny.
- **Dane projektu** — access id + secret z własnego projektu w chmurze
  plus uid połączonego konta aplikacji (klasyczna trasa niżej). Jedna
  z przyczyn, by ją preferować: pełny surowy dostęp do DP może się
  różnić między kanałami, a tylko dane projektu łączą się z własnymi
  kluczami API.

Aktywny tryb pokazuje się na stronie pluginu
(`{mode: 'qr' | 'project'}`); odwiązanie QR przywraca dane projektu
jako trasę danych. Urządzenia ze sterowaniem LAN można dodatkowo
przełączyć na **bezpośrednie sterowanie po sieci lokalnej** (zob.
„Tryb lokalny LAN” niżej), żeby działały bez internetu.

## Tryb lokalny LAN (w stylu tinytuya)

Urządzenia obsługujące **sterowanie LAN** można prowadzić **wprost po
sieci lokalnej** — to samo podejście co tinytuya/tuya-local: TCP port
6668, AES-ECB (protokół 3.1–3.4) lub AES-GCM (3.5) z `local_key`
urządzenia, 3-krokowy handshake klucza sesji dla 3.4/3.5 oraz
integralność CRC32/HMAC/GCM zależnie od rewizji protokołu. Czego wymaga
każde urządzenie:

- **`local_key`** — przychodzi z chmurowej listy urządzeń (tryb projektu
  go zawiera; kanał sharing QR zwykle nie, więc tryb lokalny to funkcja
  poświadczeń projektu, o ile klucz nie został wcześniej zapisany).
- **Urządzenie w tej samej sieci co serwer** i **włączone sterowanie
  LAN** w aplikacji Tuya (ustawienia urządzenia → „Aktualizacja
  urządzenia” / sterowanie LAN). Protokół 3.5 z jego handshake jest
  obsługiwany; bateryjne czujniki Zigbee za hubem — nie.
- **Które urządzenia się kwalifikują** — katalog
  [make-all/tuya-local `DEVICES.md`](https://github.com/make-all/tuya-local/blob/main/DEVICES.md)
  (~1500 modeli: grzejniki, klimatyzatory, termostaty, wentylatory,
  oczyszczacze, AGD, liczniki/automaty, gniazdka, włączniki ścienne,
  oświetlenie, rolety, odkurzacze, zamki, syreny, dzwonki, alarmy,
  zawory …) to punkt odniesienia; holai decyduje **per urządzenie**
  realną próbą (dry run) — działa wszystko, co odpowiada po LAN,
  z listą lub bez.

Przebieg per urządzenie na stronie pluginu (dry run → przełączenie,
w pełni odwracalne):

1. **Skanuj LAN** — broadcasty UDP (6666/6667) plus TCP-objazd lokalnej
   /24 na porcie 6668; objazd to to, co działa z mostka Docker
   (broadcasty z LAN tam nie docierają). Kandydaci pochodzą z chmurowej
   listy urządzeń; znalezione IP i wersja protokołu są zapisywane.
2. **Testuj (dry run)** — czyta status urządzenia po LAN zapisanym
   `local_key` i buduje **mapę DP** (chmurowy kod DP → lokalny numeryczny
   dp id) z chmurowych specyfikacji (`v1.1 …/specifications` zawiera
   `dp_id`); gdy ich nie ma, dokładne dopasowanie wartości między
   chmurowym statusem a żywym lokalnym statusem rozstrzyga jednoznaczne
   kody (listwy wielogniazdkowe z równymi wartościami mogą zostać tylko
   w chmurze).
3. **Steruj po LAN / Wróć do chmury** — przełącznik. Włączenie najpierw
   ponownie sprawdza urządzenie; potem urządzenie dostaje zielony chip
   **LAN**, a cały jego ruch sterowania/statusu/wartości/historii idzie
   najpierw po LAN z automatycznym powrotem do chmury przy każdym błędzie
   sieci. **Zapomnij** usuwa zapisaną konfigurację.

Dostępność: cache urządzeń jest zachowywany przy niedostępnej chmurze,
więc urządzenia w trybie LAN pozostają sterowalne, a ich status/historia
nadal są próbkowane **bez internetu**; dla asystenta głosowego nic się
nie zmienia (włącznie z przełącznikiem i bramką zgody na sterowanie) —
`control` po prostu odpowiada szybciej i działa offline.

Trasy (admin): `GET /local` (stan per urządzenie + wykryte podsieci),
`POST /local/scan` (`{subnet?}` — domyślnie zmienna środowiskowa
`LAN_SUBNET`, inaczej własna /24), `POST /local/test`
(`{id, ip?}` — dry run), `PUT /local/:id` (`{enabled}`), `DELETE /local/:id`.

## Jak to działa

- Poświadczenia: `accessId`/`accessSecret`/`uid`/`region` (tryb
  projektu) żyją w `ctx.sqlStore`, zmienne env `TUYA_ACCESS_ID`,
  `TUYA_ACCESS_SECRET`, `TUYA_USER_ID`, `TUYA_REGION` działają jako
  domyślne (magazyn wygrywa); `TUYA_BASE_URL` i `TUYA_QR_BASE`
  nadpisują endpointy (używa ich test offline).
- Tokeny: `GET /v1.0/token?grant_type=1`, odświeżane przez
  `grant_type=3` + refresh token przed wygaśnięciem, ponownie
  wymagane przy 401 od chmury. Podpisywanie żądań idzie według reguł
  OpenAPI: HMAC-SHA256 nad `client_id + access_token + t` (+ MD5 z
  body JSON dla POST/PUT).
- Cykl w tle: co 60 s odświeża token i cache urządzeń; wszystko, co
  zmieniło holai samo, publikuje zdarzenie `tuya.device` na magistrali
  zdarzeń.
- Dane urządzeń: w trybie projektu `GET /v1.0/users/{uid}/devices`;
  w trybie QR ścieżki sharingowego SDK (`/v1.0/m/life/users/homes` →
  `/v1.0/m/life/ha/home/devices`, specyfikacje
  `/v1.1/m/life/:id/specifications` per urządzenie dociągane leniwie
  w celach sterowania). Oba są cache'owane (status spłaszczony do
  kodów DP); sterowanie wysyła zmapowane komendy DP
  (`/v1.0/devices/:id/commands` / `/v1.1/m/thing/:id/commands`).
- Sceny: `GET /v1.0/homes/{home_id}/scenes` domu (pierwszy home
  konta, chyba że `homeId` jest skonfigurowany w UI) z
  `POST .../trigger`.

## Konfiguracja

1. **Zainstaluj plugin** (lokalny katalog `server/plugins/tuya/`;
   zrestartuj rdzeń, żeby loader go podchwycił).
2. **Preferowany, QR**: na stronie pluginu wprowadź **user code**
   aplikacji (zob. „Dwa sposoby wejścia”) → *Generate QR* → zeskanuj
   aplikacją → strona przełącza się w stan połączenia, lista i
   sterowanie działają na żywo. Token skanu żyje ~24 h i jest
   odświeżany przez plugin automatycznie.
3. Alternatywa, **dane projektu**: zarejestruj się na
   [iot.tuya.com](https://iot.tuya.com) (darmowy plan wystarcza dla
   domów osobistych), utwórz **Projekt Cloud** (dowolna nazwa,
   branża „Smart Home”), zanotuj **Client ID** i **Client secret**;
   w projekcie otwórz *Devices → Linked Tuya-App Accounts* i połącz
   konto swojej aplikacji „Tuya Smart”/„Smart Life” (zeskanuj
   wygenerowany QR aplikacją albo skopiuj wartość **Member/uid**);
   wypełnij panel danych i naciśnij **Test**.
4. Bez jakiegokolwiek połączenia wszystko degraduje się do
   wykonalnych podpowiedzi z dokładnym brakującym krokiem, zamiast
   padać.

## Strona administracyjna (`#/pui/tuya`)

- **Łączenie aplikacji przez QR** (panel główny) — pole user code,
  *Generate QR* rysuje kod `tuyaSmart--qrLogin`, automatyczny polling
  przełącza się na „połączono jako ...”, gdy aplikacja potwierdzi;
  *Unlink* powoduje wygaśnięcie terminala sharingowego i powrót do
  trybu projektu.
- **Poświadczenia (admin)** — domyślnie zwinięte dla przepływu
  QR-first (eksperci je rozwijają): client id, client secret (pole
  zapisywane, po zapisie przechowywane maskowane), uid, wybór regionu
  + opcjonalny własny endpoint + preferowany home; **Test** weryfikuje
  ścieżkę podpisu/tokena i liczy osiągalne urządzenia. Instalacja
  wyłącznie w trybie projektu rozwija panel automatycznie.
- **Urządzenia** — siatka kart (pola filtru obejmujące pokoje + toggle
  "pokaż offline"): prawdziwy przełącznik on/off dla każdego
  przełączalnego urządzenia (`switch_led`/`switch_1..6`/`power`),
  suwaki jasności i położenia osłony, przyciski otwórz/zamknij +
  zablokuj/odblokuj, przyciski prędkości wentylatora, sterowanie
  temperaturą ±1°, bieżące odczyty z czujników (temperatura,
  wilgotność, moc, napięcie, bateria, …) jako linie karty, widok
  surowych DP per urządzenie i globalne odświeżanie; auto-odświeżanie
  co 15 s.
  Kody DP wyświetlają się z czytelnymi etykietami (przełącznik,
  jasność, temperatura barwowa, liczniki energii, współczynniki
  kalibracji, czujniki otoczenia …) według standardowych zestawów
  kodów DP od Tuya; kody bez mapowania pozostają surowe.
  Kliknięcie nazwy karty zmienia nazwę urządzenia w miejscu
  (✓ zapisuje lokalny alias, ✕/Esc anuluje; pusty input przywraca
  nazwę własną z aplikacji) — to po aliasie dopasowują asystent
  głosowy i wyszukiwanie. Ikona wykresu na karcie otwiera **wykres
  historii** (patrz niżej).
  Urządzenia z konfiguracją trybu lokalnego pokazują na karcie chip
  **LAN** (zielony = tryb LAN aktywny), otwierający modal trybu lokalnego:
  dry run (opcjonalnie z ręcznie wpisanym IP), „Steruj po LAN” / „Wróć
  do chmury”, „Zapomnij”. Pod siatką urządzeń leży panel **Tryb lokalny
  LAN** (tylko admin) z przyciskiem „Skanuj LAN” i polem podsieci.

## Historia i wykresy

Co **5 minut** plugin sampluje świeże numeryczne wartości DP każdego
urządzenia online (zarówno w trybie projektu, jak i QR) do centralnej bazy —
jeden wiersz magazynu pluginu na urządzenie i dzień, przycinany po
**370 dniach** (rok wykresów). Trafiają tam też DPs typu
kalibracyjnego (`voltage_coe`, `electric_coe`, `power_coe`,
`electricity_coe` — własne stałe liczników, przydatne do interpretacji
surowych odczytów np. inteligentnego wyłącznika nadprądowego 63 A).

Ikona wykresu na karcie otwiera modal dla tego urządzenia:

- **Punkt danych** — każdy numeryczny DP zgłoszony przez urządzenie
  (`power`, `add_ele`, współczynniki, …; `power` to domyślny wybór).
- **Predefiniowane okresy** — 7 dni / ostatni miesiąc / 3 miesiące /
  6 miesięcy / ostatni rok albo **własny** zakres dat.
- **Interwał** — auto (15 min → 1 dzień zależnie od przęsła) albo
  stały 5 / 15 / 30 / 60 minut, 1 dzień, 1 miesiąc.
- Wykres rysuje uśrednioną serię plus **kreskowaną kumulatywną
  linię**: dla DPs typu `power` integruje kubełki w energię (`kWh`
  pokazywany jako suma okresu), dla narastających liczników
  (`add_ele`, …) obcina resety licznika i sumuje delty, dla zwykłych
  czujników pokazuje sumę bieżącą. Min/avg/max okresu stoją w wierszu
  nagłówka.

Trasa historii:
`GET /device/:id/history?from=&to=&bucket=&code=` zwraca
`{code, kind (power|counter|sensor), series, cumulative, total, min,
avg, max, bucketMs, sampleCount, codes}` — `empty: true` ze znanymi
`codes`, dopóki w oknie jeszcze nic nie wylądowało (np. zaraz po
instalacji pluginu: sampler napełnia od teraz).
- **Sceny** — łącza scen skonfigurowanego domu z przyciskiem
  wyzwalania.

## Narzędzie `tuya`

`POST /api/v1/tools/tuya` (role `user+`; scope'y `devices:tuya:read` /
`devices:tuya:write`; goście nie mogą używać narzędzia — tak jak w
innych scope'ach urządzeń holai, tokeny kid potrzebują przyznania
scope'a przez admina):

| action | args | co |
|---|---|---|
| `devices` | opcjonalny `query` | lista urządzeń z typem, stanem online i spłaszczonym statusem (filtrowana po nazwie, gdy podano `query`) |
| `value` | `device`, opcjonalny `reading` (`temperature`/`humidity`/`voltage`/`current`/`power`/`energy`/`illuminance`/`battery`), `dpCode` | odczytanie wartości czujników jednego urządzenia i odpowiedzenie zwykłymi słowami — pytania w stylu „jaka jest temperatura w kuchni?”: asystent dopasowuje nazwę urządzenia (pomieszczenia), odczyty są wypowiadane w realnych jednostkach (°C/%RH, V/A/W; przeskalowane int-ty czujników już skonwertowane). `power` odpowiada zużyciem w tym momencie (W, przeskalowane wg specyfikacji urządzenia); `energy` odpowiada narastającym stanem licznika (surowy — przeliczenie go na kWh wymaga własnych współczynników kalibracyjnych `_coe` urządzenia); gdy brakuje jednej z dwóch rodzin, narzędzie odpowiada na podstawie drugiej z uczciwym sformułowaniem zamiast wymyślać jednostkę |
| `control` | `device`, `command`, opcjonalnie `value`, `outlet` (listwy wielogniazdkowe 1–6) | przełączenie urządzenia po (rozmycie dopasowanej) nazwie: `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, rolety), `speed` (wentylator: `low`/`medium`/`high`), `temp` (°C, klimatyzacja), `mode` (tryb klimatyzacji/wentylatora), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | pełny szczegół urządzenia, włącznie z surową listą kodów/wartości DP |
| `scenes` | — | łącza scen domu (nazwa + włączone) |
| `trigger` | `sceneId` | uruchomienie łącza sceny |
| `dp` | `device`, `dpCode`, `dpValue` | surowy zapis kodu DP dla niezmapowanych urządzeń (tylko admin) |

Typowy flow agenta: `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Niejednoznaczne nazwy
zwracają w błędzie najbliższe nazwy urządzeń, żeby działało głosowe
pytanie uzupełniające.
Dla pytań o czujniki flow to po prostu `value {device:"kitchen"}` — tekst
odpowiedzi to to, co asystent wypowiada; provider Ollama odpowiada na to
tą samą decyzją jednego narzędzia co inni providerzy, a matcher słów
kluczowych automatycznie fallbackuje na `value`, gdy jest nazwa
urządzenia bez jawnej akcji.

Urządzenia bez rozpoznanego zestawu DP nadal są na liście (typ
`other`) — `status` pokazuje ich surowe kody dla akcji `dp`.

## Trasy (backend strony pluginu)

| Metoda/Ścieżka | Rola | Co |
|---|---|---|
| `GET /api/v1/plugins/tuya/config` | admin | maskowane poświadczenia + rozwiązany endpoint/home |
| `PUT /api/v1/plugins/tuya/config` | admin | zapis `{accessId, accessSecret, uid, region, baseUrl?, homeId?}` — puste `accessSecret` zostawia przechowywane |
| `DELETE /api/v1/plugins/tuya/config` | admin | usunięcie przechowywanych poświadczeń |
| `POST /api/v1/plugins/tuya/qr-link` | admin | `{userCode}` → utworzenie oczekującego wiązania QR (token kanału logowania) |
| `GET /api/v1/plugins/tuya/qr-svg` | admin | oczekujący QR jako SVG (`tuyaSmart--qrLogin?token=…`) |
| `GET /api/v1/plugins/tuya/qr-status` | admin | polling oczekującego wiązania; gdy aplikacja zeskanuje, zapisuje info o tokenach sharingowych i raportuje `bound` |
| `DELETE /api/v1/plugins/tuya/qr-link` | admin | wygasa terminal sharingowy i odwiązuje |
| `GET /api/v1/plugins/tuya/test` | admin | prawdziwa autoryzacja + sonda listy urządzeń (liczy urządzenia, raportuje pomyłki) |
| `GET /api/v1/plugins/tuya/devices` | user | świeża lista urządzeń ze spłaszczonym statusem |
| `GET /api/v1/plugins/tuya/device/:id` | user | szczegół, włącznie z surowymi kodami DP |
| `GET /api/v1/plugins/tuya/device/:id/history` | user | seria wykresu: `from`/`to`/`bucket`/`code`, zagregowana + kumulatywna + suma okresu |
| `POST /api/v1/plugins/tuya/control` | user | zmapowane sterowanie `{device, command, value?, outlet?}` (ta sama ścieżka, której używają szybkie przyciski) |
| `PUT /api/v1/plugins/tuya/device/:id/name` | user | zapisanie/usunięcie lokalnego aliasu urządzenia (`{name}`; puste = powrót do własnej nazwy z aplikacji) |
| `POST /api/v1/plugins/tuya/refresh` | user | zrzucenie cache i ponowne pobranie |
| `POST /api/v1/plugins/tuya/device/:id/commands` | admin | surowe komendy DP `[{code,value}]` |
| `GET /api/v1/plugins/tuya/scenes` | user | sceny domu |
| `POST /api/v1/plugins/tuya/scene/:id/trigger` | user | uruchomienie sceny (publikuje `tuya.scene`) |
| `GET /api/v1/plugins/tuya/local` | admin | stan trybu lokalnego per urządzenie + wykryte podsieci |
| `POST /api/v1/plugins/tuya/local/scan` | admin | wykrywanie urządzeń LAN (`{subnet?}`) — broadcast UDP + TCP-objazd /24 |
| `POST /api/v1/plugins/tuya/local/test` | admin | dry run `{id, ip?}` — próba urządzenia po LAN i budowa mapy DP |
| `PUT /api/v1/plugins/tuya/local/:id` | admin | przełącznik `{enabled}` (ponowna próba przed włączeniem) |
| `DELETE /api/v1/plugins/tuya/local/:id` | admin | zapomnienie zapisanej lokalnej konfiguracji |

## Testowanie

`server/tests/tuya.js` działa całkowicie offline przeciw
**fałszywemu Tuya OpenAPI** i **fałszywemu kanałowi sharingowemu**
(`node tests/tuya.js`): 67 sprawdzeń — weryfikuje podpisywanie żądań
na obu transportach (fałszywki przeliczają każdy HMAC/X-sign i
kopertę AES-GCM), ścieżki wygaśnięcia/odświeżania tokena, cache
urządzeń, mapowanie komend dla świateł/włączników/rolet/wentylatorów,
rozmyte dopasowanie nazw z podpowiedziami najbliższego trafienia,
listę/wyzwalanie scen, trasy konfiguracji (maskowany secret,
write-only), flow wiązania QR od początku do końca i bramkowanie
ról. `TUYA_BASE_URL` + `TUYA_QR_BASE` kierują plugin na fałszywki.

`server/tests/tuya-local.js` (`node tests/tuya-local.js`) pokrywa tryb
lokalny LAN przeciw **mokom mówiącym prawdziwym protokołem przewodowym**
(3.3, 3.4 z handshake klucza sesji, 3.5 z GCM i nadpisaniem device22
„data unvalid”): round-tripy kodeków, odszyfrowanie broadcastów
odkrywania (wszystkie trzy formaty), mapowanie DP (spec `dp_id` i
fallback po dopasowaniu wartości), autodetekcję protokołu
(`probeVersion` łącznie z odrzuceniem złego klucza) i flow pluginu od
początku do końca — test dry-run, włączenie, sterowanie LAN-first
(bez wywołania chmury), odczyt statusu, powrót do chmury przy zniknięciu
urządzenia z LAN, wyłączenie i zapomnienie.

## Rozwiązywanie problemów

- **`token failed (status 100/...)`** — błędna para access id/secret
  albo projekt nigdy nie został aktywowany; kod statusu pochodzi od
  samej Tuya.
- **"QR code not scanned yet"** — QR nie został zeskanowany na czas.
  Wygeneruj nowy; skan musi nastąpić w ciągu kilku minut.
- **`nickname/username empty` po skanie** — konto aplikacji
  potwierdziło, ale kanał sharingowy odpowiedział bez profilu
  użytkownika; naciśnij Unlink i połącz ponownie (zestaw tokenów
  nadal jest ważny, ale stronie potrzebny jest przełącznik profilu).
- **Skan QR trafia w "device not found"** — user code należał do
  innego regionu aplikacji Tuya niż endpoint pluginu; po stronie
  serwera nie ma nic do naprawienia — QR niesie swój własny kanał.
- **`uid ... has no devices`** — konto aplikacji nie jest połączone z
  projektem chmury (krok 3 Konfiguracji); połącz je na platformie
  IoT, a potem odśwież.
- **`Tuya request failed (status 1106)`** — uid należy do innego
  regionu aplikacji niż skonfigurowany endpoint (np. niedopasowanie
  „server near Europe / China mainland”).
- **Urządzenie nic nie robi** — jest online, ale jego kody DP nie są
  rozpoznawane (typ `other`); otwórz `status` i użyj `dp` z dokładnym
  kodem/wartością dla gadżetów specyficznych dla kategorii albo
  sprawdź kategorię urządzenia na platformie Tuya.
- **Urządzenia Hero z kodami DP odliczania/wilgotności ignorują
  `control`** — zmapowane są tylko główne kody; surowe kody zawsze
  działają przez `dp`.
- **Sceny puste** — połączone konto nie ma domu z łączami scen albo
  skonfigurowany `homeId` wskazuje gdzie indziej.
- **Skan LAN niczego nie znajduje** — kontener serwera sięga LAN przez
  NAT: broadcasty tam nie docierają, więc skan używa TCP-objazdu
  skonfigurowanej podsieci (domyślnie zmienna środowiskowa `LAN_SUBNET`,
  inaczej własna /24 serwera — w Docker to sieć mostka; ustaw
  `LAN_SUBNET=192.168.1.0/24` w środowisku compose albo wpisz domową
  podsieć w panelu). Sprawdź też, że urządzenia są online i że
  sterowanie LAN jest włączone w aplikacji.
- **Lokalny test nie przechodzi dla jednego urządzenia** — zły lub
  brakujący `local_key` (ponowne parowanie urządzenia go unieważnia:
  odśwież listę urządzeń), sterowanie LAN wyłączone w aplikacji albo
  protokół, którego urządzenie nie mówi.
- **Urządzenie w trybie LAN przestało odpowiadać** — holai automatycznie
  wraca do chmury dla sterowania i statusu; zielony chip LAN zostaje,
  a log pokazuje powrót. Przywróć urządzenie w zasięg Wi-Fi albo wyłącz
  dla niego tryb LAN.
