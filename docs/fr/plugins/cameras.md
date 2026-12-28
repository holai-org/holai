# cameras — détection d'objets RTSP

Plusieurs caméras IP se connectent en RTSP ; un conteneur de détection
dédié surveille les flux, détecte les objets (YOLO), stocke des
clips/instantanés dans les destinations de stockage configurées et pousse
des notifications au téléphone.

Un plugin, un tool : `cameras` (enum `action` du manifest).

## Installation

- Le plugin lui-même est livré avec le core ; le **conteneur de
  détection** est le service opt-in `server/cameras-worker/`
  (ffmpeg/OpenCV + YOLO) :

  ```sh
  docker compose --profile cameras up -d --build
  ```

- L'installateur propose le profil automatiquement quand cameras est
  sélectionné.
- CPU par défaut ; **GPU** (lignes de réservation GPU du compose, via le
  fichier d'override GPU) et **Google Coral USB** (bloc device
  `/dev/bus/usb` + modèle `CAMERAS_MODEL=…_edgetpu.tflite`) sont
  optionnels. Le runtime EdgeTPU n'est PAS préinstallé (Google a retiré
  le dépôt de paquets) — fournissez vous-même le deb libedgetpu ; voir la
  note dans `server/cameras-worker/Dockerfile`.
- Le modèle (`CAMERAS_MODEL`, défaut `yolov8n.pt`) se télécharge au
  premier démarrage du worker.

Le plugin *vérifie* le worker (santé dans l'UI de statut) et le *gère*
au runtime : chaque changement de config est POUSSE au worker en vie (les
caméras apparaissent/disparaissent sans redémarrage). Ce qu'il ne peut
pas faire depuis son propre conteneur, c'est le build docker lui-même —
l'endpoint de statut signale exactement cette instruction.
Le meme push s'execute aussi au DEMARRAGE DU NOYAU (reconciliation de
warm-up) : apres un redemarrage, le conteneur detecteur demarre vide, et la
config enregistree est reappliquee automatiquement — pas besoin d'ouvrir la
page.

## Configuration des caméras (page admin `#/pui/cameras`)

Toutes les identifiants se saisissent depuis le côté admin, jamais dans
le code :

1. **Caméras** — CRUD avec nom, URL RTSP
   (`rtsp://user:pass@host:554/...`), bascule activée.
   Chaque caméra porte un indicateur d'état en direct : une caméra qui ne répond plus s'affiche en rouge **offline**, le compteur de flux de l'en-tête compte les caméras auxquelles le détecteur est VRAIMENT connecté (pas seulement celles qu'il tente), et la vue en direct affiche une carte « hors ligne » au lieu de la dernière image figée. Si une caméra reste injoignable 5 minutes, UNE notification part vers les téléphones (et une autre à son retour) — les coupures brèves comme un redémarrage de caméra restent silencieuses. La notification arrive dans la barre de notifications du téléphone, pas seulement dans le fil de l'app.
   le nom de la caméra se renomme en place : cliquez sur le nom, modifiez, ✓ enregistre / ✕ (ou Échap) annule.
2. **Réglages de détection** — `precision` (score de détection minimum en
   %, défaut 25), `detectionTime` (secondes minimum à l'écran, défaut
   0), le **modèle de détection** (`yolov8n.pt` — rapide, défaut ;
   `yolov8s.pt` — plus précis, environ le double de coût d'inférence ;
   le worker télécharge les poids au premier usage et redémarre ses flux
   lors d'un changement), `minArea` (taille minimale de l'objet, % de la
   surface de l'image — les boîtes plus petites sont ignorées totalement :
   neige qui tombe, insectes, un chat au loin ; défaut 0.3, 0 désactive le
   filtre) et `ignoreStatic` (activé par défaut — l'objet doit BOUGER entre
   deux mesures pour déclencher : au moins 1 % de la diagonale de l'image
   ET 12 % de la diagonale de la propre boîte — le scintillement IR nocturne
   sur un grand véhicule garé ne passe jamais, tandis qu'une personne qui
    marche passe ; un objet vu pour la première fois attend une mesure pour
    révéler son mouvement ; une boîte qui ne peut pas être jugée (pas d'id de
    piste à cause du churn du tracker, ou pas de coordonnées) compte aussi
    comme statique — seulement en mode sans tracker ces boîtes restent), plus une liste `excludeLabels` par caméra (étiquettes dont les
   détections sont écartées du stockage — le flux reste quand même
       surveillé en direct). `persist` (persistance de la piste, secondes) est l'amortisseur de neeige : un id de piste doit VIVRE aussi longtemps avant qu'un evenement s'ouvre — les flocons de precipitations tombent vite, le filtre de mouvement ne les retient pas, mais leurs ids meurent apres un echantillon ou deux, un vrai visiteur reste plus longtemps a l'ecran ; par defaut 0 = off, 2–3 s domptent une neige.
3. **ROI — région d'intérêt** (par caméra, éditée sur la vue en direct) : le
   petit bouton afficher/masquer sur la vidéo ouvre une superposition
   transparente avec le polygone de la zone surveillée — il part de
   l'IMAGE COMPLÈTE (4 points). Des gestes, pas d'outils : **glissez un
   point pour le déplacer** ; **double-cliquez sur la zone pour ajouter un
   point** (la frontière se plie là — la zone derrière le nouveau point
   sort du polygone) ; **double-cliquez sur un point pour le supprimer**.
   Sous la vidéo : **✕** réinitialise à l'image complète, **✓** enregistre
   le polygone avec la caméra. Seules les détections dont le CENTRE DE LA
   BOÎTE se trouve dans le polygone sont surveillées du tout — tout ce qui
   est au-delà de la clôture n'existe simplement pas pour cette caméra (la
   vue en direct elle-même reste une image complète).
4. **Destinations de stockage + rétention** — `retentionDays` (défaut 90)
   gouverne toutes les destinations ; le worker purge chaque jour :
   - **Google Drive** (défaut) — connecté avec le même flux OAuth à un
     seul bouton que google_docs (consentement en popup, UNE URI de
     redirection partagée, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` de
     l'écran Env ; voir [plugins/google_docs.md](google_docs.md)). Un nom
     de dossier / un dossier id optionnels épinglent la destination. Un
     JSON de compte de service collé est toujours accepté comme repli
     historique.
   - **FTP** — hôte/utilisateur/mot de passe/répertoire.
   - **S3** — endpoint/région/bucket/clé/secret ; fonctionne avec AWS S3
     et les services compatibles S3 (MinIO, Backblaze, …). Préfixe de
     clé optionnel.
   - **Mise en mémoire tampon locale** (défaut activé,
     `settings.bufferLocal`) — quand un upload échoue, le clip reste
     dans le volume média local et un balayage toutes les 2 minutes
     réessaie tant que la destination ne répond pas ; chaque échec,
     rattrapage et purge de rétention d'un fichier tamponné est signalé
     au journal d'audit comme incident. L'UI admin montre un indice
     « N files buffered ».
5. **Nommage & transcodage des fichiers** — les fichiers s'appellent
   `<camera>-<date>-<firstDetection>.webm|.mp4|.webp` (premier = objet au
   score le plus haut), lisibles par le seul nom. Les événements sont
   enregistrés par un processus ffmpeg enfant en mode stream-copy
   (Matroska) — cela conserve la piste audio propre de la caméra (si le
   flux en a une) et fait correspondre la longueur du clip exactement à la
   fenêtre en temps réel de la visite. Avant le stockage, l'enregistrement est réencodé : première tentative
   **VP9 + Opus WebM** (quand cela sort réellement plus léger) ; si le
   réencodage échoue, le clip est enregistré en **H.264 + AAC MP4**, lisible
   dans tous les navigateurs ; si même cela échoue, le clip garde le
   conteneur d'origine de la caméra tel quel — l'enregistrement est
   toujours sauvegardé, seul le format cède. Les instantanés de détection
   sont **WebP**, ou **JPEG** quand il est indisponible.

### Modèle d'enregistrement d'événement

L'enregistrement couvre toujours la visite ENTIÈRE — de l'apparition de
l'objet à sa disparition — pas des fragments d'une seconde : une brève
occlusion ou un flou de mouvement ne peut pas couper l'enregistrement en
pleine visite. Une impulsion de mouvement trop courte n'est pas
sauvegardée. Une longue visite continue ne devient jamais un fichier sans
fin : quand un clip atteint la limite de longueur (~5 minutes), un objet
qui bouge ENCORE à ce moment continue dans le clip suivant. Juste après la
(re)connexion du flux, les détections restent silencieuses quelques
secondes le temps que le tracker se stabilise — le bruit de connexion
ressemblerait à du mouvement. Le clip est enregistré avec l'audio de la
caméra (quand le flux en a un) et commence à la détection, pas avant.

## Galerie de détections & vue en direct

- **Galerie** — clips/instantanés servis par le core en proxy
  authentifié ; filtres de dates + pagination (6 par page) ;
  **suppression manuelle** : une case à cocher en haut à droite de chaque
  carte sélectionne une ou plusieurs détections, un bouton Delete
  apparaît à côté du paginateur et demande une confirmation dans une
  modale ; les éléments confirmés suppriment le clip + l'instantané du
  volume média du worker et suppriment leurs lignes d'événements — les
  copies déjà téléversées sur Drive/FTP/S3 restent.
- **Utilisation du stockage** — la page signale le nombre de fichiers, la
  taille des médias et le disque utilisé/libre en Go (pourcentages entre
  parenthèses).
- **Vue en direct** — par caméra, un flux MJPEG proxifié par le core
  (`/cameras/:id/stream.mjpg`, instantanés à `…/snap.jpg`).

## Stockage des médias

Les médias vivent dans le volume média du worker (dans le déploiement par
défaut, bind-mounté à `server/data/media/`) ; les identifiants/config
vivent dans la db SQLite centrale (lignes `plugin-cameras-*` via
`ctx.sqlStore`), poussés au worker par le canal interne seulement.

## Tool de l'agent

`POST /api/v1/tools/cameras` (rôle user) :

| action | params | quoi |
|---|---|---|
| `list` | — | caméras + santé du worker |
| `events` | `camera?`, `from?`, `to?`, `page?`, `limit?` | détections récentes, plus récentes en premier ; `from`/`to` en `YYYY-MM-DD` |

Chaque détection est aussi **poussée** sur le bus d'événements de la
maison (`notify: "Front door: person detected"` — push téléphone via
[hub.md](../hub.md)).
