# scenarios — automatyzacje domu z warunków urządzeń

Wbudowany plugin, który zamienia dom w zbiór **automatyzacji**:
scenariusz obserwuje dane WEJŚCIOWE (stany urządzeń z wtyczek urządzeń,
porę dnia) i gdy jego warunki są spełnione, uruchamia KASKADĘ akcji
(przełącz urządzenia, pauza między krokami, wyślij powiadomienie,
zawołaj dowolne inne narzędzie). Scenariusze tworzy się i uruchamia
**głosem**, a edytuje w **panelu** — strona pluginu pod
`#/pui/scenarios`.

Jak dwie klasyczne połowy każdej aplikacji smart home, połączone w
całość: rejestr urządzeń (co istnieje i co raportuje) oraz silnik
automatyzacji (KIEDY coś → ZROBIĆ coś). holai ma już urządzenia — ten
plugin dokłada nad nimi warstwę KIEDY→ZROBIĆ.

## Model scenariusza

```json
{
  "name": "Wychodzę",
  "phrases": ["wychodzę z domu"],
  "enabled": true,
  "trigger": { "type": "condition", "provider": "tuya", "device": "Czujnik w przedpokoju",
               "attribute": "temperature", "op": ">", "value": 30, "forSeconds": 120 },
  "conditions": [ { "window": { "start": "08:00", "end": "23:00" } } ],
  "actions": [
    { "type": "device", "provider": "tuya", "device": "Gniazdko grzejnika", "command": "off" },
    { "type": "notify", "text": "W przedpokoju gorąco — grzejnik wyłączony." }
  ],
  "cooldownSeconds": 600
}
```

| część | czym jest |
|---|---|
| `trigger` | CO uruchamia scenariusz — dokładnie jedno z: **warunek** (odczyt urządzenia przekracza próg: `{device, provider, attribute, op, value, forSeconds?}`), **harmonogram** (`{kind:"daily", time:"22:00", weekdays:[1..7]?}` albo `{kind:"interval", minutes:30}`), **ręczny** (fraza głosowa lub przycisk Uruchom w panelu) |
| `conditions` | opcjonalne warunki, które WSZYSTKIE muszą być spełnione przy wyzwoleniu: porównania urządzeń (ta sama forma co warunek-wyzwalacz) i/lub okno czasowe (`{window:{start,end}}`, nocne przechodzą przez północ) |
| `actions` | uporządkowana kaskada: `{type:"device", …}` (sterowanie urządzeniem), `{type:"wait", seconds}` (pauza między krokami, ≤ 300 s), `{type:"notify", text}` (push na telefony), `{type:"tool", plugin, args}` (wołanie dowolnego innego narzędzia holai), `{type:"scenario", name}` (uruchomienie istniejącego scenariusza — łańcuchy kończą się na głębokości 3, a scenariusz nie może uruchomić samego siebie, więc przypadkowa pętla A→B→A się zatrzymuje) |
| `phrases` | dodatkowe aliasy głosowe dla dopasowania przy uruchamianiu („wychodzę”, „dobranoc”, …) |
| `cooldownSeconds` | minimalna liczba sekund między dwoma wyzwoleniami tego samego scenariusza (domyślnie 300) — flapujący czujnik nie może ostrzeliwać kaskady seriami |

## Jak działa silnik

- **Tik timera** (domyślnie co 20 s, `checkSeconds` w ustawieniach
  pluginu) ocenia włączone scenariusze w procesie rdzenia — ten sam
  wzorzec planisty w procesie ze strefą czasową co plugin orbit. Bez
  sidecarów i zewnętrznych planistów.
- Odczyty urządzeń przychodzą z **wtyczek urządzeń**: każdy tik
  odświeża migawkę przez każdego skonfigurowanego **dostawcę**
  (domyślnie `tuya`), wołając jego akcję narzędzia `devices` (migawka
  jest cache'owana na minutę — cichemu domowi wystarcza jedno wołanie
  dostawcy).
- **Wyzwalacze warunkowe odpalają na PRZEJŚCIU**: odczyt musi opuścić
  strefę progu i do niej wrócić, zanim scenariusz znów odpali (plus
  ochłodzenie). `forSeconds` wymaga, by warunek trzymał tyle czasu
  ciągle (np. „powyżej 30° przez 2 minuty”) — szarpnięcie czujnika nie
  odpala kaskady.
- **Harmonogramy** odpalają raz w pasującej minucie (codziennie, z
  opcjonalną maską dni tygodnia) albo co N minut (interwał).
- Akcje lecą **po kolei**; nieudany krok jest logowany, kaskada leci
  dalej (jedno urządzenie offline nie blokuje reszty); każde wyzwolenie
  zapisuje się w scenariuszu (`lastFiredAt`, `firedCount`, `lastError`)
  i wychodzi jako zdarzenie `scenarios.fired` na telefony.

## Dostawcy — skąd urządzenia

Silnik mówi z każdą wtyczką urządzeń jedną konwencją: jej narzędzie musi
przyjmować `devices` (→ `data.devices`: wiersze z `id`, `name`, mapą
`status` kodów DP, `online`) i `control`
(`{device, command, value, outlet}` — nazwy dopasowywane rozmycie).
`tuya` spełnia to dzisiaj; przyszła integracja urządzeń potrzebuje
jedynie tych dwóch akcji, a nazwa jej narzędzia wchodzi na listę
dostawców na stronie pluginu (panel Ustawienia) — i wszystkie jej
urządzenia od razu stają się materiałem na scenariusze.

Akcja `devices` pokazuje żywy rejestr — urządzenia każdego dostawcy z
ich wielkościami; po tym samym asystent uczy się, co można wpiąć w
scenariusz.
Odwołania do urządzeń przeżywają zmiany nazw: scenariusz wiąże urządzenia po id (nazwa służy tylko do wyświetlania), więc zmiana nazwy urządzenia u dostawcy nie blokuje ani edycji, ani uruchamiania — edytor pokazuje aktualne nazwy, a zapis kanonizuje zapisane.

## Głosem

Typowe frazy (asystent składa scenariusz strukturalnie; narzędzie
sprawdza nazwy po rejestrze i na pudle odpowiada najbliższymi
istniejącymi urządzeniami):

- „Zrób scenariusz: jeśli temperatura w przedpokoju przekroczy 30 stopni
  na dwie minuty, wyłącz gniazdko grzejnika i powiedz mi o tym.”
- „Codziennie o dwudziestej trzeciej wyłącz całe światło i zamknij
  żaluzje.” (scenariusz harmonogramowy; asystent wypisze po jednej akcji
  na każde światło)
- „Uruchom scenariusz Wychodzę.” — a krótka forma też działa:
  „**Wychodzę**” / „dobranoc” uruchamiają scenariusz, którego NAZWA albo
  `phrases` pasuje do wypowiedzianych słów (dokładnie → prefiks →
  pokrycie słów). Gdy nic nie pasuje, odpowiedź wypisze dostępne nazwy —
  i następujące po tym „stwórz go” idzie naturalnie.
- „Jakie są scenariusze?”, „Włącz/Wyłącz scenariusz …”, „Usuń scenariusz
  …”.

Scenariusz odpala się głosem nawet gdy jego wyzwalacz to warunek albo
harmonogram — uruchomienie ręczne po prostu wykonuje kaskadę teraz.

## Strona panelu (`#/pui/scenarios`)

- **Karty scenariuszy** — nazwa, streszczenie wyzwalacza, warunki, lista
  akcji, przełącznik, **Uruchom**, informacja o ostatnim wyzwoleniu
  (czas, licznik, ostatni błąd), edycja i usuwanie.
- **Edytor** — nazwa + aliasy głosowe; wybór wyzwalacza (ręcznie /
  warunek / codziennie / interwał) z listami dostawcy, urządzenia i
  wielkości zasilanymi z żywego rejestru; kreator warunków (dodatkowe
  warunki + okno czasowe); kreator akcji (krok urządzenia, pauza,
  powiadomienie, ogólne wołanie narzędzia) ze zmianą kolejności;
  ochłodzenie.
  Edytor jest ograniczony żywym rejestrem: listy urządzeń pokazują
  domyślnie tylko urządzenia online (zaznaczenie „uwzględnij offline”
  znosi filtr wszędzie), wielkości oferują dokładnie kody zgłaszane
  przez wybrane urządzenie, operator i pole wartości podążają za typem
  wielkości (wartości logiczne dostają „=”/„≠” i wybór wł/wył, liczby
  pełen zestaw i pole numeryczne), a akcje urządzenia listują tylko
  urządzenia sterowalne — czujnik można obserwować w wyzwalaczu lub
  warunku, ale nie przełączyć. Okno otwiera się z krótką instrukcją:
  tworzenie ręczne, „trzymaj (s)”, ochłodzenie i konwencja sekund.
- **Debugowanie (próba na sucho)** — przycisk Debuguj (na kartach i w
  edytorze) sprawdza scenariusz względem żywego rejestru: czy warunek
  wyzwalacza jest teraz spełniony (z bieżącym odczytem urządzenia),
  które strażniki obowiązują i co zrobiłoby każde działanie — nic nie
  jest wykonywane ani zapisywane. Edytor ma pole „próba na sucho”
  (domyślnie zaznaczone); odznacz, aby naprawdę uruchomić kaskadę
  (w tle). Debugowanie w edytorze działa na NIEZAPISANYM stanie —
  można przetestować przed zapisaniem.
- **Ustawienia (admin)** — lista narzędzi dostawców (po przecinkach) i
  interwał sprawdzania.

## Narzędzie `scenarios`

`POST /api/v1/tools/scenarios` (role `user+`):

| akcja | argumenty | co robi |
|---|---|---|
| `list` | — | scenariusze ze streszczeniami wyzwalaczy/akcji i stanem wyzwoleń |
| `devices` | — | żywy rejestr urządzeń (po dostawcach: urządzenia + kody wielkości) |
| `create` | `name`, `trigger`, `actions`, opcjonalne `phrases`, `conditions`, `cooldownSeconds`, `enabled` | utworzenie scenariusza (z kontrolą: nieznanym urządzeniom/wielkościom odpowiadają najbliższe istniejące) |
| `run` | `name` albo `query` | uruchomienie scenariusza teraz (rozmyte dopasowanie po nazwach + frazach) |
| `enable` / `disable` | `name` | włączenie/wyłączenie scenariusza |
| `delete` | `name` | usunięcie scenariusza |

## Trasy (backend strony pluginu)

| Metoda/ścieżka | Rola | Co robi |
|---|---|---|
| `GET /api/v1/plugins/scenarios/scenarios` | user | pełna lista scenariuszy |
| `POST /api/v1/plugins/scenarios/scenarios` | admin | utworzenie/aktualizacja (body niesie `id` przy aktualizacji) |
| `DELETE /api/v1/plugins/scenarios/scenarios?id=` | admin | usunięcie |
| `POST /api/v1/plugins/scenarios/run` | user | `{id}` — uruchom teraz |
| `POST /api/v1/plugins/scenarios/toggle` | admin | `{id, enabled}` |
| `GET /api/v1/plugins/scenarios/registry` | user | migawka urządzeń po dostawcach |
| `GET /api/v1/plugins/scenarios/settings` | user | dostawcy + interwał sprawdzania |
| `PUT /api/v1/plugins/scenarios/settings` | admin | `{providers: [nazwy narzędzi], checkSeconds}` |

## Magazyn i limity

Wszystko żyje w `ctx.sqlStore('scenarios')` (centralna baza — jedzie w
zipie kopii zapasowej z resztą stanu domu); silnik trzyma tylko w
pamięci stan pracy (znaczniki „uzbrojone od”, flagi uruchomień), więc po
restarcie wyzwalacze warunkowe ładują się od nowa — księgowanie
ochłodzenia (`lastFiredAt`, `lastFiredDay`) jest utrwalane i przeżywa.
Akcje `notify` i pushe wyzwoleń używają magistrali zdarzeń rdzenia (typ
`notify`) — telefony dostają je jak każde inne zdarzenie domowe.

## Testowanie

`server/tests/scenarios.js` leci w całości offline przeciw fałszywemu
narzędziu dostawcy (`node tests/scenarios.js`): walidacja tworzenia,
semantyka przejścia + trwania + ochłodzenia, warunki i okna czasowe,
uporządkowane kaskady z pauzami, rozmyte uruchamianie po nazwach i
frazach, harmonogramy dzienne/interwałowe, włączanie/wyłączanie/usuwanie
i przetrwanie restartu silnika.
