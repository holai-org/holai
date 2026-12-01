# Документация holai

**Language / Язык / Idioma / Sprache / Język / Langue / Taal:**

| English | Русский | Español | Deutsch | Polski | Français | Nederlands |
|---|---|---|---|---|---|---|
| [English](../README.md) | **вы здесь** | [Español](../es/README.md) | [Deutsch](../de/README.md) | [Polski](../pl/README.md) | [Documentation](../fr/README.md) | [Documentatie](../nl/README.md) |

HomeLite ai (holai) — экосистема умного дома, ориентированная на голос, из трёх
пакетов: **сервер-ядро** (`server/`, Node.js + Admin Dashboard SPA), **клиент**
(`client/`, Flutter-приложение для телефонов и веба) и **хаб** (`hub/`,
опциональный релей для удалённого доступа). Обработка голоса полностью
локальна (faster-whisper STT, piper TTS); агент либо выполняет плагины как
Tools, либо откатывается на локальную LLM (ollama).

Это дерево `docs/` — единственный источник истины и для пользователей, и для
разработчиков.

## Начните здесь

| Если вы хотите… | Читайте |
|---|---|
| **Установить / обновить инстанс** | [getting-started.md](getting-started.md) |
| **Разобраться в архитектуре** (агент + инструменты, состояние, права) | [architecture.md](architecture.md) |
| **Настроить агента, язык ответа, i18n** | [agent-and-language.md](agent-and-language.md) |
| **Найти REST/WS-эндпоинт** | [api.md](api.md) |
| **Управлять инстансом через админ-дашборд** | [dashboard.md](dashboard.md) |
| **Развернуть с произвольными профилями / GPU / сайдкарами** | [deployment.md](deployment.md) |
| **Написать или опубликовать плагин** | [plugins-api.md](plugins-api.md) |
| **Распространять плагины / маркетплейс npm** | [marketplace.md](marketplace.md) |
| **Получить доступ к дому из интернета** | [hub.md](hub.md) |
| **Пользоваться телефонным / веб-клиентом** | [client.md](client.md) |
| **Запустить постоянный умный динамик (RPi + ReSpeaker)** | [speaker.md](speaker.md) |

## Готовые плагины

Каждый плагин имеет собственную страницу: назначение, установка, настройки,
действия инструмента (что может агент) и устранение неполадок:

| Плагин | Что делает | Документация |
|---|---|---|
| `manage_light` | Управление освещением комнат голосом | [plugins/manage_light.md](plugins/manage_light.md) |
| `esphome` | Подготовка и прошивка устройств ESPHome из браузера | [plugins/esphome.md](plugins/esphome.md) |
| `google_docs` | Агент пишет в Google Docs / Sheets пользователя | [plugins/google_docs.md](plugins/google_docs.md) |
| `cameras` | Обнаружение объектов по RTSP, клипы/снимки, уведомления | [plugins/cameras.md](plugins/cameras.md) |
| `ollama` | Внутренняя локальная LLM ассистента (чат-фолбэк) | [plugins/ollama.md](plugins/ollama.md) |
| `orbit` | Место, местное время, погода, будильники, дни рождения, праздники | [plugins/orbit.md](plugins/orbit.md) |
| `backup` | ZIP-копии всей конфигурации дома для аварийного восстановления (по умолчанию Google Drive, FTP/S3), восстановление на чистой установке | [plugins/backup.md](plugins/backup.md) |
| `obsidian` | Хранилище Obsidian как база знаний агента (мост obsidian-mcp-server, версионирование, входит в бэкапы) | [plugins/obsidian.md](plugins/obsidian.md) |
| `media_library` | Музыка дома через Music Assistant: голосовое управление, плееры с кнопками транспорта, поиск по библиотеке — нативный API :8095 | [plugins/media-library.md](plugins/media-library.md) |
| `composio` | Действия внутри 1000+ онлайн-SaaS-приложений (gmail, slack, github, …) через платформу Composio — личный API-ключ на каждого + курируемая гостевая идентичность, OAuth на стороне Composio | [plugins/composio.md](plugins/composio.md) |
| `tuya` | Умные устройства экосистемы Tuya (свет, розетки, шторы, вентиляторы, кондиционеры, замки) через облако Tuya IoT — привязка приложения по QR с телефонным приложением или проектом разработчика, ссылки на сценарии | [plugins/tuya.md](plugins/tuya.md) |
| `scenarios` | Автоматизации дома поверх плагинов устройств: КОГДА показание устройства пересекает порог / расписание / голосовая фраза → каскад действий (устройства, паузы, уведомления, любой инструмент) — голос + панель | [plugins/scenarios.md](plugins/scenarios.md) |

## Быстрые ссылки

- Обзор стека и пошаговое описание голосового конвейера: [architecture.md](architecture.md)
- Источники установщика + режимы doctor / repair: [getting-started.md](getting-started.md)
- Всё о слиянии service-compose: [deployment.md](deployment.md)
