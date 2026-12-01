# tuya — appareils connectés de l'écosystème Tuya

Un plugin préconstruit qui connecte les **appareils de l'écosystème
Tuya** (apps Tuya Smart / Smart Life : lumières, prises,
interrupteurs, volets/rideaux, ventilateurs, climatiseurs, serrures,
sirènes, purificateurs d'air …) à holai : le **Tuya IoT cloud** est le
cerveau, et le plugin parle les deux canaux de Tuya — l'OpenAPI signé
(identifiants du projet) et le canal sharing de liaison de l'app (QR
bind via l'app Tuya). Il embarque un mappeur de codes DP, un cache
d'appareils, des liens de scène et un poller de statut.

## Un seul compte pour la maison

C'est une **intégration au niveau de la
maison** : après le bind, un unique compte d'app Tuya est relié, et
chaque appareil de ce compte est visible pour quiconque franchit le
gate de rôle/scope du tool. Il n'y a pas de couche d'identité par
personne — le compte de l'app possède toute la maison.

## Deux façons d'entrer

- **Liaison de l'application par QR** — saisissez le **User Code** de
  votre app Tuya Smart /
  Smart Life (dans l'app : **Moi** → ⚙ → **Compte et sécurité** →
  **User Code**, tout en bas), appuyez sur *Generate QR* et scannez le
  code avec l'app (**+** → **Scanner**). Derrière se trouve le canal
  de login partagé de Tuya (client `HA_3y9q4ak7g4ephrvke`, schéma
  `haauthorize`, remplaçable via les variables d'env
  `TUYA_QR_CLIENT_ID` / `TUYA_QR_SCHEMA`) : le scan renvoie uid,
  endpoint et un jeu de sharing tokens,
  et le plugin parle ensuite le « sharing transport » de Tuya
  (payloads chiffrés AES-GCM avec signature HMAC des en-têtes) — aucun
  projet IoT sur iot.tuya.com n'est nécessaire du tout.
- **Identifiants du projet** — access id + secret de votre propre
  projet cloud plus le uid du compte d'app relié (la route classique
  plus bas). Une raison de le préférer : l'accès DP brut complet peut
  différer selon les canaux, et seuls les identifiants du projet
  s'accordent avec vos propres API keys.

Le mode actif apparaît sur la page du plugin
(`{mode: 'qr' | 'project'}`) ; un unlink du QR remet les identifiants
du projet comme chemin de données. Les appareils prenant en charge le
contrôle LAN peuvent en plus basculer vers le **contrôle direct par
réseau local** (voir « Mode LAN local » plus bas), pour continuer de
fonctionner sans Internet.

## Mode LAN local (à la tinytuya)

Les appareils qui prennent en charge le **contrôle LAN** peuvent être
pilotés **directement sur le réseau local** — la même approche que
tinytuya/tuya-local : TCP port 6668, AES-ECB (protocole 3.1–3.4) ou
AES-GCM (3.5) avec la `local_key` de l’appareil, le handshake de clé de
session en trois étapes pour 3.4/3.5 et l’intégrité CRC32/HMAC/GCM selon
la révision du protocole. Ce dont chaque appareil a besoin :

- **`local_key`** — elle vient de la liste d’appareils du cloud (le mode
  projet la transporte ; le canal sharing QR généralement pas, le mode
  local est donc une fonction des identifiants projet, sauf si la clé a
  été enregistrée plus tôt).
- **L’appareil sur le même réseau que le serveur** et le **contrôle LAN
  activé** dans l’app Tuya (paramètres de l’appareil → « Mise à jour de
  l’appareil » / contrôle LAN). Le protocole 3.5 avec son handshake est
  pris en charge ; pas les capteurs Zigbee sur batterie derrière un hub.
- **Quels appareils sont éligibles** — le catalogue
  [make-all/tuya-local `DEVICES.md`](https://github.com/make-all/tuya-local/blob/main/DEVICES.md)
  (~1500 modèles : radiateurs, climatiseurs, thermostats, ventilateurs,
  purificateurs, électroménager, compteurs/disjoncteurs, prises,
  interrupteurs muraux, éclairage, volets, aspirateurs, serrures,
  sirènes, sonnettes, alarmes, vannes …) sert de référence ; holai
  décide **par appareil** en le sondant réellement (l’essai à blanc) :
  tout ce qui répond par le LAN fonctionne, avec ou sans liste.

Parcours par appareil sur la page du plugin (essai à blanc → bascule,
entièrement réversible) :

1. **Scanner le LAN** — broadcasts UDP (6666/6667) plus un balayage TCP
   du /24 local sur le port 6668 ; le balayage est ce qui fonctionne
   depuis un bridge Docker (les broadcasts du LAN n’y arrivent jamais).
   Les candidats viennent de la liste d’appareils du cloud ; l’IP et la
   version de protocole trouvées sont enregistrées.
2. **Tester (essai à blanc)** — lit l’état de l’appareil par le LAN avec
   la `local_key` enregistrée et construit la **carte DP** (code DP cloud
   → dp id numérique local) à partir des spécifications du cloud
   (`v1.1 …/specifications` transporte `dp_id`) ; à défaut, une
   correspondance exacte de valeurs entre l’état cloud et l’état local
   vivant résout les codes non ambigus (les multiprises à valeurs égales
   peuvent rester cloud-only).
3. **Utiliser le LAN / Revenir au cloud** — le commutateur. L’activation
   re-sonde d’abord l’appareil ; ensuite il porte la pastille verte
   **LAN** et tout son trafic de contrôle/état/valeurs/historique passe
   LAN-d’abord avec le cloud en repli automatique à chaque erreur
   réseau. **Oublier** supprime la configuration enregistrée.

Disponibilité : le cache d’appareils est conservé quand le cloud est
injoignable, donc les appareils en mode LAN restent pilotables et leur
état/historique continue d’être échantillonné **sans Internet** ; pour
l’assistant vocal rien ne change (ni le commutateur ni la porte de
consentement de l’actuation) — `control` répond simplement plus vite et
fonctionne hors ligne.

Routes (admin) : `GET /local` (état par appareil + sous-réseaux
détectés), `POST /local/scan` (`{subnet?}` — par défaut la variable
d'environnement `LAN_SUBNET`, sinon le propre /24),
`POST /local/test` (`{id, ip?}` — l’essai à blanc), `PUT /local/:id`
(`{enabled}`), `DELETE /local/:id`.

## Comment ça marche

- Identifiants : `accessId`/`accessSecret`/`uid`/`region` (mode
  projet) vivent dans `ctx.sqlStore`, les variables d'env
  `TUYA_ACCESS_ID`, `TUYA_ACCESS_SECRET`, `TUYA_USER_ID`,
  `TUYA_REGION` servent de défauts (le magasin gagne) ;
  `TUYA_BASE_URL` et `TUYA_QR_BASE` remplacent les endpoints (le test
  offline les utilise).
- Tokens : `GET /v1.0/token?grant_type=1`, rafraîchi via
  `grant_type=3` + refresh token avant l'expiration, re-demandé lors
  d'un 401 du cloud. La signature des requêtes suit les règles de
  l'OpenAPI : HMAC-SHA256 sur `client_id + access_token + t` (+ MD5 du
  body JSON pour POST/PUT).
- Cycle en arrière-plan : toutes les 60 s, le token et le cache
  d'appareils sont rafraîchis ; tout ce que holai a changé publie
  `tuya.device` sur le bus d'événements.
- Données d'appareils : en mode projet
  `GET /v1.0/users/{uid}/devices` ; en mode QR les chemins du SDK
  sharing (`/v1.0/m/life/users/homes` →
  `/v1.0/m/life/ha/home/devices`, les spécifications
  `/v1.1/m/life/:id/specifications` par appareil sont récupérées
  paresseusement pour le contrôle). Les deux sont cachés (statut
  aplati en codes DP) ; le contrôle poste des commandes DP mappées
  (`/v1.0/devices/:id/commands` / `/v1.1/m/thing/:id/commands`).
- Scènes : `GET /v1.0/homes/{home_id}/scenes` de la maison (la
  première home du compte sauf si `homeId` est configuré dans l'UI)
  avec `POST .../trigger`.

## Configuration

1. **Installez le plugin** (dossier local `server/plugins/tuya/` ;
   redémarrez le core pour que le loader le prenne).
2. **De préférence, QR** : sur la page du plugin saisissez le **User
   Code** de l'app (voir « Deux façons d'entrer ») → *Generate QR* →
   scannez avec l'app → la page bascule à l'état relié, la liste et le
   contrôle passent en direct. Le token du scan vit ~24 h et est
   rafraîchi par le plugin automatiquement.
3. Alternative, **identifiants du projet** : inscrivez-vous sur
   [iot.tuya.com](https://iot.tuya.com) (le palier gratuit suffit pour
   des maisons personnelles), créez un **Cloud project** (nom au
   choix, industrie « Smart Home »), notez le **Client ID** et le
   **Client secret** ; dans le projet ouvrez *Devices → Linked
   Tuya-App Accounts* et reliez le compte de votre app « Tuya
   Smart »/« Smart Life » (scannez le QR généré avec votre app, ou
   copiez la valeur **Member/uid**) ; remplissez le panneau
   d'identifiants et appuyez sur **Test**.
4. Sans aucune liaison, tout se dégrade en pistes actionnables avec
   l'étape exacte qui manque, au lieu d'échouer.

## Page admin (`#/pui/tuya`)

- **Liaison de l'application par QR** (le panneau principal) — saisie
  du User Code, *Generate QR* rend le code `tuyaSmart--qrLogin`, un
  sondage automatique bascule sur "relié comme ..." dès que l'app a
  confirmé ; *Unlink* fait expirer le terminal sharing et retourne au
  mode projet.
- **Identifiants (admin)** — replié par défaut pour le flux
  QR-d'abord (les experts le déplient) : client id, client secret
  (write-only, stocké masqué ensuite), uid, sélecteur de région +
  endpoint personnalisé optionnel + home préférée ; **Test** vérifie
  le chemin de signe/token et compte les appareils joignables. Une
  installation uniquement en mode projet déplie le panneau
  automatiquement.
- **Appareils** — une grille de cartes (champ de filtre sur les
  pièces + un toggle "afficher les hors ligne") : un vrai interrupteur
  on/off pour chaque appareil commutable (`switch_led`/`switch_1..6`/
  `power`), des sliders de luminosité et de position du volet, des
  boutons ouvrir/fermer + verrouiller/déverrouiller, des boutons de
  vitesse de ventilateur, des contrôles de température ±1°, des
  relevés de capteurs en direct (température, humidité, puissance,
  tension, batterie, …) comme lignes de carte, une vue de détails DP
  bruts par appareil et un rafraîchissement global ;
  auto-rafraîchissement toutes les 15 s.
  Les codes DP s'affichent avec des libellés lisibles (interrupteur,
  luminosité, température de couleur, compteurs d'énergie,
  coefficients d'étalonnage, capteurs d'ambiance …) d'après les jeux
  de codes DP standard de Tuya ; les codes sans correspondance
  restent bruts.
  Un clic sur le nom de la
  carte renomme l'appareil en ligne (✓ enregistre l'alias local,
  ✕/Esc annule ; une saisie vide réinitialise au nom propre de
  l'app) — c'est sur l'alias que l'assistant vocal et la recherche
  font leur correspondance. L'icône de graphique de la carte ouvre le
  **graphique d'historique** (voir plus bas).
  Les appareils avec une configuration de mode local affichent une
  pastille **LAN** sur la carte (vert = mode LAN actif) qui ouvre la
  fenêtre du mode local : essai à blanc (facultativement avec une IP
  saisie à la main), « Utiliser le LAN » / « Revenir au cloud »,
  « Oublier ». Sous la grille d'appareils se trouve le panneau **Mode
  LAN local** (admin uniquement) avec le bouton « Scanner le LAN » et
  un champ sous-réseau.

## Historique et graphiques

Toutes les **5 minutes** le plugin échantillonne les valeurs DP
numériques fraîches de chaque appareil online (modes projet et QR
confondus) dans la db centrale — une ligne de store du plugin par
appareil et par jour, taillée après **370 jours** (une année de
graphiques). Les DPs de style calibration atterrissent là aussi
(`voltage_coe`, `electric_coe`, `power_coe`, `electricity_coe` — les
constantes propres des compteurs, pratiques pour interpréter les
relevés bruts de, par exemple, un disjoncteur intelligent 63 A).

L'icône de graphique de chaque carte ouvre une modale pour cet
appareil :

- **Point de données** — tout DP numérique rapporté par l'appareil
  (`power`, `add_ele`, coefficients, … ; `power` est le choix par
  défaut).
- **Périodes prédéfinies** — 7 jours / dernier mois / 3 mois /
  6 mois / dernière année, ou une plage de dates **personnalisée**.
- **Intervalle** — auto (15 min → 1 jour selon l'étendue) ou fixe
  5 / 15 / 30 / 60 minutes, 1 jour, 1 mois.
- Le graphique dessine la série moyennée plus une **ligne cumulative
  en pointillés** : pour les DPs de type `power` elle intègre les
  buckets en énergie (`kWh` affiché comme total de période), pour les
  compteurs cumulatifs (`add_ele`, …) elle ampute les remises à zéro
  du compteur et somme les deltas, pour de simples capteurs elle
  affiche une somme glissante. Min/avg/max de la période figurent
  dans la rangée d'en-tête.

Route d'historique :
`GET /device/:id/history?from=&to=&bucket=&code=` renvoie
`{code, kind (power|counter|sensor), series, cumulative, total, min,
avg, max, bucketMs, sampleCount, codes}` — `empty: true` avec les
`codes` connus tant que rien n'a encore atterri dans la fenêtre (par
ex. juste après l'installation du plugin : l'échantillonneur remplit à
partir de maintenant).
- **Scènes** — les liens de scène de la home configurée avec un
  bouton de déclenchement.

## Le tool `tuya`

`POST /api/v1/tools/tuya` (rôles `user+` ; scopes `devices:tuya:read` /
`devices:tuya:write` ; les guests ne peuvent pas utiliser le tool —
comme dans les autres scopes d'appareils de holai, les tokens kid ont
besoin de l'octroi de scope par l'admin) :

| action | args | quoi |
|---|---|---|
| `devices` | `query` optionnel | liste d'appareils avec type, état online et statut aplati (filtré par nom quand `query` est donné) |
| `value` | `device`, `reading` optionnel (`temperature`/`humidity`/`voltage`/`current`/`power`/`energy`/`illuminance`/`battery`), `dpCode` | lire les valeurs de capteur d'un appareil et répondre en mots simples — questions du style « quelle température fait-il dans la cuisine ? » : l'assistant fait correspondre le nom de l'appareil (de la pièce), les mesures sont énoncées en unités réelles (°C/%RH, V/A/W ; les entiers de capteur déjà convertis). `power` répond avec la consommation en ce moment (W, mis à l'échelle selon la spécification de l'appareil) ; `energy` répond avec le compteur de mesure accumulé (brut — le convertir en kWh nécessite les coefficients d'étalonnage `_coe` propres à l'appareil) ; quand l'une des deux familles est absente l'outil répond depuis l'autre avec une formulation honnête au lieu d'inventer une unité |
| `control` | `device`, `command`, `value` optionnel, `outlet` (multiprises 1–6) | piloter un appareil par nom (correspondance floue) : `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, volets), `speed` (ventilateur : `low`/`medium`/`high`), `temp` (°C, clim), `mode` (mode clim/ventilateur), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | détail complet de l'appareil incl. la liste brute de codes/valeurs DP |
| `scenes` | — | liens de scène de la maison (nom + activé) |
| `trigger` | `sceneId` | lancer un lien de scène |
| `dp` | `device`, `dpCode`, `dpValue` | écriture brute d'un code DP pour les appareils non mappés (admin uniquement) |

Flux d'agent typique : `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Les noms ambigus renvoient
les noms d'appareils les plus proches dans l'erreur pour que la
question de suivi de la voix fonctionne.
Pour les questions de capteur, le flux est simplement `value
{device:"kitchen"}` — le texte de la réponse est ce que l'assistant
énonce ; le fournisseur Ollama y répond avec la même décision à un seul
outil que les autres fournisseurs, et le matcheur de mots-clés retombe
automatiquement sur `value` quand un nom d'appareil est présent sans
action explicite.

Les appareils sans jeu de DP reconnu sont quand même listés (type
`other`) — `status` montre leurs codes bruts pour l'action `dp`.

## Routes (backend de la page du plugin)

| Méthode/Chemin | Rôle | Quoi |
|---|---|---|
| `GET /api/v1/plugins/tuya/config` | admin | identifiants masqués + endpoint/home résolus |
| `PUT /api/v1/plugins/tuya/config` | admin | enregistrer `{accessId, accessSecret, uid, region, baseUrl?, homeId?}` — un `accessSecret` vide garde celui stocké |
| `DELETE /api/v1/plugins/tuya/config` | admin | retirer les identifiants stockés |
| `POST /api/v1/plugins/tuya/qr-link` | admin | `{userCode}` → créer un bind QR en attente (token du canal de login) |
| `GET /api/v1/plugins/tuya/qr-svg` | admin | le QR en attente en SVG (`tuyaSmart--qrLogin?token=…`) |
| `GET /api/v1/plugins/tuya/qr-status` | admin | sonder le bind en attente ; une fois l'app scannée, stocke les infos de sharing tokens et rapporte `bound` |
| `DELETE /api/v1/plugins/tuya/qr-link` | admin | fait expirer le terminal sharing et délie |
| `GET /api/v1/plugins/tuya/test` | admin | vraie auth + sonde de la liste d'appareils (compte les appareils, signale les erreurs) |
| `GET /api/v1/plugins/tuya/devices` | user | liste d'appareils fraîche avec statut aplati |
| `GET /api/v1/plugins/tuya/device/:id` | user | détail incl. les codes DP bruts |
| `GET /api/v1/plugins/tuya/device/:id/history` | user | série de graphique : `from`/`to`/`bucket`/`code`, agrégée + cumulative + total de période |
| `POST /api/v1/plugins/tuya/control` | user | contrôle mappé `{device, command, value?, outlet?}` (le même chemin que les boutons rapides) |
| `PUT /api/v1/plugins/tuya/device/:id/name` | user | stocker/retirer l'alias local d'un appareil (`{name}`; vide = retour au nom propre de l'app) |
| `POST /api/v1/plugins/tuya/refresh` | user | jeter le cache et refetcher |
| `POST /api/v1/plugins/tuya/device/:id/commands` | admin | commandes DP brutes `[{code,value}]` |
| `GET /api/v1/plugins/tuya/scenes` | user | scènes de la maison |
| `POST /api/v1/plugins/tuya/scene/:id/trigger` | user | lancer une scène (publie `tuya.scene`) |
| `GET /api/v1/plugins/tuya/local` | admin | état du mode local par appareil + sous-réseaux détectés |
| `POST /api/v1/plugins/tuya/local/scan` | admin | découvrir les appareils LAN (`{subnet?}`) — broadcast UDP + balayage TCP du /24 |
| `POST /api/v1/plugins/tuya/local/test` | admin | essai à blanc `{id, ip?}` — sonde l’appareil par le LAN et construit la carte DP |
| `PUT /api/v1/plugins/tuya/local/:id` | admin | commutateur `{enabled}` (re-sonde avant d’activer) |
| `DELETE /api/v1/plugins/tuya/local/:id` | admin | oublier la configuration locale enregistrée |

## Tests

`server/tests/tuya.js` tourne complètement offline contre un **faux
Tuya OpenAPI** et un **faux canal sharing** (`node tests/tuya.js`) :
67 vérifications — il vérifie la signature des requêtes sur les deux
transports (les faux recalculent chaque HMAC/X-sign et l'enveloppe
AES-GCM), les chemins d'expiration/rafraîchissement du token, le cache
d'appareils, le mapping des commandes pour lumières/interrupteurs/
volets/ventilateurs, la correspondance floue de noms avec des indices
du plus proche, la liste/déclenchement de scènes, les routes de config
(secret masqué, write-only), le flow de bind QR de bout en bout et le
gating des rôles. `TUYA_BASE_URL` + `TUYA_QR_BASE` pointent le plugin
sur les faux.

`server/tests/tuya-local.js` (`node tests/tuya-local.js`) couvre le
mode LAN local contre des **appareils simulés qui parlent le vrai
protocole filaire** (3.3, 3.4 avec le handshake de clé de session, 3.5
avec GCM et le contournement device22 « data unvalid ») : round-trips
de codecs, déchiffrement des broadcasts de découverte (les trois
formats), la carte DP (spec `dp_id` et le repli par correspondance de
valeurs), l'autodétection du protocole (`probeVersion` y compris le
rejet d'une clé erronée) et le flux du plugin de bout en bout — essai à
blanc, activation, contrôle LAN-d'abord (sans appel cloud), lecture
d'état, repli cloud quand l'appareil disparaît du LAN, désactivation et
oubli.

## Résolution des problèmes

- **`token failed (status 100/...)`** — mauvaise paire access
  id/secret ou le projet n'a jamais été activé ; le code de statut est
  celui de Tuya elle-même.
- **"QR code not scanned yet"** — le QR n'a pas été scanné à temps.
  Générez-en un nouveau ; le scan doit se faire en quelques minutes.
- **`nickname/username empty` après un scan** — le compte d'app a
  confirmé mais le canal sharing a répondu sans le profil utilisateur ;
  appuyez sur Unlink et reliez à nouveau (le jeu de tokens est encore
  valide, mais il manque à la page le switch de profil).
- **Le scan du QR tombe sur "device not found"** — le User Code
  appartenait à une autre région d'app Tuya que l'endpoint du plugin ;
  il n'y a rien à corriger côté serveur — le QR transporte son propre
  canal.
- **`uid ... has no devices`** — le compte d'app n'est pas relié au
  projet du cloud (étape 3 de la Configuration) ; reliez-le sur la
  plateforme IoT, puis rafraîchissez.
- **`Tuya request failed (status 1106)`** — le uid appartient à une
  région d'app autre que l'endpoint configuré (par ex. un décalage
  « server near Europe / China mainland »).
- **L'appareil ne fait rien** — il est online, mais ses codes DP ne
  sont pas reconnus (type `other`) ; ouvrez `status` et utilisez `dp`
  avec le code/valeur exacts pour les gadgets spécifiques à la
  catégorie, ou vérifiez la catégorie de l'appareil sur la plateforme
  Tuya.
- **Les appareils Hero avec des DP de compte à rebours/humidité
  ignorent `control`** — seuls les codes principaux sont mappés ; les
  codes bruts fonctionnent toujours via `dp`.
- **Scènes vides** — le compte relié n'a pas de home avec des liens de
  scène, ou le `homeId` configuré pointe ailleurs.
- **Le scan LAN ne trouve rien** — le conteneur du serveur atteint le
  LAN via NAT : les broadcasts n'y arrivent jamais, donc le scan utilise
  le balayage TCP du sous-réseau configuré (par défaut la variable
  d'environnement `LAN_SUBNET`, sinon le propre /24 du serveur — dans
  Docker c'est le réseau du bridge ; définis `LAN_SUBNET=192.168.1.0/24`
  dans l'environnement compose ou saisis ton sous-réseau domestique dans
  le panneau). Vérifie aussi que les appareils sont en ligne et que le
  contrôle LAN est activé dans l'app.
- **Le test local échoue pour un appareil** — `local_key` erronée ou
  absente (réapparier l'appareil l'invalide : rafraîchis la liste
  d'appareils), contrôle LAN désactivé dans l'app, ou un protocole que
  l'appareil ne parle pas.
- **Un appareil en mode LAN ne répond plus** — holai retourne
  automatiquement au cloud pour le contrôle et l'état ; la pastille
  verte LAN reste mais le journal montre le repli. Remets l'appareil à
  portée Wi-Fi ou désactive son mode LAN.
