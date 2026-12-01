# obsidian — baza wiedzy domu („drugi mózg")

Gotowy plugin, który zamienia **[sejf Obsidian](https://obsidian.md/)** w
pamięć długoterminową AI: fakty, przepisy, gwarancje, rutyny, pomysły —
zwykłe notatki markdown, które agent może przeszukiwać, czytać, rozbudowywać
i przerzedzać. Rodzina pracuje z nim w **prawdziwej aplikacji Obsidian**;
agent pracuje na nim przez **obsidian-mcp-server**, a wszystko jest pod
wersjonowaniem git i trafia do każdego ZIP-a kopii zapasowej.

## Gdzie mieszka sejf

Wszystkie pliki md żyją w folderze danych pluginu:

```text
<data>/plugin-data/obsidian/vault/     # ← sejf Obsidian
```

- Edycje agenta lądują tam; każdą zmianę sejfu commituje się do lokalnego
  repozytorium git wewnątrz sejfu (`isomorphic-git`, wiadomości typu
  `agent: Remembered.md (append)` / `vault sync (file changes)`).
- Sejf to „skórka", którą Obsidian otwiera wprost — bez importu/eksportu,
  bez usługi synchronizacji: Obsidian edytuje te same pliki, które zapisuje
  agent.
- Manifest deklaruje `backup.include: ["vault"]`, więc ZIP formatu 3
  pluginu backup pakuje każdy plik md ([plugins/backup.md](backup.md)).
  `.git` i node_modules nie są nigdy pakowane — historia to lokalna wygoda
  synchronizacji, ZIP jest warstwą odzyskiwania po katastrofie.

## Jak łączy się strona AI (trzy transporty)

Ciężką robotę robi `obsidian-mcp-server` — plugin nigdy nie reimplementuje
logiki sejfu, rozmawia z nim protokołem MCP:

| transport | jak | kiedy |
|---|---|---|
| `sidecar` (HTTP) | plugin dostarcza własny `docker-compose.yml`, który uruchamia gotowy obraz `ghcr.io/cyanheads/obsidian-mcp-server` (usługa `obsidian-mcp`, port 3010); rdzeń woła `http://obsidian-mcp:3010/mcp` | wdrożenie docker (zalecane — obraz rdzenia odpala Node 20, obraz serwera MCP działa na własnym runtime) |
| `spawn` (stdio) | plugin rusza dołączonego obsidian-mcp-server jako procespotomny MCP (potrzebuje Node ≥ 24 na tym HOŚCIE — goły host z `npm start` zwykle się nadaje; kontener rdzenia w dockerze nie) | bare metal |
| `off` / fallback | wcale żadnego MCP — agent czyta i zapisuje pliki markdown bezpośrednio | zawsze dostępny jako tryb zredukowany |

Mechanika:

- obsidian-mcp-server rozmawia z twoją **aplikacją Obsidian**, która musi
  odpalać plugin społecznościowy **„Local REST API with MCP"**. Klucz API
  jest przechowywany po stronie pluginu (w UI tylko do zapisania) albo w
  zmiennej env `OBSIDIAN_API_KEY`.
- **Most dociera do aplikacji po jej porcie HTTPS (27124)** — jest zawsze
  włączony, niczego więcej nie trzeba włączać; certyfikat z podpisem
  własnym jest akceptowany, bo sprawdzanie certyfikatu jest domyślnie
  wyłączone (`OBSIDIAN_VERIFY_SSL=false`, zarówno u sidecara, jak i u
  uruchamianego serwera).
- **Uwaga o loopbacku**: od środka rdzenia w dockerze `127.0.0.1` to sam
  kontener — we wdrożeniu docker plugin ustawia więc domyślnie REST URL
  `https://host.docker.internal:27124` (bare metal zostawia
  `https://127.0.0.1:27124`). To samo dotyczy `OBSIDIAN_BASE_URL` sidecara.
- Gdy aplikacja Obsidian jest zamknięta (albo sidecar leży), przejmuje
  automatycznie fallback na pliki: szukanie/czytanie/zapis/doklejanie/
  lista/tagi działają dalej na zwykłych plikach. `status` oznacza, która
  strona odpowiedziała (`via: mcp` vs `via: file-fallback`).
- Dodatkowe endpointy/narzędzia serwera MCP (operacje na frontmatter,
  zarządzanie tagami, introspekcja ostatnich plików) też są osiągalne,
  jeśli serwer MCP je oferuje — powierzchnia skierowana do agenta pozostaje
  małym enumem poniżej.

## Konfiguracja (strona użytkownika)

1. Zainstaluj/włącz plugin. Folder sejfu istnieje od razu (`Welcome.md`
   tłumaczy te same kroki).
2. **Stwórz łącze workspace**: zainstaluj Obsidian na komputerze, otwórz go,
   → *File → Open folder as vault* → wskaż folder sejfu (na komputerze)
   pokazywany na stronie pluginu: we wdrożeniu docker plik compose już
   dowiąwał sejf na hoście jako
   `<repo>/server/data/plugin-data/obsidian/vault`; serwer bare-metal serwuje
   tę samą ścieżkę natywnie.
3. W Obsidianie: *Settings → Community plugins → włącz pluginy
   społeczności → zainstaluj „Local REST API with MCP" → włącz*, utwórz
   klucz API w jej ustawieniach (port HTTPS 27124 jest zawsze włączony —
   niczego więcej nie trzeba włączać).
4. Wklej ten sam klucz na stronie pluginu (sekcja mostu) albo ustaw
   `OBSIDIAN_API_KEY` w *Dashboard → Settings → Env variables*. Wybierz
   transport i wciśnij **Testuj połączenie**.

Dowiązanie docker jest domyślnie w `docker-compose.yml` (jedna linijka przy
usłudze `core`, jak wolumen mediów kamer) — bez ręcznej edycji:

```yaml
services:
  core:
    volumes:
      - ./server/data/plugin-data/obsidian/vault:/app/data/plugin-data/obsidian/vault
```

## Strona administracyjna (`#/pui/obsidian`)

- Status: liczba notatek, rozmiar sejfu, folder na komputerze do otwarcia
  w Obsidianie i serwerowa ścieżka sejfu, stan mostu (osiągalny /
  nieosiągalny / tylko fallback plikowy).
- Ustawienia mostu: transport (`sidecar` / `spawn` / `off`), URL MCP, URL
  Local REST API with MCP (tryb spawn), klucz API (tylko do zapisania), auto-commit
  wł/wył, przycisk **Testuj połączenie**.
- Git: stan synchronizacji, **Commituj teraz** (pole wiadomości), lista
  historii (hash, czas, autor, wiadomość).

## Akcje narzędzia (`POST /api/v1/tools/obsidian`)

| action | args | co robi |
|---|---|---|
| `search` | `query`, `limit` | znajdź pasujące notatki (fragmenty; główne wejście agenta) |
| `read` | `path` | markdown jednej notatki |
| `write` | `path`, `content` | stwórz albo całkowicie podmień notatkę |
| `append` | `path`, `content`, `heading?` | doklej tekst na końcu (albo pod nagłówkiem); brakująca notatka → zostanie stworzona |
| `list` | `path?` | notatki i foldery pod ścieżką |
| `tags` | `limit` | tagi sejfu według użycia |
| `delete` | `path`, `confirm=true` | usuń jedną notatkę (bez `confirm` odmówi) |
| `history` | `limit` | niedawne commity git sejfu |
| `status` | — | statystyki sejfu + która strona odpowiedziała |

Opis manifestu skierowany do agenta kieruje tu AI domu na „zapamiętaj,
że …", „co wiemy o …" — z lokalnym fallbackiem do Ollama tak mały model
dostaje przeszukiwalną pamięć długoterminową.
Funkcja [dyktowania](../api.md) używa akcji `append` po stronie serwera: transkrypcja długiego nagrania głosowego jest dopisywana do notatki (domyślnie „Dictation.md”), gdy użytkownik dyktuje do sejfu.

## Diagnozowanie problemów

- **„most nieosiągalny"** — aplikacja Obsidian jest zamknięta, Local REST
  API wyłączone, klucz się różni albo sidecar nie przyłączył się do stosu:
  `curl -k https://<host>:27124/` z hosta serwera pokazuje, czy aplikacja
  odpowiada; `docker compose ps obsidian-mcp` — czy sidecar. Narzędzie
  działa w międzyczasie w trybie plikowym.
- **`fetch failed` na URL-u `127.0.0.1`** — od środka kontenera
  użyto URL-a loopback, gdzie `127.0.0.1` to sam kontener. REST URL musi
  być `https://host.docker.internal:27124` (we wdrożeniu docker plugin
  ustawia go domyślnie; bare metal zostawia loopback).
- **spawn zawodzi** — host odpala Node < 24 (dołączony obsidian-mcp-server
  wymaga ≥ 24): użyj transportu sidecar albo ustaw tryb na `off`.
- **Notatki niewidoczne w Obsidian** — aplikacja desktopowa otworzyła jako
  sejf INNY folder. Ścieżka sejfu musi być dokładnie taka, jaka jest na
  stronie pluginu.
- **Przywrócenie wymazało notatkę** — najpierw sprawdź historię git na
  stronie pluginu; ZIP kopii przywraca cały sejf z chwili kopiowania,
  notatki edytowane później dalej żyją w lokalnej historii git.
