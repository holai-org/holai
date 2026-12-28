# Pierwsze kroki

Jeden skrypt instaluje w pełni działającą instancję na dowolnym systemie operacyjnym. Potem służy także jako menedżer i doctor (`./setup.sh` / `./setup.ps1`, tryby opisane poniżej).

## Szybka instalacja

```sh
# Linux / macOS — jeden punkt wejścia
bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/setup.sh)
# — lub po sklonowaniu: ./setup.sh
```

```powershell
# Windows
iwr https://raw.githubusercontent.com/holai-org/holai/main/setup.ps1 -OutFile setup.ps1; ./setup.ps1
```

Skrypt pyta o:

1. **Źródło** — klonuje repozytorium holai do wybranego katalogu, gdy uruchamiany jest samodzielnie (git; bez gita wersja awaryjna to GitHub zipball).
2. **Docker** — sprawdza silnik; gdy go brak, oferuje instalację bezpośrednio ze skryptu (Linux: menedżer pakietów dystrybucji lub get.docker.com; macOS/Windows: Docker Desktop przez brew/winget lub stronę pobierania, po czym czeka).
3. **Modele głosowe** — które głosy Piper mają być dostępne w instancji (multi-select z numerowanej listy presetów; domyślnie angielski) → `PIPER_VOICES` w `.env`.
4. **Rozpoznawanie mowy** — rozmiar modelu faster-whisper (od tiny do medium) → `WHISPER_MODEL`.
5. **Gotowe pluginy** — domyślnie wszystkie wyłączone; skrypt listuje, co można zainstalować, w stałej kolejności (esphome, google_docs, cameras) i włącza wybrane (wybór sekwencją, np. `1 2`).
6. **Kompilacja ESPHome** — pytana tylko, gdy wybrano esphome; lokalna
   usługa kompilacji (~+2 GB, profil compose `flash`) to zalecany wybór —
   kompiluje konfiguracje YAML pluginu do bezpośredniego flashowania z
   przeglądarki. Bez niej web.esphome.io flashuje tylko gotowe pliki .bin
   (nie kompiluje YAML). Gdy wybrano camery, profil `cameras` jest
   proponowany w ten sam sposób.
7. **Hasło administratora** — wygeneruj silne (domyślne), zachowaj `admin/admin` albo wpisz własne.

Następnie skrypt zapisuje `.env` (`JWT_SECRET` losowe, `PORT`, `PIPER_VOICES`, `WHISPER_MODEL`), wykonuje `docker compose up -d --build` (+ wybrane profile), czeka, aż rdzeń odpowie, stosuje wybór pluginów i hasło, a na końcu wypisuje — i otwiera — URI panelu administratora `http://localhost:<port>/admin`.

## Modele głosowe

Wybrane głosy są pobierane automatycznie przy pierwszym starcie kontenera TTS (trwale przechowywane w `ai-models/piper/`). Dodatkowe głosy pobiera się ręcznie z <https://huggingface.co/rhasspy/piper-voices> — dla głosu wstaw OBA pliki, `<voice>.onnx` i `<voice>.onnx.json`, do `ai-models/piper/`. Nazwa pliku bez rozszerzenia `.onnx` to wpis `PIPER_VOICES` w `.env` (oddzielane przecinkami dla kilku; pierwszy to głos domyślny instancji).

## Tryby instalatora

Skrypt sam decyduje, co robić, lub przyjmuje tryb jako argument: `setup | manage | doctor`.

- **Nie zainstalowano** → `setup` (powyższy proces pytań). Potem podsumowanie wskazuje ten sam skrypt do zarządzania i sprawdzania stanu.
- **Wykryto instancję** (repozytorium z `.env` lub działający kontener rdzenia) → menu: `manage` albo `doctor`.
  - `manage` — obecnie jedna funkcja: pobranie nowego modelu głosowego. Wybrane głosy zostają dopisane do `PIPER_VOICES` w `.env`, kontener TTS jest odtwarzany (przy starcie pobiera brakujące głosy), a skrypt czeka, aż każdy plik pojawi się w `ai-models/piper/`. Ręczne dodawanie modeli (pliki z huggingface → ten sam katalog) pozostaje możliwe w każdej chwili.
  - `doctor` — tabela PASS/WARN/FAIL: silnik dockera, obecność źródeł, sensowność `.env` (`JWT_SECRET` odległy od domyślnego compose, ustawione `PIPER_VOICES` / `WHISPER_MODEL`), obecność plików per głos w `ai-models/piper/`, działające kontenery core/stt/tts, opcjonalne profile esphome/cameras-worker oraz odpowiedź HTTP rdzenia. Kończy się kodem niezerowym przy FAIL, aby CI/kierownicy mogli się na niego podpiąć.

## Automatyczne dostrajanie do sprzętu (GPU / edge NPU / rozmiar modelu)

Instalator wykrywa maszynę podczas `setup` i dostosowuje stos mowy:

- **Detekcja GPU** — obecny `nvidia-smi` (Windows/Linux) → używany jest obraz CUDA Speaches (`STT_IMAGE=…:latest-cuda` w `.env`) i opcjonalny override `docker-compose.gpu.yml` (rezerwacje GPU dla stt, ollama, cameras-worker) jest podpinany przez `COMPOSE_FILE=…` w `.env`. Docker Desktop udostępnia runtime `nvidia` od razu; Linux wymaga NVIDIA Container Toolkit. Piper TTS zostaje na CPU — ma rozmiar audio-DSP, GPU nic by nie dodało.
- **Model Whisper wg sprzętu** (instalator pokazuje sugestię + wartość domyślną): VRAM GPU ≥ 10 GB → `large-v3`; VRAM GPU ≥ 4 GB → `medium`; CPU z ≥ 8 GB RAM → `small`; ≥ 4 GB RAM → `base`; w pozostałych przypadkach `tiny`. Nie wpływa to na język odpowiedzi (patrz [agent-and-language.md](agent-and-language.md) — medium i większe zachowują dokładność wielojęzyczną).
- **Urządzenia edge** — opcjonalny Google Coral USB TPU (YOLO dla kamer) jest wykrywany po USB id na Linuksie i oferowany jako podpowiedź (`CAMERAS_MODEL=…_edgetpu.tflite` + blok `devices:` w usłudze camera w compose); użytkownik instaluje go wprost. Plik GPU nigdy sam włącza urządzeń edge.
- **doctor** weryfikuje dopasowanie: obraz STT `cuda` bez runtime `nvidia` dockera to WARN z jednozdaniową poprawką (przełącz `STT_IMAGE` z powrotem na `latest-cpu`).
- Ponowne uruchomienie instalatora na tej samej instancji zmienia te ustawienia tylko wtedy, gdy tryb wyraźnie mówi, że to zrobi (repair może zaproponować naprawę niezgodności; pytania setup nie nadpisują wybieranych wartości po cichu).

Weryfikacja działającej instalacji: otwórz `http://localhost:8080/admin` (domyślnie `admin`/`admin` — zmień to!) i sprawdź karty stanu na stronie Overview.
Zobacz też [dashboard.md](dashboard.md).

## Uwagi na pierwszy start

- Docker pobiera obrazy bazowe i buduje rdzeń (kilka minut).
- Pierwsze **żądanie głosowe** wyzwala jednorazowe pobranie modelu STT
  (~500 MB do wolumenu dockera) — pierwsza transkrypcja jest wolna, kolejne szybkie.
- Głosy pobierane są do `./ai-models/piper/` (utrwalane na hoście).
- Natychmiast zmień hasło administratora (ekran Users) i ustaw prawdziwe
  `JWT_SECRET` — domyślne istnieją wyłącznie na szybki pierwszy rzut oka.

## Konfiguracja (`.env` obok `docker-compose.yml`)

```dotenv
JWT_SECRET=long-random-string-of-your-choosing   # default: dev value — CHANGE FOR REAL USE
PIPER_VOICES=en_US-lessac-medium de_DE-thorsten-medium   # space-separated; first = default
```

Istnieje też predefiniowany wariant dev: `docker compose --env-file .env.dev
up -d --build`.

Dodatkowe zmienne środowiskowe dostrajalne przez mapowania w `docker-compose.yml`:

| Zmienna | Znaczenie / wartość domyślna |
|---|---|
| `STT_URL` / `TTS_URL` / `TTS_TTS_PATH` | gdzie rdzeń znajduje kontenery mowy |
| `STT_MODEL` | identyfikator modelu faster-whisper (`Systran/faster-whisper-small`) |
| `STT_DETECT_LANGUAGE` | `false` wyłącza automatyczne wykrywanie języka per nagranie |
| `NPM_REGISTRY` | mirror rejestru npm dla marketplace |
| `TOOL_TIMEOUT_MS` | limit czasu wykonania narzędzia |
| `JWT_TTL` | czas zycia tokenu sesji dashboardu/aplikacji (`7d` domyslnie w compose, `12h` bez docker) |
| `ESPHOME_CMD` | polecenie lokalnego CLI esphome (albo uruchom profil `flash` — [plugins/esphome.md](plugins/esphome.md)) |
| `HOLAI_LAN_URL` | adres LAN tego hosta (instalator wykrywa go sam, np. `http://192.168.1.218:8080`) — tam urządzenia przesyłają swoje odczyty |

## Gdzie są moje dane?

| Ścieżka / wolumen | Zawartość |
|---|---|
| Wolumen dockera `core-data` (`/app/data`) | audio odpowiedzi, katalogi danych per plugin |
| SQLite `holai.db` (katalog danych / `DB_PATH`) | użytkownicy, ustawienia, zmienne środowiskowe, włącz/wyłącz plugin + blokada, dziennik audytu, tożsamość domu |
| `./server/plugins/` (bind na hoście) | zainstalowane + marketplace pluginy, `.versions/` |
| `./ai-models/piper/` (host) | modele głosów Piper (patrz `PIPER_VOICES`) |
| Wolumen dockera `stt-cache` | pobrany model whisper |

Zrób kopię `core-data` + `./server/plugins/` i możesz przenieść instalację gdziekolwiek. Sam model stanu opisano w [architecture.md](architecture.md).
