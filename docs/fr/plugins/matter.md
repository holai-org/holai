# matter — appareils Matter via le contrôleur Matter Server

Un plugin prêt à l'emploi qui relie les **appareils Matter** (lumières,
prises, interrupteurs muraux, volets/rides, ventilateurs, thermostats,
serrures, sirènes et chaque capteur présent dans le tissu — appareils
Matter natifs comme tout ce que des ponts apportent au tissu) à holai.
Le cerveau de l'intégration est le **[Matter
Server](https://github.com/matter-js/python-matter-server)** (le démon
contrôleur Matter certifié de l'Open Home Foundation) : il associe les
appareils dans son propre tissu et expose une **API WebSocket**
documentée officiellement sur le port 5580 (`start_listening` comme
vidage de nœuds, événements d'attributs poussés par le serveur,
écritures `device_command` / `write_attribute`, appairage par code
`commission_with_code`). À bord : un cache d'appareils issu du vidage
de nœuds, des états en direct par événements, un mappeur de commandes
avec les vraies échelles Matter, l'appairage par code, un poller
d'état et un historique à 5 minutes.

| | |
|---|---|
| Outil | `matter` (rôle `kid` ; scopes `devices:matter:read` / `devices:matter:write`) |
| Dashboard | Grille d'appareils avec interrupteurs/glisseurs/capteurs, renommage, appairage par code, graphiques d'historique, cartes widgets |
| Réglages | URL WebSocket du contrôleur Matter Server |
| État | lignes de db `plugin-matter-*` (`config`, `aliases`, `hist-…`) — aucun fichier sur disque |
| Services externes | Le contrôleur **Matter Server** (le plugin embarque un sidecar compose) + un réseau Matter joignable (mDNS, IPv6) — dégradation avec des indices quand ils manquent |

## Une maison, un contrôleur

C'est une intégration **à l'échelle de la maison** : chaque endpoint
du tissu du contrôleur est visible pour quiconque passe la barrière
rôle/scope. Les noms d'appareils sont ceux que l'appareil (ou son
pont) porte dans `nodeLabel` — le bouton renommer stocke un alias
local sur lequel l'assistant vocal matche, sans toucher au tissu.

## Comment ça marche

- **Config : `url`** vit dans `ctx.sqlStore` ; la variable
  d'environnement `MATTER_SERVER_URL` sert de valeur par défaut (le
  store gagne). URL par défaut `ws://host.docker.internal:5580/ws` —
  c'est là que le sidecar embarqué publie son WebSocket (Docker
  Desktop résout l'hôte d'emblée ; sur un hôte Linux, ajoutez
  `extra_hosts: ["host.docker.internal:host-gateway"]` au service
  core ou faites tourner le contrôleur dans le réseau du projet et
  utilisez `ws://matter-server:5580/ws`).
- **Une connexion WebSocket.** À la connexion, le contrôleur répond
  avec ses informations (id de tissu, version du schéma et du SDK) ;
  `start_listening` vide une fois tous les nœuds appairés, puis le
  contrôleur pousse les événements en direct : `attribute_updated`
  (`[nœud, "endpoint/cluster/attribut", valeur]`), `node_added` /
  `node_updated` / `node_removed`, `endpoint_removed`. Les lectures
  ne touchent jamais le réseau et les réponses vocales sont
  instantanées.
- **Les endpoints sont des appareils.** Chaque endpoint doté d'un vrai
  type d'appareil (lumières 0x0100…, prises, interrupteurs, serrure de
  porte, volets, thermostat, ventilateur, capteurs, capteur
  électrique …) devient un appareil holai distinct à l'adresse
  `nœud:endpoint` — un interrupteur à deux boutons vaut deux
  appareils, les numéros de prise ne servent à rien. Les endpoints
  racine / agrégateur / nœud ponté et purement utilitaires sont
  sautés. Les noms viennent de `nodeLabel` (les appareils pontés
  portent le leur dans BridgedDeviceBasicInformation), avec repli sur
  le nom du produit et `nœud N endpoint E`.
- **Le pilotage** envoie ce que Matter parle nativement :
  `device_command` On/Off/Toggle (OnOff), MoveToLevelWithOnOff
  (luminosité, niveau 0–254), MoveToHueAndSaturation plus une écriture
  de niveau (couleur depuis le HSV parlé ; teinte/saturation sur
  l'échelle 0–254), MoveToColorTemperature (température de couleur en
  mireds, bornée à la plage physique de la lampe), une écriture
  `write_attribute` de TargetPositionLiftPercent100ths (volets —
  Matter compte 0 = ouvert, 10000 = fermé ; le plugin convertit les
  0–100 % « d'ouverture » parlés), UpOrOpen/DownOrClose, une écriture
  de PercentSetting (vitesse du ventilateur : les mots
  low/medium/high ou un pourcentage), des écritures de consigne
  Occupied chauffage/refroidissement (°C × 100, choisies selon le
  SystemMode du thermostat), une écriture de SystemMode
  (heat/cool/auto/off …), Lock/Unlock (serrure). Après l'écriture, le
  plugin attend (jusqu'à ~2,5 s) l'écho de l'attribut rapporté — les
  appareils font leurs rapports de façon asynchrone, si bien que
  l'écriture est confirmée avant la réponse.
- **Les relevés arrivent en unités réelles.** Le plugin convertit les
  échelles Matter : température et humidité × 100 → °C/%, pression
  (kPa × 10) → hPa, éclairement (encodage log10) → lx,
  puissance/courant/tension (mW/mA/mV) → W/A/V, énergie (mWh) →
  kWh, batterie (0–200) → %, positions de volets en « pourcent
  d'ouverture ». L'action parlée `value` classe les relevés par leur
  clé sémantique, si bien que les identifiants numériques des
  clusters Matter ne percent jamais la surface.
- **Disponibilité** : le drapeau `available` du contrôleur est l'état
  en ligne réel de l'appareil ; les nœuds sans lui comptent comme en
  ligne (le plugin n'invente jamais « hors ligne »).
- **Appairage** : dans Matter, la direction est inverse d'une fenêtre
  d'inclusion radio — **c'est l'appareil qui montre le code**. `pair`
  envoie `commission_with_code` avec la chaîne QR (`MT:…`) ou le code
  d'appairage manuel d'un appareil en mode appairage ; la découverte
  est réseau uniquement (le sidecar n'a pas de Bluetooth). Après
  l'appairage, le vidage de nœuds se rafraîchit et les nouveaux
  endpoints apparaissent dans la grille.
- **Boucle de rafraîchissement** : toutes les 60 s le plugin maintient
  le WebSocket en vie (reconnexion automatique après une coupure, et
  à nouveau `start_listening` à la reconnexion) ; toutes les 5
  minutes les relevés numériques frais de tous les appareils partent
  dans l'historique ; élagage quotidien après 370 jours. Tout ce que
  holai change publie `matter.device` sur le bus d'événements.

## Installation

1. **Installez le plugin** (dossier local `server/plugins/matter/` ;
   redémarrez le core pour que le chargeur le prenne). Le plugin
   embarque un fichier compose de sidecar (`docker-compose.yml`) avec
   le contrôleur **Matter Server** ; l'installateur le fusionne dans
   la pile principale. Le contrôleur a besoin d'un vrai accès réseau
   pour le mDNS : le service livré tourne avec `network_mode: host`
   (la recommandation officielle — sur Docker Desktop, activez d'abord
   sa fonctionnalité host networking). Démarrez : `docker compose up
   -d matter-server`. Le tissu (clés d'appairage) vit dans un volume
   Docker — incluez-le dans les sauvegardes.
2. **Appairez les appareils dans le tissu du contrôleur.** Appuyez sur
   le bouton d'appairage de l'appareil et lisez son code (autocollant
   QR / écran « appairer » de sa propre app), ou — pour des appareils
   déjà appairés à un autre contrôleur — faites ouvrir une fenêtre
   d'appairage par celui-ci (« partager » l'appareil) et collez le
   code affiché. Saisissez le code sur la page du plugin (**Appairer
   un appareil**) — le contrôleur fait le reste.
3. **Donnez aux appareils des noms de pièces** (« lumière de la
   cuisine ») — le nom part dans `nodeLabel`, que le plugin lit
   (renommer dans l'app de l'appareil ou le frontend du pont marche
   aussi).
4. **Pointez la page du plugin sur le contrôleur** :
   `ws://host.docker.internal:5580/ws` est déjà correct pour le
   sidecar livré ; appuyez sur **Tester**.
5. Sans contrôleur joignable, tout se dégrade en indices actionnables
   avec l'étape manquante exacte, au lieu d'échouer.

## Page admin (`#/pui/matter`)

- **Connexion** — URL du contrôleur, **Tester** (se connecte, vide le
  tissu et compte les appareils), **Supprimer**.
- **Ajouter de nouveaux appareils** — un champ de code d'appairage +
  bouton : le contrôleur appaire l'appareil par le réseau ; les
  nouveaux endpoints apparaissent dans la grille en dessous
  (renommez-les là).
- **Appareils** — une grille de cartes (champ de filtre + « afficher
  hors ligne ») : un vrai interrupteur on/off pour chaque appareil
  commutable, un glisseur de luminosité sur les variateurs, position
  de volet + ouvrir/fermer, serrure, ±1° de thermostat, relevés de
  capteurs en direct (température, humidité, puissance, énergie,
  éclairement, pression, batterie, …) en lignes de carte, une vue
  détaillée des propriétés par appareil et un rafraîchissement
  global ; auto-refresh toutes les 15 s. Un clic sur le nom de la
  carte renomme l'appareil en ligne (✓ enregistre l'alias local,
  ✕/Esc annule ; vide remet le nom du tissu) — l'alias est ce sur quoi
  l'assistant vocal et la recherche matchent. L'icône graphique de la
  carte ouvre l'**historique** (plus bas).

## Historique et graphiques

Toutes les **5 minutes**, le plugin échantillonne les propriétés
numériques fraîches de chaque appareil dans la base centrale — une
ligne par appareil et par jour, élaguée après **370 jours** (un an de
graphiques). L'icône graphique d'une carte ouvre une fenêtre pour cet
appareil : n'importe quelle propriété numérique en série, périodes
prédéfinies (7 j / 30 j / 3 / 6 / 12 mois) ou une plage personnalisée,
bucketing auto ou fixe. Pour `power` le graphique intègre les buckets
en énergie (total de période en `kWh`, ligne cumulative pointillée) ;
pour les compteurs (`energy`, déjà en kWh) il somme les deltas à
travers les remises à zéro ; pour les capteurs simples il montre la
série moyennée avec min/avg/max.

Route d'historique : `GET /device/:id/history?from=&to=&bucket=&code=`.

## L'outil `matter`

`POST /api/v1/tools/matter` (rôles `user+` ; les invités ne peuvent
pas — comme pour les autres scopes d'appareils de holai, les tokens
kid ont besoin du grant de scope de l'admin) :

| action | arguments | effet |
|---|---|---|
| `devices` | `query` optionnel | liste des appareils avec type, état en ligne et dernier statut (filtrée par nom si `query` est donné) |
| `value` | `device`, `reading` optionnel (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | lit les relevés de capteurs d'un appareil et répond en mots — les questions « quelle température dans la cuisine ? » ; les relevés sont prononcés en unités réelles (°C/%, lx, hPa, V/A/W/kWh — le plugin convertit les échelles Matter). La température d'ambiance d'un thermostat répond à « température » |
| `control` | `device`, `command`, `value` optionnel | commute un appareil par nom (avec appariement flou) : `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `color_temp` (kelvins), `position` (0–100, volets), `speed` (`low`/`medium`/`high` ou un pourcentage), `temp` (°C, thermostat), `mode` (heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | détail complet incluant la liste brute des attributs (`dpCodes` avec cluster, attribut, valeur et le chemin `endpoint/cluster/attribut`) |
| `pair` | `code` (admin uniquement) | appaire un appareil depuis son code d'appairage (chaîne QR `MT:…` ou code manuel) ; découverte réseau uniquement |
| `dp` | `device`, `dpCode`, `dpValue` (admin uniquement) | écriture brute d'attribut `"<endpoint>/<cluster>/<attribut>"` pour ce que le mappeur ne couvre pas |

Le flux typique de l'agent : `devices {query:"chambre"}` → `control
{device:"lumière de la chambre", command:"off"}`. Les noms ambigus
renvoient les noms d'appareils les plus proches dans l'erreur pour que
la relance vocale fonctionne. Pour les questions de capteurs,
`value {device:"cuisine"}` suffit — le texte de la réponse est ce que
l'assistant prononce.

Matter n'a pas de magasin de scènes côté contrôleur — les scènes
vivent dans les écosystèmes contrôleurs (les applis du téléphone),
aussi l'outil n'a pas d'actions scenes/trigger.

## Routes (backend de la page du plugin)

| Méthode/Chemin | Rôle | Effet |
|---|---|---|
| `GET /api/v1/plugins/matter/config` | admin | config + état de connexion + infos contrôleur/tissu |
| `PUT /api/v1/plugins/matter/config` | admin | enregistre `{url}` — se reconnecte |
| `DELETE /api/v1/plugins/matter/config` | admin | supprime la config enregistrée |
| `GET /api/v1/plugins/matter/test` | admin | sonde de connexion : nombre d'appareils + tissu + version du SDK |
| `GET /api/v1/plugins/matter/devices` | user | liste des appareils avec le dernier statut |
| `GET /api/v1/plugins/matter/device/:id` | user | détails incluant la liste brute des attributs |
| `GET /api/v1/plugins/matter/device/:id/history` | user | séries de graphiques |
| `POST /api/v1/plugins/matter/control` | user | commande mappée `{device, command, value?}` |
| `PUT /api/v1/plugins/matter/device/:id/name` | user | enregistre/supprime l'alias local |
| `POST /api/v1/plugins/matter/refresh` | user | reconnecte le client et vide à nouveau le tissu |
| `POST /api/v1/plugins/matter/pair` | admin | `{code}` appaire un appareil |
| `POST /api/v1/plugins/matter/device/:id/commands` | admin | écriture brute d'attribut `{path: "cluster/attribut", value}` sur l'endpoint de l'appareil |

## Tests

`server/tests/matter.js` tourne entièrement hors ligne contre un
**faux client WebSocket** qui joue le contrôleur (il répond à chaque
commande de l'API et sait pousser des événements d'attributs) :
`node tests/matter.js`. Il vérifie le flux de connexion (info du
serveur, vidage `start_listening`), le modèle endpoint→appareil
(ponts, nœuds individuels, endpoints utilitaires sautés, noms), les
clés de statut sémantiques avec toutes les conversions d'unités, les
mises à jour en direct par événements (attribut/nœud/endpoint), le
mapping de commandes pour variateurs/interrupteurs/prises/volets/
ventilateurs/thermostats/serrures (dont HSV, kelvins, l'échelle
inversée des volets et l'échelle des consignes), l'appariement flou
des noms avec suggestions, les formulations `value` (listes de mots
multilingues, en/ru), l'appairage (admin uniquement, code réseau),
les routes de config, l'échantillonnage + l'agrégation d'historique +
la route de graphique, ainsi que le contrôle des rôles.

## Dépannage

- **`controller unreachable`** — URL erronée ou sidecar non démarré :
  `docker compose up -d matter-server`. Dans Docker Desktop,
  `ws://host.docker.internal:5580/ws` est déjà correct ; sur un hôte
  Linux, ajoutez au service core la correspondance host-gateway pour
  `host.docker.internal` (ou faites tourner le contrôleur dans le
  réseau du projet et utilisez `ws://matter-server:5580/ws`).
- **L'appairage échoue** — l'appareil n'est pas en mode appairage
  (appuyez de nouveau sur son bouton), le code est mal tapé ou le
  chemin réseau vers l'appareil est cassé : Matter exige mDNS + IPv6
  sur le LAN ; les logs du contrôleur disent quel côté est fautif.
- **Test OK mais aucun appareil** — le tissu n'a pas encore d'appareils
  appairés : appairez-les (voir Installation), puis appuyez sur
  **Rafraîchir**.
- **Un appareil répond « command not available »** — ses clusters
  n'offrent pas d'écriture correspondante (p. ex. un pur capteur) :
  l'action `dp` écrit tout attribut brut que l'appareil accepte (la
  vue détaillée des propriétés liste les chemins).
- **Un appareil est hors ligne juste après l'appairage** — les
  appareils sur pile dorment ; le contrôleur les marque disponibles à
  leur prochain rapport. Sans signal de disponibilité, le plugin
  compte les appareils comme en ligne.
- **Le code d'appairage est déjà utilisé** — un appareil ne tient qu'un
  nombre limité de tissus ; libérez-en un dans l'app de l'appareil
  (ou la liste des tissus du contrôleur) et réessayez.
- **Les nouveaux appareils n'apparaissent pas** — appuyez sur
  **Rafraîchir** (revidage du tissu) ou attendez le prochain tick de
  warmup.
