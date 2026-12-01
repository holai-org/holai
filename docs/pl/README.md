# Dokumentacja holai

**Language / Язык / Idioma / Sprache / Język / Langue / Taal:**

| English | Русский | Español | Deutsch | Polski | Français | Nederlands |
|---|---|---|---|---|---|---|
| [English](../README.md) | [Русский](../ru/README.md) | [Español](../es/README.md) | [Deutsch](../de/README.md) | **są tu** | [Documentation](../fr/README.md) | [Documentatie](../nl/README.md) |

HomeLite ai (holai) to ekosystem inteligentnego domu nastawiony na głos, w trzech pakietach: **serwer podstawowy** (`server/`, Node.js + SPA panelu administratora), **klient** (`client/`, aplikacja Flutter na telefony i web) oraz **hub** (`hub/`, opcjonalny relay do zdalnego dostępu). Przetwarzanie głosu działa w całości lokalnie (faster-whisper STT, piper TTS); agent albo wykonuje pluginy jako narzędzia, albo korzysta z lokalnego LLM (ollama).

To drzewo `docs/` jest jedynym źródłem prawdy zarówno dla użytkowników, jak i deweloperów.

## Zacznij tutaj

| Jeśli chcesz… | Przeczytaj |
|---|---|
| **Zainstalować / zaktualizować instancję** | [getting-started.md](getting-started.md) |
| **Zrozumieć architekturę** (agent + narzędzia, stan, uprawnienia) | [architecture.md](architecture.md) |
| **Dostroić agenta, język odpowiedzi, i18n** | [agent-and-language.md](agent-and-language.md) |
| **Sprawdzić endpoint REST/WS** | [api.md](api.md) |
| **Zarządzać instancją przez panel administratora** | [dashboard.md](dashboard.md) |
| **Wdrożyć z niestandardowymi profilami / GPU / sidecarami** | [deployment.md](deployment.md) |
| **Zbudować lub opublikować plugin** | [plugins-api.md](plugins-api.md) |
| **Dystrybuować pluginy / marketplace npm** | [marketplace.md](marketplace.md) |
| **Dostęp do domu z internetu** | [hub.md](hub.md) |
| **Korzystać z klienta telefon / web** | [client.md](client.md) |
| **Uruchomić stale działający inteligentny głośnik (RPi + ReSpeaker)** | [speaker.md](speaker.md) |

## Gotowe pluginy

Każdy plugin ma własną stronę z opisem przeznaczenia, instalacją, ustawieniami, akcjami narzędzia (co agent może zrobić) i rozwiązywaniem problemów:

| Plugin | Co robi | Dokumentacja |
|---|---|---|
| `manage_light` | Sterowanie oświetleniem pomieszczeń głosem | [plugins/manage_light.md](plugins/manage_light.md) |
| `esphome` | Provisioning i flashowanie urządzeń ESPHome z przeglądarki | [plugins/esphome.md](plugins/esphome.md) |
| `google_docs` | Agent zapisuje dane w Google Docs / Sheets użytkownika | [plugins/google_docs.md](plugins/google_docs.md) |
| `cameras` | Detekcja obiektów RTSP, klipy/zrzuty, powiadomienia | [plugins/cameras.md](plugins/cameras.md) |
| `ollama` | Wewnętrzny lokalny LLM asystenta (fallback czatu) | [plugins/ollama.md](plugins/ollama.md) |
| `orbit` | Miejsce, czas lokalny, pogoda, budziki, urodziny, święta | [plugins/orbit.md](plugins/orbit.md) |
| `backup` | Kopie ZIP całej konfiguracji domu na wypadek awarii (domyślnie Google Drive, FTP/S3), przywrócenie na świeżej instalacji | [plugins/backup.md](plugins/backup.md) |
| `obsidian` | Sejf Obsidian jako baza wiedzy agenta (most obsidian-mcp-server, wersjonowanie, wchodzi do kopii zapasowych) | [plugins/obsidian.md](plugins/obsidian.md) |
| `media_library` | Muzyka domu przez Music Assistant: sterowanie głosem, odtwarzacze z przyciskami transportu, wyszukiwanie biblioteki — natywne API :8095 | [plugins/media-library.md](plugins/media-library.md) |
| `composio` | Akcje w 1000+ internetowych aplikacjach SaaS (gmail, slack, github, …) przez platformę Composio — klucz API na osobę + kuratowana tożsamość gościa, OAuth załatwia Composio | [plugins/composio.md](plugins/composio.md) |
| `tuya` | Inteligentne urządzenia ekosystemu Tuya (światła, gniazdka, rolety/zasłony, wentylatory, klimatyzatory, zamki) przez chmurę Tuya IoT — łączenie aplikacji przez QR z aplikacją telefoniczną albo projektem dewelopera, łącza scen | [plugins/tuya.md](plugins/tuya.md) |
| `scenarios` | Automatyzacje domu na wtyczkach urządzeń: KIEDY odczyt przekroczy próg / harmonogram / fraza głosowa → kaskada akcji (urządzenia, pauzy, powiadomienia, dowolne narzędzie) — głos + panel | [plugins/scenarios.md](plugins/scenarios.md) |

## Przydatne linki

- Przegląd stosu i przejście przez pipeline głosowy: [architecture.md](architecture.md)
- Źródła instalatora + tryby doctor / repair: [getting-started.md](getting-started.md)
- Wszystko o scalaniu service-compose: [deployment.md](deployment.md)
