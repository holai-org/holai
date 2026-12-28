# esphome — provisioning d'appareils depuis le navigateur

Introduire du nouveau matériel ESP dans la maison doit être possible
**sans SSH ni ligne de commande** : l'utilisateur construit/flash sa carte
ESP et la connecte comme appareil de première classe — et l'appareil
**signale lui-même à holai**, par HTTP. Le plugin esphome est l'exemple de
référence d'un plugin qui n'est pas du code du core et livre sa propre
page admin.

## Installation

- Sélectionnez le plugin dans l'installateur ; la page admin est
  disponible à `#/pui/esphome` immédiatement.
- Le **service local de compilation** (~+2 Go — le conteneur léger
  `esphome-build`) compile les configs YAML pour le flash direct depuis le
  navigateur :

  ```sh
  docker compose --profile flash up -d
  ```

  L'installateur le propose quand esphome est choisi ; sans lui le bouton
  « Compile & flash » reste désactivé. Alternative pour une installation
  bare-metal : définissez `ESPHOME_CMD` (écran Env variables) sur un CLI
  esphome installé localement (`pip install esphome`).

## Ce que contient le plugin

- **Configurations prédéfinies** — configs YAML prêtes à flasher pour des
  rôles holai populaires (satellite vocal, lampe relay, capteur
  climatique pour l'ESP32 classique et pour l'ESP32-C3). Chaque preset a
  un nom, une description et le code YAML ; les presets sont en lecture
  seule.
- Écran **Bibliothèque de configurations** :
  1. Choisir une configuration prédéfinie (ou personnalisée) — voir le
     code + la description.
  2. **Éditer** — ouvrir une config *prédéfinie* pour l'éditer crée
     toujours une **nouvelle copie** (entrée custom) ; les configs
     *custom* sont éditées sur place.
  3. **Supprimer** des configurations custom (les presets ne peuvent pas
     être supprimés).
  4. **Télécharger** le YAML comme fichier.
  5. **Installer sur un appareil** — voir ci-dessous.
- Les configurations custom sont stockées dans la **db** centrale (ligne
  `plugin-esphome-configs` via `ctx.sqlStore`, survit aux mises à jour du
  plugin), jamais à l'intérieur du dossier du plugin.

## Installer sur un appareil

L'UI du plugin montre une seule voie d'installation par configuration —
tout se passe dans le navigateur depuis le dashboard :

| Bouton | Requis | Comment ça marche |
|--------|-------------|--------------|
| **Compile & flash** (défaut) | le service local de compilation (ou `ESPHOME_CMD`) | Le plugin compile **sur le serveur**, sert les artefacts avec un manifest ESP Web Tools et la page montre l'assistant de flash natif |

web.esphome.io n'est volontairement PAS proposé ici : le service ne peut
pas compiler les configs YAML du plugin — il flashe seulement des fichiers
.bin prêts depuis un dashboard ESPHome externe.

Endpoints de compilation (admin seulement) :
`POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (manifest ESP Web
Tools), `GET .../parts/:file` — les artefacts sont copiés dans le
répertoire data du plugin pour que le navigateur ne parle qu'au core
pendant le flash.

## Télémétrie — les appareils signalent à holai par HTTP

Les appareils flashés (capteurs/actionneurs) envoient leurs relevés
directement au core — pas de broker, pas de service tiers : **holai lit
ses appareils**.

- Le YAML de l'appareil porte un bloc `http_request` qui POST toutes les
  60 s `{"device": "holai-climate", "temperatureC": 21.4, "humidityPercent": 44}`
  vers `POST /api/v1/plugins/esphome/telemetry` (la lampe relay envoie
  `lightOn`, les capteurs climatiques température + humidité).
- L'envoi s'authentifie avec le **jeton d'ingestion** : les appareils l'envoient dans l'en-tête
  `X-Ingest-Token`. Les deux valeurs atterrissent dans `secrets.yaml` à la compilation — `holai_core_url` (l'adresse d'ingestion complète, p. ex.
  `http://192.168.1.10:8080/api/v1/plugins/esphome/telemetry`, déduite automatiquement de l'adresse depuis laquelle le dashboard est ouvert`) et `ingest_token`. L'installateur pré-remplit l'adresse LAN de l'hôte dans `HOLAI_LAN_URL`, pour que la déduction fonctionne aussi quand le dashboard est ouvert depuis le serveur lui-même.
- La route est publique (un appareil ne peut pas se connecter) — sa
  protection est le jeton, comparé en temps constant. Une régénération (↻ dans le dialogue Secrets) invalide les anciens jetons : mettez à jour le
  `secrets.yaml` des appareils.
- holai stocke les dernières valeurs plus les 48 derniers relevés par
  appareil (flotte plafonnée à 32 appareils — un nouvel appareil évince
  celui qui se tait depuis le plus longtemps).
- Le panneau **« Appareils — relevés en direct »** de la page liste
  chaque appareil qui signale avec ses valeurs et un badge « vu »
  (vert = vu dans les 5 dernières min) ; les appareils silencieux une semaine sortent de la liste automatiquement.
- **L'assistant lit les appareils** : le tool esphome a gagné une action
  `readings` — demandez « quelle est la température à holai-climate » et
  l'agent répond à partir des valeurs reçues.
- Les presets climatiques ESP32 classique et ESP32-C3 partagent le même
  flux — choisissez la variante selon votre carte (un `board:` faux
  produit un firmware que l'assistant de flash refuse d'installer sur la
  vraie puce).

## Graphiques — l'historique de chaque relevé

Chaque envoi est stocké comme un échantillon d'historique (environ un an de
rétention) : la page du plugin et le tableau de bord du client dessinent
comment une valeur a évolué dans le temps :

- Sur la **page du plugin**, cliquez sur 📊 à côté d'un appareil : la fenêtre
  graphique montre n'importe quel relevé sur 7 jours / un mois / 3 / 6 /
  12 mois ou des dates libres, avec un intervalle d'agrégation auto ou fixe,
  des infobulles au survol et moyenne/min/max. Le relevé se choisit dans la
  liste déroulante.
- Le **widget du tableau de bord** dessine une courbe par relevé ; ses ⚙
  choisissent la période (24 h / 7 j / 30 j) et les relevés affichés.
- Les échantillons sont les envois eux-mêmes : un appareil qui transmet
  chaque minute donne une résolution à la minute, un appareil en sommeil
  profond un point par cycle (les trous sont réels). L'historique commence
  avec cette nouveauté.

## Sommeil profond pour les appareils sur batterie

Un nœud capteur sur batterie n'a pas besoin d'être en ligne en permanence :
activez **« Économie de batterie — sommeil profond »** dans la boîte de
dialogue des secrets de la configuration, et l'appareil vit un autre cycle —
se réveiller, lire les capteurs, envoyer une fois à holai puis dormir le
nombre de minutes choisi (5 par défaut). Un ESP32 endormi consomme des
microampères au lieu de ~80 mA — la batterie tient des semaines au lieu
d'heures.

- La réécriture se fait **à la compilation** — le YAML de l'éditeur reste
  intact. Les capteurs plus lents que la fenêtre d'éveil (~30 s) sont
  accélérés à 15 s, l'envoi part une fois par réveil et la fenêtre se
  termine toujours par `deep_sleep.enter` (pas de Wi-Fi → l'appareil dort au
  lieu de vider la batterie).
- Le panneau Appareils et le widget restent honnêtes : le voyant d'un
  appareil dormeur reste vert entre ses (normales) pauses de plusieurs
  minutes, et l'assistant mentionne ce rythme au lieu de déclarer l'appareil
  disparu.
- Pas pour tout : le satellite vocal diffuse du son en direct et la lumière
  relais doit rester éveillée pour réagir — la boîte masque l'option et le
  serveur refuse le patch (HTTP 400).
- Le patch durcit aussi le **Wi-Fi pour le cycle de réveil** : il attend
  le réseau jusqu'à 2 minutes (un routeur peut rejeter les premières
  réauthentifications rapides avec `Auth Expired`), règle
  `power_save_mode: none` et `fast_connect` (les détails de connexion
  résident en mémoire RTC — le réveil saute le scan et la sonde ; si la
  connexion rapide échoue, un scan suit quand même) et coupe l'association
  proprement avant de dormir : une coupure silencieuse laisse une entrée
  client périmée au point d'accès et l'authentification suivante est
  refusée.
- **Reflasher** : l'appareil est éveillé ~2 min par cycle — saisissez la
  fenêtre ou maintenez le bouton BOOT en branchant l'USB (fonctionne
  toujours).

L'assistant comprend les **alias** : dans le panneau Appareils, cliquez sur
✏ à côté d'un appareil et ajoutez des alias dans n'importe quelle langue
(p. ex. « котельная » pour boiler-room-temprature). Les questions
mentionnant un alias — déclinaisons comprises — arrivent à l'appareil ; les
commandes d'allumage restent aux outils de commutation. L'alias devient
aussi le nom affiché dans le panneau et sur le widget.

## Widget du tableau de bord du client

Chaque appareil ayant envoyé des relevés apparaît comme une tuile dans le
tableau de bord d'accueil de l'**application cliente holai** : la carte
affiche le nom de l'appareil, un voyant en direct (vert = vu ces 5
dernières minutes), tous les relevés actuels avec leurs unités et une
courbe des ~48 dernières minutes (48 échantillons, un par minute). La tuile apparaît automatiquement sur le tableau de bord dès qu'un
appareil transmet ; si vous l'avez retirée, rajoutez-la depuis
**« Ajouter un widget »** — chaque appareil a sa propre carte. Le bouton ⚙ de la tuile choisit les relevés affichés ;
la langue suit celle de l'application cliente.

## Scope & sécurité

- Le plugin ne parle jamais lui-même à un vrai appareil ; le **navigateur**
  est le flasheur (Web Serial). La seule entrée côté serveur est l'ingestion
  de télémétrie, protégée par le jeton d'ingestion (comparaison en temps
  constant).
- Les routes d'écriture/suppression de config exigent `admin` ; la partie
  tool vocale peut seulement lire (l'agent répond « quelles configs
  d'appareils avons-nous » et lit les relevés reçus).
