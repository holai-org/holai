# Wdrożenie

## Stos bazowy

Wdrożenie znajduje się w `docker-compose.yml` w katalogu głównym repozytorium (jeden plik, trzy usługi plus opcjonalne profile) — `docker compose up -d --build` instaluje cały stos na dowolnym systemie operacyjnym. Na porcie hosta publikowany jest tylko rdzeń (8080); STT i TTS są wewnętrzne dla sieci compose.

```yaml
services:
  core:  # build: ./server (Node.js + wbudowany dashboard) — port hosta 8080
         # environment: STT_URL=http://stt:8000, TTS_URL=http://tts:5000, TTS_TTS_PATH=/synthesize
  stt:   # image: ghcr.io/speaches-ai/speaches:latest-cpu (faster-whisper ASR, :8000)
         # volume: nazwany wolumen na cache modeli HuggingFace (pobierany przy pierwszym użyciu)
  tts:   # build: ./tts (python piper-tts[http] serwer web, :5000)
         # POST /synthesize {text, voice}; głosy pobierane do ./ai-models/piper przez PIPER_VOICES
  ollama: # opcjonalny (profil llm) lokalny LLM dla Agenta
```

Obraz rdzenia buduje SPA panelu administratora podczas `docker build`
(`server/Dockerfile`) i serwuje go pod `/admin`. Tożsamość domu, ustawienia i
dane audytu są utrwalane w nazwanym wolumenie (`DB_PATH=/app/data/holai.db`); pluginy pozostają w bind mouncie (`./server/plugins`).

Kontener TTS to nowoczesny serwer HTTP piper (piper1-gpl): `POST
/synthesize` z `{"text": "...", "voice": "..."}` zwraca WAV — rdzeń mapuje wykryty język STT na nazwę głosu z `/api/v1/settings/speech`
(`ttsVoices`).

Gdy sieć wdrożenia dochodzi do internetu tylko przez proxy (niektóre
pluginy wołają publiczne API, np. pogodowe/świąteczne usługi orbit),
dodaj do środowiska usługi `core` `NODE_USE_ENV_PROXY=1` oraz
`HTTPS_PROXY=http://<host>:<port>` — Node'owy `fetch` uwzględni wtedy
proxy.

## Profile opcjonalne

| Profil | Co uruchamia |
|---|---|
| `llm` | lokalny kontener LLM `ollama` dla Agenta |
| `flash` | lekka usługa kompilacji ESPHome (~+2 GB; patrz [plugins/esphome.md](plugins/esphome.md)) |
| `cameras` | kontener detekcji z kamer (patrz [plugins/cameras.md](plugins/cameras.md)) |

Rezerwacje GPU podpina instalator przez sąsiedni plik `docker-compose.gpu.yml` (patrz [getting-started.md](getting-started.md)).

## Autodkrywanie compose w pluginach

Pluginy mogą dostarczać własny `docker-compose.yml` obok `index.js` (usługi sidecar). Instalator scala te pliki z głównym stosem:
`COMPOSE_FILE=docker-compose.yml[:…]:server/plugins/<name>/docker-compose.yml`
w `.env` — dzięki temu usługi dołączają do sieci holai i rdzeń dociera do nich po nazwie usługi zwykłym HTTP, a ŻADEN plugin nigdy nie potrzebuje docker socketa ani `require()` SDK dockera. Doctor ostrzega, gdy zainstalowany plugin dostarcza plik compose jeszcze niescalony, i wypisuje dokładną linię do dodania.

Zasady dla plików compose pluginów:

- nazwy usług sidecar nie mogą kolidować z nazwami usług rdzenia (plugin ollama dostarcza `ollama-local`, ponieważ opcjonalny profil `llm` definiuje `ollama`);
- opcjonalny sąsiedni `docker-compose.gpu.yml` jest dopisywany do łańcucha, gdy zaakceptowano tryb GPU;
- sieci/wolumeny mają zakres projektu — plik compose pluginu dodaje tylko swoją usługę, swój wolumen i nic więcej.

Przykład wzorcowy: [plugins/ollama.md](plugins/ollama.md).

## Kontenery backendowe zarządzane przez rdzeń (na życzenie)

Niektóre pluginy są tylko front-endami dla kontenera wykonującego ciężką pracę; rdzeń/plugin nie może sam wykonać (`docker build`) tej budowy, więc profil musi być raz uruchomiony przez administratora:

- **cameras-worker** — `docker compose --profile cameras up -d --build`.
  Szczegóły przechowywania/UI pluginu: [plugins/cameras.md](plugins/cameras.md).
- **esphome flash** — `docker compose --profile flash up -d`.
  Szczegóły: [plugins/esphome.md](plugins/esphome.md).

Zmiany wewnątrz `server/src/…` są wypiekane w obraz rdzenia → wykonaj
`docker compose up -d --build core`. Zmiany w pluginach są bind-mountowane — zwykły
`docker restart <container>` wystarczy. Worker kamer zawiera własną kopię `app.py` → przebuduj go po edycjach.

## Aktualizacje oprogramowania i wycofanie

Nowe wydania rdzenia publikowane są na GitHubie (`holai-org/holai`): tag
`vX.Y.Z` na wydanie; każdy przegląd (`vX.Y.Z-rc.N`, flaga „pre-release”
na GitHubie) liczy się jako **niestabilny**. Wydanie zawiera gotowe obrazy
Docker: `ghcr.io/holai-org/holai/core:<tag>` — na maszynie użytkownika
nic się nie buduje. Pluginy aktualizują się niezależnie przez marketplace
npm z własną etapą pośrednią i wycofaniem ([marketplace.md](marketplace.md)).

Panel ma stronę **Aktualizacje oprogramowania** (admin):

- **Sprawdź** — rdzeń odpytuje feed wydań GitHub (co 6 h w tle, przyciskiem
  na żądanie) i porównuje ze swoją wersją. **Kanał** decyduje, co się
  liczy: `stable` widzi tylko prawdziwe wydania, `unstable` też przeglądy.
- **Aktualizuj teraz** — prosi o potwierdzenie (rdzeń się zrestartuje).
  Po potwierdzeniu rdzeń robi **migawkę bazy danych**, odkłada płaski
  plik-żądanie do `server/data/updates/` — i na tym jego praca się kończy:
  kontener nie może zastąpić samego siebie.
- **Aktualizator hosta** (`updater/holai-updater.sh`, uruchamiany raz:
  `./updater/holai-updater.sh install-service` lub na pierwszym planie)
  podchwytuje żądanie:
  bash + docker CLI — działa na Linux/RPi/macOS/Git-Bash-Windows; wymaga
  Compose, a gdy go brak, cofa się do samodzielnego binarnego
  `docker-compose`. `install-service` rejestruje usługę systemd użytkownika
  na Linux/RPi; na macOS/Windows polecenie drukuje przepis launchd /
  Harmonogram zadań zamiast instalować (albo uruchom je w terminalu, gdy
  trzeba). pobiera obraz wydania, taguje działający obraz jako
  `holai-core:rollback`, odtwarza kontener rdzenia i czeka na sprawdzenie
  zdrowia HTTP. Żywy postęp (kopia bazy → pull → swap → health) widać na tej samej
  stronie panelu.
- **Bezpieczna porażka**: jeśli nowa wersja nigdy nie odpowie, aktualizator
  sam przywróci poprzedni obraz + migawkę bazy i zgłosi błąd. **Wycofanie**
  też jest jednym kliknięciem (lub `./updater/holai-updater.sh once` po
  żądaniu przez API) — powrót do poprzedniej wersji i migawki bazy sprzed
  aktualizacji; zmiany dokonane po aktualizacji przepadają (to uczciwa
  cena).
- **Aktualizacja z konsoli** — aktualizator sam przygotowuje żądanie: `./updater/holai-updater.sh update v0.1.1` (lub `update latest`) wykonuje kopię bazy, pobiera obraz tej konkretnej wersji i podmienia kontener z tym samym zabezpieczeniem; `rollback` bez argumentów wraca do wersji najnowszej kopii. Działa z dowolnej konsoli: `bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/updater/holai-updater.sh) update v0.1.1` — aktualizator sam znajduje folder instalacji (na podstawie działających kontenerów); `HOLOAI_DIR=<folder>` jest potrzebny tylko gdy się to nie uda, np. przy kilku instalacjach na jednej maszynie. Bliźniak Windows w PowerShell (`updater/holai-updater.ps1`) przyjmuje te same argumenty.
Tryb ręczny (bez aktualizatora hosta albo instalacje bare-metal): panel
nie ma przycisku aktualizacji i odsyła do tej dokumentacji. Polecenia
konsoli: `docker compose pull core && docker compose up -d core`
(instalacja w Dockerze) albo `git fetch --tags && git checkout vX.Y.Z &&
cd server && npm install && npm start` (bare-metal). Feed wydań jest konfigurowalny
(`HOLO_REPO` env / pole `repo` w endpoint kanału) — dla forków.

## Alternatywa bez Dockera (bare metal)

Proces Node (`cd server && npm install && npm start`) działa bez Dockera; adresy URL STT/TTS stają się zwykłymi override'ami zmiennych środowiskowych. Plugin ollama uruchamia swój plik compose przez docker CLI w tym trybie. Tryb dev panelu:

```bash
cd server && npm install && npm start             # rdzeń na :8080
cd server/dashboard && npm install && npm run dev # dashboard na :5173 (proxy /api)
```

## Stop / reset

```bash
docker compose down        # zatrzymanie (wolumeny danych są zachowywane)
docker compose down -v     # zatrzymanie i usunięcie WSZYSTKICH danych (modele, użytkownicy, db)
```
