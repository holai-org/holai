# Tworzenie pluginów holai (kontrakt API)

Plugin holai to **jeden folder z `manifest.json` + `index.js`**, gdzie
`index.js` eksportuje obiekt z `execute(...)` (Narzędzie wywoływane przez agenta AI), opcjonalnie `routes(...)` (HTTP API administratora) plus `ui/index.html` (własny ekran panelu). Jeden plugin = JEDNO narzędzie: nazwa pluginu JEST nazwą narzędzia, a powierzchnia argumentów jest przełączana enumem `action` wewnątrz `execute`.

Rozwijasz w folderze `server/plugins/<name>/` swojej instancji, testujesz na żywo, a gdy gotowe — publikujesz dokładnie ten folder jako pakiet npm; od tej chwili użytkownicy instalują go z marketplace panelu wyszukiwaniem po słowie kluczowym ([marketplace.md](marketplace.md)).

## 1. Układ folderu

```text
my-plugin/
├── manifest.json      # the tool schema the AI sees + permissions + UI entry
├── index.js           # module.exports = { execute(args, ctx), routes?(ctx), health?() }
├── ui/index.html      # optional: own admin screen (iframe page)
├── ui/i18n/*.json     # optional: translations for the admin page (see §6)
├── migrations/        # optional: data-dir migrations for updates
└── package.json       # for npm publishing (version must equal manifest version)
```

## 2. manifest.json

```json
{
  "name": "my_plugin",
  "version": "1.0.0",
  "description": "What the tool does — the agent chooses it by this text, so
                  write it for the AI, not for humans.",
  "parameters": {
    "type": "object",
    "properties": {
      "action": {
        "type": "string",
        "enum": ["list", "run"],
        "description": "'list' shows ..., 'run' starts ..."
      }
    },
    "required": ["action"]
  },
  "ui": { "title": "My plugin", "entry": "ui/index.html" },
  "permissions": {
    "scopes": ["devices:lights:write"],
    "minRole": "user"
  },
  "events": [
    { "type": "my_plugin.washed", "label": "the car wash finished",
      "fields": ["car", { "path": "bay", "label": "wash bay number", "values": [1, 2] },
                 { "path": "car", "valuesFrom": { "tool": "my_plugin", "args": { "action": "list" }, "list": "data.cars", "pick": "plate" } }] }
  ]
}
```

Zasady egzekwowane przez rdzeń: nazwa folderu == `name`; wersja pakietu npm ==
`version` manifestu; pierwsza instalacja + każdy **nowy zakres** pyta
administratora o zatwierdzenie ([marketplace.md](marketplace.md)). `minRole` obowiązuje
wywołania narzędzia każdego użytkownika.

Opcjonalne pole `"events"` deklaruje zdarzenia magistrali, ktore publikuje
twoja wtyczka (`ctx.publish` — zobacz tabele ctx nizej): tablica lancuchow
"type" lub obiektow {type, label} (label to krotka podpowiedz po
angielsku, jak tytuly widgetow). Kazdy wpis moze tez niesc `fields` —
sciezki payload warte matchowania: lancuchy "path" lub obiekty
{path, label}. Pole moze tez podpowiadac, NA CO matchowac: statyczne
`values` (boole/wyliczenia) albo wskaznik `valuesFrom` na wlasny read-only
tool listy — {tool, args?, list?, pick?} — tak edytor proponuje ZYWE
nazwy (nazwy scenariuszy, kamer, modeli), a nie zgadywanie. Rdzen wypisuje
je w `GET /api/v1/plugins`, a edytor scenariuszy wypelnia z tych
deklaracji plus niedawnego ruchu magistrali wszystkie trzy
autouzupelniania — pole **Event type**, sciezki matchowania payload i ich
wartosci — tak uzytkownik moze polaczyc "twoje zdarzenie -> akcje" bez
czytania twojego kodu. Nazywaj typy zdarzen `<plugin>.<co>`
(`cameras.detect`, `orbit.location`) i trzymaj payload plaski i
udokumentowany na stronie wtyczki.

Jeszcze jedno pole manifestu rozumie wtyczka backup:
`"backup": { "include": ["vault"] }` — nazwy katalogów (względem twojego
katalogu danych), które podróżują w ZIP-ie odzyskiwania po awarii jako
`files/<name>/…` ([plugins/backup.md](plugins/backup.md)); używaj go tylko
dla plików, które MUSZĄ leżeć na dysku dla zewnętrznych narzędzi (np.
sejf Obsidian) — wszystko inne zostaje w `ctx.sqlStore`.

## 3. index.js — kształt

```js
class MyPlugin {
  // ---- the TOOL (called by the AI agent / voice pipeline) ----
  async execute(args, ctx) {
    try {
      switch (args?.action) {
        case 'list': return { success: true, message: '…', data: {…} };
        case 'run':  return { success: true, message: 'done', data: {…} };
        default: return { success: false, error: `unknown action "${args?.action}"` };
      }
    } catch (err) {
      return { success: false, error: err.message }; // human error, never a crash
    }
  }

  // ---- own HTTP routes under /api/v1/plugins/<name>/… (optional) ----
  routes(ctx) {
    return [
      { method: 'GET', path: '/status', role: 'user', handler: (req, res) => res.json({ ok: true }) },
      { method: 'PUT', path: '/settings', role: 'admin', handler: (req, res) => { /* … */ } },
    ];
  }
}

module.exports = new MyPlugin();
```

- Zwracane wartości to `{ success, message?, data?, error? }` — agent cytuje
  `message` do użytkownika głosem; własna wiadomość SUKCESU narzędzia jest
  autorstwa pluginu (serwerowe frazy usługowe/awarie są już zlokalizowane przez
  rdzeń, patrz [agent-and-language.md](agent-and-language.md)).
  Ustaw `data.noData = true`, gdy narzędzie NIC nie znalazło przy
  wyszukiwaniu typu wiedza (np. domowa lista urodzin nie zawiera tej
  osoby) — potok zapyta wtedy skonfigurowanego dostawcę AI o bezpośrednią
  odpowiedź z wiedzy ogólnej («urodziny Puszkina») i użyje jej jako
  odpowiedzi głosowej; bez odpowiedzi dostawcy zostaje twoja fraza
  «nie znaleziono». Nigdy nie ustawiaj tego przy chybieniach danych na
  żywo (urządzenia, pogoda) — dostawca nie może zmyślać odczytów.
- `role` trasy jest egzekwowane przez rdzeń (`kid < guest < user < admin`);
  uwierzytelnianie i sprawdzanie zakresów dzieje się PRZED uruchomieniem twojego
  handlera. Trasa nigdy nie może zasłonić rdzeniowych endpointów zarządzania
  pluginami (dopasowywane po tym, jak trasy rdzenia dostaną swoją szansę). Rzucaj
  błędy z kodem statusu — surowe błędy stają się HTTP 500.
- Opcjonalna metoda `health()` uruchamia się po aktualizacjach pluginu; rzuć,
  aby cofnąć.
- **ZASADA LOKALIZACJI** — narzędzia mówią w języku użytkownika: rdzeń wstrzykuje
  język pipeline'u w KAŻDE wywołanie narzędzia (chat, voice; bezpośrednie wywołania
  `/tools` przekazują go same). Narzędzie POWINNO przyjąć opcjonalny argument
  `language` i składać swój `message` w nim; `en` jest zapasem dla kodów bez fraz.
  `language` to zarezerwowany transportowy klucz rdzenia — niezadeklarowany i tak
  przechodzi walidację argumentów.

### Szczegóły tras HTTP

Statyczne pliki UI — wszystko poniżej `<plugin>/ui/` jest serwowane przez rdzeń pod
`GET /plugins-ui/<plugin>/<path>` (to samo źródło co `/admin`). Strony to zwykły
HTML/JS (bez kroku budowy). Uwierzytelniają się jak SPA: czytają
`holai_token` z localStorage (to samo źródło) i wysyłają go jako
`Authorization: Bearer`. W panelu strona otwiera się pod
`#/pui/<plugin-name>`; pozycja nawigacji pojawia się automatycznie dla użytkowników,
których rola spełnia `minRole` pluginu.

### Fallback czatu

Oprócz `execute` plugin może eksportować `chat(text, ctx)` — PIERWSZY włączony
plugin, który to robi, staje się konwersacyjnym fallbackiem: odpowiada na każde
żądanie, do którego nie pasuje żadne narzędzie (i w każdym przypadku, gdy skonfigurowany dostawca LLM
zawiedzie). Zwróć `{ reply, model? }` albo `null`, aby odmówić. Implementacja wzorcowa:
[plugins/ollama.md](plugins/ollama.md).

## 4. Hostowskie API pluginu — `ctx`

Wszystko, czego potrzebujesz, przychodzi przez argument ctx. **Nie `require()`uj
żadnych wewnętrznych modułów rdzenia** — te ścieżki istnieją tylko w bundled
repo i rozsypią się, gdy plugin zostanie zainstalowany z npm.

| składowa | co |
|---|---|
| `ctx.plugin` | twoja nazwa montowania (== nazwa manifestu == nazwa narzędzia) |
| `ctx.dataDir` | trwały katalog danych przeżywający aktualizacje/restarty pluginu (`<data>/plugin-data/<plugin>/`) — tylko artefakty runtime (ZIP-y, cache, staging); **stan konfiguracji w `ctx.sqlStore`** |
| `ctx.plugins` | przegląd każdego ZAŁADOWANEGO pluginu tylko do odczytu: `ctx.plugins()` → `{ name: { dir, dataDir, manifest } }` (płaska informacja na poziomie admina; np. wtyczka backup wysyła tak deklarowane przez poszczególne pluginy katalogi — nie pisz nigdy przez nią do katalogu danych innych pluginów) |
| `ctx.env` | kopia magazynu env tylko do odczytu (panel → Settings → Env variables); łącz z `process.env` |
| `ctx.logger` | logger z przestrzenią nazw |
| `ctx.publish(type, payload)` | publikacja na magistrali zdarzeń domu — wypycha na telefony przez hub (patrz [hub.md](hub.md)). Typy: `notify` albo własne `<plugin>.<event>`; host doda ci `plugin:` |
| `ctx.token(ttl='10m')` | krótkożyjący maszynowy JWT (admin, `sub: plugin-<name>`) do wywołania HTTP API rdzenia lub uwierzytelnienia w TWOIM kontenerze sidecar (ten sam wzorzec sekretu co worker pluginu cameras) |
| `ctx.sqlStore(sub)` | magazyn JSON na poziomie wiersza w centralnej bazie holai.db (tabela `store`, klucz `plugin-<name>-<sub>`), ten sam kształt `data`/get/set/persist co JsonStore. **Cały trwały stan wtyczki żyje tutaj** — ZIP kopii niesie tylko bazę (format 2), stan poza nią (media, artefakty) nie przeżyje przywracania. Buildy sprzed rejestru trzymały pliki JSON w katalogu danych: importują je przy pierwszym odczycie i usuwają plik — tak że przywrócone stare ZIP-y też się automatycznie re-importują |
| `ctx.user` | kto wywołał wywołanie narzędzia: `{ id, username, role, scopes }` (rdzeń przypina uwierzytelnionego wywołującego, wtyczki budują na nim per-user routing poświadczeń; wewnętrzne wywołanie pseudoużytkownika wtyczki niesie `id: null` i własną nazwę wtyczki) |
| `ctx.dbPath` + `ctx.snapshot(to)` | ścieżka centralnej bazy holai.db i odpalenie await-em spójnej jej kopii (`await ctx.snapshot('<path>')`) — w duchu odzyskiwania po awarii (wtyczka backup wysyła nią cały stan) |

Potrzebujesz więcej? Zaproponuj dodanie do tej tabeli zamiast omijać
kontekst — tabela jest kontraktem stabilnym dla dystrybucji (folder bundled i
pakiety npm dostają dokładnie to samo API).

### Usługi sidecar bez socketa dockera

Plugin może dostarczyć `docker-compose.yml` obok `index.js` — instalator
scala go z głównym stosem (`COMPOSE_FILE` w `.env`; w konfiguracji GPU
także sąsiedni `docker-compose.gpu.yml`), więc twoja usługa dołącza do sieci holai
i jest osiągalna po nazwie (`http://<service>:<port>`; wybierz nazwę,
która nie może kolidować z usługami rdzenia). Doctor ostrzega, gdy nie jest
scalony. Nigdy nie `require()`uj SDK dockera ani nie montuj socketa w tym celu.
Szczegóły: [deployment.md](deployment.md).

## 5. `ui/index.html` (opcjonalny ekran panelu)

Własna strona HTML serwowana pod `/plugins-ui/<name>/`, osadzana przez panel
iframe:

```html
<script>
  const headers = () => ({
    authorization: `Bearer ${localStorage.getItem('holai_token')}`,
    'content-type': 'application/json',
  });
  fetch('/api/v1/plugins/my_plugin/status', { headers: headers() }).then(r => r.json())
</script>
```

### Widżety panelu (opcjonalnie)

Plugin może oferować kompakte, żywe kafelki dla ekranu głównego panelu.
Deklaruje się je w manifeście:

```json
"widgets": [
  {
    "id": "last-motion",
    "title": "Last motion",
    "entry": "widgets/last-motion.html",
    "size": [2, 2],
    "min": [2, 1],
    "max": [2, 2]
  }
]
```

`size` to domyślne pole na siatce panelu (szerokość × wysokość w komórkach
siatki), `min`/`max` ograniczają zakres przełączania przez użytkownika.
HTML leży w `ui/widgets/<id>.html` — serwowany pod
`/plugins-ui/<name>/widgets/<id>.html` i osadzany przez panel jako mały
iframe same-origin, więc obowiązuje ten sam kontrakt co strona panelu:
loader i18n (`/plugins-i18n.js`, `data-i18n`, `holaiT.ready.then(boot)`),
kontrakt motywu (`holai_theme` w localStorage + postMessage `holai-theme`)
i wspólne token (`localStorage.getItem('holai_token')`) do wywoływania
własnych tras pluginu. Trzymaj widżet samowystarczalny, przezroczysty w
tle i bez przewijania — rysuje się w komórce siatki o 88 px na wiersz i sam
odświeża dane timerem (jądro niczego nie pushuje do widżetów). Ekran główny
panelu niesie też dwa wbudowane widżety `core` (zdrowie systemu, żywe
zdarzenia), których żaden plugin nie dostarcza; układ per użytkownik
(kolejność + pola) utrwala trasa `/dashboard/layout` jądra.

Karty widżetów w czasie działania: poza statyczną listą z manifestu plugin
może zaimplementować metodę `widgets(ctx)` w `index.js` zwracającą dodatkowe
deklaracje — jądro scala obie listy po id (wpis z czasu działania wygrywa
konflikt). Tuya tak oferuje kartę wykresów tylko dla urządzeń, które
realnie oddają odczyty czujników (wtyczki i huby bez odczytów nie dostają
karty — ich przełączniki żyją w widżecie przeglądu)
(`entry: "widgets/device.html?dev=<id>"` — widżet bierze id urządzenia z
własnego query URL). Trzymaj hook tani: wykonuje się przy każdym wywołaniu
`/dashboard/widgets`, więc serwuj tylko dane z cache i zwracaj `[]`, gdy
nic nie ma; wolny lub rzucający hook degraduje po prostu do listy
statycznej.

Ustawienia widżetu: widżet, który chce UI ustawień, deklaruje
`"settings": true` w swoim wpisie manifestu (albo w swojej karcie z czasu
działania `widgets(ctx)`) — przycisk ⚙ pojawia się **tylko przy takim
widżecie**. Iframy widżetów są same-origin, więc ręka do ręki to zwykłe
wywołanie funkcji, bez wyścigów: panel wywołuje
`iframe.contentWindow.holaiWidgetSettings()` (powtarzając, dopóki widżet
jeszcze się montuje lub ładuje dane), a widżet zwraca swój schemat i
bieżące wartości — `fields` to
`{id, type:'select'|'multi', label, options:[{v,l}]}` (etykiety już
przetłumaczone własnym i18n widżetu; `options` może być dynamiczne, np.
lista urządzeń), `values` to bieżące ustawienia; `null` znaczy „jeszcze
nie gotowy". Wywołanie może otrzymać bieżące wartości robocze — widżet
może przebudowywać opcje live (Tuya: lista zaznaczeń urządzeń idzie za
przełącznikiem online/wszystkie przed zastosowaniem). Panel rysuje ogólny modal
(select = przyciski wyboru, multi = zaznaczenia), a po zastosowaniu zapisuje
wybrane wartości jako obiekt `s` elementu układu (per użytkownik, w
`/dashboard/layout`) i przeładowuje iframe z `?s=<urlencoded json>` —
widżet czyta swoje ustawienia z własnego URL:

```js
let S = {};
try { S = JSON.parse(new URLSearchParams(location.search).get('s') || '{}'); } catch { }
```
Klienci natywni (karta panelu w aplikacji mobilnej) osadzają te same strony widżetów w WebView i przekazują `?token=` (rdzeń przyjmuje go w authenticate na każdej trasie) oraz `?lang=` — język z URL jest ważniejszy niż localStorage, którego obcy WebView nie ma.

Widżety Tuya tego używają: karta przeglądu filtruje tylko-online kontra
wszystkie urządzenia plus listę zaznaczeń per urządzenie (przegląd to
tylko przełączniki); karta urządzenia wybiera okres wykresu
(24 h / 7 d / 30 d) i które parametry kreślić (karta to tylko wykresy).
Ten sam widżet można umieścić kilka razy z różnymi ustawieniami (element
układu niesie `iid`) — np. dwie karty tego samego urządzenia: jedna kreśli
temperaturę, druga wilgotność.

## 6. i18n strony panelu

Strony dołączają współdzielony loader raz
(`<script src="/plugins-i18n.js"></script>`) i:

- oznaczają teksty `data-i18n="KEY"` (textContent), `data-i18n-ph="KEY"`
  (placeholder), `data-i18n-title="KEY"` (title);
- wkładają tłumaczenia jako płaskie obiekty `{ KEY: "text with {vars}" }` do
  `ui/i18n/{en,ru,es,de,pl,fr,nl}.json` (en jest tabelą awaryjną);
- używają `const t = window.holaiT.t;` dla dynamicznych napisów (`t('KEY', {count})`).

Wybrany język podąża za `holai_lang` panelu (na żywo, zdarzenie storage).
Działające `t()` jest dostępne synchronnie, ale zwraca surowy klucz, dopóki
tablica języka nie dotrze — strona, która od razu rysuje przetłumaczoną
treść (listy, przyciski), czeka przed pierwszym renderem na `holaiT.ready`
i może przerysować dynamiczne elementy przy zdarzeniu `holaiT:lang`, gdy
użytkownik zmienia język

Kontrakt motywu: strony pluginów trafiają domyślnie w czerni i podążają za
wspólnym motywem panelu — przy wczytaniu czytają klucz localStorage
`holai_theme` (`"light"` / `"dark"`, domyślnie `"dark"`), nasłuchują zdarzeń
storage na tym kluczu oraz postMessage `{type:'holai-theme', theme}` z ramki
nadrzędnej, a paletę strony odzwierciedla klasa `html.light`.
Kontrakt zasłony modalnej: tło fikacyjnego modala pokrywa tylko iframe wtyczki — kliknięcia w obudowę aplikacji wokół niego byłyby stracone. Strona z modalamami zgłasza rodzicowi `{type:'holai-modal', open}` przy każdym otwarciu/zamknięciu; host dashboardu wtedy przyciemnia i rozmywa CAŁĄ aplikację WOKÓŁ iframe (ramka zostaje nad zasłoną) i odpowiada na dotknięcie zasłony `{type:'holai-modal-close'}` — strona zamyka wtedy swoje otwarte modale. Gdy `window.parent === window`, cała wymiana jest zbędna.

## 7. Stan w katalogu danych

Przechowuj stan w `ctx.sqlStore` — centralna baza SQLite to jedyna trwała
warstwa stanu, a ZIP kopii niesie dokładnie tę bazę. Jedyny WYJĄTEK:
katalogi, które użytkownik może otwierać/ruszać zewnętrzną aplikacją
(edytor tekstu, Obsidian …), muszą żyć jako zwykłe pliki — zadeklaruj je
(`manifest.backup.include`), a ZIP kopii poniesie je też. Katalog danych
(`ctx.dataDir`) służy artefaktom runtime (cache, pliki staging); pliki tam
działają jak import legacy: gdy magazyn jest pusty, plik `<nazwa>.json` o
tym samym kształcie stanu jest importowany przy pierwszym odczycie i usuwany.
Gdy FORMAT STANU zmienia się między wersjami,
napisz numerowany deskryptor `migrations/0020-add-field.js` z
`up(state)/down(state)` (cykl życia: [marketplace.md](marketplace.md)).

## 8. Przepływ pracy w lokalnym rozwoju

1. Utwórz `server/plugins/my_plugin/` w działającej instancji z powyższymi
   plikami; loader podchwytuje to przy restarcie — edycja + restart
   (`npm run dev` przeładowuje po zapisie; w wdrożeniu Docker uruchom ponownie
   kontener rdzenia po edycjach pluginu).
2. Przetestuj narzędzie głosem lub przez API:
   `POST /api/v1/tools/my_plugin {"action":"list"}` (Bearer z
   `POST /api/v1/auth/login`).
3. Przetestuj trasy/UI na ekranie pluginów panelu.
4. Debuguj przypadek „agent wybrał źle”, zaostrzając `description` manifestu
   i opisy akcji.

## 9. Publikacja do npm

1. Dodaj `package.json` do folderu pluginu:

```json
{
  "name": "@holai/plugin-my_plugin",     // community: "holai-plugin-my_plugin"
  "version": "1.0.0",                    // == manifest.json version
  "description": "…",
  "keywords": ["holai-plugin"],          // REQUIRED for marketplace discovery
  "main": "index.js",
  "dependencies": {}                     // real deps if any; installed on install
}
```

2. `npm publish` (pakiety scoped potrzebują `--access public`).
3. Instalacje/aktualizacje przychodzą potem z panelu: wyszukiwanie słowem → Install →
   zatwierdź diff zakresów → rdzeń stawia etapami, waliduje, migruje, podmienia,
   robi health-check i zapisuje `plugins.lock.json`. Rollback przywraca
   katalog poprzedniej wersji.
4. Reguła priorytetu cię chroni: lokalny folder o tej samej nazwie w
   `plugins/` JEST źródłem prawdy; operacje marketplace odmawiają
   nadpisania lokalnych edycji (HTTP 409 + `{force: true}`, aby niepotrzebnie odrzucić).
   Szczegóły: [marketplace.md](marketplace.md).

## 10. Implementacje wzorcowe

| plugin | demonstruje |
|---|---|
| `manage_light` | minimalne narzędzie, bez tras/UI ([plugins/manage_light.md](plugins/manage_light.md)) |
| `esphome` | presety, własne kody w data dir, child_process CLI + opcjonalna usługa sidecar (napędzana `ctx.env`), bogata strona UI ([plugins/esphome.md](plugins/esphome.md)) |
| `google_docs` | przepływ OAuth2 w trasach, magazyn wielokonta w centralnej bazie (`ctx.sqlStore`), odświeżanie tokenów, wywołania REST Google ([plugins/google_docs.md](plugins/google_docs.md)) |
| `cameras` | `ctx.publish` (push na telefon przy zdarzeniach) + `ctx.token` (maszynowy JWT do kontenera worker), proxy mediów, własny detektor dockerizowany ([plugins/cameras.md](plugins/cameras.md)) |
| `orbit` | darmowe zewnętrzne API bez kluczy (Open-Meteo, Nager.Date), harmonogram świadomy strefy czasowej w procesie jądra, przypomnienia przez `ctx.publish`, obszerne UI admina ([plugins/orbit.md](plugins/orbit.md)) |
| `backup` | `ctx.snapshot` (spójna kopia bazy), zip R/W w czystym nodzie (`lib/zip.js`), OAuth Drive + minimalny FTP (net) + S3 SigV4 bez zależności, odroczone przywracanie zużywane przez rdzeń przy restarcie, pakowanie formatu 3 deklarowanych dodatków ([plugins/backup.md](plugins/backup.md)) |
| `obsidian` | narzędzia z fallbackiem na wszystko: most MCP (streamable-HTTP + procespotomny stdio) do prawdziwego obsidian-mcp-server, zredukowany tryb bezpośrednio-plikowy, watcher auto-commitu isomorphic-git, sejf `backup.include` ([plugins/obsidian.md](plugins/obsidian.md)) |
| `composio` | mostek do chmurowego SaaS: leniwe ładowanie SDK ESM (`import('@composio/core')` z pluginu CJS), handshakes OAuth tylko po kluczu po stronie Composio, trzystopniowa bramka agenta (kits/find/run) ([plugins/composio.md](plugins/composio.md)) |
| `tuya` | chmurowy klient bez zależności: REST podpisywany HMAC (tylko prymitywy crypto), cache tokenów + odświeżanie, cache urządzeń + mapper kodów DP w tyknięciu `warmup`, dane uwierzytelniające scalone z env/store ([plugins/tuya.md](plugins/tuya.md)) |

## Pułapki (konwencje projektu)

- Pliki tras eksportują fabryki przyjmujące wstrzyknięte zależności, np.
  `module.exports = function routes({ pluginManager, agent, settingsStore })`
  — podłącz nowe zależności w `src/index.js` (istotne tylko dla tras po stronie
  rdzenia).
- Svelte ucieczki `\"` w stylu JSX są niepoprawne wewnątrz markup — przekazuj napisy
  jako wyrażenia JS albo wstaw od cudzysłowy (osadzanie HTML panelu).
- Escape'uj HTML z danych użytkownika (`&<>"`) przed wstrzyknięciem.
