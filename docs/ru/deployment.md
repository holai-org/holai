# Развёртывание

## Базовый стек

Развёртывание живёт в `docker-compose.yml` в корне репозитория (один файл,
три сервиса плюс опциональные профили) — `docker compose up -d --build`
устанавливает весь стек на любой ОС. На хост-порт публикуется только ядро
(8080); STT и TTS остаются внутри compose-сети.

```yaml
services:
  core:  # build: ./server (Node.js + built-in dashboard) — host port 8080
         # environment: STT_URL=http://stt:8000, TTS_URL=http://tts:5000, TTS_TTS_PATH=/synthesize
  stt:   # image: ghcr.io/speaches-ai/speaches:latest-cpu (faster-whisper ASR, :8000)
         # volume: named volume for the HuggingFace model cache (downloaded on first use)
  tts:   # build: ./tts (python piper-tts[http] web server, :5000)
         # POST /synthesize {text, voice}; voices downloaded into ./ai-models/piper via PIPER_VOICES
  ollama: # optional (profile llm) local LLM for the Agent
```

Образ ядра собирает SPA админ-дашборда во время `docker build`
(`server/Dockerfile`) и отдаёт его по `/admin`. Идентичность дома, настройки
и данные аудита сохраняются в именованном томе (`DB_PATH=/app/data/holai.db`);
плагины остаются в bind-маунте (`./server/plugins`).

TTS-контейнер — современный piper HTTP-сервер (piper1-gpl): `POST
/synthesize` с `{"text": "...", "voice": "..."}` возвращает WAV — ядро
отображает определённый STT язык на имя голоса из
`/api/v1/settings/speech` (`ttsVoices`).

Если интернет доступен только через прокси (некоторые плагины вызывают
публичные API, например погодные/праздничные сервисы orbit), добавьте в
окружение сервиса `core` `NODE_USE_ENV_PROXY=1` и
`HTTPS_PROXY=http://<host>:<port>` — тогда `fetch` Node будет соблюдать
прокси.

## Опциональные профили

| Профиль | Что запускает |
|---|---|
| `llm` | контейнер локальной LLM `ollama` для агента |
| `flash` | лёгкий сервис компиляции ESPHome (~+2 ГБ; см. [plugins/esphome.md](plugins/esphome.md)) |
| `cameras` | контейнер детекции камер (см. [plugins/cameras.md](plugins/cameras.md)) |

GPU-резервы подключаются установщиком через соседний
`docker-compose.gpu.yml` (см. [getting-started.md](getting-started.md)).

## Автообнаружение compose-файлов плагинов

Плагины могут поставлять собственный `docker-compose.yml` рядом с
`index.js` (сайдкар-сервисы). Установщик сливает эти файлы в основной стек:
`COMPOSE_FILE=docker-compose.yml[:…]:server/plugins/<name>/docker-compose.yml`
в `.env` — так сервисы попадают в сеть holai, и ядро достаёт их по имени
сервиса по обычному HTTP, и НИ ОДНОМУ плагину не нужен docker socket
или `require()` docker-SDK. Doctor предупреждает, когда установленный плагин
поставляет ещё не слитый compose-файл, и печатает точную строку для добавления.

Правила для compose-файлов плагинов:

- имена сайдкар-сервисов не должны пересекаться с именами сервисов ядра
  (плагин ollama поставляет `ollama-local`, потому что опциональный профиль
  `llm` определяет `ollama`);
- опциональный соседний `docker-compose.gpu.yml` добавляется в цепочку, когда
  GPU-режим был принят;
- networks/volumes имеют область видимости проекта — compose-файл плагина
  добавляет только свой сервис, свой том и ничего больше.

Референсный пример: [plugins/ollama.md](plugins/ollama.md).

## Контейнеры бэкенда, которыми управляет ядро (opt-in)

Некоторые плагины — лишь фронтенды для контейнера, выполняющего тяжёлую
работу; ядро/плагин не могут сами выполнить (`docker build`) сборку, поэтому
профиль должен быть однажды запущен администратором:

- **cameras-worker** — `docker compose --profile cameras up -d --build`.
  Хранилище/UI плагина: [plugins/cameras.md](plugins/cameras.md).
- **esphome flash** — `docker compose --profile flash up -d`.
  Подробности: [plugins/esphome.md](plugins/esphome.md).

Изменения внутри `server/src/…` «запекаются» в образ ядра → выполните
`docker compose up -d --build core`. Изменения плагинов приходят через
bind-маунт — обычного `docker restart <container>` достаточно. Камеры-воркер
содержит собственную копию `app.py` → пересоберите его после правок.

## Обновления ПО и откат

Новые релизы ядра публикуются на GitHub (`holai-org/holai`): тег `vX.Y.Z`
на релиз; каждый пререлиз (`vX.Y.Z-rc.N`, флаг «pre-release» на GitHub)
считается **нестабильным**. Релиз содержит готовые Docker-образы:
`ghcr.io/holai-org/holai/core:<tag>` — на машине пользователя ничего не
собирается. Плагины обновляются независимо через npm-маркетплейс со своей
промежуточной стадией и откатом ([marketplace.md](marketplace.md)).

В дашборде есть страница **Обновления ПО** (админ):

- **Проверить** — ядро опрашивает фид релизов GitHub (каждые 6 ч в фоне,
  по кнопке — по требованию) и сравнивает со своей версией. **Канал**
  решает, что считается: `stable` видит только настоящие релизы,
  `unstable` — и пререлизы тоже.
- **Обновить сейчас** — запрашивает подтверждение (ядро перезапустится).
  После подтверждения ядро делает **снимок базы данных**, кладёт плоский
  файл-запрос в `server/data/updates/` — и на этом его работа кончается:
  контейнер не может заменить сам себя.
- **Апдейтер** входит в сам compose-стек (сервис `updater`): небольшой сайдкар с пробросом docker-сокета, который следит за поставленными запросами и выполняет их — тянет образ релиза, помечает текущий как `holai-core:rollback`, пересоздаёт контейнер ядра и ждёт HTTP-проверку здоровья. Пока он работает, кнопка **«Обновить»** на дашборде работает от начала до конца — без консоли. Живой прогресс (снимок базы → pull → swap → health) виден на той же странице дашборда. Тот же скрипт запускается и отдельно (`updater/holai-updater.sh run` на Linux/RPi/macOS/Git-Bash, `updater/holai-updater.ps1 run` в Windows PowerShell) — `install-service` ставит systemd user-сервис на Linux/RPi; на macOS/Windows печатает рецепт launchd / планировщика задач (или запустите его в терминале на время).
- **Безопасный отказ**: если новая версия так и не ответит, апдейтер сам
  вернёт предыдущий образ + снимок базы и сообщит об ошибке. **Откат**
  тоже в один клик (или `./updater/holai-updater.sh once` после запроса
  через API) — возврат на предыдущую версию и снимок базы до обновления;
  изменения, сделанные после обновления, теряются (это честная цена).
- **Обновление из консоли** — апдейтер ставит запрос и сам: `./updater/holai-updater.sh update v0.1.1` (или `update latest`) снимает слепок базы, подтягивает образ конкретной версии и подменяет контейнер с тем же аварийным предохранителем; `rollback` без аргументов возвращается к версии самого свежего слепка. Работает из любой консоли: `bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/updater/holai-updater.sh) update v0.1.1` — апдейтер сам находит папку установки (по запущенным контейнерам); `HOLOAI_DIR=<папка>` нужен только если это не удалось, например при нескольких установках на одной машине. Windows-близнец на PowerShell (`updater/holai-updater.ps1`) принимает те же аргументы.
Ручной режим (без хост-апдейтера или bare-metal): у дашборда нет кнопки
обновления — он указывает на эту документацию. Команды консоли: `docker
compose pull core && docker compose up -d core` (установка в Docker) или
`git fetch --tags && git checkout vX.Y.Z && cd server && npm install &&
npm start` (bare-metal). Фид релизов настраивается (`HOLO_REPO` env /
поле `repo` в endpoint канала) — для форков.

## Альтернатива без Docker (bare metal)

Node-процесс (`cd server && npm install && npm start`) работает без Docker;
URL STT/TTS становятся обычными переменными окружения override. Плагин
ollama в этом режиме запускает свой compose-файл через docker CLI. Режим
разработки дашборда:

```bash
cd server && npm install && npm start             # core on :8080
cd server/dashboard && npm install && npm run dev # dashboard on :5173 (proxies /api)
```

## Остановка / сброс

```bash
docker compose down        # stop (data volumes are kept)
docker compose down -v     # stop and delete ALL data (models, users, db)
```
