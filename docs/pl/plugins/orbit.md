# orbit — miejsce, czas i cały Twój dzień

Złączony plugin geo/data-czas/kalendarz: mówi asystentowi, **gdzie jest
dom, która jest tam godzina, jaka panuje pogoda, jakie zapowiadają się
święta i kto ma urodziny**. Agent wybiera go dla „jaka będzie pogoda”,
„przypomnij o 7:30”, „kiedy jest Wielkanoc”, „kto niedługo ma urodziny” — a
fallback czatu Ollama w każdym kroku dostaje skondensowaną linię `facts`
ze wszystkimi tymi danymi, więc ogólne pytania („te dni w Polsce są
świąteczne?”) dostają realne dane, nie halucynacje.

Wszystko działa bez kluczy API na darmowych publicznych usługach; bez
internetu plugin mówi, czego nie udało się pobrać, i nigdy nie psuje kroku
głosowego.

## Instalacja

Wbudowany plugin (ekran Plugins → włącz). Używa:

- **Open-Meteo** geokodowanie + prognoza (`api.open-meteo.com`,
  `geocoding-api.open-meteo.com`) — bez klucza, bez limitów;
- **Nager.Date** (`date.nager.at`) — święta państwowe po kodzie kraju ISO
  (kraj miejsca domowego wynika automatycznie z ustawionego miejsca).

## Ustawienie

1. Głosowo: „ustaw lokalizację domu na [*Berlin*]” — albo przez UI admina.
2. UI admina: pole Place geokoduje nazwę (podpowiedzi Open-Meteo, wybierz
   kliknięciem). Zapis trzyma szerokość/długość, kraj i lokalną strefę
   czasową — całkowita data/godzina i budziki liczone są w tej strefie, nie
   serwerowej.
   Język harmonogramowanych powiadomień (budziki, przypomnienia o
   urodzinach i świętach) przełącza się na stronie pluginu — domyślnie
   angielski.

Strona pluginu jest podzielona logicznie: **wiersz statusu** (lokalne
data/godzina i aktualna temperatura) oraz sekcja **domowa lokalizacja** —
aktualny adres (nazwa, region, kraj, współrzędne, strefa czasowa) pokazuje
się od razu w jednej karcie, a **wybór miejsca na mapie bez kluczy** —
wbudowana mapa Leaflet (kafle OpenStreetMap, pliki przy pluginie, żadne
klucze API) — zamienia go **w tej samej karcie** tylko gdy miejsca jeszcze
nie ma albo po naciśnięciu „Zmień” („Zamknij” wraca do widoku adresu):
kliknij, by postawić pinezkę, i potwierdź „Set as home”, albo naciśnij
„My location” (geolokalizacja przeglądarki). Mapa inicjuje się leniwie —
strona nie ładuje kafli, póki selektor nie jest naprawdę otwarty.
Współrzędne pinezki dostają czytelną dla człowieka nazwę przez
geokodowanie wsteczne Nominatim (też bez kluczy), więc akcja
`set_location` przyjmuje i nazwę `place`, i `latitude` + `longitude`.
**Język powiadomień push** dla zaplanowanych notyfikacji mieszka we
własnej sekcji na dole strony — ustawia język wyłącznie proaktywnych
powiadomień pluginu (budziki, urodziny, święta); odpowiedzi głosowe
zawsze idą w języku zapytania użytkownika.

## Akcje narzędzia (POST /api/v1/tools/orbit)

| akcja | dodatkowe parametry | co robi |
|---|---|---|
| `status` | – | zdjęcie całości: miejsce, czas lokalny, pogoda teraz, budziki, najbliższe urodziny/święta |
| `facts` | – | to samo jedną zwięzłą linią — tak wywołuje Ollama |
| `now` | – | data, godzina, dzień tygodnia, strefa czasowa domu |
| `set_location` | `place` | geokodować nazwę miejsca i uczynić je lokalizacją domu |
| `weather` | `days?` (1–7, domyślnie 3), `place?` | prognoza dla domu (albo innego miejsca) |
| `alarms` | – | lista ustawionych budzików |
| `alarm_add` | `time` (HH:MM) ALBO `in` (`15`, `"15m"`, `"2h30"`, `"1:30"` — minuty/interwał; forma „ustaw budzik za 15 minut”), `date?` (`RRRR-MM-DD`, `DD.MM.`, `today`/`tomorrow` — domyślnie dzisiaj), `label?`, `repeat?` (`once`/`daily`/`weekdays`), `weekdays?` (`Mon,Wed` lub `1,3`) | ustawić budzik (interwały względne przeliczane są na bezwzględną godzinę strefy domowej; datowane nie mogą być w przeszłości); dzwoni pushe­m na telefon (szyna zdarzeń `notify`) i odtwarzany na docelowym głośniku (`speaker?`, np. «kuchnia») — albo na wszystkich, gdy nie ma celu |
| `alarm_remove` | `id` lub `all: true` | usunąć budzik / wszystkie |
| `birthdays` | – | urodziny wg „za ile dni” |
| `birthday_add` | `name`, `date` (RRRR-MM-DD lub DD.MM.) | dodać osobę (można głosem) |
| `birthday_remove` | `name` | usunąć osobę |
| `birthdays_import` | `text` | wkleić listę kontaktów (osoba na linię: `Imię, RRRR-MM-DD`; znosi CSV/średnik/dwukropek) |
| `holidays` | `country?` (ISO-2), `year?` | święta państwowe z Nager.Date wraz ze stwierdzeniami „za N dni” |

Kształt wyniku jest standardowy `{success, message, data}` — agent mówi
`message`: „budzik 7:30 w dni robocze na światło kuchenne ustawiony”, „w
tym tygodniu 3 urodziny: Anna za 3 dni (22.)…”.

## Przypomnienia o urodzinach i budziki (szyna zdarzeń gospodarza)

Plugin trzyma harmonogram działający w procesie jądra:

- każdy budzik zgodny z bieżącą minutą w strefie czasowej domu wybija dokładnie
  raz (`ctx.publish('notify', …)` → hub popycha na telefony); jednorazowe
  `once` zaznaczane są potem jako zrobione; głośnik odtwarza budzik w momencie wyzwolenia: z celem `speaker`
  («kuchnia») tylko ten głośnik, bez celu — wszystkie; zdarzenia zagrożeń
  o priorytecie `alarm` brzmią jako «Alarm! …» na wszystkich głośnikach
  (patrz [speaker.md](../speaker.md) «Alarmy»).
- urodziny: raz dziennie (9:00 czasu domowego) — kto ma **dzisiaj** i kto w
  najbliższych 7 dniach;
- święta: gdy najbliższe święto państwowe jest w zasięgu 3 dni — jednokrotny
  komunikat dzienny.

Stan „już wybity” jest trwały (SQLite `plugin-orbit-…`), więc restart jądra
nie wybije tej samej minuty dwa razy. Usunięcie danych pluginu czyści
budziki i urodziny do zera.

## UI admina

Ekran Plugins → strona orbit: linia statusu, szukanie miejsca, tabela
budzików (dodaj/usuń), tabela urodzin z importem (wklej listę albo wczytaj
plik CSV/JSON z dysku) i święta roku. W pełni przetłumaczone (siedem języków)
jak cała reszta pulpitu.

## Diagnoza

- „brak ustawionej lokalizacji…” → miejsce nie było nigdy ustawiane
  (`set_location` albo UI).
- Błędy pogody/świąt wracają dosłownie, gdy odpowiednia usługa nie działa —
  spróbuj później; budziki i przypomnienia nie zależą od nich (wystarczy im
  czas lokalny).
- Push nie przychodzi → sprawdź połączenie telefonu z hubem
  ([../hub.md](../hub.md)); typ zdarzenia na szynie to `notify`.
