# Panel administratora

Web SPA serwowana przez rdzeń pod `/admin` (Vite + Svelte 5 runes + Tailwind v4;
budowa żyje w `server/dashboard`, zbudowany bundle jest wypiekany
w obraz rdzenia). Widoczność ekranów zależy od roli użytkownika — pełny zestaw
widzi tylko `admin`.

```text
Login
└── Overview
    ├── Plugins ── Plugin detail
    ├── Marketplace (npm)
    ├── Voice console
    ├── Users & roles
    ├── AI provider
    ├── Env variables
    ├── Software updates (admin)
    ├── Remote access
    └── Audit log
```

1. **Login** — nazwa użytkownika/hasło → JWT; rola decyduje o widocznych
   ekranach i dostępnych narzędziach. Wygasła sesja jest obsłużona przy
   KAŻDYM żądaniu, ale pojedynczy 401 sam z siebie nie wyrzuca
   użytkownika: aplikacja najpierw ponownie pyta `/auth/me` z tym samym
   tokenem — dopiero naprawdę martwa sesja wylogowuje, otwiera ekran
   logowania i pokazuje planszę „sesja wygasła” z nazwą żądania, które ją
   urwało — żadna strona nie zostaje w nieskończonym ładowaniu.
2. **Dashboard** — siatka widżetów na układzie 4-kolumnowym (2 na telefonach,
   szerokie widżety dopasowują się do węższej siatki). Nad siatką trzyma się
   na stałe **pasek systemowy** (pulsujące punkty zdrowia rdzenia / STT /
   TTS — puls jest czysto kosmetyczny, samo sprawdzenie idzie z odświeżaniem
   co 30 s —, włączone pluginy i aktywny dostawca AI są wyrównane do prawej
   bez punktów: to liczniki, nie żywe statusy). Każdy **plugin może
   oferować
   widżety** (deklarowane w manifeście — patrz
   [plugins-api.md](plugins-api.md), „Dashboard widgets"): cameras pokazuje
   ostatnią migawkę ruchu, Tuya łączy szybkie przełączniki urządzeń z
   **wykresami czujników** — sparkline za 24 h na każde odczyt (temperatura,
   napięcie, prąd, moc, energia, wilgotność, natężenie oświetlenia,
    bateria) z aktualną wartością i znakiem ↑/↓ względem średniej z 24 h —
    i przez hook w czasie działania **kartę wykresów per urządzenie**
    (dodaje się z selektora, te same wykresy plus przełącznik), scenarios
    przyciski szybkiego uruchomienia, Orbit aktualną pogodę,
   backup wiek ostatniej kopii; jądro daje też kafelek żywych zdarzeń.
   Każdy użytkownik układa swój panel sam: **Edit layout** włącza tryb
   przeciągania (na zdarzeniach pointer, działa na dotyku) — przeciągnięcie
   kafelka przesuwa go w przepływie, przycisk rozmiaru przechodzi przez jego
   pole w granicach min/max z manifestu (1×1, 2×1, 1×2, 2×2 …), ✕ go usuwa,
   a dodawanie idzie przez selektor jeszcze nieumieszczonych widżetów;
   Save zapisuje układ per użytkownik, Cancel go cofa. Każdy kafelek ma
   też przycisk ⚙ tylko na kafelkach widżetów deklarujących ustawienia
   (patrz [plugins-api.md](plugins-api.md), „Widget settings"): otwiera się
   modal z jego własnymi opcjami — przegląd Tuya filtruje tylko-online
   kontra wszystkie urządzenia plus listę zaznaczeń per urządzenie, karta
   urządzenia wybiera okres wykresu (24 h / 7 d / 30 d) i kreślone
   parametry. Przegląd Tuya to tylko przełączniki, karty urządzeń to tylko
   wykresy; jego selektor ustawień pokazuje tylko urządzenia z
   przełącznikiem, a przełączenie z kafelka najpierw prosi o potwierdzenie
   ✓/✕ (po kilku sekundach samo się cofa); ten sam widżet można umieścić
   kilka razy z różnymi
   ustawieniami — dwie karty jednego urządzenia, jedna dla temperatury,
   druga dla wilgotności.
3. **Plugins** — tabela (nazwa, wersja, włączenie, zakresy, `minRole`) z
   enable/disable, aktualizacją i rollbackiem. Przepływ aktualizacji pokazuje
   **okno dialogowe diffu uprawnień** („nowa wersja żąda `system:exec` —
   zatwierdzasz?”) i pasek postępu etapów migrate → swap → health-check.
4. **Plugin detail** — przeglądarka manifestu, historia wersji, stan migracji,
   ścieżka audytu per plugin.
5. **Marketplace (npm)** — wyszukiwanie, instalacja i aktualizacja pluginów z
   rejestru npm; każdy wiersz nosi odznakę zaufania (oficjalny = scope npm
   organizacji, zatwierdzony = sprawdzona lista organizacji, niesprawdzony =
   jawne potwierdzenie na własne ryzyko); patrz
   [marketplace.md](marketplace.md).
6. **Voice console** — nagrywanie z mikrofonu przeglądarki → wysyła `.wav` do
   `/voice`, odtwarza odpowiedź TTS; pokazuje transkrypcję + wybrane narzędzie +
   argumenty. Główny ekran do debugowania dopasowania narzędzi przez agenta.
7. **Users & roles** — członkowie gospodarstwa, lista rozwijana ról
   (admin/user/guest/kid), ograniczenia czasowe dla dzieci, rejestracja
   profili głosowych do rozpoznawania mówcy.
8. **AI provider** — przełącznik dostawcy (mock / lokalny Ollama / Llama.cpp /
   OpenAI / Anthropic / OpenRouter), wybór modelu, temperatura, provider fallbackowy.
   Each provider keeps its own settings (model, base URL, key); the
   selected one is the default that answers requests.
9. **Env variables** — lista kluczy z maskowanymi wartościami; sekrety można
   nadpisać, ale po zapisaniu nigdy więcej obejrzeć.
10. **Aktualizacje oprogramowania** (admin) — bieżąca wersja, kanał stable/unstable, „sprawdź aktualizacje”, dostępne wydanie z jego notatkami i potwierdzany przepływ **Aktualizuj teraz** (migawka bazy → aktualizator hosta → sprawdzenie zdrowia, żywy postęp) plus **Wycofaj** jednym kliknięciem — aktualizacje wykonuje się tylko tutaj; w trybie ręcznym panel odsyła do dokumentacji. Szczegóły w [deployment.md](deployment.md) → „Aktualizacje oprogramowania i wycofanie”.
11. **Remote access** — stan tunelu hub, kod QR połączenia (kodowany jako
    `holai://connect?hub=…&home=…&key=…&ek=…`), poświadczenia huba,
    rejestracja / rotacja klucza par; patrz [hub.md](hub.md). Rotacja zachowuje poprzedni klucz par jako gracja legacy — telefony ze starym kodem dalej działają i aktualizują się same; odwołanie („revoke old phones”) to twarde odcięcie, wszystkie stare kody przestają działać.
12. **Audit log** — filtrowalna tabela: kto, kiedy, które narzędzie, argumenty, wynik;
    eksport CSV. Kolumna Result pokazuje zapisaną odpowiedź — wynik
    narzędzia, odpowiedź agenta albo treść JSON trasy pluginu (pełny
    tekst w podpowiedzi); eksport CSV też ma kolumnę result.
    Pole wyboru nad polem narzędzia przełącza między „tylko” a „ukryj”
    (zaznaczone — pokazywać tylko to narzędzie, odznaczone — ukryć jego
    wpisy).
   Every chat/voice request also logs the AGENT step as tool "agent":
   which provider decided and answered (e.g. "openrouter/nvidia/…" —
   external LLM usage is visible here), the question, the language and
   the tool it called — plus the answer that came back.
13. **Priorytety zdarzeń** — tagi zdarzeń domu: zasada dopasowuje typ, źródło i/lub fragment tekstu i nadaje `moderate` (powiadomienie na telefonach — np. osoba na kamerze) albo `alarm` (telefony grają syrenę nawet w tle, głośnik wypowiada komunikat — pożar, gaz, woda). Zdarzenia dzieją się tylko w przyszłości, więc zasady są ręczne; lista „ostatnie zdarzenia” (od restartu) pozwala oznaczyć miniony zdarzenie i prefillować zasadę; lista jest filtrowalna (typ, źródło, priorytet, wyszukiwanie po tekście i parametrach) i pokazuje parametry każdego zdarzenia — wiersz `tool.call` ujawnia, które narzędzie zadziałało, kto je wywołał i z jakim wynikiem. Pierwsze trafienie wygrywa, bez zasady obowiązuje normal; zdarzenia moderate/alarm trafiają też do dziennika audytu jako narzędzie `events`.
14. **Uprawnienia AI** (admin) — czego AI może używać samodzielnie, per użytkownik
    ([architecture.md](architecture.md) „Uprawnienia AI i zgoda”): trzy tryby na obiekt —
    `zezwól zawsze`, `pytaj za każdym razem` (domyślnie: dialog w aplikacji /
    mówione tak-nie na głośniku) i `odmów`. Strona wymienia zewnętrzne usługi AI,
    akcje sterujące każdego narzędzia i urządzenia tuya; oczekującą prośbę można
    potwierdzić też pośrednio tutaj — przycisk „Zawsze” w dialogu aplikacji pisze
    do tego samego magazynu. Zmiany trybów trafiają do audytu.
15. **Strony pluginów** — każdy zainstalowany plugin z blokiem `ui` manifestu
    automatycznie dostaje pozycję nawigacji i renderuje się wewnątrz panelu pod
    `#/pui/<plugin-name>`; narzędzia społeczności z konfiguracyjnym UI
    zachowują się przy tym jak pełnoprawne ekrany (kontrakt strony:
    [plugins-api.md](plugins-api.md)).

## i18n panelu

UI dostarcza en/ru/es/de/pl/fr/nl. Napisy żyją w jednym pliku
(`dashboard/src/lib/i18n.ts`); język jest automatycznie wykrywany z ustawień
narodowych przeglądarki, przełącznik nadpisania leży na dole paska bocznego
i utrwala się w `localStorage 'holai_lang'`; brakujące klucze spadają do angielskiego
(nigdy pusty tekst). `dashboard/tests/i18n-keys.mjs` gwarantuje, że każdy
język obejmuje TEN SAM zestaw kluczy. Zmiana języka aktualizuje otwarte strony
pluginów na żywo (zdarzenie storage, bez przeładowania). Przełącznik
słońce/księżyc obok wyboru języka zmienia wspólny motyw czarno-biały —
domyślnie czarny, wybór utrzymuje się w przeglądarce (localStorage), a strony
pluginów również za nim podążają.

## Uwagi rozwojowe

- Tryb dev: `npm run dev` w `server/dashboard` (Vite proxy `/api` + WS na
  port 8080).
- Zmiana stylu komponentu nie pojawia się w `/admin`, dopóki nie wykonano
  `npm run build` w `server/dashboard` i restartu/przebudowy rdzenia.
- Konwencje: Svelte 5 runes (`$state`, `$derived`) — nie tradycyjna
  reaktywność `let`; prymitywy stylu shadcn w `src/lib/ui/*.svelte`; całość HTTP przez
  `src/lib/api.ts` (JWT z auth store).
