# Développer des plugins holai (contrat d'API)

Un plugin holai est **un dossier avec `manifest.json` + `index.js`** où
`index.js` exporte un objet avec `execute(...)` (le Tool que l'agent IA
appelle), optionnellement `routes(...)` (API HTTP admin) plus
`ui/index.html` (son propre écran admin). Un plugin = UN tool : le nom du
plugin EST le nom du tool et la surface des arguments est commutée avec un
enum `action` à l'intérieur de `execute`.

Vous développez dans le dossier `server/plugins/<name>/` de votre
instance, testez en direct, et — quand c'est prêt — publiez le dossier
exact comme paquet npm ; à partir de là, les utilisateurs l'installent
depuis la marketplace du dashboard par recherche par mot-clé
([marketplace.md](marketplace.md)).

## 1. Organisation du dossier

```text
my-plugin/
├── manifest.json      # the tool schema the AI sees + permissions + UI entry
├── index.js           # module.exports = { execute(args, ctx), routes?(ctx), health?() }
├── ui/index.html      # optional: own admin screen (iframe page)
├── ui/i18n/*.json     # optional: translations for the admin page (see §6)
├── migrations/        # optional: data-dir migrations for updates
└── package.json       # for npm publishing (version must equal manifest version)
```

## 2. manifest.json

```json
{
  "name": "my_plugin",
  "version": "1.0.0",
  "description": "What the tool does — the agent chooses it by this text, so
                  write it for the AI, not for humans.",
  "parameters": {
    "type": "object",
    "properties": {
      "action": {
        "type": "string",
        "enum": ["list", "run"],
        "description": "'list' shows ..., 'run' starts ..."
      }
    },
    "required": ["action"]
  },
  "ui": { "title": "My plugin", "entry": "ui/index.html" },
  "permissions": {
    "scopes": ["devices:lights:write"],
    "minRole": "user"
  },
  "events": [
    { "type": "my_plugin.washed", "label": "the car wash finished",
      "fields": ["car", { "path": "bay", "label": "wash bay number", "values": [1, 2] },
                 { "path": "car", "valuesFrom": { "tool": "my_plugin", "args": { "action": "list" }, "list": "data.cars", "pick": "plate" } }] }
  ]
}
```

Règles appliquées par le core : nom de dossier == `name` ; version du
paquet npm == `version` du manifest ; la première installation et chaque
**nouveau scope** demandent l'approbation de l'admin
([marketplace.md](marketplace.md)). `minRole` s'applique aux appels du
tool pour chaque utilisateur.

Le champ facultatif `"events"` declare les evenements du bus que publie
votre plugin (`ctx.publish` — voir le tableau ctx plus bas) : un tableau de
chaines "type" ou d'objets {type, label} (le label est une breve note en
anglais, comme les titres de widgets). Chaque entree peut aussi porter
`fields` — les chemins du payload qui valent la peine d'etre matches, comme
chaines "path" ou objets {path, label}. Un champ peut aussi suggerer SUR
QUOI matcher : des `values` statiques (booleens/enumerations) ou un
pointeur `valuesFrom` vers votre propre tool de liste read-only —
{tool, args?, list?, pick?} — ainsi l'editeur propose des noms VIVANTS
(noms de scenarios, de cameras, de modeles), pas des devinettes. Le core
les liste dans `GET /api/v1/plugins`, et l'editeur de scenarios pre-remplit
a partir de ces declarations plus le trafic recent du bus les trois
autocompletions — le champ **Event type**, les chemins de match de payload
et leurs valeurs — ainsi un utilisateur peut cabler "votre evenement ->
une action" sans lire votre code. Nommez les types d'evenements
`<plugin>.<quoi>` (`cameras.detect`, `orbit.location`) et gardez des
payloads plats et documentes sur la page du plugin.

Un champ de manifest de plus que le plugin backup comprend :
`"backup": { "include": ["vault"] }` — des noms de répertoires
(relatifs à votre répertoire data) qui voyagent dans le zip de reprise
après sinistre comme `files/<name>/…`
([plugins/backup.md](plugins/backup.md)) ; n'y recourez que pour des
fichiers qui DOIVENT vivre sur disque pour des tools externes (p. ex.
le coffre obsidian) — tout le reste reste dans `ctx.sqlStore`.

## 3. index.js — la forme

```js
class MyPlugin {
  // ---- the TOOL (called by the AI agent / voice pipeline) ----
  async execute(args, ctx) {
    try {
      switch (args?.action) {
        case 'list': return { success: true, message: '…', data: {…} };
        case 'run':  return { success: true, message: 'done', data: {…} };
        default: return { success: false, error: `unknown action "${args?.action}"` };
      }
    } catch (err) {
      return { success: false, error: err.message }; // human error, never a crash
    }
  }

  // ---- own HTTP routes under /api/v1/plugins/<name>/… (optional) ----
  routes(ctx) {
    return [
      { method: 'GET', path: '/status', role: 'user', handler: (req, res) => res.json({ ok: true }) },
      { method: 'PUT', path: '/settings', role: 'admin', handler: (req, res) => { /* … */ } },
    ];
  }
}

module.exports = new MyPlugin();
```

- Les valeurs renvoyées sont `{ success, message?, data?, error? }` —
  l'agent cite `message` à l'utilisateur par la voix ; le message de
  SUCCÈS propre à un tool est rédigé par le plugin (les phrases de
  service/échecs côté serveur sont déjà localisées par le core, voir
  [agent-and-language.md](agent-and-language.md)).
  Mettez `data.noData = true` quand le tool n'a RIEN trouvé pour une
  recherche de type connaissance (par ex. la liste des anniversaires du
  foyer ne contient pas cette personne) — le pipeline demande alors au
  fournisseur d'IA configuré une réponse directe de connaissance générale
  («anniversaire Pouchkine») et l'utilise comme réponse parlée ; sans
  réponse du fournisseur, votre phrase «introuvable» reste. Ne le mettez
  jamais pour des manques de données en direct (appareils, météo) — le
  fournisseur ne doit pas inventer de relevés.
- Le `role` d'une route est appliqué par le core
  (`kid < guest < user < admin`) ; l'authentification et les vérifications
  de scopes ont lieu AVANT que votre handler ne tourne. Une route ne peut
  jamais éclipser les endpoints du core de gestion des plugins (examinées
  après que les routes du core ont eu leur chance). Jetez des erreurs avec
  un code de statut — les erreurs brutes deviennent HTTP 500.
- Une méthode `health()` optionnelle tourne après les mises à jour du
  plugin ; jetez une erreur pour faire re-rouler le rollback.
- **LA RÈGLE DE LOCALISATION** — les outils parlent la langue de l'utilisateur : le
  noyau injecte la `language` du pipeline dans CHAQUE appel d'outil (chat, voice ;
  les appels directs à `/tools` la passent eux-mêmes). Un outil DOIT accepter
  l'argument optionnel `language` et composer son `message` dans cette langue ;
  `en` est le repli pour les codes sans phrases. `language` est une clé de transport
  réservée du noyau — non déclarée, elle passe quand même la validation des arguments.

### Détail des routes HTTP

Fichiers UI statiques — tout ce qui est sous `<plugin>/ui/` est servi par
le core à `GET /plugins-ui/<plugin>/<path>` (même origine que `/admin`).
Les pages sont du HTML/JS pur (pas d'étape de build). Elles
s'authentifient comme la SPA : lire `holai_token` dans le localStorage
(même origine) et l'envoyer en `Authorization: Bearer`. Dans le dashboard
la page s'ouvre à `#/pui/<plugin-name>` ; l'élément de navigation
apparaît automatiquement pour les utilisateurs dont le rôle satisfait le
`minRole` du plugin.

### Fallback de chat

En plus de `execute`, un plugin peut exporter `chat(text, ctx)` — le
PREMIER plugin activé qui le fait devient le fallback conversationnel : il
répond à toute requête qui ne correspond à aucun tool (et à tout cas où le
fournisseur LLM configuré a échoué). Renvoyer `{ reply, model? }` ou
`null` pour décliner. Implémentation de référence :
[plugins/ollama.md](plugins/ollama.md).

## 4. L'API hôte du plugin — `ctx`

Tout ce dont vous avez besoin passe par l'argument ctx. **Ne faites jamais
de `require()` des internes du core** — ces chemins n'existent que dans le
dépôt bundle et casseraient dès que le plugin est installé depuis npm.

| membre | quoi |
|---|---|
| `ctx.plugin` | votre nom de montage (== nom du manifest == nom du tool) |
| `ctx.dataDir` | répertoire de données persistant qui survit aux mises à jour/redémarrages du plugin (`<data>/plugin-data/<plugin>/`) — pour artefacts d'exécution seulement (zips, caches, fichiers de staging) ; **l'état de config appartient à `ctx.sqlStore`** |
| `ctx.plugins` | aperçu en lecture seule de chaque plugin CHARGÉ : `ctx.plugins()` → `{ name: { dir, dataDir, manifest } }` (infos admin aplaties ; p. ex. le plugin backup livre ainsi les répertoires déclarés de chaque plugin — n'écrivez jamais dans le répertoire data d'un autre plugin par ce biais) |
| `ctx.env` | copie en lecture seule du magasin d'env (dashboard → Settings → Env variables) ; à combiner avec `process.env` |
| `ctx.logger` | logger avec espace de noms |
| `ctx.publish(type, payload)` | publie sur le bus d'événements de la maison — push vers les téléphones via le hub (voir [hub.md](hub.md)). Types : `notify`, ou votre propre `<plugin>.<event>` ; l'hôte vous estampille le préfixe `plugin:` |
| `ctx.token(ttl='10m')` | JWT de machine de courte durée (admin, `sub: plugin-<name>`) pour appeler la propre API HTTP du core ou vous authentifier auprès de VOTRE conteneur sidecar (même pattern de secret que le worker du plugin cameras) |
| `ctx.sqlStore(sub)` | un magasin JSON au niveau des lignes dans la holai.db centrale (table `store`, clé `plugin-<name>-<sub>`), même forme `data`/get/set/persist qu'un JsonStore. **Tout l'état persistant du plugin appartient ici** — le zip de backup ne livre que la db (format 2), donc l'état en dehors (Média, artefacts) ne survit pas à une restauration. Les builds pré-registry gardaient des fichiers JSON dans le répertoire data : ils les importent à la première lecture et suppriment le fichier, si bien que les zips historiques restaurés se réimportent automatiquement |
| `ctx.user` | qui a invoqué l'appel du tool : `{ id, username, role, scopes }` (le core tamponne l'appelant authentifié, les plugins construisent dessus leur routage des credentials par utilisateur ; un appel pseudouser interne au plugin porte `id: null` et le nom propre du plugin) |
| `ctx.dbPath` + `ctx.snapshot(to)` | chemin de la holai.db centrale et copie cohérente obtenable d'elle (`await ctx.snapshot('<path>')`) — façon reprise après sinistre (le plugin backup livre tout l'état avec ça) |

Besoin de plus ? Proposez un ajout à cette table plutôt que de contourner
le contexte — la table est le contrat stable de la distribution (dossier
bundlé et paquets npm recoivent exactement la même API).

### Services sidecar sans le socket docker

Un plugin peut embarquer `docker-compose.yml` à côté de `index.js` —
l'installateur le fusionne dans la pile principale (`COMPOSE_FILE` dans
`.env` ; dans une configuration GPU aussi le `docker-compose.gpu.yml`
voisin), si bien que votre service rejoint le réseau holai et est
joignable par son nom (`http://<service>:<port>` ; choisissez un nom qui
ne peut pas entrer en collision avec les services propres du core). Le
doctor avertit quand il n'est pas fusionné. Ne faites jamais `require()`
du SDK docker ni ne montez le socket pour ça. Détails :
[deployment.md](deployment.md).

## 5. `ui/index.html` (écran admin optionnel)

Page HTML propre servie à `/plugins-ui/<name>/`, intégrée par le dashboard
en iframe :

```html
<script>
  const headers = () => ({
    authorization: `Bearer ${localStorage.getItem('holai_token')}`,
    'content-type': 'application/json',
  });
  fetch('/api/v1/plugins/my_plugin/status', { headers: headers() }).then(r => r.json())
</script>
```

### Widgets du dashboard (optionnel)

Un plugin peut proposer des tuiles compactes et vivantes pour l'écran
d'accueil du dashboard. On les déclare dans le manifest :

```json
"widgets": [
  {
    "id": "last-motion",
    "title": "Last motion",
    "entry": "widgets/last-motion.html",
    "size": [2, 2],
    "min": [2, 1],
    "max": [2, 2]
  }
]
```

`size` est la surface par défaut sur la grille du dashboard (largeur ×
hauteur en cellules), `min`/`max` bornent ce que l'utilisateur peut
cycler. Le HTML vit dans `ui/widgets/<id>.html` — servi à
`/plugins-ui/<name>/widgets/<id>.html` et intégré par le dashboard comme un
petit iframe same-origin, donc le même contrat que la page admin s'applique :
le loader i18n (`/plugins-i18n.js`, `data-i18n`, `holaiT.ready.then(boot)`),
le contrat de thème (`holai_theme` en localStorage + postMessage
`holai-theme`) et le token partagé (`localStorage.getItem('holai_token')`)
pour appeler les propres routes du plugin. Garde un widget autonome, au
fond transparent et sans défilement — il se dessine dans une cellule de
grille de 88 px par ligne et rafraîchit ses données lui-même avec un timer
(le noyau ne pousse rien vers les widgets). L'écran d'accueil du dashboard
embarque aussi deux widgets `core` intégrés (santé système, événements en
direct) qu'aucun plugin ne fournit ; la disposition par utilisateur (ordre +
surfaces) est persistée par la route `/dashboard/layout` du noyau.

Cartes de widgets à l'exécution : outre la liste statique du manifest, un
plugin peut implémenter une méthode `widgets(ctx)` dans `index.js` qui
renvoie des déclarations supplémentaires — le noyau fusionne les deux
listes par id (une entrée à l'exécution gagne le conflit). Tuya s'en sert
pour proposer une carte de graphiques seulement pour les appareils qui
renvoient réellement des mesures (les prises et hubs sans mesures n'en
reçoivent pas — leurs interrupteurs vivent dans le widget d'ensemble)
(`entry: "widgets/device.html?dev=<id>"` — le widget prend l'identifiant
d'appareil dans le query de sa propre URL). Garde le hook léger : il
s'exécute à chaque appel `/dashboard/widgets`, donc sers seulement des
données en cache et renvoie `[]` quand il n'y a rien ; un hook lent ou qui
lève une erreur dégrade simplement vers la liste statique.

Réglages du widget : un widget qui veut une UI de réglages déclare
`"settings": true` dans son entrée de manifest (ou dans sa carte à
l'exécution `widgets(ctx)`) — le bouton ⚙ n'apparaît **que sur ce widget**.
Les iframes des widgets sont same-origin, donc la poignée de main est un
simple appel de fonction, sans course : le dashboard appelle
`iframe.contentWindow.holaiWidgetSettings()` (en réessayant tant que le
widget se monte encore ou charge ses données), et le widget renvoie son
schéma et ses valeurs actuelles — `fields`
sont `{id, type:'select'|'multi', label, options:[{v,l}]}` (libellés déjà
traduits avec l'i18n propre du widget ; `options` peut être dynamique,
p. ex. la liste d'appareils), `values` sont les réglages actuels ; `null`
signifie « pas encore prêt ». L'appel peut recevoir les valeurs du brouillon
actuel — un widget peut reconstruire ses options en direct (Tuya : la
liste de cases d'appareils suit le basculement en-ligne/tous avant
l'application). Le
dashboard dessine un modal générique (select = boutons de choix, multi =
cases), et à l'application enregistre les valeurs comme l'objet `s` de
l'élément de disposition (par utilisateur, dans `/dashboard/layout`) et
recharge l'iframe avec `?s=<urlencoded json>` — le widget lit ses réglages
dans sa propre URL :

```js
let S = {};
try { S = JSON.parse(new URLSearchParams(location.search).get('s') || '{}'); } catch { }
```
Les clients natifs (l’onglet tableau de bord de l’app mobile) incrustent les mêmes pages de widgets dans des WebViews et passent `?token=` (l’authenticate du noyau l’accepte sur toute route) et `?lang=` — la langue de l’URL prime sur localStorage, qu’un WebView étranger n’a pas.

Les widgets Tuya l'utilisent : la carte d'ensemble filtre en-ligne-seulement
contre tous les appareils plus une liste de cases par appareil (la vue
d'ensemble est interrupteurs-seulement) ; la carte d'appareil choisit la
période du graphique (24 h / 7 j / 30 j) et quels paramètres tracer (la
carte est graphiques-seulement). Le même widget peut être placé plusieurs
fois avec des réglages différents (l'élément de disposition porte `iid`) —
p. ex. deux cartes du même appareil : l'une trace la température, l'autre
l'humidité.

## 6. i18n de la page admin

Les pages incluent une fois le loader partagé
(`<script src="/plugins-i18n.js"></script>`) et :

- marquent les textes avec `data-i18n="KEY"` (textContent),
  `data-i18n-ph="KEY"` (placeholder), `data-i18n-title="KEY"` (title) ;
- mettent les traductions comme objets plats
  `{ KEY: "text with {vars}" }` dans `ui/i18n/{en,ru,es,de,pl,fr,nl}.json`
  (en est la table de repli) ;
- utilisent `const t = window.holaiT.t;` pour les chaînes dynamiques
  (`t('KEY', {count})`).

La langue choisie suit le `holai_lang` du dashboard (en direct,
événement storage). Un `t()` fonctionnel est exposé de façon synchrone,
mais il renvoie la clé brute tant que la table de langue n'est pas
arrivée — une page qui dessine du contenu traduit tout de suite (listes,
boutons) attend `holaiT.ready` avant le premier rendu et peut re-rendre
ses parties dynamiques à l'événement `holaiT:lang` quand l'utilisateur
change de langue.

Contrat de thème : les pages de plugins arrivent en noir par défaut et
suivent le thème commun du dashboard — au chargement elles lisent la clé
localStorage `holai_theme` (`"light"` / `"dark"`, défaut `"dark"`),
écoutent les événements storage sur cette clé et les postMessages
`{type:'holai-theme', theme}` du cadre parent, et la page reflète la
palette avec une classe `html.light`.
Contrat du voile modal : l’arrière-plan d’un modal fixe ne couvre que l’iframe du plugin — les clics sur la coque de l’application autour tomberaient à l’eau. Une page avec des modals fixes signale `{type:'holai-modal', open}` au parent à chaque ouverture/fermeture ; l’hôte du tableau de bord assombrit et floute alors TOUTE l’application AUTOUR de l’iframe (le cadre reste empilé au-dessus du voile) et répond à un toucher du voile par `{type:'holai-modal-close'}`, que la page traite en fermant ses modals ouverts. Si `window.parent === window`, tout l’échange est superflu.

## 7. État du répertoire data

Stockez l'état dans `ctx.sqlStore` — la db SQLite centrale est la seule
couche d'état persistante, et le zip de backup livre exactement cette
db. La SEULE exception : les répertoires qu'un utilisateur peut
ouvrir/manipuler avec une application externe (un éditeur de texte,
Obsidian …) doivent vivre comme fichiers simples — déclarez-les
(`manifest.backup.include`) et le zip de backup les emporte aussi. Le
répertoire data (`ctx.dataDir`) est pour les artefacts d'exécution
(caches, fichiers de staging) ; les fichiers placés là exprès servent de
repli en imports historiques : quand le magasin est vide, un
`<file>.json` avec la même forme d'état est importé à la première lecture
et supprimé. Quand le FORMAT D'ÉTAT change entre versions, écrivez un
descripteur `migrations/0020-add-field.js` numéroté avec
`up(state)/down(state)` (cycle de vie : [marketplace.md](marketplace.md)).

## 8. Workflow de développement local

1. Créez `server/plugins/my_plugin/` dans votre instance qui tourne, avec
   les fichiers ci-dessus ; le loader le ramasse au redémarrage —
   éditer + redémarrer (`npm run dev` recharge à l'enregistrement ; dans
   le déploiement docker, redémarrez le conteneur du core après les
   modifications du plugin).
2. Testez le tool par la voix ou via l'API :
   `POST /api/v1/tools/my_plugin {"action":"list"}` (token Bearer depuis
   `POST /api/v1/auth/login`).
3. Testez les routes/UI dans l'écran plugins du dashboard.
4. Déboguez le cas « l'agent l'a mal choisi » en aiguisant la
   `description` du manifest et les descriptions par action.

## 9. Publication sur npm

1. Ajoutez `package.json` au dossier du plugin :

```json
{
  "name": "@holai/plugin-my_plugin",     // community: "holai-plugin-my_plugin"
  "version": "1.0.0",                    // == manifest.json version
  "description": "…",
  "keywords": ["holai-plugin"],          // REQUIRED for marketplace discovery
  "main": "index.js",
  "dependencies": {}                     // real deps if any; installed on install
}
```

2. `npm publish` (les paquets à scope exigent `--access public`).
3. Les installs/updates viennent ensuite du dashboard : recherche par
   mot-clé → Install → approuver le diff de scopes → le core décale,
   valide, migre, swape, health-check et enregistre
   `plugins.lock.json`. Le rollback restaure le répertoire de la version
   précédente.
4. La règle de priorité vous protège : un dossier local de même nom dans
   `plugins/` EST la source de vérité ; les opérations de la marketplace
   refusent d'écraser les éditions locales (HTTP 409 + `{force: true}`
   pour abandonner exprès).
   Détails : [marketplace.md](marketplace.md).

## 10. Implémentations de référence

| plugin | démontre |
|---|---|
| `manage_light` | tool minimal, sans routes/UI ([plugins/manage_light.md](plugins/manage_light.md)) |
| `esphome` | presets, customs du data-dir, CLI par child_process + service sidecar optionnel (piloté par `ctx.env`), page UI complète ([plugins/esphome.md](plugins/esphome.md)) |
| `google_docs` | flux OAuth2 dans les routes, magasin multi-comptes dans `ctx.dataDir`, rafraîchissement des tokens, appels REST Google ([plugins/google_docs.md](plugins/google_docs.md)) |
| `cameras` | `ctx.publish` (push téléphone sur événements) + `ctx.token` (JWT de machine vers un conteneur worker), proxy de médias, détecteur dockerisé propre ([plugins/cameras.md](plugins/cameras.md)) |
| `orbit` | API externes gratuites sans clés (Open-Meteo, Nager.Date), planificateur conscient du fuseau horaire dans le processus du core, rappels via `ctx.publish`, grande UI admin ([plugins/orbit.md](plugins/orbit.md)) |
| `backup` | `ctx.snapshot` (copie cohérente de la db), zip R/W de node pur (`lib/zip.js`), OAuth Drive + FTP minimal (net) + S3 SigV4 sans dépendances, restauration décalée en attente consommée par le core au redémarrage, packing des extras déclarés au format 3 ([plugins/backup.md](plugins/backup.md)) |
| `obsidian` | outillage à fallback partout : bridge MCP (streamable-HTTP + stdio enfant) vers le vrai obsidian-mcp-server, mode dégradé par fichiers directs, watcher d'auto-commit isomorphic-git, coffre `backup.include` ([plugins/obsidian.md](plugins/obsidian.md)) |
| `composio` | pont vers les SaaS du cloud : chargement paresseux du SDK ESM (`import('@composio/core')` depuis un plugin CJS), handshakes OAuth rien qu'avec une clé, du côté de Composio, passerelle d'agent en trois étapes (kits/find/run) ([plugins/composio.md](plugins/composio.md)) |
| `tuya` | client cloud sans dépendances : REST signé en HMAC (primitives crypto seulement), cache de tokens + refresh, cache d'appareils + mappeur de codes DP dans le tick `warmup`, identifiants fusionnés depuis env/store ([plugins/tuya.md](plugins/tuya.md)) |

## Pièges (conventions du projet)

- Les fichiers de routes exportent des factories qui reçoivent des deps
  injectées, p. ex.
  `module.exports = function routes({ pluginManager, agent, settingsStore })`
  — câblez les nouvelles deps dans `src/index.js` (pertinent seulement
  pour les routes côté core).
- Les échappements `\"` de style JSX de Svelte sont invalides dans le
  markup — passez les chaînes comme expressions JS ou changez de
  guillemets (intégration HTML dans le dashboard).
- Échappez le HTML des données utilisateurs (`&<>"`) avant l'injection.
