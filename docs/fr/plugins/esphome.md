# esphome — provisioning d'appareils depuis le navigateur

Introduire du nouveau matériel ESP dans la maison doit être possible
**sans SSH ni ligne de commande** : l'utilisateur construit/flash sa carte
ESP et la connecte comme appareil de première classe. Le plugin esphome
est l'exemple de référence d'un plugin qui n'est pas du code du core et
livre sa propre page admin.

## Installation

- Sélectionnez le plugin dans l'installateur ; la page admin est
  disponible à `#/pui/esphome` immédiatement.
- Optionnel : le **service local de compilation** (~+2 Go — CLI esphome ou
  le conteneur léger `esphome-build`) :

  ```sh
  docker compose --profile flash up -d
  ```

  ou définissez `ESPHOME_CMD` (écran Env variables) sur un CLI esphome
  installé localement (`pip install esphome`). Sans l'un ni l'autre de
  configurés, le bouton « Compile & flash » s'explique tout seul.

## Ce que contient le plugin

- **Configurations prédéfinies** — configs YAML prêtes à flasher pour des
  rôles holai populaires (satellite vocal, lampe relay, capteur
  climatique). Chaque preset a un nom, une description et le code YAML ;
  les presets sont en lecture seule.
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

L'UI du plugin montre **deux boutons d'installation** par configuration ;
les deux maintiennent « actions utilisateur minimales » — tout se passe
dans le navigateur depuis le dashboard :

| Bouton | Requis | Comment ça marche |
|--------|-------------|--------------|
| **Install via ESPHome Web** (défaut) | rien (navigateur + internet) | Ouvre le service de flash hébergé web.esphome.io — connectez l'appareil en USB, Web Serial le flashe |
| **Compile & flash** (optionnel) | un compilateur configuré par variables d'env | Le plugin compile **sur le serveur**, sert les artefacts avec un manifest ESP Web Tools et la page montre l'assistant de flash natif |

Le backend de compilation directe est volontairement optionnel (la
chaîne d'outils esphome est un téléchargement de ~2 Go peu régulier).

Endpoints de compilation (admin seulement) :
`POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (manifest ESP Web
Tools), `GET .../parts/:file` — les artefacts sont copiés dans le
répertoire data du plugin pour que le navigateur ne parle qu'au core
pendant le flash.

## Scope & sécurité

- Le plugin ne parle jamais lui-même à un vrai appareil ; le **navigateur**
  est le flasheur (Web Serial). Aucune opération dangereuse depuis le côté
  serveur.
- Les routes d'écriture/suppression de config exigent `admin` ; la partie
  tool vocale peut seulement lire (l'agent peut répondre « quelles
  configs d'appareils avons-nous »).
