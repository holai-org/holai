# composio — akcje w internetowych aplikacjach SaaS

Gotowy plugin, który daje asystentowi ręce w **1000+ internetowych
aplikacjach** (gmail, google_calendar, slack, github, notion, todoist,
spotify, linkedin, …) przez platformę
[Composio](https://composio.dev/). Agent wybiera toolkit, znajduje
dokładne narzędzie pod zadanie i uruchamia je — handshakes OAuth i
przechowywanie tokenów żyją po stronie Composio, dom trzyma tylko
klucze API.

## Tożsamości — jeden projekt na osobę

Klucz API Composio należy do jednego projektu, a każdy, kto go ma, może
dosięgnąć każdego połączonego konta w tym projekcie. Plugin routuje
więc każdego wywołującego do jego własnej tożsamości:

- **Członkowie** (user/admin/kid) mogą zapisać swój **osobisty klucz
  API** (własny projekt Composio) na stronie pluginu — wywołania
  narzędzi używają wtedy ich klucza i ich własnych połączonych kont pod
  użytkownikiem Composio `holai-<userId>`, tak że gmail/drive nikogo nie
  jest osiągalny przez kogoś innego.
- **Klucz domu** (env `COMPOSIO_API_KEY`) to fallback dla członków bez
  osobistego klucza. Jest opcjonalny, a admin może wyłączyć fallback
  (policy `deny`), tak że członek bez własnego klucza nie dostaje
  żadnego dostępu do narzędzi Composio.
- **Goście** nigdy nie dotykają tożsamości członków ani domu.
  Uruchamiają tylko to, na co zezwala osobna **tożsamość gościa**:
  własny klucz API (własny projekt), konta wyselekcjonowane przez
  admina pod użytkownikiem Composio `composio-guest`, oraz **allowlista
  slugów** narzędzi, które goście mogą uruchamiać. Typowa konfiguracja:
  dedykowane konto Google o najmniejszych uprawnieniach, któremu
  udostępniony jest dokładnie JEDEN dokument (dokument feedbacku) —
  udostępnianie Google ogranicza go do tego dokumentu; Composio łączy
  całe konta, nie pojedyncze dokumenty — i allowlista z samym narzędziem
  dopisywania do dokumentu.

Tożsamość per wywołujący jest możliwa, bo rdzeń przekazuje wywołującego
użytkownika do tool-ctx (`ctx.user`, patrz
[plugins-api.md](../plugins-api.md)).

## Jak to działa

- Plugin to cienka powłoka wokół oficjalnego SDK
  [`@composio/core`](https://www.npmjs.com/package/@composio/core)
  (zależność pakietu npm; deklarowana w `package.json` pluginu,
  instalowana przy instalacji pluginu).
- SDK jest wyłącznie ESM i wymaga node ≥ 22 — obraz rdzenia dostarcza
  node 22. Ładowany jest leniwie (`import()`), rozgrzewany raz przy
  starcie (`warmup()`), więc pierwszy głosowy request nie płaci za
  import.
- `COMPOSIO_BASE_URL` (magazyn env / process env) kieruje SDK na inny
  backend — używa go test offline oraz setupy self-hosted.
- Klucze żyją w centralnej bazie (`ctx.sqlStore`) — jeden sufiks klucza
  w widoku maskowanym, nigdy cudzy; każda operacja na połączonych
  kontach należy do wywołującego (członek może usuwać tylko konta
  widoczne w jego własnej tożsamości).

## Konfiguracja

1. **Zainstaluj plugin** (marketplace albo ekran Plugins; lokalny katalog
   `server/plugins/composio/` jest źródłem prawdy).
2. **Klucz domu (opcjonalnie)**: załóż konto Composio → skopiuj klucz API
   (composio.dev → Settings → API Keys) → panel → Settings → Env
   variables → `COMPOSIO_API_KEY = <key>`. To tylko fallback dla
   członków; goście nigdy go nie używają.
3. **Członkowie**: każda osoba tworzy własny (darmowy) projekt Composio,
   kopiuje klucz API i zapisuje go w panelu **Twój klucz Composio**
   strony pluginu, potem łączy swoje toolkity dla `holai-<userId>`.
4. **Feedback gości**: załóż drugi projekt dla tożsamości gościa →
   zapisz jego klucz + allowlistę w panelu administracyjnym
   **Tożsamości**; w Google udostępnij jedyny dokument feedbacku
   dedykowanemu kontu Google i połącz to konto dla tożsamości gościa.
5. Bez klucza dla wywołującego wszystko degraduje się do konkretnych
   podpowiedzi zamiast padać.

## Strona administracyjna (`#/pui/composio`)

- **Twój klucz Composio** — własny klucz zalogowanego członka
  (zapisz/usuń) plus linijka „acting as“ pokazująca, do której
  tożsamości rozwiązywane są wywołania narzędzi (własny klucz / klucz
  domu / tożsamość gościa) z maskowanym kluczem.
- **Tożsamości (admin)** — stan klucza domu + polityka fallback
  (`allow`/`deny`), wiersze członków jako pary user id + klucz, oraz
  tożsamość gościa (klucz pozostaje, gdy pole zostanie puste,
  allowlista jako slugy rozdzielone przecinkami).
- **Połączone toolkity** — konta tożsamości PODGLĄDAJĄCEGO ze swoim
  statusem Composio (połączenia `ACTIVE` to te, które narzędzia mogą
  wykonywać).
- **Dostępne toolkity** — najczęściej używane toolkity Composio
  (posortowane wg użycia) jako klikalne chipy z polem filtra; ta sama
  lista zasila też autouzupełnianie pola połączenia. Inne slugi nadal
  działają.
- **Połącz toolkit** — tworzy link autoryzacji Composio dla tożsamości
  podglądającego (admin dla widoku dom/gość; członek łączy swój
  własny) i odpytuje, aż konto się pojawi. Goście nie mogą łączyć
  sami — admin selekcjonuje konta gości.

## Narzędzie `composio`

`POST /api/v1/tools/composio` — każde działanie najpierw rozwiązuje
tożsamość WYWOŁUJĄCEGO (`ctx.user`); wywołania idą z kluczem i
użytkownikiem Composio tej tożsamości:

| action | args | co |
|---|---|---|
| `kits` | — | połączone toolkity tożsamości wywołującego z ich statusem — wywołaj najpierw, gdy nie wiadomo, co jest dostępne |
| `find` | `search`, opcjonalnie `toolkit`, `limit` (1–20, domyślnie 6) | szukanie narzędzi połączonych toolkitów; zwraca slug, nazwę, opis i schemę parametrów (klucze wymagane/opcjonalne); goście widzą tylko slugi z allowlisty |
| `run` | `tool` (slug z `find`), `args` (według schemy) | wykonanie narzędzia przez bezpośrednią ścieżkę wykonania SDK (wersjonowanie `latest` w stylu session); dla gości slug musi być w allowliście gościa |

Typowy flow agenta: `find {search:"send email"}` → wybrać
`GMAIL_SEND_EMAIL` → `run {tool:"GMAIL_SEND_EMAIL", args:{...}}`.
Wynik `run` jest cytowany z własnego payloadu `data` Composio; błędy
wypuszczają tekst błędu Composio (obcięty do 400 znaków).

## Trasy (backend strony pluginu)

| Metoda/Ścieżka | Rola | Co |
|---|---|---|
| `GET /api/v1/plugins/composio/status` | user | rozwiązana tożsamość wywołującego (źródło, maskowany klucz, policy, allowlista) |
| `GET /api/v1/plugins/composio/my-key` | user | stan własnej tożsamości członka |
| `PUT /api/v1/plugins/composio/my-key` | user | zapisanie/usunięcie własnego klucza API (`{apiKey}`) |
| `DELETE /api/v1/plugins/composio/my-key` | user | usunięcie własnego klucza |
| `GET /api/v1/plugins/composio/identities` | admin | stan domu, polityka, wiersze członków, wiersz gościa (wszystkie klucze maskowane) |
| `PUT /api/v1/plugins/composio/identities` | admin | wiersz członka `{userId, apiKey}`, wiersz gościa `{guest:true, apiKey, allow}` albo przełącznik `{policy}` |
| `DELETE /api/v1/plugins/composio/identities` | admin | usunięcie wiersza członka (`userId=`) albo tożsamości gościa (`guest=1`) |
| `GET /api/v1/plugins/composio/accounts` | guest | połączone konta tożsamości PODGLĄDAJĄCEGO (toolkit, status, utworzone) |
| `GET /api/v1/plugins/composio/kits` | guest | dostępne toolkity — posortowane według użycia Composio, z flagą "już połączony" |
| `POST /api/v1/plugins/composio/connect` | user | `{toolkit}` → link autoryzacji Composio dla tożsamości podglądającego (goście odrzuceni) |
| `DELETE /api/v1/plugins/composio/accounts?id=…` | user | usunięcie połączonego konta — tylko gdy należy do tożsamości wywołującego |

## Testowanie

`server/tests/composio.js` działa całkowicie offline przeciw
**fałszywemu backendowi Composio** (`node tests/composio.js`) —
sprawdza, który klucz API i który użytkownik Composio są używane przez
działania każdego wywołującego, politykę fallback, allowlistę gościa
(odmowa nie wykonuje wywołania chmurowego) i zachowanie `req.user` na
poziomie tras.

## Rozwiązywanie problemów

- **"This Composio API key is not valid"** — używany klucz dostał od
  Composio 401; sprawdź, czyj to klucz (strona pluginu pokazuje
  maskowany aktywny klucz).
- **"No Composio identity of yours is set … (the house fallback is
  disabled)"** — admin ustawił policy `deny`; dodaj osobisty klucz albo
  poproś admina o ponowne włączenie fallbacka.
- **Goście: "Composio guest access is not configured"** — tożsamości
  gościa jeszcze nie ma; admin dodaje ją w panelu Tożsamości.
- **"Guests may only run allowlisted tools"** — sluga nie ma na
  allowliście; admin dopisuje go (slugi wielkimi literami, oddzielone
  przecinkami).
- **Linki autoryzacji, które nigdy się nie kończą**: sprawdź, czy konto
  dotarło do panelu Composio; usuń przeterminowane konto tutaj i połącz
  ponownie.
- **`find` nic nie zwraca**: toolkit nie jest połączony — `kits`
  pokazuje, co istnieje; własne schematy auth (toolkity bez OAuth)
  wymagają najpierw utworzenia ich configs auth w panelu Composio.
- **10-sekundowe timeouty narzędzi przy pierwszym uruchomieniu**: SDK
  jest ogromne — plugin rozgrzewa import przy starcie; timeout tuż po
  przebudowie obrazu/restarcie oznaczał, że rozgrzewka jeszcze się nie
  skończyła, następne wywołanie jest szybkie.
