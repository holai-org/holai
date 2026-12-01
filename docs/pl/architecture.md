# Architektura

## Agent AI i wzorzec Tools

Rdzeń systemu działa jako **Agent**; pluginy służą jako **Narzędzia (Tools)**, które AI może dynamicznie wywoływać. Każdy plugin rejestruje się z precyzyjnym opisem JSON swoich możliwości; agent dopasowuje żądanie do narzędzi dostępnych dla bieżącego użytkownika i wykonuje wybrane.

Przejście przez potok głosowy (pełny pipeline):

1. Klient nagrywa audio w `.wav` (16 kHz PCM) i wysyła je do rdzenia.
2. STT — rdzeń przekazuje audio do kontenera faster-whisper i otrzymuje
   transkrybowany tekst.
3. Agent — tekst trafia do modelu AI (mock matcher, lokalny lub chmurowy
   LLM — patrz [agent-and-language.md](agent-and-language.md)), który dopasowuje
   żądanie do dostępnych narzędzi.
4. Wykonanie narzędzia — rdzeń wywołuje `execute()` pluginu; wynikiem jest
   obiekt `{success, message?, data?, error?}`, którego `message` jest tym, co
   słyszy użytkownik.
5. TTS i odpowiedź — piper syntetyzuje odpowiedź; klient otrzymuje JSON + audio
   odpowiedzi.

```mermaid
graph TD
    Client[Flutter Client] -->|1. POST .wav| Core[holai Core Node.js]
    Core -->|2. Transcribe| Whisper[Faster-Whisper]
    Core -->|3. Agent| Agent[AI Agent Layer]
    Agent -->|4. Tool| Plugins[Plugins Engine]
    Plugins -->|execute| Tool[Specific Plugin]
    Core -->|5. Synthesize| Piper[Piper TTS]
    Core -->|6. JSON + .wav| Client
```

Stan, pluginy i szczegóły przechowywania opisano poniżej; powierzchnia REST
jest w [api.md](api.md), panel administratora w [dashboard.md](dashboard.md).

## Stan żyje w bazie danych

Użytkownicy, ustawienia, zmienne środowiskowe, wybór włącz/wyłącz pluginów, blokada pluginów oraz DZIENNIK AUDYTU żyją w bazie SQLite (`holai.db`) — tabela `store` (jeden wiersz na logiczny magazyn, wartość JSON: użytkownicy / ustawienia / env / stan pluginów / plugins-lock) i tabela `audit` (wyodrębnione kolumny filtrujące + pełny JSON zdarzenia, rzeczywiste filtrowanie SQL). Klasy interfejsu `store` (`SqlStore`) są drop-in kompatybilne ze starymi magazynami plików JSON, więc trasy i usługi pozostają nietknięte.

- `holai.db` jest JEDYNYM trwałym magazynem stanu — bez awaryjnych plików JSON i bez migracji z plików legacy: brakujący wiersz magazynu zostaje po prostu wypełniony domyślnymi wartościami magazynu przy starcie. Plik leży w katalogu danych (`data/holai.db`, nadpisuje `DB_PATH`); legacy-kopia w katalogu głównym przemieszcza się przy następnym starcie.
- Historia wiadomości/konwersacji jest ŚWIADOMIE nieutrwalana w ten sposób (odpowiedzi głosowe to ulotne audio); retencja dziennika czatu należy do magazynu mediów.
- Kopię zapasową całej instancji robi wtyczka **backup**
  ([plugins/backup.md](plugins/backup.md)): według harmonogramu wysyła zip z samego zrzutu bazy (format 2 — stan każdej wtyczki i tak jest w bazie, w wierszach `ctx.sqlStore`) do Google Drive (domyślnie)/FTP/S3 i przywraca go na świeżej instalacji. Ręcznie: skopiuj `holai.db` (+ katalogi mediów). Stare ZIP-y formatu 1 z `data/plugin-data/**` nadal da się przywrócić — wtyczki re-importują swoje pliki JSON do bazy przy pierwszym odczycie. Usunięcie pliku bazy skutecznie resetuje gospodarstwo domowe (użytkownicy/ustawienia/env/wybór pluginów wracają do wartości domyślnych: domyślny admin/admin, provider mock, brak kluczy env).

## Uprawnienia i role

Kontrola dostępu jest podzielona na dwie warstwy: **kto pyta** (role użytkowników) i **co pluginowi wolno zrobić** (zakresy uprawnień). Obie są egzekwowane przez rdzeń przed wykonaniem jakiegokolwiek narzędzia.

### Role użytkowników

| Rola | Kto | Możliwości |
|------|-----|--------------|
| `admin` | Właściciel | Wszystko: instalacja/aktualizacja/usunięcie pluginów, konfiguracja env, przełączanie dostawcy AI, zarządzanie użytkownikami |
| `user` | Członek rodziny | Wywoływanie wszystkich pluginów oznaczonych `minRole: user`, podgląd stanu urządzeń |
| `guest` | Osoba tymczasowa | Tylko pluginy z `minRole: guest` (oświetlenie, muzyka); bez dostępu do historii, bez wrażliwych narzędzi |
| `kid` | Dzieci | Whitelist narzędzi + ograniczenia czasowe (cisza nocna). Brama roli przepuszcza tylko narzędzia zadeklarowane na najniższym poziomie `kid` — przechodzą je także goście i użytkownicy (światło, muzyka, czas/alarmy); whitelist per użytkownik zawęża dalej — zamki, kamery, backupy itp. nieosiągalne |

Wyznaczanie roli:

1. Klienci uwierzytelniają się tokenem JWT (wydawanym przy logowaniu); rola
   jest osadzona w tokenie.
2. Dla głosu opcjonalny krok rozpoznawania mówcy (osadzenie głosowe) mapuje
   audio na profil gospodarstwa; przy niskiej pewności żądanie spada do roli
   o najmniejszych uprawnieniach (`guest`).

### Zakresy uprawnień

Pluginy deklarują, czego potrzebują, w `manifest.json`. Agent widzi tylko narzędzia, które bieżący użytkownik może wywołać, a wykonanie narzędzia ponownie sprawdza zakresy w czasie wykonania (defense in depth):

```json
{
  "name": "manage_light",
  "permissions": {
    "scopes": ["devices:lights:write"],
    "minRole": "user"
  }
}
```

Konwencja zakresów: `<domain>:<resource>:<action>` — np.
`devices:lights:write`, `media:music:play`, `system:exec`,
`data:history:read`, `network:external` (jakikolwiek wychodzący wywołanie HTTP z
pluginu).

Wewnętrzne (rdzeniowe) operacje używają tej samej konwencji:
`plugins:install` / `plugins:update` / `plugins:remove`, `env:write` (wartości
są zawsze maskowane w odpowiedziach), `settings:ai-provider`.

### Przepływ egzekwowania

```text
voice/HTTP request → auth token / speaker ID → role
    → tool list filtered by role (the LLM only sees allowed tools)
    → agent picks tool → callTool()
    → permission check: role ≥ minRole AND scopes ⊆ user's granted scopes
    → execute → audit log (who, which tool, args, result, timestamp)
```

Każde wykonanie trafia do dziennika audytu, widocznego w panelu administratora —
więc zawsze można odpowiedzieć na pytanie „które polecenie wyłączyło światła o
3 w nocy”.

### Konfiguracja praw i uprawnień (praktyka)

Wszystko żyje w panelu; plik konfiguracyjny niepotrzebny.

| Co | Gdzie | Steruje |
|---|---|---|
| Konta i role | **Użytkownicy** | tworzenie użytkowników, wybór roli (`admin`/`user`/`guest`/`kid`), hasła |
| Biała lista narzędzi per użytkownik | **Użytkownicy** → „dozwolone narzędzia” | multiselekt po aktualnie zainstalowanych narzędziach (chipy-przełączniki, zapisywane jako lista po przecinku, `tuya, media_library`); pusto = wszystko, co pozwala rola. Odfiltrowane narzędzia znikają z listy narzędzi LLM I są odrzucane przy wykonaniu |
| Tryby uprawnień AI | **Uprawnienia AI** | per użytkownik: `zezwól zawsze` / `pytaj za każdym razem` / `odmów` dla zewnętrznych providerów, akcji sterujących narzędzi, pojedynczych urządzeń, pojedynczych scenariuszy (patrz „Uprawnienia AI i zgoda” niżej); przycisk „Zawsze” w dialogu zgody pisze do tego samego magazynu |
| Cisza nocna dzieci | **Użytkownicy** → przełącznik ciszy nocnej + początek/koniec | w oknie każde wywołanie narzędzia dziecka jest odrzucane (403, zanim cokolwiek ruszy) |
| Scope'y pluginów | **Marketplace** przy instalacji | zadeklarowane scope'y są pokazywane i zatwierdzane raz na instalację/aktualizację; nie per użytkownik |
| Tożsamość głośnika | `config.yaml` głośnika (`core.username/password`) | każdy głośnik loguje się JAKO użytkownik domu — głośnik w pokoju dziecka loguje się kontem dziecka, więc rola, biała lista, cisza nocna i zgoda dotyczą też go |

Praktyczny zestaw dla dziecka:

1. Załóż konto dziecka z rolą `kid` (własny login działa też w osobnej
   aplikacji na telefonie/tablecie dziecka).
2. Na białą listę daj narzędzia, których dziecko może używać — np. `tuya`
   dla lampy w jego pokoju i `media_library` dla muzyki. Uwaga na
   dwuwarstwowe ograniczenie: `kid` musi najpierw przejść `minRole` każdego
   narzędzia (najniższy poziom `kid` deklarują tylko światło, muzyka oraz
   czas/alarmy — przechodzą je też goście — zamki, kamery, backupy, scenariusze, akcje web są dla
   dzieci nieosiągalne niezależnie od whitelisty), a whitelist zawęża
   dopiero to, co zostało.
3. Włącz ciszę nocną (np. 21 → 7): w nocy AI odpowiada tylko na pytania
   ogólne — każde wywołanie narzędzia jest odrzucane z czytelnym komunikatem.
4. Daj dziecku **własny głośnik**: ustaw jego `config.yaml` na rdzeń
   z loginem/hasłem dziecka. Prośby głosowe z tego głośnika idą pod rolą
   dziecka — biała lista, cisza nocna i tryby uprawnień AI obowiązują tak
   samo jak na jego telefonie. W nocy pytanie ogólne nadal dostaje
   odpowiedź (bez narzędzia i bez providera, gdy odpowiada lokalny model),
   uruchamianie czegokolwiek w domu — nie.
5. Zgoda dla dziecka: prośbę w trybie `ask` podniesioną przez dziecko odpowiada
   albo dialog jego własnej aplikacji, albo **dowolny admin** (rodzic) —
   aplikacja rodzica wymienia oczekujące prośby całego domu i może je
   zdalnie zatwierdzić lub odrzucić. „Zezwalaj zawsze” staje się w praktyce
   decyzją rodzicielską.

Wszystko, co robi dziecko, trafia do tego samego dziennika audytu (użytkownik,
narzędzie, argumenty, wynik) — łącznie z tym, który zewnętrzny provider
odpowiedział, kiedy proszono o zgodę i kto jej udzielił.

## Dokąd trafia zmieniony kod

Wyróżniki układu źródeł (rdzeń to `server/src/`):

| Obszar | Pliki |
|---|---|
| Wejście HTTP + serwowanie UI pluginów | `server/src/index.js` |
| Ładowanie pluginów, montowanie tras, filtrowanie narzędzi | `server/src/core/PluginManager.js` |
| Aktualizacje pluginów stawiane etapami, marketplace npm | `server/src/core/PluginUpdater.js` |
| Stan SQLite + audyt | `server/src/core/sqlStore.js`, `server/src/core/audit.js` |
| Trasy potoku głosowego | `server/src/routes/voice.js`, `server/src/routes/chat.js` |
| Agent + dostawcy LLM | `server/src/services/agent.js` |
| Tunel zdalnego dostępu | `server/src/services/hubSession.js`, `hub/server.js` |
| Uwierzytelnianie maszynowe dla wywołań plugin→rdzeń | `server/src/core/auth.js` (JWT_SECRET) |

## Izolacja AI i integralność kodu

Zewnętrzne AI z wstrzykniętym promptem (lub po prostu wadliwe) nie może mieć nigdy prawa do łatania kodu holai ani dostępu do systemu operacyjnego. Obrona jest warstwowa:

- **Powierzchnia agenta to zamknięta lista narzędzi.** Model może wydać wyłącznie `{tool, args}` według podanych mu manifestów, a `callTool` waliduje każdy wywołanie ponownie: nieznane parametry są odrzucane, pola z `enum` (np. `action: on|off` u światła, `action: status|run` u backupu) działają jak biała lista wartości, typy string/liczba są ściśle sprawdzane (`PluginManager.validateArgs`). Żaden schemat nie zawiera wolnych ciągów shell, ścieżek ani fragmentów kodu — narzędzie „wykonaj komendę” nie istnieje. Rola, scope'y i (dla dzieci) cisza nocna są sprawdzane ponownie w chwili wykonania, nie tylko przy układaniu listy narzędzi.
- **Niebezpieczne prymitywy nigdy nie są narzędziami agenta.** Zapisy na poziomie kodu (instalacja z marketplace, odtworzenie pluginu, migracje) i uruchamianie procesów (kompilacja esphome, CLI backupu) żyją wyłącznie za trasami admina panelu; widoczne agentowi narzędzie backupu potrafi tylko `status`/`run`. Pakiety pluginów przychodzą z marketplace wybranego przez admina — instalacja przez admina to świadoma decyzja o zaufaniu.
- **Poziom OS (wdrożenie w Dockerze).** Kontener rdzenia działa z **głównym systemem plików tylko do odczytu** (`read_only: true`, `/tmp` na tmpfs): `server/src`, `node_modules` i `dashboard/dist` są fizycznie niemodyfikowalne w czasie działania — nawet w pełni skompromitowany proces nie może zmienić kodu; zapisywalne są tylko bind-mount pluginów, wolumen danych i `/tmp`, a możliwości Linuxa są ucięte (`cap_drop: [ALL]`, `no-new-privileges`). Podmieniony plik pluginu to jedyny pozostały trwały ścieżkodowy — folder plugins przeglądaj równie skrupulatnie jak marketplace.
- **Bez Dockera (bare metal).** Uruchamiaj `npm start` pod dedykowanym, nieuprzywilejowanym użytkownikiem OS i odbierz mu zapis (ACL NTFS / chmod) do `server/src`, `server/dashboard` i `node_modules`. Wtedy proces Node nie może patchować własnego kodu, nawet gdy jedna warstwa pęknie.

Integralność jest obserwowalna: każde wywołanie narzędzia, instalacja/odtworzenie pluginu i zmiana uprawnień trafia do dziennika audytu z użytkownikiem, który działał.

## Uprawnienia AI i zgoda

Osobna warstwa powyżej integralności kodu: CZEGO AI może używać samodzielnie, per użytkownik. Trzy tryby na obiekt — **allow** (działa swobodnie), **ask** (każde użycie czeka na potwierdzenie: dialog w aplikacji, mówione tak-nie na głośniku; domyślny) i **deny** (AI nie wolno tego dotykać). Obiekty:

| rodzaj | co |
|---|---|
| `provider` | zewnętrzna usługa AI (openrouter, openai, anthropic) — zapytania nie opuszczają domu bez zgody; lokalne ollama/llamacpp nigdy nie pytają |
| `tool` | akcje sterujące narzędzia (odtwarzanie muzyki, zapis w przechowalni, uruchomienie scenariusza …) — zapytania tylko-do-odczytu nigdy nie pytają |
| `device` | jedno sterowalne urządzenie (tuya control po rozwiązaniu urządzenia, pokoje manage_light) |
| `scenario` | jeden scenariusz zdefiniowany przez użytkownika (uruchomienie inicjowane przez AI) |

Mechanika: brama (`src/core/consent.js`) sprawdza tryb; przy `ask` publikuje zdarzenie `consent.request` i wstrzymuje potok, aż użytkownik odpowie (`POST /consent/respond`, timeout ~45 s → odmowa). Klient Flutter pokazuje dialog (pozwól raz / zawsze / odmów); mostek głośnika wypowiada pytanie i analizuje mówione tak-nie. „Zawsze” podnosi tryb obiektu. Zmiany trybów zarządza admin w panelu (strona Uprawnienia AI) i trafiają do audytu.

Logika napisana przez użytkownika nigdy nie pyta: autostart scenariuszy (zdarzenie, warunek, harmonogram) i kroki łańcuchów idą bez bramy — edytor scenariuszy to świadoma wola użytkownika. Mechanicznie: rdzeń oznacza każde wywołanie pseudoużytkownika pluginu flagą `ctx.aiCall = false` (PluginManager), a pluginy z bramą (tuya, manage_light, scenarios) pomijają wtedy `ctx.confirm` — wywołanie z czatu lub panelu przez prawdziwego użytkownika nadal pyta. Tak zewnętrzne AI nie może uruchomić urządzenia bez zgody, a udzielona zgoda jest odwoływana przełączeniem trybu na `deny` w panelu.
