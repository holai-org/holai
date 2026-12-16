# mqtt — appareils via le broker MQTT

Un plugin pré-construit qui connecte à holai des **appareils MQTT
génériques** (lampes, prises, volets, ventilateurs, thermostats,
serrures, capteurs et compteurs DIY dont le firmware parle déjà MQTT).
Aucune passerelle intermédiaire : le plugin est lui-même le client
MQTT — il s'abonne à tout le broker, conserve l'état en direct des
appareils enregistrés dans son **registre d'appareils**, traduit les
commandes vocales en payloads publiés et découvre au passage les
nouveaux topics d'appareils. Il embarque un mappeur de commandes avec
des mesures en unités réelles, le suivi de disponibilité, le sondage
d'état et un échantillonnage d'historique toutes les 5 minutes.

| | |
|---|---|
| Outil | `mqtt` (rôle `kid` ; scopes `devices:mqtt:read` / `devices:mqtt:write`) |
| Dashboard | Éditeur du registre, panneau des topics découverts, grille d'appareils avec interrupteurs/curseurs/capteurs, renommage, graphiques d'historique, widgets runtime |
| Réglages | URL du broker MQTT, utilisateur/mot de passe |
| État | lignes db `plugin-mqtt-*` (`config`, `devices`, `aliases`, `hist-…`) — aucun fichier sur disque |
| Services externes | Un **broker MQTT** (le plugin fournit un sidecar `mosquitto`) — dégrade avec des indications quand il est absent |

## Une maison, un broker

C'est une **intégration à l'échelle de la maison** : chaque appareil
enregistré est visible de quiconque passe le contrôle rôle/scope de
l'outil. Les noms d'appareils sont ceux que vous avez donnés dans le
registre (le bouton renommer stocke un alias local sur lequel l'assistant
vocal s'apparie, sans toucher au broker).

## Comment ça marche

- **Un registre au lieu d'une passerelle.** Un broker nu n'annonce
  rien ; la liste d'appareils vit donc dans la db
  (`plugin-mqtt-devices`). Chaque entrée décrit un appareil :
  - `name` — comme vous et l'assistant l'appelez ;
  - `stateTopic` — où l'appareil publie son état (obligatoire) ;
  - `commandTopic` — où les commandes sont publiées (facultatif — un
    capteur en lecture seule n'en a pas besoin) ;
  - `availTopic` — topic de disponibilité facultatif
    (`online`/`offline`, en clair ou `{"state":…}`) ;
  - `format` — `json` (par défaut ; un `true`/`false`/nombre nu
    fonctionne aussi et se pose sur la clé d'état) ou `plain`
    (texte/nombre) ;
  - `keys` — surcharge des clés JSON (`state`, `brightness`,
    `position`, `color`, `color_temp`, `setpoint` — par défaut les
    noms simples ; le setpoint vaut par défaut `target_temperature`) ;
  - `onPayload` / `offPayload` — payloads ON/OFF personnalisés pour
    les appareils `plain` (par défaut `ON`/`OFF`) ;
  - `brightnessMax` — l'échelle de luminosité de l'appareil (255 par
    défaut ; mettre 100 pour les appareils en pourcentage) ;
  - `colorTempRange` — plage de mireds facultative `[min, max]`
    (153–500 par défaut quand les valeurs vues sont des mireds ;
    sinon le pourcentage passe tel quel).
- **Une connexion MQTT** s'abonne à `#` (les entrailles du broker
  `$SYS…` sont ignorées). Chaque message sur le topic d'état d'un
  appareil enregistré est analysé et fusionné dans l'état en direct en
  mémoire — les lectures ne touchent jamais le réseau et les réponses
  vocales restent instantanées. La liste d'appareils vient du registre
  et survit à un broker tombé.
- **Le contrôle** publie sur le topic de commande de l'appareil. Les
  valeurs ON/OFF se déduisent du dernier état vu (`ON`/`OFF`,
  booléens, `1`/`0`) ; la luminosité traduit le pourcentage parlé sur
  l'échelle de l'appareil, la température de couleur sur les mireds
  (ou en pourcentage pour les appareils en pourcentage), la couleur est
  publiée en `{h,s,v}`, les volets prennent `position`, le setpoint du
  thermostat est arrondi au demi-degré et borné à 5–40 °C. Après la
  publication, le plugin attend (jusqu'à ~2 s) que le topic d'état
  reflète le changement. Un appareil qui n'a jamais rapporté d'état ne
  promet aucune commande (honnête) ; l'action `publish` (admin) écrit
  n'importe quel topic/payload pour tout ce que le mappeur ignore.
- **Disponibilité** : les appareils avec un `availTopic` montrent leur
  vrai état en ligne ; les autres comptent comme en ligne (le plugin
  n'invente jamais un « hors ligne »).
- **Découverte** : tout topic non enregistré dont le payload JSON
  porte des clés d'appareil reconnaissables (`state`, `brightness`,
  `position`, `color`, `color_temp`, `temperature`, `humidity`,
  `battery`, `power`, `energy`, `voltage`, `current`, `illuminance`,
  `pressure`, `contact`, `motion`, …) atterrit dans un tampon de
  découverte (les 50 derniers topics) avec un payload d'exemple, un nom
  et un topic de commande suggérés. Il alimente le panneau « Topics
  découverts » de la page du plugin et l'action `learn` (admin).
- **Boucle de rafraîchissement** : toutes les 60 s le plugin garde la
  connexion MQTT vivante (le client se reconnecte seul) ; toutes les
  5 minutes les mesures numériques fraîches de tous les appareils sont
  échantillonnées dans l'historique ; purge quotidienne après 370
  jours. Tout ce que holai change publie `mqtt.device` sur le bus
  d'événements.

## Mise en route

1. **Installez le plugin** (dossier `server/plugins/mqtt/` ; redémarrez
   le core pour que le chargeur le prenne). Le plugin fournit un
   fichier compose sidecar optionnel (`docker-compose.yml`) avec
   **mosquitto** ; l'installateur le fusionne dans la pile. Si la pile
   fait déjà tourner un broker comme service `mosquitto`, les
   définitions fusionnent — n'en gardez qu'une. Au besoin :
   `docker compose up -d mosquitto`.
2. **Pointez vos appareils vers le broker** (réglages de leur
   firmware) et faites publier leur état JSON sur un topic d'état.
3. **Enregistrez les appareils** : surveillez le panneau « Topics
   découverts » de la page du plugin — **Ajouter** ouvre l'éditeur
   prérempli (nom et topic de commande suggérés), ajustez, enregistrez.
   Ou **Ajouter un appareil** et remplissez les topics à la main.
4. **Configurez le plugin** sur sa page : URL du broker (dans le réseau
   compose la valeur par défaut `mqtt://mosquitto:1883` est déjà la
   bonne) et identifiants facultatifs ; appuyez sur **Tester**.
5. Sans broker joignable, la liste d'appareils se charge quand même
   depuis le registre ; seuls contrôle/publication exigent la
   connexion et répondent sinon avec des indications exploitables.

Un broker ailleurs (Raspberry Pi, NAS, …) convient tout autant — le
plugin n'a besoin que de l'URL et des identifiants.

## Page d'administration (`#/pui/mqtt`)

- **Connexion** — URL du broker, utilisateur/mot de passe (mot de passe
  en écriture seule), **Tester** (se connecte et compte les appareils
  du registre), **Supprimer** (le registre est conservé).
- **Topics découverts** — chaque topic non enregistré qui ressemble à
  un état d'appareil, avec son dernier payload et un bouton **Ajouter**
  qui ouvre l'éditeur prérempli ; boutons rafraîchir et vider.
- **Appareils** — une grille de cartes (champ filtre + « afficher hors
  ligne ») : un vrai interrupteur pour chaque appareil commutable, des
  curseurs de luminosité et de température de couleur, la position de
  volet + ouvrir/fermer, verrouiller/déverrouiller, thermostat ±1°, les
  mesures en direct (température, humidité, puissance, énergie,
  éclairement, pression, batterie, …) en lignes de carte, une vue de
  détail des propriétés et un rafraîchissement global ; auto-refresh
  toutes les 15 s. Un clic sur le nom renomme l'appareil (✓ enregistre
  l'alias, ✕/Esc annule ; vide remet le nom du registre). Le bouton ✎
  ouvre l'**éditeur d'appareil** (topics, format de payload, payloads,
  échelles), ✕ retire l'appareil du registre. L'icône graphique d'une
  carte ouvre l'**historique** (ci-dessous).

## Historique et graphiques

Toutes les **5 minutes** le plugin échantillonne les propriétés
numériques fraîches de chaque appareil dans la db centrale — une ligne
de store par appareil et par jour, purgée après **370 jours** (un an de
graphiques). L'icône graphique d'une carte ouvre un modal pour cet
appareil : n'importe quelle propriété numérique en série, des périodes
prédéfinies (7 j / 30 j / 3 / 6 / 12 mois) ou une plage personnalisée,
bucketing auto ou fixe. Pour `power` le graphique intègre les buckets en
énergie (total de période en `kWh`, ligne cumulée en pointillés) ; pour
les compteurs (`energy`, déjà en kWh) il additionne les deltas en
tolérant les remises à zéro ; pour les capteurs simples il montre la
série moyennée avec min/moy/max.

Route d'historique : `GET /device/:id/history?from=&to=&bucket=&code=`.

## L'outil `mqtt`

`POST /api/v1/tools/mqtt` (rôles `user+` ; les invités ne peuvent pas
s'en servir — comme dans les autres scopes d'appareils de holai, les
tokens kid exigent l'attribution de scope par l'admin) :

| action | arguments | effet |
|---|---|---|
| `devices` | `query` facultatif | le registre avec type, état en ligne, dernier statut et commandes prises en charge (filtré par nom) |
| `value` | `device`, `reading` facultatif (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | lit les mesures d'un appareil et répond en mots simples — « quelle est la température dans la cuisine ? » ; les valeurs sont dites en unités réelles (°C/%, lx, hPa, V/A/W/kWh — les appareils rapportent des unités réelles, sans mise à l'échelle) |
| `control` | `device`, `command`, `value` facultatif | commute un appareil par nom (appariement flou) : `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, volets), `temp` (°C, thermostat), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | détail complet, topics, format de payload et correspondance de clés inclus |
| `learn` | — | le tampon de découverte : topics non enregistrés qui ressemblent à un état d'appareil (admin seulement) |
| `publish` | `topic`, `payload` | publication brute pour tout ce que le mappeur ignore — payloads propres au firmware, commandes de redémarrage, … (admin seulement ; les textes qui ressemblent à des booléens/nombres sont convertis) |

Le déroulé type de l'agent : `devices {query:"chambre"}` → `control
{device:"lumière chambre", command:"off"}`. Les noms ambigus renvoient
les plus proches dans l'erreur pour que la question de suivi vocale
fonctionne. Pour les mesures, `value {device:"cuisine"}` suffit — le
texte de la réponse est ce que l'assistant prononce.

## Routes (backend de la page du plugin)

| Méthode/Chemin | Rôle | Effet |
|---|---|---|
| `GET /api/v1/plugins/mqtt/config` | admin | config masquée + état de connexion + compteurs |
| `PUT /api/v1/plugins/mqtt/config` | admin | enregistrer `{url, username, password}` — `password` vide conserve celui enregistré ; reconnecte |
| `DELETE /api/v1/plugins/mqtt/config` | admin | retirer la connexion enregistrée (le registre survit) |
| `GET /api/v1/plugins/mqtt/test` | admin | sonde de connexion |
| `GET /api/v1/plugins/mqtt/discover` | admin | le tampon de découverte |
| `DELETE /api/v1/plugins/mqtt/discover` | admin | vider le tampon |
| `GET /api/v1/plugins/mqtt/devices` | user | registre avec dernier statut |
| `POST /api/v1/plugins/mqtt/device` | admin | ajouter une définition d'appareil (validée) |
| `PUT /api/v1/plugins/mqtt/device/:id` | admin | modifier la définition |
| `DELETE /api/v1/plugins/mqtt/device/:id` | admin | la retirer du registre |
| `GET /api/v1/plugins/mqtt/device/:id` | user | détail, topics et définition brute inclus |
| `GET /api/v1/plugins/mqtt/device/:id/history` | user | séries pour graphiques |
| `POST /api/v1/plugins/mqtt/control` | user | contrôle `{device, command, value?}` |
| `PUT /api/v1/plugins/mqtt/device/:id/name` | user | définir/supprimer l'alias local |
| `POST /api/v1/plugins/mqtt/refresh` | user | reconnecter le client MQTT |
| `POST /api/v1/plugins/mqtt/publish` | admin | publication brute `{topic, payload}` |

## Tests

`server/tests/mqtt.js` tourne entièrement hors ligne contre un **faux
client MQTT** (`node tests/mqtt.js`) : il vérifie le CRUD et la
validation du registre, le routage des topics (fusion d'état, scalaires
nus, payloads plain, disponibilité, exclusion des échos et topics de
commande, filtre `$SYS`), le tampon de découverte et ses suggestions, le
mapping des commandes pour lampes/prises/booléens/volets/thermostats/
serrures (inférence d'échelle, mireds vs pourcentage, payloads HSV
inclus), l'appariement flou des noms avec suggestions, la diction des
mesures `value` (listes de mots multilingues, en/ru), l'action brute
`publish`, les routes de configuration (mot de passe masqué, écriture
seule), l'échantillonnage et l'agrégation d'historique + la route de
graphique, et le contrôle des rôles.

## Dépannage

- **`MQTT broker unreachable`** — URL erronée ou mosquitto non démarré :
  `docker compose up -d mosquitto`. Dans le réseau compose le broker se
  nomme `mosquitto:1883` — pas `localhost`.
- **Rien dans Topics découverts** — le payload doit être un objet JSON
  avec au moins une clé d'appareil reconnue (valeurs de debug,
  battements d'applications et entrailles `$SYS` ignorées) ; enregistrez
  l'appareil à la main via **Ajouter un appareil**.
- **Un appareil répond « not reported state yet »** — les appareils JSON
  tirent leurs valeurs ON/OFF du dernier état vu : attendez le premier
  message d'état (ou envoyez-en un) avant de commander.
- **Un appareil répond « command not available »** — son état n'a
  jamais montré cette capacité (ex. un pur capteur) : l'action
  `publish` écrit tout topic/payload accepté par l'appareil.
- **La luminosité déborde** — l'appareil utilise probablement une
  échelle en pourcentage : mettez `brightnessMax: 100` dans l'éditeur.
- **L'appareil paraît hors ligne alors qu'il marche** — le topic de
  disponibilité configuré n'est pas alimenté (ou ne dit pas
  `online`/`true`) ; effacez le champ dans l'éditeur.
- **La liste d'appareils est vide après un redémarrage** — le registre
  vit dans la db et survit aux redémarrages ; si la ligne a disparu,
  rajoutez les appareils (le tampon de découverte aide).
