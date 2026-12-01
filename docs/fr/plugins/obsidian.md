# obsidian — la base de connaissances de la maison (« second cerveau »)

Un plugin préconstruit qui transforme un **[coffre
Obsidian](https://obsidian.md/)** en mémoire à long terme de l'IA : faits,
recettes, garanties, routines, idées — des notes markdown simples que
l'agent peut chercher, lire, étendre et élaguer. La famille le manipule
dans la **vraie application Obsidian** ; l'agent le manipule via le
**obsidian-mcp-server**, et tout est historisé avec git et emporté par
chaque zip de sauvegarde.

## Où vit le coffre

Tous les fichiers md vivent dans le répertoire data du plugin :

```text
<data>/plugin-data/obsidian/vault/     # ← the Obsidian vault
```

- Les éditions de l'agent atterrissent là ; chaque changement du coffre
  est commité dans un dépôt git local à l'intérieur du coffre
  (`isomorphic-git`, messages du type `agent: Remembered.md (append)` /
  `vault sync (file changes)`).
- Le coffre est un skin qu'Obsidian ouvre directement — ni import/export,
  ni service de synchro : Obsidian édite les mêmes fichiers que l'agent
  écrit.
- Le manifest déclare `backup.include: ["vault"]`, si bien que le zip
  format 3 du plugin backup packe chaque fichier md
  ([plugins/backup.md](backup.md)). `.git` et node_modules ne sont jamais
  packés — l'historique est une commodité de synchro locale, le zip est
  la couche de reprise après sinistre.

## Comment le côté IA se connecte (trois transports)

Le gros du travail est fait par `obsidian-mcp-server` — le plugin ne
réimplémente jamais la logique du coffre, il lui parle en protocole MCP :

| transport | comment | quand |
|---|---|---|
| `sidecar` (HTTP) | le plugin embarque son propre `docker-compose.yml` qui exécute l'image préconstruite `ghcr.io/cyanheads/obsidian-mcp-server` (service `obsidian-mcp`, port 3010) ; le core appelle `http://obsidian-mcp:3010/mcp` | Déploiement docker (recommandé — l'image du core tourne sous Node 20, l'image du serveur MCP tourne sur son propre runtime) |
| `spawn` (stdio) | le plugin démarre l'obsidian-mcp-server vendu comme processus enfant MCP (exige Node ≥ 24 sur cet HÔTE — un hôte bare-metal `npm start` qualifie d'habitude ; le conteneur core docker, non) | bare metal |
| `off` / fallback | aucun MCP du tout — l'agent lit et écrit les fichiers markdown directement | toujours disponible comme mode dégradé |

Fonctionnement :

- obsidian-mcp-server parle à votre **application Obsidian**, qui doit
  exécuter le plugin communautaire **« Local REST API with MCP »**.
  La clé d'API est stockée côté plugin (write-only
  dans l'UI) ou via la variable d'env `OBSIDIAN_API_KEY`.
- **Le bridge rejoint l'application via son port HTTPS (27124)** — il est
  toujours actif, rien à activer en plus ; le certificat auto-signé est
  accepté parce que la vérification de certificat est désactivée par
  défaut (`OBSIDIAN_VERIFY_SSL=false`, pour le sidecar comme pour le
  serveur démarré).
- **Note loopback** : depuis l'intérieur du core docker, `127.0.0.1` est
  le conteneur lui-même — le plugin met donc l'URL REST par défaut sur
  `https://host.docker.internal:27124` dans le déploiement docker (le
  bare-metal garde `https://127.0.0.1:27124`). Idem pour le
  `OBSIDIAN_BASE_URL` du sidecar.
- Quand l'application Obsidian est fermée (ou que le sidecar est tombé),
  le fallback fichier prend le relais automatiquement :
  search/read/write/append/list/tags continuent de fonctionner sur les
  fichiers bruts. `status` étiquette le côté qui a répondu
  (`via: mcp` vs `via: file-fallback`).
- Les endpoints/tools supplémentaires du serveur MCP (chirurgie du
  frontmatter, gestion des tags, introspection du dernier fichier) sont
  accessibles aussi si le serveur MCP les offre — la surface exposée à
  l'agent reste le petit enum ci-dessous.

## Installation (le côté utilisateur)

1. Installez/activez le plugin. Le répertoire du coffre existe
   immédiatement (un `Welcome.md` explique les mêmes étapes).
2. **Créez le lien de l'espace de travail** : installez Obsidian sur
   votre ordinateur, ouvrez-le, → *File → Open folder as vault* →
   pointez le dossier du coffre (sur le PC) montré sur la page du plugin :
   en déploiement docker, le fichier compose monte déjà le coffre sur
   l'hôte sous `<repo>/server/data/plugin-data/obsidian/vault` ; un
   serveur bare-metal sert nativement ce même chemin.
3. Dans Obsidian : *Settings → Community plugins → activer les plugins
   communautaires → installer « Local REST API with MCP » → l'activer*,
   créez une clé d'API dans ses réglages (le port HTTPS 27124 est
   toujours actif — rien d'autre à activer).
4. Collez la même clé dans la page du plugin (section bridge) ou
   renseignez `OBSIDIAN_API_KEY` dans *Dashboard → Settings → Env
   variables*. Choisissez le transport et pressez **Test connection**.

Le bind-mount docker est livré par défaut dans `docker-compose.yml`
(une ligne sur le service `core`, comme le volume média des cameras) —
aucune édition manuelle :

```yaml
services:
  core:
    volumes:
      - ./server/data/plugin-data/obsidian/vault:/app/data/plugin-data/obsidian/vault
```

## Page admin (`#/pui/obsidian`)

- Statut : nombre de notes, taille du coffre, le dossier PC à ouvrir dans
  Obsidian et le chemin du coffre côté serveur, état du bridge (joignable /
  non joignable / uniquement file-fallback).
- Réglages du bridge : transport (`sidecar` / `spawn` / `off`), URL MCP,
  URL Local REST API with MCP (mode spawn), clé d'API (write-only), auto-commit
  on/off, bouton **Test connection**.
- Git : état de synchro, **Commit now** (zone de message), liste
  d'historique (hash, heure, auteur, message).

## Actions du tool (`POST /api/v1/tools/obsidian`)

| action | args | quoi |
|---|---|---|
| `search` | `query`, `limit` | trouver les notes correspondantes (extraits ; point d'entrée principal de l'agent) |
| `read` | `path` | le markdown d'une note |
| `write` | `path`, `content` | créer ou remplacer entièrement une note |
| `append` | `path`, `content`, `heading?` | ajouter du texte à la fin (ou sous un heading) ; note manquante → créée |
| `list` | `path?` | notes et répertoires sous un chemin |
| `tags` | `limit` | tags du coffre par usage |
| `delete` | `path`, `confirm=true` | supprimer une note (refusé sans `confirm`) |
| `history` | `limit` | commits git récents du coffre |
| `status` | — | statistiques du coffre + côté qui a répondu |

La description du manifest exposée à l'agent oriente l'IA de la maison
ici pour « retiens que … », « que sait-on de … » — avec le fallback
Ollama local, c'est ainsi que le petit modèle gagne une mémoire à long
terme interrogeable.
La fonction de [dictée](../api.md) utilise l'action `append` côté serveur : la transcription d'un enregistrement vocal long est ajoutée à une note (par défaut `Dictation.md`) quand l'utilisateur dicte vers le coffre.

## Résolution des problèmes

- **« bridge non joignable »** — l'application Obsidian est fermée, Local
  REST API est désactivé, la clé diffère ou le sidecar n'a pas rejoint
  la pile : `curl -k https://<host>:27124/` depuis l'hôte du serveur montre
  si l'application répond ; `docker compose ps obsidian-mcp` montre le
  sidecar. Entre-temps, le tool continue de fonctionner en mode
  fichier.
- **`fetch failed` sur une URL `127.0.0.1`** — une URL loopback a
  été employée depuis l'intérieur d'un conteneur, où `127.0.0.1` est le
  conteneur lui-même. L'URL REST doit être
  `https://host.docker.internal:27124` (le plugin la met par défaut dans
  le déploiement docker ; le bare-metal garde la loopback).
- **spawn échoue** — l'hôte tourne sous Node < 24 (l'obsidian-mcp-server
  vendu exige ≥ 24) : utilisez le transport sidecar ou mettez le mode
  sur `off`.
- **Notes invisibles dans Obsidian** — l'application de bureau a ouvert
  un AUTRE répertoire comme coffre. Le chemin du coffre doit être
  exactement celui de la page du plugin.
- **La restauration a effacé une note** — regardez d'abord l'historique
  git sur la page du plugin ; le zip de sauvegarde restaure tout le
  coffre tel qu'à la sauvegarde, les notes modifiées après continuent de
  vivre dans l'historique git local.
