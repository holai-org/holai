# Biblioteka muzyki (Music Assistant)

Plugin `media_library` łączy holai z działającym serwerem
[Music Assistant](https://music-assistant.io): biblioteka muzyki domu
(lokalne pliki, Spotify, YouTube Music, radio — cokolwiek MA ma jako
źródła) staje się odtwarzalna z dashboardu holai i głosem („włącz trochę
jazzu w kuchni"). Komenda głosowa z nazwanego głośnika gra domyślnie na
JEGO odtwarzaczu — nazwij inną pokój, żeby grać gdzie indziej. Integracja mówi **natywnym JSON API** MA
(`POST http://<ma-host>:8095/api`) — tym samym API, którym posługuje się
integracja Home Assistant, tyle że tutaj na czystym Node — więc po stronie
Music Assistant nie trzeba konfigurować żadnego MCP.

| | |
|---|---|
| Narzędzie | `media_library` (rola user) |
| Dashboard | Odtwarzacze z przyciskami transportu, teraz gra, wyszukiwanie biblioteki, ostatnio grane, link do dashboardu MA |
| Ustawienia | URL MA, token długoterminowy (tylko do zapisania), domyślny odtwarzacz |
| Stan | wiersze db `plugin-media-library-config` / `-default-player` — żadnych plików na dysku |
| Usługa zewnętrzna | Serwer Music Assistant (Docker `ghcr.io/music-assistant/server`, port web/API **8095**) — gdy go brakuje, łagodnie się zredukuje |

## Jednorazowa konfiguracja

1. **Uruchom serwer Music Assistant** (raz, po włączeniu pluginu): plugin
   dołącza opcjonalny sidecar compose
   (`server/plugins/media_library/docker-compose.yml`). Instalator scala
   go z głównym stosem (`COMPOSE_FILE` w `.env` — automatyczne wykrywanie
   compose pluginów), ale niesie on compose-**profil**, więc zwykłe
   `docker compose up -d` go NIE zainstaluje. Uruchamiaj go dopiero, gdy
   plugin media_library jest włączony:

   ```
   docker compose --profile media-assistant up -d music-assistant
   ```

   Podnosi go na `http://localhost:8095` (web-dashboard + API) z danymi w
   `server/data/music-assistant/`. MA chce **host networking** do
   wykrywania odtwarzaczy (mDNS/uPnP) — w Docker Desktop włącz „Host
   networking" w jego ustawieniach; bez tego programowe odtwarzacze
   działają dalej, ale wykrywanie AirPlay/Chromecast/Sonos już nie.
    Równie dobrze możesz odpalić MA gdziekolwiek indziej — plugin
    potrzebuje tylko URL-a.

2. **Utwórz token długoterminowy** w Music Assistant: Settings → Profile →
   Long-lived access tokens → utwórz, skopiuj.

3. **Skonfiguruj plugin** (dashboard → Media Library → Ustawienia): URL MA
   (wewnątrz kontenera domyślnie `http://host.docker.internal:8095`, na
   bare metal `http://127.0.0.1:8095`) i token. Token jest tylko do
   zapisania — pole zostaje puste, zapisanie pustego pola zachowuje
   zapisany. Wybierz **domyślny odtwarzacz**, na który mają trafiać
   komendy głosowe.

## Strona dashboardu

- **Linia statusu** — kropka osiągalności, adres serwera MA i przycisk
  **Otwórz Music Assistant**, otwierający własny web-dashboard MA
  (skrót na maksymalną integrację; zarządzanie biblioteką, providery i
  ustawienia MA mieszkają tam).
- **Odtwarzacze** — po wierszu na każdy odtwarzacz MA: nazwa, kropka
  stanu, co gra (tytuł · wykonawca, okładka), przyciski transportu
  (play/pause, poprzedni, następny, stop) i suwak głośności. Odtwarzacze
  pogrupowane pokazują nazwę grupy.
- **Wyszukiwanie** — jedno pole przeszukuje całą bibliotekę (utwory,
  albumy, wykonawcy, playlisty, radio); każde trafienie ma przycisk
  odtwarzania, który startuje je na wybranym odtwarzaczu.
- **Ostatnio grane** — ostatnie pozycje, które pamięta MA, jedno
  dotknięcie, żeby zagrać znów.

## Głos / agent

Narzędzie `media_library` jest wystawione agentowi (rola user), więc
frazy w rodzaju tych działają w każdym języku, którym mówi holai:

| powieś | agent robi |
|---|---|
| „włącz <cokolwiek>" / „włącz trochę jazzu w kuchni" | `play` — przeszukuje bibliotekę, gra najlepsze trafienie na domyślnym (albo nazwanym) odtwarzaczu |
| „wstrzymaj muzykę" / „wznów" / „stop" | `pause` / `resume` / `stop` |
| „następny utwór" / „poprzedni" | `next` / `previous` |
| „ustaw głośność na 30" / „głośniej" / „ciszej" | `volume` (level / up / down) |
| „co gra?" | `now` — bieżący utwór i odtwarzacz |
| „jakie głośniki są?" | `players` — lista ze stanami |
| „znajdź <piosenkę>" | `search` — wypisuje trafienia biblioteki, potem „włącz drugie" |

Akcje: `play`, `pause`, `resume`, `play_pause`, `stop`, `next`,
`previous`, `volume`, `players`, `now`, `search`, `recent`, `status`.

## Używane komendy API

Wszystkie wywołania to `POST <ma-url>/api` z `{message_id, command, args}`
i `Authorization: Bearer <token>` (pełny katalog komend:
`http://<ma-host>:8095/api-docs`):

| komenda | do czego |
|---|---|
| `players/all` | lista odtwarzaczy + stany (dashboard, narzędzie) |
| `players/cmd/play_pause` · `pause` · `resume` · `stop` · `next` · `previous` | transport |
| `players/cmd/volume_set` · `volume_up` · `volume_down` | głośność (0–100) |
| `player_queues/play_media` | start mediów (uri z wyszukiwania) na kolejce |
| `player_queues/all` · `player_queues/items` | teraz gra / zawartość kolejki |
| `music/search` | wyszukiwanie biblioteki (`search_query`, `media_types`, `limit`) |
| `music/recently_played_items` | ostatnio grane |

Okładki są proxy-owane przez route pluginu (`GET …/artwork?u=…&token=…`),
bo tagi `<img>` nie mogą wysłać nagłówka Authorization.

## Uwagi

- Gdy MA jest nieosiągalny, linia statusu pokazuje kropkę offline z
  podpowiedzią, a narzędzie odpowiada wiadomością, z której widać, co
  dalej — głos działa dalej dla wszystkiego innego.
- W db holai leżą tylko powyższe wiersze konfiguracji; własny stan MA
  (biblioteka, odtwarzacze, kolejki) mieszka w całości w katalogu danych
  serwera MA.
- MA musi być osiągalny z kontenera rdzenia — wewnątrz sieci compose
  użyj `host.docker.internal:8095` (Docker Desktop) albo nazwy kontenera
  MA / IP hosta twojej instalacji.
