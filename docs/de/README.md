# holai-Dokumentation

**Language / Язык / Idioma / Sprache / Język / Langue / Taal:**

| English | Русский | Español | Deutsch | Polski | Français | Nederlands |
|---|---|---|---|---|---|---|
| [English](../README.md) | [Русский](../ru/README.md) | [Español](../es/README.md) | **Sie sind hier** | [Polski](../pl/README.md) | [Documentation](../fr/README.md) | [Documentatie](../nl/README.md) |

HomeLite ai (holai) ist ein sprachgesteuertes Smart-Home-Ökosystem aus drei
Paketen: der **Core-Server** (`server/`, Node.js + Admin-Dashboard-SPA), der
**Client** (`client/`, Flutter-App für Telefone und Web) und der **Hub**
(`hub/`, optionales Relay für Fernzugriff). Die Sprachverarbeitung läuft
komplett lokal (faster-whisper STT, piper TTS); der Agent führt Plugins als
Tools aus oder fällt auf ein lokales LLM (ollama) zurück.

Dieser `docs/`-Baum ist die einzige maßgebliche Quelle für Nutzer und
Entwickler.

## Hier starten

| Wenn du … möchtest | Lies |
|---|---|
| **Eine Instanz installieren / aktualisieren** | [getting-started.md](getting-started.md) |
| **Die Architektur verstehen** (Agent + Tools, State, Berechtigungen) | [architecture.md](architecture.md) |
| **Agent, Antwortsprache und i18n einstellen** | [agent-and-language.md](agent-and-language.md) |
| **Einen REST/WS-Endpunkt nachschlagen** | [api.md](api.md) |
| **Die Instanz über das Admin-Dashboard verwalten** | [dashboard.md](dashboard.md) |
| **Mit eigenen Profilen / GPU / Sidecars deployen** | [deployment.md](deployment.md) |
| **Ein Plugin bauen oder veröffentlichen** | [plugins-api.md](plugins-api.md) |
| **Plugins verteilen / npm-Marketplace** | [marketplace.md](marketplace.md) |
| **Auf das Zuhause aus dem Internet zugreifen** | [hub.md](hub.md) |
| **Den Telefon-/Web-Client benutzen** | [client.md](client.md) |
| **Einen dauerhaft laufenden Smart Speaker betreiben (RPi + ReSpeaker)** | [speaker.md](speaker.md) |

## Fertig gebaute Plugins

Jedes Plugin bekommt eine eigene Seite mit Zweck, Installation, Einstellungen,
Tool-Aktionen (was der Agent tun kann) und Fehlerbehebung:

| Plugin | Was es macht | Doku |
|---|---|---|
| `manage_light` | Sprachgesteuerte Raumbeleuchtung | [plugins/manage_light.md](plugins/manage_light.md) |
| `esphome` | ESPHome-Geräte-Provisionierung und Flashen aus dem Browser | [plugins/esphome.md](plugins/esphome.md) |
| `google_docs` | Der Agent schreibt in Google Docs / Sheets des Nutzers | [plugins/google_docs.md](plugins/google_docs.md) |
| `cameras` | RTSP-Objekterkennung, Clips/Snapshots, Benachrichtigungen | [plugins/cameras.md](plugins/cameras.md) |
| `ollama` | Das lokale interne LLM des Assistenten (Chat-Fallback) | [plugins/ollama.md](plugins/ollama.md) |
| `orbit` | Ort, Ortszeit, Wetter, Alarme, Geburtstage, Feiertage | [plugins/orbit.md](plugins/orbit.md) |
| `backup` | Zip-Backups der gesamten Heimkonfiguration für die Katastrophenrettung (Google Drive standardmäßig, FTP/S3), Wiederherstellung auf frischer Installation | [plugins/backup.md](plugins/backup.md) |
| `obsidian` | Der Obsidian-Tresor als Wissensspeicher des Agenten (obsidian-mcp-server-Brücke, Versionisierung, in jedem Backup enthalten) | [plugins/obsidian.md](plugins/obsidian.md) |
| `media_library` | Hausmusik über Music Assistant: Sprachsteuerung, Player mit Transport-Steuerung, Bibliothekssuche — native :8095-API | [plugins/media-library.md](plugins/media-library.md) |
| `composio` | Aktionen in 1000+ Online-SaaS-Apps (gmail, slack, github, …) über die Composio-Plattform — API-Key pro Person + kuratierte Gast-Identität, OAuth übernimmt Composio | [plugins/composio.md](plugins/composio.md) |
| `tuya` | Smart-Geräte aus dem Tuya-Ökosystem (Lichter, Steckdosen, Rollos/Vorhänge, Ventilatoren, Klimaanlagen, Schlösser) über die Tuya-IoT-Cloud — App-Kopplung per QR mit der Handy-App oder einem Entwicklerprojekt, Szene-Links | [plugins/tuya.md](plugins/tuya.md) |
| `scenarios` | Heimautomatisierungen über den Geräte-Plugins: WANN ein Messwert einen Schwellwert kreuzt / ein Zeitplan / ein Spruchsatz → Aktionskaskade (Geräte, Pausen, Mitteilungen, beliebiges Tool) — Sprache + Dashboard | [plugins/scenarios.md](plugins/scenarios.md) |

## Schnellzugriffe

- Stack-Übersicht und der Durchgang durch die Voice-Pipeline:
  [architecture.md](architecture.md)
- Installer-Quellen + Doctor-/Reparaturmodi: [getting-started.md](getting-started.md)
- Alles über das Zusammenführen von Service-Composes: [deployment.md](deployment.md)
