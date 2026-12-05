# Marketplace de plugins (npm)

Les plugins se distribuent comme des paquets npm ordinaires ; la
découverte, l'installation et les mises à jour passent par le registre
public npm — aucune infrastructure de paquets personnalisée n'est
nécessaire. Le contrat tourné vers les développeurs (manifest, ctx,
routes, UI) est [plugins-api.md](plugins-api.md) ; cette page couvre la
distribution et le cycle de vie. Le contrat tourné vers les développeurs
(manifest, ctx, routes, UI) est [plugins-api.md](plugins-api.md).

## Conventions de paquet

- **Nommage** : les plugins officiels utilisent le scope npm contrôlé par l'organisation
  `@holai-org/plugin-<name>` ; les plugins communautaires utilisent
  `holai-plugin-<name>`. Les deux doivent inclure
  `"keywords": ["holai-plugin"]` dans `package.json` pour être
  découvrables par la recherche.
- **Contenu** : le paquet est exactement le dossier du plugin —
  `manifest.json`, `index.js`, `migrations/` optionnel, `ui/`. Le
  `version` du paquet npm doit correspondre au `version` de
  `manifest.json` (appliqué pendant la validation). Le code du module ne
  fait jamais de `require()` des internes du core — tout ce que le
  runtime offre passe par l'API hôte du plugin `ctx`
  ([plugins-api.md](plugins-api.md)) ; les dépendances npm propres sont
  listées dans le `package.json` du paquet et installées avec le paquet.
- **Fichier lock** : `server/plugins/plugins.lock.json` enregistre chaque
  paquet installé : nom, version résolue, URL source, checksum, date
  d'installation — l'équivalent plugin de `package-lock.json`. Le
  rollback lit ses entrées précédentes dedans.

## Découverte

Le dashboard interroge le registre npm à travers le core (le navigateur ne
parle jamais directement à internet) :

```text
Marketplace search box → GET /api/v1/registry/search?q=light
    → core calls https://registry.npmjs.org/-/v1/search?text=keywords:holai-plugin+light
    → normalized results
```

Chaque carte de résultat montre : nom du paquet, description, dernière
version, auteur/éditeur, téléchargements hebdomadaires, date de dernière
publication, lien du dépôt — et un **aperçu des permissions** (les scopes
que le plugin déclare), récupéré depuis les métadonnées du paquet avant
toute installation.

## Flux d'installation & de mise à jour

Install et update réutilisent le cycle de vie décalé — npm n'est qu'une
source de plus qui alimente `.staging` :

1. **Fetch** — le core exécute `npm pack <pkg>@<version>` (tarball dans
   `.staging/`, jamais d'installation globale).
2. **Verify & validate** — checksum contre le fichier lock / le champ
   d'intégrité du registre, vérification du schéma du manifest, contrôle
   de synchronisation de version.
3. **Invite de permissions** — la première installation montre les scopes
   demandés pour approbation admin ; pour les mises à jour, un **diff de
   permissions** est montré si la nouvelle version demande plus de
   scopes.
4. **Migrate → swap → health check** — identique à une mise à jour
   locale ; l'ancienne version atterrit dans `.versions/`.
5. **Enregistrement** — le tool devient disponible pour l'Agent (filtré
   par rôle) ; le fichier lock est mis à jour.

**Vérifications des mises à jour et notifications** : un job périodique
(toutes les 6 h ; les mêmes données à la demande via
`GET /api/v1/plugins/updates`) compare les versions lockées aux dernières
versions du registre et publie un événement `update.available` par
nouvelle version — UNE fois par version, pour que les téléphones et le
dashboard soient prévenus sans spam. Rien ne s'installe automatiquement :
l'utilisateur ouvre la marketplace et clique lui-même sur **Mettre à
jour** ; le flux staged (avec sa boîte d'approbation des scopes) tourne
comme d'habitude. Politique semver : les mises à jour `PATCH`/`MINOR` sont
proposées en un clic ; les `MAJOR` portent un badge et exigent une
confirmation explicite.

**Plugins fournis** (embarqués dans l'image du noyau) n'ont pas de paquet
npm : ils n'apparaissent jamais dans la liste des mises à jour et se
mettent à jour avec le noyau — l'écran Plugins les marque comme fournis,
et « Revenir en arrière » n'apparaît que lorsqu'une version précédente est
réellement stockée.

## Vérification des plugins et confiance

npm est ouvert — n'importe qui peut publier un paquet `holai-plugin-*`. La
maison doit savoir distinguer la distribution contrôlée de tout le reste :

| niveau | signification | porte |
|---|---|---|
| **officiel** | le paquet vit dans le **scope npm contrôlé par l'organisation** `@holai-org/…` — seuls les membres de holai-org avec des droits de publication peuvent y déposer quelque chose ; l'organisation contrôle donc ce qui est distribué sous son nom | installation normale (boîte d'approbation des scopes comme toujours) |
| **approuvé** | un paquet communautaire que l'organisation a examiné et ajouté à la liste curatée `approved-plugins.json` du dépôt `holai-org/holai` (récupérée avec un cache de 24 h ; flux injoignable = NON approuvé — défaut honnête) | installation normale |
| **non vérifié** | tout le reste | l'installation (et la première mise à jour) exige une reconnaissance explicite **« j'installe à mes propres risques »** (`acknowledgeRisk=true`) ; la reconnaissance est gardée dans le lock, les mises à jour suivantes du même paquet ne redemandent pas — mais chaque mise à jour passe quand même par le flux staged complet avec son diff de permissions |

Le dashboard badge chaque résultat de recherche et chaque ligne de mise à
jour (officiel / approuvé / non vérifié), et le flux non vérifié montre une
boîte expliquant exactement pourquoi le paquet n'est pas fiable et quel
accès il gagnerait. Chaque entrée d'audit d'installation/mise à jour garde
le niveau de confiance du paquet et si le risque a été reconnu. Réglages
pour les forks : `HOLO_OFFICIAL_SCOPE`, `HOLO_APPROVED_URL`.

## Gestion des versions & migrations

Chaque `manifest.json` porte un champ `version` (semver). Les plugins
possèdent leur état persistant (config, caches, correspondances
d'appareils) dans `ctx.dataDir` ; les changements de format entre
versions se livrent comme des scripts `migrations/` numérotés avec
`up(state)` / `down(state)` :

```javascript
// migrations/002_add_schedules.js
module.exports = {
  up(state)   { state.schedules = []; return state; },
  down(state) { delete state.schedules; return state; }
};
```

- Le Plugin Manager suit les numéros de migrations appliquées dans
  `.plugin-state.json` et n'exécute que les en attente, dans l'ordre,
  avant l'activation.
- Si une migration échoue, la mise à jour est abandonnée, `down` est
  appliqué aux étapes déjà migrées, et la version précédente du plugin
  reste active — la maison connectée ne se retrouve jamais avec un plugin
  à moitié migré.
- Les migrations `down` rendent le rollback sûr même après des
  changements de données.

### Cycle de vie signé du swap (décalé, jamais en place)

1. **Stage** — la nouvelle version est téléchargée/dépaquetée dans
   `plugins/.staging/<name>/` pendant que l'ancienne version continue de
   tourner.
2. **Validate** — vérification du schéma du manifest ; diff statique des
   permissions : si la nouvelle version demande *plus* de scopes qu'avant,
   la mise à jour exige une approbation admin explicite (l'escalade de
   permissions ne passe jamais en silence).
3. **Migrate** — les migrations en attente s'exécutent sur une sauvegarde
   de l'état du plugin.
4. **Swap** — renommage atomique : dossier courant →
   `plugins/.versions/<name>/<old-version>/`, staging → actif. Le Plugin
   Manager recharge à chaud l'instance et réenregistre le schéma du tool
   sans redémarrer le serveur.
5. **Health check** — un hook `health()` optionnel dans `index.js` est
   appelé ; s'il échoue dans les N secondes, rollback automatique vers la
   version précédente.

```text
staging → validate → migrate → atomic swap → health check
              ↓ (any failure)              ↓ (unhealthy)
              ←←←←←←← rollback ←←←←←←←←←←←←
```

## Les correctifs locaux battent les paquets npm (flux développeur)

Deux choses doivent fonctionner EN MÊME TEMPS dans une instance :
le **développement** (un auteur de plugin écrit/teste directement dans le
dossier `plugins/` et publie ce dossier exact sur npm quand c'est prêt) et
le **patching** (un admin modifie à la main un plugin packagé pour corriger
un bug avant que le mainteneur ne le livre).

Donc : **le dossier du plugin sur disque a une priorité supérieure à tout
paquet npm.** Les mécaniques de la marketplace enregistrent, au
moment de l'install/update, les checksums de chaque fichier que le PAQUET
possède (`manifest.json`, `index.js`, `package.json`, `migrations/*`) dans
`plugins.lock.json` :

- un « check updates / apply-update » exécute d'abord la vérification de
  correctifs ; quand les fichiers actifs ne correspondent plus aux
  checksums du lock, la mise à jour est refusée (HTTP 409, en nommant les
  fichiers modifiés) — le patch de l'utilisateur n'est jamais perdu en
  silence ;
- l'écrasement volontaire est une décision admin explicite : répétez
  l'appel avec `force: true` (publié comme événement `patch.discard`) ;
- un dossier qui n'est jamais venu de npm n'a pas de checksums dans le
  lock et n'est jamais affecté du tout.

C'est pourquoi le développement local et la distribution publiée sur npm
coexistent : développez dans `plugins/`, publiez sur npm, continuez à
patcher localement — les mises à jour ne perdent jamais votre travail en
silence.

## La sélection de plugins survit aux redémarrages

Activé/désactivé fait partie de l'installation, pas de la durée de vie
d'un processus : le PluginManager le garde dans le magasin db
(« entrée absente = activé »), écrit par les routes enable/disable. Les
redémarrages, les rebuilds de conteneurs et le mode repair de
l'installateur préservent donc quels plugins la maison utilise réellement ;
le défaut à l'installation neuve suit l'installateur — il n'active que
les plugins choisis, tout le reste reste désactivé (entrées `false`
explicites).

## CLI optionnel (serveurs headless)

Parle à la même API avec un token admin (croquis de format) :

```text
holai plugin list --outdated
holai plugin install @holai-org/plugin-light
holai plugin update --all
holai plugin rollback manage_light
```

## Écran du dashboard

L'écran **Marketplace** a deux onglets :

- **Browse** — boîte de recherche + cartes de résultats ; badge
  « Installed » sur les paquets présents ; l'installation ouvre une boîte
  de dialogue avec l'aperçu des permissions et la version cible.
- **Updates** — mises à jour en attente avec version ancienne → nouvelle,
  lien du changelog, et diff de permissions ; un clic pour
  `PATCH`/`MINOR`, boîte de confirmation pour `MAJOR`. Montre l'étape de
  chaque mise à jour (migrate → swap → health check) sous forme de barre
  de progression, comme l'écran Plugins.
