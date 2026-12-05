# Déploiement

## Pile de base

Le déploiement vit dans `docker-compose.yml` à la racine du dépôt (un
fichier, trois services plus les profils optionnels) —
`docker compose up -d --build` installe toute la pile sur n'importe quel
OS. Seul le core est publié sur le port hôte (8080) ; STT et TTS sont
internes au réseau compose.

```yaml
services:
  core:  # build: ./server (Node.js + dashboard intégré) — port hôte 8080
         # environment: STT_URL=http://stt:8000, TTS_URL=http://tts:5000, TTS_TTS_PATH=/synthesize
  stt:   # image: ghcr.io/speaches-ai/speaches:latest-cpu (ASR faster-whisper, :8000)
         # volume: volume nommé pour le cache de modèles HuggingFace (téléchargé au premier usage)
  tts:   # build: ./tts (serveur web python piper-tts[http], :5000)
         # POST /synthesize {text, voice} ; les voix sont téléchargées dans ./ai-models/piper via PIPER_VOICES
  ollama: # optionnel (profil llm) LLM local pour l'Agent
```

L'image du core construit la SPA du dashboard d'administration pendant le
`docker build` (`server/Dockerfile`) et la sert à `/admin`. L'identité de la
maison, les réglages et les données d'audit persistent dans un volume nommé
(`DB_PATH=/app/data/holai.db`) ; les plugins restent dans un bind mount
(`./server/plugins`).

Le conteneur TTS est le serveur HTTP piper moderne (piper1-gpl) :
`POST /synthesize` avec `{"text": "...", "voice": "..."}` renvoie un WAV —
le core mappe la langue STT détectée sur un nom de voix depuis
`/api/v1/settings/speech` (`ttsVoices`).

Si le réseau du déploiement n'atteint internet qu'à travers un proxy
(quelques plugins appellent des API publiques, p. ex. les services
météo/jours fériés d'orbit), ajoutez `NODE_USE_ENV_PROXY=1` plus
`HTTPS_PROXY=http://<host>:<port>` à l'environnement du service `core` —
le `fetch` de Node tient alors compte du proxy.

## Profils optionnels

| Profil | Ce qu'il démarre |
|---|---|
| `llm` | le conteneur LLM local `ollama` pour l'Agent |
| `flash` | le service léger de compilation ESPHome (~+2 Go ; voir [plugins/esphome.md](plugins/esphome.md)) |
| `cameras` | le conteneur de détection caméra (voir [plugins/cameras.md](plugins/cameras.md)) |

Les réservations GPU sont attachées par l'installateur via le fichier
voisin `docker-compose.gpu.yml` (voir
[getting-started.md](getting-started.md)).

## Autodécouverte des compose des plugins

Les plugins peuvent embarquer leur propre `docker-compose.yml` à côté de
`index.js` (services sidecar). L'installateur fusionne ces fichiers dans la
pile principale :
`COMPOSE_FILE=docker-compose.yml[:…]:server/plugins/<name>/docker-compose.yml`
dans `.env` — les services rejoignent ainsi le réseau holai et le core les
atteint par nom de service en HTTP simple, et AUCUN plugin n'a besoin du
socket docker ni d'un `require()` de SDK docker. Le doctor avertit quand un
plugin installé embarque un fichier compose pas encore fusionné, et
imprime la ligne exacte à ajouter.

Règles pour les fichiers compose des plugins :

- les noms des services sidecar ne doivent pas entrer en collision avec les
  noms des services du core (le plugin ollama livre `ollama-local` parce
  que le profil optionnel `llm` définit `ollama`) ;
- un `docker-compose.gpu.yml` voisin optionnel est ajouté à la chaîne quand
  le mode GPU a été accepté ;
- networks/volumes sont bornés au projet — un fichier compose de plugin
  n'ajoute que son service, son volume et rien d'autre.

Exemple de référence : [plugins/ollama.md](plugins/ollama.md).

## Conteneurs backend gérés par le core (opt-in)

Quelques plugins ne sont que des front-ends pour un conteneur qui fait le
gros du travail ; le core/plugin ne peut pas exécuter lui-même le build
(`docker build`), donc le profil doit être démarré une fois par
l'administrateur :

- **cameras-worker** — `docker compose --profile cameras up -d --build`.
  Stockage/UI du plugin : [plugins/cameras.md](plugins/cameras.md).
- **esphome flash** — `docker compose --profile flash up -d`.
  Détails : [plugins/esphome.md](plugins/esphome.md).

Les changements dans `server/src/…` sont cuits dans l'image du core →
exécutez `docker compose up -d --build core`. Les changements des plugins
sont bind-mountés — un simple `docker restart <container>` suffit. Le
worker cameras contient sa propre copie de `app.py` → le rebuild après
les modifications.

## Mises à jour du logiciel et retour arrière

Les nouvelles versions du core sont publiées sur GitHub
(`holai-org/holai`) : un tag `vX.Y.Z` par version ; toute préversion
(`vX.Y.Z-rc.N`, le drapeau « pre-release » de GitHub) compte comme
**instable**. Une version embarque des images Docker préconstruites :
`ghcr.io/holai-org/holai/core:<tag>` — rien n'est compilé sur la machine
de l'utilisateur. Les plugins se mettent à jour indépendamment via le
marketplace npm avec leur propre mise en scène et leur retour arrière
([marketplace.md](marketplace.md)).

Le dashboard a une page **Mises à jour du logiciel** (admin) :

- **Vérifier** — le core interroge le flux des versions GitHub (toutes les
  6 h en arrière-plan, à la demande via le bouton) et se compare à sa
  propre version. Le **canal** décide de ce qui compte : `stable` ne voit
  que les vraies versions, `unstable` voit aussi les préversions.
- **Mettre à jour** — demande une confirmation (le noyau redémarre). Après
  confirmation, le noyau prend un **instantané de la base de données**,
  dépose un fichier de requête plat dans `server/data/updates/` — et là
  s'arrête son travail : le conteneur ne peut pas se remplacer lui-même.
- L'**utilisateur hôte** (`updater/holai-updater.sh`, démarré une fois via
  `./updater/holai-updater.sh install-service` ou au premier plan) prend
  la requête :
  bash + docker CLI — tourne sur Linux/RPi/macOS/Git-Bash-Windows ; exige
  Compose, et sinon retombe sur le binaire autonome `docker-compose`.
  `install-service` enregistre un service systemd utilisateur sur Linux/RPi ;
  sur macOS/Windows la commande imprime la recette launchd / Planificateur
  des tâches au lieu d'installer (ou lancez-la dans un terminal au besoin). il tire l'image de la version, taggue l'image en cours
  comme `holai-core:rollback`, recrée le conteneur du noyau et attend la
  vérification de santé HTTP. La progression en direct (instantané de la base → pull →
  swap → health) s'affiche sur la même page du dashboard.
- **Échec sûr** : si la nouvelle version ne répond jamais, l'utilisateur
  hôte restaure tout seul l'image précédente + l'instantané de la base et
  signale l'échec. **Revenir en arrière** est aussi un clic (ou
  `./updater/holai-updater.sh once` après la requête via l'API) — retour à
  la version précédente et à l'instantané de la base pris avant la mise à
  jour ; les changements faits depuis la mise à jour sont perdus (c'est le
  prix honnête).
- **Mise à jour depuis la console** — le programme de mise à jour prépare lui-même la demande : `./updater/holai-updater.sh update v0.1.1` (ou `update latest`) prend l'instantané de la base de données, tire l'image de la version exacte et remplace le conteneur avec le même filet de sécurité ; `rollback` sans argument revient à la version de l'instantané le plus récent. Fonctionne depuis n'importe quelle console : `bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/updater/holai-updater.sh) update v0.1.1` — le programme de mise à jour trouve tout seul le dossier d'installation (grâce aux conteneurs en cours) ; `HOLOAI_DIR=<dossier>` n'est utile que s'il n'y parvient pas, p. ex. avec plusieurs installations sur une machine. Le jumeau Windows en PowerShell (`updater/holai-updater.ps1`) accepte les mêmes arguments.
Mode manuel (sans utilisateur hôte, ou installations bare-metal) : le
dashboard n'a pas de bouton de mise à jour et renvoie à cette
documentation. Les commandes console : `docker compose pull core &&
docker compose up -d core` (installation Docker) ou `git fetch --tags
&& git checkout vX.Y.Z && cd server && npm install && npm start`
(bare-metal). Le flux des versions est
configurable (`HOLO_REPO` env / un champ `repo` sur l'endpoint du canal)
pour les forks.

## Alternative sans docker (bare metal)

Un processus Node (`cd server && npm install && npm start`) tourne sans
docker ; les URLs STT/TTS deviennent de simples variables d'env. Le plugin
ollama démarre son fichier compose via le CLI docker dans ce mode. Mode
dev du dashboard :

```bash
cd server && npm install && npm start             # core on :8080
cd server/dashboard && npm install && npm run dev # dashboard on :5173 (proxies /api)
```

## Arrêt / réinitialisation

```bash
docker compose down        # stop (data volumes are kept)
docker compose down -v     # stop and delete ALL data (models, users, db)
```
