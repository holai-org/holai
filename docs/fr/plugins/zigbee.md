# zigbee — appareils Zigbee via Zigbee2MQTT

Le plugin `zigbee` relie à holai les **appareils Zigbee** (lumières,
prises, interrupteurs muraux, volets, ventilateurs, thermostats, serrures,
sirènes et tous les capteurs que Zigbee2MQTT connaît). Le cerveau de
l'intégration est **[Zigbee2MQTT](https://www.zigbee2mqtt.io)** : il parle
au coordinateur USB et publie tout sur un **broker MQTT** ; le plugin
communique avec ce broker via l'API de topics officielle
(`zigbee2mqtt/<nom>/set`, `bridge/devices`, `bridge/info`,
`bridge/request/…`). Il embarque : un cache d'appareils alimenté par les
annonces retained du pont, l'état en direct par souscription, un mappeur
de commandes, les scènes de groupe, la gestion de la fenêtre d'appairage
et un historique de 5 minutes.

| | |
|---|---|
| Tool | `zigbee` (rôle kid ; scopes `devices:zigbee:read` / `devices:zigbee:write`) |
| Dashboard | Grille d'appareils avec interrupteurs/curseurs/capteurs, renommage, bouton « ouvrir le réseau », groupes-scènes, graphiques d'historique |
| Réglages | URL du broker MQTT, topic de base, utilisateur/mot de passe |
| État | lignes de la base `plugin-zigbee-*` — aucun fichier sur le disque |
| Services externes | un **broker MQTT** (sidecar mosquitto fourni) + **Zigbee2MQTT** (sidecar, exige le coordinateur USB) — dégradent avec des pistes si absents |

## Fonctionnement

- **Config : `url` / `base` / `username` / `password`** dans
  `ctx.sqlStore` ; les variables `ZIGBEE_MQTT_URL`, `ZIGBEE_MQTT_BASE`,
  `ZIGBEE_MQTT_USERNAME`, `ZIGBEE_MQTT_PASSWORD` servent de défauts (la
  base gagne). Par défaut `mqtt://mosquitto:1883` (le sidecar fourni),
  topic de base `zigbee2mqtt`.
- **Une connexion MQTT** abonnée à `<base>/#`. Les annonces retained
  remplissent les caches : `bridge/devices` (la liste avec les exposes),
  `bridge/groups` (groupes + scènes), `bridge/info` (version, état
  d'appairage). L'état en direct arrive sur `<base>/<nom>` (et
  `<base>/<nom>/availability`), si bien les lectures ne vont jamais sur
  le réseau et la voix répond instantanément.
- **Contrôle** publie un JSON sur `<base>/<nom>/set` : `{"state":"ON"}`,
  `{"brightness":180}`, `{"color_temp":370}`, `{"color":{"x":…,"y":…}}`
  (convertis depuis le HSV prononcé), `{"position":60}`,
  `{"fan_mode":"medium"}`, `{"current_heating_setpoint":21.5}`,
  `{"state":"LOCK"}`. Les appareils multicanal acceptent des clés du type
  `state_l2` par prise. Après la publication, le plugin attend (jusqu'à
  ~3 s) l'écho sur le topic d'état.
- **Ajout d'appareils** : `permit` ouvre le réseau pendant 10–254 s
  (`bridge/request/permit_join`) ; la page du plugin affiche un bouton
  avec compte à rebours. L'appairage lui-même se fait dans l'interface
  Z2M ou au bouton de l'appareil.
- **Cycle** : toutes les 60 s vérification de connexion
  (auto-reconnexion), toutes les 5 min échantillonnage de l'historique,
  purge après 370 jours. Les changements sont publiés en `zigbee.device`
  sur le bus d'événements.

## Mise en route

1. **Installez le plugin** (dossier `server/plugins/zigbee/` ; redémarrez
   le noyau). Le sidecar compose fourni embarque **mosquitto +
   zigbee2mqtt** (l'installateur le fusionne à la pile). Zigbee2MQTT a
   besoin du **coordinateur USB** : ajustez le mapping `devices:` du
   sidecar (chemin `/dev/serial/by-id/…` de votre clé — voir « Supported
   adapters » dans la doc Z2M) et lancez :
   `docker compose up -d mosquitto zigbee2mqtt`.
2. **Appairez les appareils** dans l'interface Z2M (Permit join → bouton
   de l'appareil) et nommez-les par pièce (« kitchen light »).
3. **Configurez le plugin** sur sa page : URL du broker (dans le réseau
   compose la valeur par défaut convient), topic de base, identifiants le
   cas échéant ; appuyez sur **Tester**.
4. Sans broker joignable, tout se dégrade en conseils précis.

Zigbee2MQTT ailleurs (Raspberry Pi, add-on Home Assistant) convient tout
autant — le plugin n'a besoin que de l'URL du broker et du topic de base.

## Voix / agent

Tool `zigbee` (rôle kid ; scopes `devices:zigbee:read` / `devices:zigbee:write`) : `devices` (liste, `query`
optionnelle), `value` (relevés d'un appareil — « quelle température dans
la cuisine ? », en unités réelles : °C, %, lx, hPa, V/A/W/kWh — Z2M
fournit des unités réelles), `control` (`on/off/toggle/brightness/
color_temp/color/position/speed/temp/mode/lock/unlock/open/close`),
`status`, `scenes`, `trigger` (scène de groupe), `permit` (ouvrir le
réseau, admin seul), `dp` (propriété brute, admin seul). Recherche floue
des noms (cyrillique inclus) avec suggestion des plus proches en erreur.

## Routes (backend de la page)

`GET/PUT/DELETE /config` (admin), `GET /test`, `GET /devices`,
`GET /device/:id`, `GET /device/:id/history?from=&to=&bucket=&code=`,
`POST /control`, `PUT /device/:id/name` (alias local), `POST /refresh`,
`POST /permit` (admin), `GET /groups`, `POST /trigger` — tout sous
`/api/v1/plugins/zigbee/…`.

## Tests

`node tests/zigbee.js` — entièrement hors ligne contre un **faux client
MQTT** : routage des topics, mapping des commandes (lumières/prises/
volets/ventilateurs/thémostats/serrures, dont HSV→xy et mireds),
recherche floue, formulations de `value` (ru/en), scènes, permit, routes
de config, historique + agrégation, rôles.

## En cas de souci

- **`MQTT broker unreachable`** — URL erronée ou mosquitto arrêté
  (`docker compose up -d mosquitto`) ; dans le réseau compose le broker
  s'appelle `mosquitto:1883`, pas `localhost`.
- **Test OK mais aucun appareil** — Z2M ne tourne pas ou publie sous un
  autre topic de base : comparez `mqtt.base_topic` dans sa config.
- **« Commande non disponible »** — les exposes de l'appareil ne
  connaissent pas cette propriété (ex. pur capteur) : écrivez la
  propriété brute via `dp`.
- **Les nouveaux appareils n'apparaissent pas** — la liste vient des
  annonces retained : appuyez sur « Rafraîchir » (reconnexion) ou
  attendez le prochain tick du warmup.
- **Scènes vides** — les groupes Z2M n'ont pas encore de scènes (elles
  se créent dans l'interface Z2M ou via des télécommandes appairées).
