# Marketplace pluginów (npm)

Pluginy są dystrybuowane jako zwykłe pakiety npm; wykrywanie, instalacja i
aktualizacje biegną przez publiczny rejestr npm — żadna własna infrastruktura
pakietów nie jest potrzebna. Kontrakt zwrócony ku deweloperom (manifest, ctx,
trasy, UI) to [plugins-api.md](plugins-api.md); ta strona pokrywa
dystrybucję i cykl życia. Kontrakt zwrócony ku deweloperom (manifest, ctx,
trasy, UI) to [plugins-api.md](plugins-api.md).

## Konwencje pakietów

- **Nazewnictwo**: oficjalne pluginy używają scope npm kontrolowanego przez organizację `@holai-org/plugin-<name>`;
  pluginy społeczności używają `holai-plugin-<name>`. Oba muszą zawierać
  `"keywords": ["holai-plugin"]` w `package.json`, aby były wykrywalne
  wyszukiwaniem.
- **Zawartość**: pakiet to dokładnie folder pluginu — `manifest.json`,
  `index.js`, opcjonalne `migrations/`, `ui/`. Wersja pakietu npm `version` musi
  pasować do `version` w `manifest.json` (egzekwowane podczas walidacji). Kod modułu
  nigdy nie `require()`uje wewnętrznych modułów rdzenia — wszystko, co oferuje runtime,
  przychodzi przez hostowskie API pluginu `ctx`
  ([plugins-api.md](plugins-api.md)); własne zależności npm są wymienione w `package.json`
  pakietu i instalowane razem z nim.
- **Plik blokujący**: `server/plugins/plugins.lock.json` zapisuje każdy zainstalowany
  pakiet: nazwę, rozwiązaną wersję, URL źródła, sumę kontrolną, datę instalacji —
  pluginowy odpowiednik `package-lock.json`. Rollback czyta z niego wcześniejsze wpisy.

## Wykrywanie

Panel odpytuje rejestr npm przez rdzeń (przeglądarka nigdy nie rozmawia
z internetem bezpośrednio):

```text
Marketplace search box → GET /api/v1/registry/search?q=light
    → core calls https://registry.npmjs.org/-/v1/search?text=keywords:holai-plugin+light
    → normalized results
```

Każda karta wyniku pokazuje: nazwę pakietu, opis, najnowszą wersję,
autora/wydawcę, pobrania tygodniowe, datę ostatniej publikacji, link do repo — oraz
**podgląd uprawnień** (zakresy, które plugin deklaruje), pobierane z metadanych
pakietu, zanim cokolwiek zostanie zainstalowane.

## Przepływ instalacji i aktualizacji

Zarówno instalacja, jak i aktualizacja używają staged cyklu życia — npm jest tylko
innym źródłem zasilającym `.staging`:

1. **Pobranie** — rdzeń wykonuje `npm pack <pkg>@<version>` (tarball do
   `.staging/`, nigdy instalacja globalna).
2. **Weryfikacja i walidacja** — suma kontrolna względem pliku blokującego / pola
   integrity rejestru, sprawdzenie schematu manifestu, kontrola zgodności wersji.
3. **Zapytanie o uprawnienia** — pierwsza instalacja pokazuje żądane zakresy do
   zatwierdzenia przez administratora; dla aktualizacji pokazany jest **diff
   uprawnień**, gdy nowa wersja żąda więcej zakresów.
4. **Migrate → swap → health check** — identycznie jak aktualizacja lokalna; stara
   wersja ląduje w `.versions/`.
5. **Rejestracja** — narzędzie staje się dostępne dla Agenta (filtrowane roli);
   plik blokujący jest aktualizowany.

**Kontrola aktualizacji i powiadomienia**: zadanie okresowe (co 6 h; te same
dane na żądanie przez `GET /api/v1/plugins/updates`) porównuje zablokowane
wersje z najnowszymi wersjami rejestru i publikuje zdarzenie
`update.available` dla każdej nowej wersji — RAZ na wersję, żeby telefony
i panel dostawały powiadomienia bez spamu. Nic nie instaluje się
automatycznie: użytkownik otwiera marketplace i sam klika **Aktualizuj**;
staged przepływ (ze swoim dialogiem zatwierdzania scope'ów) działa jak
zawsze. Polityka semver: aktualizacje `PATCH`/`MINOR` są oferowane jako
jedno kliknięcie; `MAJOR` dostają odznakę i wymagają wyraźnego
potwierdzenia.

**Pluginy wbudowane** (dostarczane wewnątrz obrazu rdzenia) nie mają
pakietu npm: nigdy nie pojawiają się na liście aktualizacji i aktualizują
razem z rdzeniem — ekran Plugins oznacza je jako wbudowane, a „Wycofaj”
pojawia się tylko gdy poprzednia wersja jest faktycznie zapisana.

## Weryfikacja pluginów i zaufanie

npm jest otwarty — każdy może opublikować pakiet `holai-plugin-*`. Dom musi
umieć odróżnić kontrolowaną dystrybucję od wszystkiego innego:

| poziom | znaczenie | bramka |
|---|---|---|
| **oficjalny** | pakiet żyje w **kontrolowanym przez organizację scope npm** `@holai-org/…` — tylko członkowie holai-org z prawami publikacji mogą tam coś umieścić, więc organizacja kontroluje, co rozpowszechnia pod swoim nazwiskiem | zwykła instalacja (dialog zatwierdzania scope'ów jak zawsze) |
| **zatwierdzony** | pakiet społeczności, który organizacja sprawdziła i wpisała do kuratorowanej listy `approved-plugins.json` w repozytorium `holai-org/holai` (pobierany z cache 24 h; niedostępny feed = NIE zatwierdzony — uczciwy domyślny) | zwykła instalacja |
| **niesprawdzony** | wszystko inne | instalacja (i pierwsza aktualizacja) wymaga jawnego potwierdzenia **„instaluję na własne ryzyko”** (`acknowledgeRisk=true`); potwierdzenie leży w locku, kolejne aktualizacje tego samego pakietu nie pytają ponownie — ale każda aktualizacja wciąż przechodzi pełny staged przepływ ze swoim diffem uprawnień |

Panel oznacza odznaką każdy wynik wyszukiwania i wiersz aktualizacji
(oficjalny / zatwierdzony / niesprawdzony), a niesprawdzony przepływ pokazuje
dialog wyjaśniający dokładnie, dlaczego pakietowi nie można ufać i jaki
dostęp by zdobył. Każdy wpis audytu instalacji/aktualizacji trzyma poziom
zaufania pakietu i czy ryzyko zostało uznane. Pokrętła dla forków:
`HOLO_OFFICIAL_SCOPE`, `HOLO_APPROVED_URL`.

## Wersjonowanie i migracje

Każdy `manifest.json` niesie pole `version` (semver). Pluginy posiadają swój
trwały stan (konfiguracja, cache, mapy urządzeń) w `ctx.dataDir`; zmiany
formatu między wersjami przychodzą jako numerowane skrypty `migrations/` z
`up(state)` / `down(state)`:

```javascript
// migrations/002_add_schedules.js
module.exports = {
  up(state)   { state.schedules = []; return state; },
  down(state) { delete state.schedules; return state; }
};
```

- Plugin Manager śledzi zastosowane numery migracji w
  `.plugin-state.json` i uruchamia tylko oczekujące, po kolei, przed
  aktywacją.
- Jeśli migracja zawiedzie, aktualizacja zostaje przerwana, `down` jest
  zastosowany do już zmigrowanych kroków, a poprzednia wersja pluginu pozostaje aktywna —
  inteligentny dom nigdy nie zostaje z półzmigrowanym pluginem.
- Migracje `down` czynią rollback bezpiecznym nawet po zmianach danych.

### Podpisany cykl życia podmiany (etapami, nigdy w miejscu)

1. **Stage** — nowa wersja jest pobierana/rozpakowywana do
   `plugins/.staging/<name>/`, podczas gdy stara wersja dalej działa.
2. **Validate** — sprawdzenie schematu manifestu; statyczny diff uprawnień: jeśli
   nowa wersja żąda *więcej* zakresów niż poprzednio, aktualizacja wymaga wyraźnego
   zatwierdzenia administratora (eskalacja uprawnień nigdy nie jest cicha).
3. **Migrate** — oczekujące migracje biegną na kopii zapasowej stanu pluginu.
4. **Swap** — atomowa zmiana nazwy: bieżący folder →
   `plugins/.versions/<name>/<old-version>/`, staging → aktywny. Plugin
   Manager przeładowuje instancję na gorąco i ponownie rejestruje schemat narzędzia bez
   restartu serwera.
5. **Health check** — opcjonalny hook `health()` w `index.js` jest wywoływany;
   jeśli zawiedzie w ciągu N sekund, automatyczny rollback do poprzedniej wersji.

```text
staging → validate → migrate → atomic swap → health check
              ↓ (any failure)              ↓ (unhealthy)
              ←←←←←←← rollback ←←←←←←←←←←←←
```

## Lokalne łatki biją pakiety npm (przepływ dewelopera)

Dwie rzeczy muszą działać JEDNOCZEŚNIE w jednej instancji: **rozwijanie**
(tworzący pluginów pisze/testuje bezpośrednio w folderze `plugins/` i publikuje
ten dokładny folder do npm, gdy gotowe) i **łatkowanie** (administrator ręcznie
edytuje spakowany plugin, aby naprawić błąd, zanim maintainer go wyda).

Dlatego: **folder pluginu na dysku ma wyższy priorytet niż jakikolwiek pakiet
npm.** Mechanika marketplace zapisuje sumy kontrolne każdego pliku, którego własnością jest
PAKIET (`manifest.json`, `index.js`, `package.json`, `migrations/*`)
w `plugins.lock.json` w momencie instalacji/aktualizacji:

- „check updates / apply-update” najpierw wykonuje kontrolę łatek; gdy aktywne
  pliki już nie pasują do sum kontrolnych z bloku, aktualizacja jest odrzucana (HTTP 409
  wraz ze wskazaniem zmienionych plików) — łatka użytkownika nigdy nie jest
  po cichu tracona;
- nadpisanie na cel to wyraźna decyzja administratora: powtórz wywołanie z
  `force: true` (opublikowane jako zdarzenie `patch.discard`);
- folder, który nigdy nie pochodził z npm, nie ma sum kontrolnych w bloku i
  w ogóle nie jest dotykany.

Właśnie dlatego lokalne rozwijanie i dystrybucja wydawana do npm współegzystują:
rozwijaj w `plugins/`, publikuj do npm, dalej łataj lokalnie — aktualizacje
nigdy po cichu nie stracą twojej pracy.

## Wybór pluginów przeżywa restarty

Włączenie/wyłączenie jest częścią instalacji, a nie żywota procesu:
PluginManager utrzymuje to w magazynie db („brak wpisu = włączone”),
zapisywanym przez trasy enable/disable. Restarty, przebudowy kontenerów i tryb
repair instalatora zachowują więc to, których pluginów dom faktycznie
używa; domyślne świeżej instalacji podąża za instalatorem — włącza tylko
wybrane pluginy, wszystko inne pozostaje wyłączone (wyraźne wpisy `false`).

## Opcjonalne CLI (serwery headless)

Rozmawia z tym samym API z tokenem admina (szkic formatu):

```text
holai plugin list --outdated
holai plugin install @holai-org/plugin-light
holai plugin update --all
holai plugin rollback manage_light
```

## Ekran panelu

Ekran **Marketplace** ma dwie zakładki:

- **Browse** — pole wyszukiwania + karty wyników; odznaka „Installed” na obecnych
  pakietach; instalacja otwiera okno dialogowe z podglądem uprawnień i wersją
  docelową.
- **Updates** — oczekujące aktualizacje ze starą → nową wersją, linkiem do changelogu i
  diffem uprawnień; jedno kliknięcie dla `PATCH`/`MINOR`, okno potwierdzenia dla
  `MAJOR`. Pokazuje etap każdej aktualizacji (migrate → swap → health check) jako
  pasek postępu, tak samo jak ekran Plugins.
