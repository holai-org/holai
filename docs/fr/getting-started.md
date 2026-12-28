# Premiers pas

Un script installe une instance entièrement fonctionnelle sur n'importe
quel OS. Il sert ensuite de gestionnaire et de doctor (`./setup.sh` /
`./setup.ps1`, modes ci-dessous).

## Installation rapide

```sh
# Linux / macOS — one entry point
bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/setup.sh)
# — or after cloning: ./setup.sh
```

```powershell
# Windows
iwr https://raw.githubusercontent.com/holai-org/holai/main/setup.ps1 -OutFile setup.ps1; ./setup.ps1
```

Le script demande :

1. **Source** — clone le dépôt holai dans le répertoire choisi quand il
   tourne de façon autonome (git ; repli sur un zipball GitHub sans git).
2. **Docker** — vérifie le moteur ; s'il manque, propose son installation
   directement depuis le script (Linux : gestionnaire de paquets de la
   distro ou get.docker.com ; macOS/Windows : Docker Desktop via
   brew/winget ou la page de téléchargement, puis il attend).
3. **Modèles de voix** — quelles voix Piper embarquer dans l'instance
   (multi-sélection dans une liste de presets numérotée ;
   anglais par défaut) → `PIPER_VOICES` dans `.env`.
4. **Reconnaissance vocale** — la taille du modèle faster-whisper (tiny à
   medium) → `WHISPER_MODEL`.
5. **Plugins préconstruits** — tous désactivés par défaut ; le script
   liste ce qui est installable dans un ordre fixe (1 esphome, 2
   google_docs, 3 cameras) et active ceux choisis (séquence comme `1 2`).
6. **Compilation ESPHome** — demandée seulement si esphome a été choisi ;
   le service local de compilation (~+2 Go, profil compose `flash`) est le
   choix recommandé — il compile les configs YAML du plugin pour le flash
   direct depuis le navigateur. Sans lui, web.esphome.io ne peut flasher
   que des fichiers .bin prêts (elle ne compile pas le YAML). Quand cameras
   est choisi, le profil `cameras` est proposé de la même façon.
7. **Mot de passe admin** — en générer un solide (par défaut), garder
   `admin/admin`, ou en taper un.

Il écrit ensuite `.env` (`JWT_SECRET` aléatoire, `PORT`, `PIPER_VOICES`,
`WHISPER_MODEL`), exécute `docker compose up -d --build` (+ profils
choisis), attend que le core réponde, applique la sélection de plugins et
le mot de passe, et enfin imprime — et ouvre — l'URI admin
`http://localhost:<port>/admin`.

## Modèles de voix

Les voix choisies sont téléchargées automatiquement au premier démarrage
du conteneur TTS (persistantes dans `ai-models/piper/`). Des voix
supplémentaires se téléchargent à la main depuis
<https://huggingface.co/rhasspy/piper-voices> — pour une voix, mettez les
DEUX fichiers, `<voice>.onnx` et `<voice>.onnx.json`, dans
`ai-models/piper/`. Le nom de fichier sans l'extension `.onnx` est une
entrée `PIPER_VOICES` dans `.env` (séparées par des virgules s'il y en a
plusieurs ; la première est la voix par défaut de l'instance).

## Modes de l'installateur

Le script décide tout seul quoi faire (ou accepte le mode en argument :
`setup | manage | doctor`).

- **Pas installé** → `setup` (le parcours de questions ci-dessus). Ensuite,
  le résumé renvoie vers ce même script pour la gestion et la vérification
  de santé.
- **Instance détectée** (un `.env` du dépôt ou un conteneur core qui
  tourne) → menu : `manage` ou `doctor`.
  - `manage` — pour l'instant une seule fonction : télécharger un nouveau
    modèle de voix. Les voix choisies s'ajoutent à `PIPER_VOICES` dans
    `.env`, le conteneur TTS est recréé (télécharge les voix manquantes au
    démarrage) et le script attend que chaque fichier apparaisse dans
    `ai-models/piper/`. L'ajout manuel de modèles (fichiers huggingface →
    même répertoire) reste possible à tout moment.
  - `doctor` — table PASS/WARN/FAIL : moteur docker, sources présentes,
    cohérence de `.env` (`JWT_SECRET` loin de la valeur par défaut du
    compose, `PIPER_VOICES` / `WHISPER_MODEL` renseignés), présence
    fichier par fichier des voix dans `ai-models/piper/`, conteneurs
    core/stt/tts qui tournent, profils optionnels esphome/cameras-worker,
    et la réponse HTTP du core. Termine avec un code non nul en cas de
    FAIL, pour que la CI/superviseurs puissent s'y raccrocher.

## Auto-réglage du matériel (GPU / NPU edge / taille du modèle)

L'installateur détecte la machine pendant `setup` et ajuste la pile
vocale :

- **Détection GPU** — `nvidia-smi` présent (Windows/Linux) → l'image CUDA
  Speaches est utilisée (`STT_IMAGE=…:latest-cuda` dans `.env`) et
  l'override optionnel `docker-compose.gpu.yml` (réservations GPU pour
  stt, ollama, cameras-worker) est attaché via `COMPOSE_FILE=…` dans
  `.env`. Docker Desktop expose le runtime `nvidia` d'office ; Linux a
  besoin du NVIDIA Container Toolkit. Piper TTS reste sur CPU — sa taille
  est celle du traitement audio ; le GPU n'y ajouterait rien.
- **Modèle Whisper selon le matériel** (l'installateur affiche une
  suggestion + le défaut) : GPU VRAM ≥ 10 Go → `large-v3` ; GPU VRAM
  ≥ 4 Go → `medium` ; CPU avec ≥ 8 Go de RAM → `small` ; ≥ 4 Go de RAM →
  `base` ; sinon `tiny`. La langue de réponse n'est pas affectée (voir
  [agent-and-language.md](agent-and-language.md) — medium et plus
  conservent la précision multilingue).
- **Appareils edge** — un TPU USB Google Coral optionnel (YOLO des
  caméras) est détecté par USB id sur Linux et proposé comme indice
  (`CAMERAS_MODEL=…_edgetpu.tflite` + le bloc `devices:` du service camera
  du compose) ; l'utilisateur l'installe explicitement. Le fichier GPU
  n'active jamais les appareils edge de lui-même.
- Le **doctor** vérifie l'appariement : une image STT `cuda` sans le
  runtime docker `nvidia` est un WARN avec un correctif d'une ligne
  (remettre `STT_IMAGE` sur `latest-cpu`).
- Relancer l'installateur sur la même instance ne change ces réglages que
  si le mode le demande explicitement (repair peut proposer de corriger
  une incohérence ; les questions de setup ne réécrivent jamais en
  silence les valeurs déjà choisies).

Vérification d'une installation qui tourne : ouvrez
`http://localhost:8080/admin` (`admin`/`admin` par défaut — changez-le !)
et regardez les cartes de santé de l'Overview. Voir aussi
[dashboard.md](dashboard.md).

## Notes de première exécution

- Docker télécharge les images de base et construit le core (quelques
  minutes).
- La première **requête vocale** déclenche un téléchargement ponctuel du
  modèle STT (~500 Mo dans un volume docker) — la première transcription
  est lente, les suivantes rapides.
- Les voix sont téléchargées dans `./ai-models/piper/` (persistées sur
  l'hôte).
- Changez immédiatement le mot de passe admin (écran Users) et mettez un
  vrai `JWT_SECRET` — les valeurs par défaut ne servent qu'à un premier
  coup d'œil rapide.

## Configuration (`.env` à côté de `docker-compose.yml`)

```dotenv
JWT_SECRET=long-random-string-of-your-choosing   # default: dev value — CHANGE FOR REAL USE
PIPER_VOICES=en_US-lessac-medium de_DE-thorsten-medium   # space-separated; first = default
```

Une variante dev prédéfinie existe aussi : `docker compose --env-file
.env.dev up -d --build`.

Variables d'env utiles réglables en plus via les mappings de
`docker-compose.yml` :

| Variable | Sens / défaut |
|---|---|
| `STT_URL` / `TTS_URL` / `TTS_TTS_PATH` | où le core trouve les conteneurs de la voix |
| `STT_MODEL` | id du modèle faster-whisper (`Systran/faster-whisper-small`) |
| `STT_DETECT_LANGUAGE` | `false` désactive la détection automatique de langue par enregistrement |
| `NPM_REGISTRY` | miroir du registre npm pour la marketplace |
| `TOOL_TIMEOUT_MS` | timeout d'exécution d'un tool |
| `JWT_TTL` | duree du token de session du dashboard/app (`7d` par defaut en compose, `12h` sans docker) |
| `ESPHOME_CMD` | commande d'un CLI esphome local (ou démarrez le profil `flash` — [plugins/esphome.md](plugins/esphome.md)) |
| `HOLAI_LAN_URL` | adresse LAN de cet hôte (l'installateur la détecte, p. ex. `http://192.168.1.218:8080`) — c'est là que les appareils envoient leurs relevés |

## Où sont mes données ?

| Chemin / volume | Contenu |
|---|---|
| Volume docker `core-data` (`/app/data`) | audio des réponses, répertoires data par plugin |
| SQLite `holai.db` (répertoire data / `DB_PATH`) | utilisateurs, réglages, variables d'env, activation/désactivation + lock des plugins, journal d'audit, identité de la maison |
| `./server/plugins/` (bind hôte) | plugins installés + marketplace, `.versions/` |
| `./ai-models/piper/` (hôte) | modèles de voix Piper (voir `PIPER_VOICES`) |
| Volume docker `stt-cache` | modèle whisper téléchargé |

Sauvegardez `core-data` + `./server/plugins/` et vous pouvez déplacer
l'installation n'importe où. Le modèle d'état lui-même est décrit dans
[architecture.md](architecture.md).
