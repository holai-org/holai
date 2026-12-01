# Documentation holai

**Langue / Language / Sprache / Idioma / Język / Язык / Taal:**

| English | Русский | Español | Deutsch | Polski | Français | Nederlands |
|---|---|---|---|---|---|---|
| [English](../README.md) | [Русский](../ru/README.md) | [Español](../es/README.md) | [Deutsch](../de/README.md) | [Polski](../pl/README.md) | **vous êtes ici** | [Nederlands](../nl/README.md) |

HomeLite ai (holai) est un écosystème de maison intelligente centré sur la
voix, en trois paquets : le **serveur core** (`server/`, Node.js + SPA du
tableau de bord d'administration), le **client** (`client/`, application
Flutter pour téléphones et web) et le **hub** (`hub/`, relay optionnel pour
l'accès distant). Le traitement de la voix s'exécute entièrement en local
(STT faster-whisper, TTS piper) ; l'agent exécute les plugins comme Tools ou
retombe sur un LLM local (ollama).

Cet arbre `docs/` est la source de vérité unique, aussi bien pour les
utilisateurs que pour les développeurs.

## Commencez ici

| Si vous voulez… | Lisez |
|---|---|
| **Installer / mettre à jour une instance** | [getting-started.md](getting-started.md) |
| **Comprendre l'architecture** (agent + tools, état, permissions) | [architecture.md](architecture.md) |
| **Régler l'agent, la langue de réponse, l'i18n** | [agent-and-language.md](agent-and-language.md) |
| **Consulter un endpoint REST/WS** | [api.md](api.md) |
| **Gérer l'instance depuis le tableau de bord d'administration** | [dashboard.md](dashboard.md) |
| **Déployer avec des profils personnalisés / GPU / sidecars** | [deployment.md](deployment.md) |
| **Créer ou publier un plugin** | [plugins-api.md](plugins-api.md) |
| **Distribuer des plugins / marketplace npm** | [marketplace.md](marketplace.md) |
| **Accéder à la maison depuis internet** | [hub.md](hub.md) |
| **Utiliser le client mobile / web** | [client.md](client.md) |
| **Faire tourner une enceinte intelligente toujours allumée (RPi + ReSpeaker)** | [speaker.md](speaker.md) |

## Plugins préconstruits

Chaque plugin a sa propre page avec son objectif, l'installation, les
réglages, les actions du tool (ce que l'agent peut faire) et la résolution
des problèmes :

| Plugin | Ce qu'il fait | Docs |
|---|---|---|
| `manage_light` | Éclairage des pièces piloté par la voix | [plugins/manage_light.md](plugins/manage_light.md) |
| `esphome` | Provisioning et flash d'appareils ESPHome depuis le navigateur | [plugins/esphome.md](plugins/esphome.md) |
| `google_docs` | L'agent écrit dans les Google Docs / Sheets de l'utilisateur | [plugins/google_docs.md](plugins/google_docs.md) |
| `cameras` | Détection d'objets RTSP, clips/instantanés, notifications | [plugins/cameras.md](plugins/cameras.md) |
| `ollama` | Le LLM local interne de l'assistant (fallback de chat) | [plugins/ollama.md](plugins/ollama.md) |
| `orbit` | Lieu, heure locale, météo, alarmes, anniversaires, jours fériés | [plugins/orbit.md](plugins/orbit.md) |
| `backup` | Zips de toute la configuration de la maison pour la reprise après sinistre (Google Drive par défaut, FTP/S3), restauration sur une instance neuve | [plugins/backup.md](plugins/backup.md) |
| `obsidian` | Le coffre Obsidian comme base de connaissances de l'agent (pont obsidian-mcp-server, historisation, incluse dans les sauvegardes) | [plugins/obsidian.md](plugins/obsidian.md) |
| `media_library` | La musique de la maison via Music Assistant : contrôle vocal, lecteurs avec contrôles de transport, recherche bibliothèque — API native :8095 | [plugins/media-library.md](plugins/media-library.md) |
| `composio` | Des actions dans 1000+ apps SaaS en ligne (gmail, slack, github, …) via la plateforme Composio — une clé d'API par personne + une identité invité curatée, l'OAuth est géré par Composio | [plugins/composio.md](plugins/composio.md) |
| `tuya` | Appareils intelligents de l'écosystème Tuya (lumières, prises, volets/rideaux, ventilateurs, climatiseurs, serrures) via le cloud Tuya IoT — liaison de l'application par QR avec l'app du téléphone ou un projet de développeur, liens de scène | [plugins/tuya.md](plugins/tuya.md) |
| `scenarios` | Automatisations de la maison par-dessus les plugins d'appareils : QUAND une lecture franchit un seuil / un horaire / une phrase parlée → cascade d'actions (appareils, pauses, notifications, tout outil) — voix + tableau de bord | [plugins/scenarios.md](plugins/scenarios.md) |

## Liens rapides

- Vue d'ensemble de la pile et parcours du pipeline de voix : [architecture.md](architecture.md)
- Sources de l'installateur + modes doctor / repair : [getting-started.md](getting-started.md)
- Tout sur la fusion des service-compose : [deployment.md](deployment.md)
