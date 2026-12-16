# zigbee — urządzenia Zigbee przez Zigbee2MQTT

Plugin `zigbee` łączy z holai **urządzenia Zigbee** (oświetlenie, gniazdka,
łączniki ścienne, rolety, wentylatory, termostaty, zamki, syreny i wszystkie
czujniki, które zna Zigbee2MQTT). Mózgiem integracji jest
**[Zigbee2MQTT](https://www.zigbee2mqtt.io)**: rozmawia on z koordynatorem
USB i publikuje wszystko w **brokerze MQTT**; plugin mówi z tym brokerem
przez oficjalne API tematów (`zigbee2mqtt/<nazwa>/set`, `bridge/devices`,
`bridge/info`, `bridge/request/…`). W środku: cache urządzeń z
retained-anonsów mostka, żywy stan przez subskrypcję, mapper komend,
sceny grup, zarządzanie oknem parowania i 5-minutowa historia.

| | |
|---|---|
| Narzędzie | `zigbee` (rola kid; scope'y `devices:zigbee:read` / `devices:zigbee:write`) |
| Dashboard | Siatka urządzeń z przełącznikami/suwakami/czytnikami, przemianowanie, przycisk „otwórz sieć", grupy-sceny, wykresy historii |
| Ustawienia | URL brokera MQTT, temat bazowy, login/hasło |
| Stan | wiersze bazy `plugin-zigbee-*` — zero plików na dysku |
| Usługi zewnętrzne | **Broker MQTT** (sidecar mosquitto w zestawie) + **Zigbee2MQTT** (sidecar, potrzebuje koordynatora USB) — bez nich degradują z podpowiedziami |

## Jak to działa

- **Konfig: `url` / `base` / `username` / `password`** w `ctx.sqlStore`;
  zmienne `ZIGBEE_MQTT_URL`, `ZIGBEE_MQTT_BASE`, `ZIGBEE_MQTT_USERNAME`,
  `ZIGBEE_MQTT_PASSWORD` działają jako domyślne (baza wygrywa). Domyślnie
  `mqtt://mosquitto:1883` (dołączony sidecar), temat bazowy `zigbee2mqtt`.
- **Jedno połączenie MQTT** subskrybuje `<baza>/#`. Retained-anonse
  wypełniają cache: `bridge/devices` (lista z exposes), `bridge/groups`
  (grupy + sceny), `bridge/info` (wersja, stan parowania). Żywy stan
  przychodzi na `<baza>/<nazwa>` (i `<baza>/<nazwa>/availability`),
  więc odczyty nie chodzą po sieci, a głos odpowiada natychmiast.
- **Sterowanie** publikuje JSON w `<baza>/<nazwa>/set`: `{"state":"ON"}`,
  `{"brightness":180}`, `{"color_temp":370}`, `{"color":{"x":…,"y":…}}`
  (przeliczony z wypowiedzianego HSV), `{"position":60}`,
  `{"fan_mode":"medium"}`, `{"current_heating_setpoint":21.5}`,
  `{"state":"LOCK"}`. Urządzenia wielokanałowe przyjmują klucze typu
  `state_l2` według numeru gniazda. Po publikacji plugin (do ~3 s) czeka
  na echo na temacie stanu.
- **Dodawanie urządzeń**: `permit` otwiera sieć na 10–254 s
  (`bridge/request/permit_join`); strona pluginu ma przycisk z
  odliczaniem. Samo parowanie odbywa się w interfejsie Z2M lub przyciskiem
  na urządzeniu.
- **Cykl**: co 60 s kontrola połączenia (auto-reconnect), co 5 minut
  próbkowanie historii, czyszczenie po 370 dniach. Zmiany trafiają na
  magistralę zdarzeń jako `zigbee.device`.

## Uruchomienie

1. **Zainstaluj plugin** (folder `server/plugins/zigbee/`; zrestartuj
   rdzeń). Dołączony sidecar compose niesie **mosquitto + zigbee2mqtt**
   (instalator wtapia go w stos). Zigbee2MQTT potrzebuje **koordynatora
   USB**: popraw mapowanie `devices:` w sidecarze (ścieżka
   `/dev/serial/by-id/…` twojego stika — zob. „Supported adapters" w
   dokumentacji Z2M) i uruchom:
   `docker compose up -d mosquitto zigbee2mqtt`.
2. **Sparuj urządzenia** w interfejsie Z2M (Permit join → przycisk na
   urządzeniu) i nazwij je pokojowo („kitchen light").
3. **Skonfiguruj plugin** na jego stronie: URL brokera (w sieci compose
   domyślna wartość już pasuje), temat bazowy, ewentualne dane logowania;
   wciśnij **Testuj**.
4. Bez dostępnego brokera wszystko degraduje się do konkretnych wskazówek.

Zigbee2MQTT gdziekolwiek indziej (Raspberry Pi, add-on Home Assistant)
jest równie dobre — plugin potrzebuje tylko URL brokera i tematu bazowego.

## Głos / agent

Narzędzie `zigbee` (rola kid; scope'y `devices:zigbee:read` / `devices:zigbee:write`): `devices` (lista,
opcjonalnie `query`), `value` (odczyty urządzenia — „jaka temperatura w
kuchni?", w jednostkach rzeczywistych: °C, %, lx, hPa, V/A/W/kWh — Z2M
podaje jednostki rzeczywiste), `control` (`on/off/toggle/brightness/
color_temp/color/position/speed/temp/mode/lock/unlock/open/close`),
`status`, `scenes`, `trigger` (scena grupy), `permit` (otwarcie sieci,
tylko admin), `dp` (surowa właściwość, tylko admin). Rozmyte dopasowanie
nazw (w tym cyrylica) z podpowiedzią najbliższych w błędzie.

## Trasy (backend strony)

`GET/PUT/DELETE /config` (admin), `GET /test`, `GET /devices`,
`GET /device/:id`, `GET /device/:id/history?from=&to=&bucket=&code=`,
`POST /control`, `PUT /device/:id/name` (lokalny alias), `POST /refresh`,
`POST /permit` (admin), `GET /groups`, `POST /trigger` — wszystko pod
`/api/v1/plugins/zigbee/…`.

## Testy

`node tests/zigbee.js` — całkowicie offline kontra **fałszywy klient
MQTT**: routing tematów, mapowanie komend (światła/gniazdka/rolety/
wentylatory/termostaty/zamki, w tym HSV→xy i miredy), rozmyte wyszukiwanie,
komunikaty `value` (ru/en), sceny, permit, trasy konfiguracji, historia +
agregacja, role.

## Gdy coś nie działa

- **`MQTT broker unreachable`** — zły URL albo mosquitto nie działa
  (`docker compose up -d mosquitto`); w sieci compose broker nazywa się
  `mosquitto:1883`, nie `localhost`.
- **Test OK, ale brak urządzeń** — Z2M nie działa albo publikuje pod
  innym tematem bazowym: porównaj `mqtt.base_topic` w jego konfiguracji.
- **„Polecenie niedostępne"** — exposes urządzenia nie mają takiej
  właściwości (np. czysty czujnik): surową właściwość zapiszesz akcją `dp`.
- **Nowe urządzenia się nie pojawiają** — lista pochodzi z
  retained-anonsów: wciśnij „Odśwież" (ponowne łączenie) albo poczekaj na
  następny tick warmup.
- **Sceny puste** — grupy Z2M nie mają jeszcze scen (powstają w
  interfejsie Z2M albo przez sparowane piloty).
