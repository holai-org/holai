# zwave — appareils Z-Wave via Z-Wave JS UI

Un plugin pré-construit qui relie les **appareils Z-Wave** (lumières,
prises, interrupteurs muraux, volets/rides, ventilateurs, thermostats,
serrures, sirènes et chaque capteur que le contrôleur interroge) à
holai. Le cerveau de l'intégration est
**[Z-Wave JS UI](https://zwave-js.github.io/zwave-js-ui/)** (la passerelle
Z-Wave standard) : il dialogue avec le contrôleur USB et publie tout
vers un **broker MQTT** ; le plugin parle à ce broker via l'API de
topics officiellement documentée (`<prefix>/<nœud>/…/set` pour
l'écriture de valeurs, les API de la passerelle
`getNodes`/`startInclusion`/scènes, `<nœud>/status` pour la
disponibilité, `<nœud>/nodeinfo` pour les détails). À bord : un cache
d'appareils issu de la réponse `getNodes`, des états en direct par
abonnement, un mappeur de commandes, le rappel de scènes, la gestion
d'inclusion, un poller d'état et un échantillonnage d'historique à
5 minutes.

| | |
|---|---|
| Outil | `zwave` (rôle `kid` ; scopes `devices:zwave:read` / `devices:zwave:write`) |
| Dashboard | Grille d'appareils avec interrupteurs/glisseurs/capteurs, renommage, bouton d'inclusion, scènes, graphiques d'historique, cartes widgets runtime |
| Réglages | URL du broker MQTT, topic de base, nom du gateway, utilisateur/mot de passe |
| État | lignes de db `plugin-zwave-*` (`config`, `aliases`, `hist-…`) — aucun fichier sur disque |
| Services externes | Un **broker MQTT** (le plugin embarque un sidecar `mosquitto`) + **Z-Wave JS UI** (sidecar, il faut le contrôleur USB passé au conteneur) — les deux se dégradent avec des indices quand ils sont absents |

## Une maison, un broker

C'est une intégration **à l'échelle de la maison** : chaque appareil du
réseau Z-Wave est visible pour quiconque passe la barrière
rôle/scope. Les noms d'appareils sont ceux que vous leur avez donnés
dans la passerelle (le bouton renommer stocke un alias local sur
lequel l'assistant vocal matche, sans toucher au contrôleur).

## Comment ça marche

- **Config : `url` / `base` / `name` / `username` / `password`**
  vivent dans `ctx.sqlStore` ; les variables d'environnement
  `ZWAVE_MQTT_URL`, `ZWAVE_MQTT_BASE`, `ZWAVE_MQTT_NAME`,
  `ZWAVE_MQTT_USERNAME`, `ZWAVE_MQTT_PASSWORD` servent de valeurs par
  défaut (le store gagne). URL par défaut `mqtt://mosquitto:1883` (le
  sidecar embarqué), topic de base par défaut `zwave`, nom de gateway
  par défaut `zwave-js-ui` (le champ « name » des réglages MQTT de la
  passerelle).
- **Une connexion MQTT** abonnée à `<base>/#`. La liste des appareils
  vient de l'**appel API `getNodes` de la passerelle** (noms, pièces,
  informations produit et chaque valueId avec ses capacités) ; les
  topics de valeurs retained remplissent le cache d'état en direct, si
  bien que les lectures ne touchent jamais le réseau et que la voix
  répond instantanément. Les topics `…/status` portent l'indicateur
  prêt/mort, `…/nodeinfo` fusionne les renommages et les changements de
  produit.
- **Modes de topics** : la passerelle publie les valeurs soit sous
  `<pièce>/<nom>/<Classe>/endpoint_N/<Propriété>` (mode nommé), soit
  `<pièce>/<id>/<cc>/<endpoint>/<property>` (mode valueId), plus des
  formes pièce-nom jointes par un tiret pour status/nodeinfo. Le plugin
  enregistre toutes les formes par nœud depuis la réponse `getNodes` et
  attribue chaque topic entrant exactement — le registre d'un compteur
  s'enregistre sous ses deux clés de propriété, un interrupteur
  multigang sous ses endpoints.
- **Commande** publie `{"value": …}` vers le topic de valeur + `/set` :
  `targetValue` `true/false` (interrupteurs binaires), niveaux `0–99`
  (variateurs : on/off pousse au maximum/minimum), `targetColor`
  `"#rrggbb"` (convertis depuis le HSV parlé), `setpoint` en °C
  (thermostats, borné au range de la valeur), `mode` par libellé d'état,
  `targetMode` `true/false` (serrures). Les appareils multigangs
  acceptent un numéro de prise mappé sur l'endpoint. Après la
  publication, le plugin attend (jusqu'à ~3 s) l'écho de la valeur
  rapportée (`currentValue`) — les appareils Z-Wave rapportent de façon
  asynchrone, donc l'écriture est confirmée avant la réponse.
- **Disponibilité** : les nœuds avec rapport d'état montrent leur état
  réel ; sans lui ils comptent comme en ligne (le plugin n'invente
  jamais « hors ligne »).
- **Inclusion** : `permit` démarre l'inclusion (API `startInclusion`) et
  la ferme elle-même après la fenêtre (10–300 s, défaut 60) ; la page
  admin affiche le compte à rebours. Les appareils sécurisés (S2)
  confirment leur clé dans le frontend de la passerelle ; l'appairage
  lui-même est le bouton de l'appareil.
- **Boucle de rafraîchissement** : toutes les 60 s le plugin maintient
  la connexion MQTT (le client se reconnecte tout seul) et recharge la
  liste des nœuds après une reconnexion ; toutes les 5 minutes les
  lectures numériques fraîches de tous les appareils partent dans
  l'historique ; élagage quotidien après 370 jours. Tout ce que holai
  change publie `zwave.device` sur le bus d'événements.

## Installation

1. **Installez le plugin** (dossier local `server/plugins/zwave/` ;
   redémarrez le core pour que le chargeur le prenne). Le plugin
   embarque un fichier compose de sidecars optionnel
   (`docker-compose.yml`) avec **mosquitto + zwave-js-ui** ;
   l'installateur le fusionne dans la pile principale. Z-Wave JS UI
   a besoin du **contrôleur USB** : ajustez le mapping `devices:` du
   service (le chemin stable `/dev/serial/by-id/…` de votre dongle,
   mappé vers `/dev/zwave`) et démarrez : `docker compose up -d
   mosquitto zwave-js-ui`.
2. **Configuration initiale dans le frontend de la passerelle** (port
   `8091` dans le conteneur, publié sur `127.0.0.1:8098`) : Réglages →
   Z-Wave → Serial Port `/dev/zwave` ; puis Réglages → MQTT : activez la
   passerelle, URL du broker `mqtt://mosquitto:1883`, préfixe de topics
   `zwave` (la base par défaut du plugin). Cette configuration unique se
   fait dans l'interface propre de la passerelle — aucune configuration
   par variables d'environnement n'existe de son côté.
3. **Incluez les appareils** (frontend de la passerelle → « Add
   node »/inclusion, ou le bouton **Ouvrir le réseau** de la page du
   plugin → bouton d'appairage de l'appareil) et donnez-leur des
   **noms-pièces** (« kitchen light »).
4. **Configurez le plugin** sur sa page : URL du broker (dans le réseau
   compose `mqtt://mosquitto:1883` est déjà correct), topic de base,
   nom du gateway (celui des réglages MQTT de la passerelle) et
   identifiants optionnels du broker ; appuyez sur **Tester**.
5. Sans broker joignable, tout se dégrade en indices actionnables avec
   l'étape manquante exacte, au lieu d'échouer.

Faire tourner Z-Wave JS UI ailleurs (un Raspberry Pi, l'add-on Z-Wave
JS de Home Assistant avec sa propre passerelle MQTT, …) convient tout
aussi — le plugin n'a besoin que de l'URL du broker, du topic de base
et du nom du gateway.

## Page admin (`#/pui/zwave`)

- **Connexion** — URL du broker, topic de base, nom du gateway,
  utilisateur/mot de passe (mot de passe write-only), **Tester**
  (connecte, charge la liste des nœuds et compte les appareils),
  **Supprimer**.
- **Ajouter de nouveaux appareils** — un bouton d'inclusion avec une
  pastille de compte à rebours : ouvre le réseau pendant 60 s (ou la
  durée choisie), se ferme tout seul ; les appareils sécurisés
  confirment leur clé dans le frontend de la passerelle.
- **Appareils** — une grille de cartes (champ de filtre + « afficher
  hors ligne ») : un vrai interrupteur on/off pour chaque appareil
  commutable (y compris les prises des appareils multigangs), un
  glisseur de luminosité sur les variateurs, position de volet +
  ouvrir/fermer, serrure, ±1° de thermostat, relevés de capteurs en
  direct (température, humidité, puissance, énergie, éclairement,
  pression, batterie, …) en lignes de carte, une vue détaillée des
  propriétés par appareil et un rafraîchissement global ; auto-refresh
  toutes les 15 s. Un clic sur le nom de la carte renomme l'appareil
  en ligne (✓ enregistre l'alias local, ✕/Esc annule ; vide remet le
  nom de la passerelle) — l'alias est ce sur quoi l'assistant vocal et
  la recherche matchent. L'icône graphique de la carte ouvre
  l'**historique** (plus bas).
- **Scènes** — chaque scène enregistrée dans la passerelle avec un
  bouton de lancement.

## Historique et graphiques

Toutes les **5 minutes**, le plugin échantillonne les propriétés
numériques fraîches de chaque appareil dans la base centrale — une
ligne par appareil et par jour, élaguée après **370 jours** (un an de
graphiques). L'icône graphique d'une carte ouvre une fenêtre pour cet
appareil : n'importe quelle propriété numérique en série, périodes
prédéfinies (7 j / 30 j / 3 / 6 / 12 mois) ou une plage personnalisée,
bucketing auto ou fixe. Pour `power` le graphique intègre les buckets
en énergie (total de période en `kWh`, ligne cumulative pointillée) ;
pour les compteurs (`energy`, déjà en kWh) il somme les deltas à travers
les remises à zéro ; pour les capteurs simples il montre la série
moyennée avec min/avg/max.

Route d'historique : `GET /device/:id/history?from=&to=&bucket=&code=`.

## L'outil `zwave`

`POST /api/v1/tools/zwave` (rôles `user+` ; les invités ne peuvent pas —
comme pour les autres scopes d'appareils de holai, les tokens kid ont
besoin du grant de scope de l'admin) :

| action | arguments | effet |
|---|---|---|
| `devices` | `query` optionnel | liste des appareils avec type, état en ligne et dernier statut (filtrée par nom si `query` est donné) |
| `value` | `device`, `reading` optionnel (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | lit les relevés de capteurs d'un appareil et répond en mots — les questions « quelle température dans la cuisine ? » ; les relevés sont prononcés en unités réelles (°C/%, lx, hPa, V/A/W/kWh — Z-Wave rapporte des unités réelles, sans mise à l'échelle). Classification par unité : le registre en watts d'un compteur est `power`, celui en kWh est `energy` |
| `control` | `device`, `command`, `value` optionnel, `outlet` | commute un appareil par nom (avec appariement flou) : `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `position` (0–100, volets), `speed` (`low`/`medium`/`high` ou un pourcentage), `temp` (°C, thermostat), `mode` (par libellé d'état : heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | détail complet incluant la liste brute des valueIds (`dpCodes` avec propriété, classe de commande, endpoint, unité, lecture/écriture) |
| `scenes` | — | les scènes enregistrées dans la passerelle |
| `trigger` | `sceneId` | rappelle une scène (par id ou nom) |
| `permit` | `value` optionnel (secondes, défaut 60) | ouvre le réseau pour les nouveaux appareils (admin uniquement) |
| `dp` | `device`, `dpCode`, `dpValue`, `outlet` optionnel | écriture brute de propriété `{"<dpCode>": <dpValue>}` pour les appareils non couverts (admin uniquement) |

Le flux typique de l'agent : `devices {query:"chambre"}` → `control
{device:"lumière de la chambre", command:"off"}`. Les noms ambigus
renvoient les noms d'appareils les plus proches dans l'erreur pour que
la relance vocale fonctionne. Pour les questions de capteurs,
`value {device:"cuisine"}` suffit — le texte de la réponse est ce que
l'assistant prononce.

## Routes (backend de la page du plugin)

| Méthode/Chemin | Rôle | Effet |
|---|---|---|
| `GET /api/v1/plugins/zwave/config` | admin | config masquée + état de connexion + version de la passerelle |
| `PUT /api/v1/plugins/zwave/config` | admin | enregistre `{url, base, name, username, password}` — un `password` vide conserve l'ancien ; reconnecte |
| `DELETE /api/v1/plugins/zwave/config` | admin | supprime la config enregistrée |
| `GET /api/v1/plugins/zwave/test` | admin | sonde de connexion : nombre de nœuds + nom du client de la passerelle + version |
| `GET /api/v1/plugins/zwave/devices` | user | liste des appareils avec le dernier statut |
| `GET /api/v1/plugins/zwave/device/:id` | user | détails incluant la liste brute des valueIds |
| `GET /api/v1/plugins/zwave/device/:id/history` | user | séries de graphiques |
| `POST /api/v1/plugins/zwave/control` | user | commande mappée `{device, command, value?, outlet?}` |
| `PUT /api/v1/plugins/zwave/device/:id/name` | user | enregistre/supprime l'alias local |
| `POST /api/v1/plugins/zwave/refresh` | user | reconnecte le client MQTT et récupère à nouveau la liste des nœuds |
| `POST /api/v1/plugins/zwave/permit` | admin | `{seconds?}` démarre la fenêtre d'inclusion |
| `GET /api/v1/plugins/zwave/scenes` | user | les scènes de la passerelle |
| `POST /api/v1/plugins/zwave/trigger` | user | `{sceneId}` lance une scène (publie `zwave.scene`) |
| `POST /api/v1/plugins/zwave/device/:id/commands` | admin | écriture brute `{property, value, endpoint?}` |

## Tests

`server/tests/zwave.js` tourne entièrement hors ligne contre un
**faux client MQTT** qui joue la passerelle (il répond à chaque appel
`api/<name>/set`) : `node tests/zwave.js`. Il vérifie le routage des
topics dans les deux modes de la passerelle (nommé/valueId, avec et
sans pièce, registres de compteur par clés de propriété, node
status/nodeinfo, filtrage des échos), le mapping de commandes pour
variateurs/interrupteurs/prises/volets/ventilateurs/thermostats/
serrures (dont la conversion HSV→RGB et le bornage des plages), le
matching flou des noms avec suggestions, les formulations `value`
(listes de mots multilingues, classification par unité, en/ru), le
rappel de scènes via l'API de la passerelle, l'inclusion (admin
uniquement, fenêtre bornée), les routes de config (mot de passe masqué,
write-only), l'échantillonnage + l'agrégation d'historique et la route
de graphique, ainsi que le contrôle des rôles.

## Dépannage

- **`MQTT broker unreachable`** — URL erronée ou mosquitto non démarré :
  `docker compose up -d mosquitto`. Dans le réseau compose, le broker
  est joignable sous `mosquitto:1883` — pas `localhost`.
- **`the gateway did not answer the getNodes API call`** — la passerelle
  MQTT n'est pas activée dans Z-Wave JS UI (Réglages → MQTT) ou son
  préfixe de topics diffère de la base du plugin. Le bouton Tester dit
  exactement quel côté corriger.
- **Test OK mais aucun appareil** — le contrôleur n'a pas encore de
  nœuds inclus ou la liste est ancienne : appuyez sur **Rafraîchir**
  (reconnecte et relance `getNodes`).
- **Un appareil répond « command not available »** — ses valueIds
  n'offrent pas de correspondance inscriptible (p. ex. un pur capteur) :
  l'action `dp` écrit toute propriété brute que la passerelle accepte.
- **Un appareil est hors ligne juste après l'inclusion** — les appareils
  sur pile dorment ; le rapport d'état suit l'état du nœud dans la
  passerelle. Sans aucun topic de statut, le plugin compte les appareils
  comme en ligne.
- **L'inclusion ne trouve pas l'appareil** — la fenêtre est courte :
  appuyez sur le bouton d'appairage tant que la pastille de compte à
  rebours est visible ; les appareils sécurisés (S2) confirment leur clé
  dans le frontend de la passerelle.
- **Scènes vides** — la passerelle n'a pas encore de scènes enregistrées
  (créez-les dans son frontend).
- **Les nouveaux appareils n'apparaissent pas** — la liste des nœuds
  vient de `getNodes` : appuyez sur **Rafraîchir** ou attendez le
  prochain tick de warmup.
