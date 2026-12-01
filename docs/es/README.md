# Documentación de holai

**Language / Язык / Idioma / Sprache / Język / Langue / Taal:**

| English | Русский | Español | Deutsch | Polski | Français | Nederlands |
|---|---|---|---|---|---|---|
| [English](../README.md) | [Русский](../ru/README.md) | **está aquí** | [Deutsch](../de/README.md) | [Polski](../pl/README.md) | [Documentation](../fr/README.md) | [Documentatie](../nl/README.md) |

HomeLite ai (holai) es un ecosistema para el hogar inteligente con enfoque de
voz primero, en tres paquetes: el **servidor core** (`server/`, Node.js + SPA
del panel de administración), el **cliente** (`client/`, app Flutter para
móviles y web) y el **hub** (`hub/`, relay opcional para el acceso remoto).
El procesamiento de voz se ejecuta totalmente en local (STT faster-whisper,
TTS piper); el agente ejecuta plugins como Tools o recurre a un LLM local
(ollama).

Este árbol `docs/` es la única fuente de verdad tanto para usuarios como para
desarrolladores.

## Empieza aquí

| Si quieres… | Lee |
|---|---|
| **Instalar / actualizar una instancia** | [getting-started.md](getting-started.md) |
| **Entender la arquitectura** (agente + tools, estado, permisos) | [architecture.md](architecture.md) |
| **Ajustar el agente, el idioma de respuesta, la i18n** | [agent-and-language.md](agent-and-language.md) |
| **Consultar un endpoint REST/WS** | [api.md](api.md) |
| **Gestionar la instancia desde el panel de administración** | [dashboard.md](dashboard.md) |
| **Desplegar con perfiles personalizados / GPU / sidecars** | [deployment.md](deployment.md) |
| **Crear o publicar un plugin** | [plugins-api.md](plugins-api.md) |
| **Distribuir plugins / marketplace de npm** | [marketplace.md](marketplace.md) |
| **Acceder al hogar desde internet** | [hub.md](hub.md) |
| **Usar el cliente de móvil / web** | [client.md](client.md) |
| **Montar un altavoz inteligente siempre encendido (RPi + ReSpeaker)** | [speaker.md](speaker.md) |

## Plugins preconstruidos

Cada plugin tiene su propia página con propósito, instalación, ajustes,
acciones del tool (lo que puede hacer el agente) y resolución de problemas:

| Plugin | Qué hace | Docs |
|---|---|---|
| `manage_light` | Iluminación de habitaciones controlada por voz | [plugins/manage_light.md](plugins/manage_light.md) |
| `esphome` | Aprovisionamiento y flasheo de dispositivos ESPHome desde el navegador | [plugins/esphome.md](plugins/esphome.md) |
| `google_docs` | El agente escribe en los Google Docs / Sheets del usuario | [plugins/google_docs.md](plugins/google_docs.md) |
| `cameras` | Detección de objetos RTSP, clips/instantáneas, notificaciones | [plugins/cameras.md](plugins/cameras.md) |
| `ollama` | El LLM local interno del asistente (fallback de chat) | [plugins/ollama.md](plugins/ollama.md) |
| `orbit` | Lugar, hora local, tiempo, alarmas, cumpleaños, festivos | [plugins/orbit.md](plugins/orbit.md) |
| `backup` | Copias ZIP de toda la configuración del hogar para recuperación ante desastres (Google Drive por defecto, FTP/S3), restauración en una instalación nueva | [plugins/backup.md](plugins/backup.md) |
| `obsidian` | La bodega de Obsidian como base de conocimiento del agente (puente obsidian-mcp-server, versionado, incluida en las copias) | [plugins/obsidian.md](plugins/obsidian.md) |
| `media_library` | La música del hogar vía Music Assistant: control por voz, reproductores con controles de transporte, búsqueda en la biblioteca — API nativa :8095 | [plugins/media-library.md](plugins/media-library.md) |
| `composio` | Acciones dentro de 1000+ apps SaaS online (gmail, slack, github, …) a través de la plataforma Composio — clave API por persona + identidad de invitados curada, OAuth se gestiona en Composio | [plugins/composio.md](plugins/composio.md) |
| `tuya` | Dispositivos inteligentes del ecosistema Tuya (luces, enchufes, persianas/cortinas, ventiladores, aire acondicionado, cerraduras) a través de la nube Tuya IoT — vincular la app por QR con la app del teléfono o un proyecto de desarrollador, enlaces de escena | [plugins/tuya.md](plugins/tuya.md) |
| `scenarios` | Automatizaciones del hogar sobre los plugins de dispositivos: CUÁNDO una lectura cruza un umbral / un horario / una frase hablada → cascada de acciones (dispositivos, esperas, avisos, cualquier herramienta) — voz + panel | [plugins/scenarios.md](plugins/scenarios.md) |

## Enlaces rápidos

- Visión general de la pila y recorrido del pipeline de voz: [architecture.md](architecture.md)
- Fuentes del instalador + modos doctor / repair: [getting-started.md](getting-started.md)
- Todo sobre la fusión de service-compose: [deployment.md](deployment.md)
