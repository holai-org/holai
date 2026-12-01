# composio — actions dans les apps SaaS en ligne

Un plugin préconstruit qui met des mains à l'assistant dans **plus de
1000 apps en ligne** (gmail, google_calendar, slack, github, notion,
todoist, spotify, linkedin, …) via la plateforme
[Composio](https://composio.dev/). L'agent choisit un toolkit, trouve
le tool exact pour la tâche et l'exécute — les handshakes OAuth et le
stockage des tokens vivent du côté de Composio ; la maison ne garde
que des clés d'API.

## Identités — un projet par personne

Une clé d'API Composio appartient à un seul projet, et tout détenteur
peut atteindre chaque compte connecté dans ce projet. Le plugin route
donc chaque appelant vers sa propre identité :

- **Les membres** (user/admin/kid) peuvent enregistrer leur **clé d'API
  personnelle** (leur propre projet Composio) sur la page du plugin —
  les appels aux tools utilisent alors leur clé et leurs propres
  comptes connectés sous l'utilisateur Composio `holai-<userId>`, de
  sorte que le gmail/drive de personne n'est accessible par un tiers.
- **La clé de la maison** (env `COMPOSIO_API_KEY`) est le fallback pour
  les membres sans clé personnelle. Elle est optionnelle, et l'admin
  peut désactiver le fallback (policy `deny`) pour qu'un membre sans
  clé propre n'ait aucun accès aux tools Composio.
- **Les guests** ne touchent jamais aux identités des membres ni de la
  maison. Ils ne lancent que ce que **l'identité guest** distincte
  autorise : sa propre clé d'API (projet propre), des comptes
  sélectionnés par l'admin sous l'utilisateur Composio
  `composio-guest`, et une
  **allowlist de slugs** que les guests peuvent lancer. Setup typique :
  un compte Google dédié, au minimum de privilèges, auquel exactement
  UN document est partagé (le doc de feedback) — le partage Google est
  ce qui le restreint à ce document ; Composio connecte des comptes
  entiers, pas des documents isolés — et une allowlist ne contenant
  que le tool d'ajout au document.

L'identité par appelant est possible car le core passe l'utilisateur
invoquant dans le ctx du tool (`ctx.user`, voir
[plugins-api.md](../plugins-api.md)).

## Comment ça marche

- Le plugin est une coquille fine autour du SDK officiel
  [`@composio/core`](https://www.npmjs.com/package/@composio/core)
  (dépendance du paquet npm ; déclarée dans le `package.json` du
  plugin, installée à l'installation du plugin).
- Le SDK est ESM-only et demande node ≥ 22 — l'image du core embarque
  node 22 en conséquence. Il est chargé en paresseux (`import()`),
  échauffé une fois au démarrage (`warmup()`), pour que la première
  requête de voix ne paie pas l'import.
- `COMPOSIO_BASE_URL` (magasin d'env / process env) pointe le SDK vers
  un autre backend — utilisé par le test offline et par les
  auto-hébergements.
- Les clés vivent dans la db centrale (`ctx.sqlStore`) — un suffixe de
  clé en vue masquée, jamais celui d'un autre ; chaque opération sur
  les comptes connectés appartient à l'appelant (un membre ne peut
  retirer que les comptes visibles dans sa propre identité).

## Configuration

1. **Installez le plugin** (marketplace ou écran Plugins ; le dossier
   local `server/plugins/composio/` est la source de vérité).
2. **Clé de la maison (optionnelle)** : créez un compte Composio →
   copiez la clé d'API (composio.dev → Settings → API Keys) →
   dashboard → Settings → Env variables → `COMPOSIO_API_KEY = <key>`.
   Ce n'est que le fallback pour les membres ; les guests ne
   l'utilisent jamais.
3. **Membres** : chaque personne crée son propre (gratuit) projet
   Composio, copie la clé d'API et l'enregistre dans le panneau
   **Votre clé Composio** de la page du plugin, puis connecte ses
   toolkits pour `holai-<userId>`.
4. **Feedback des guests** : créez un second projet pour l'identité
   guest → enregistrez sa clé + allowlist dans le panneau admin
   **Identités** ; dans Google partagez l'unique doc de feedback avec
   un compte Google dédié et connectez ce compte pour l'identité
   guest.
5. Sans clé pour l'appelant, tout se dégrade en pistes actionnables au
   lieu d'échouer.

## Page admin (`#/pui/composio`)

- **Votre clé Composio** — la clé propre du membre connecté
  (enregistrer/retirer) plus une ligne "acting as" montrant vers
  quelle identité les appels de tools se résolvent (clé propre / clé
  de la maison / identité guest) avec la clé masquée.
- **Identités (admin)** — l'état de la clé de maison + la policy de
  fallback (`allow`/`deny`), les lignes de membres ajoutées comme
  paires user id + clé, et l'identité guest (clé conservée si le champ
  est laissé vide, allowlist en slugs séparés par des virgules).
- **Toolkits connectés** — les comptes de l'identité du VISIONNEUR
  avec leur statut Composio (les connexions `ACTIVE` sont celles que
  les tools exécutent).
- **Toolkits disponibles** — les toolkits Composio les plus utilisés
  (triés par usage) comme puces cliquables avec une boîte de filtre ;
  la même liste alimente aussi l'autocomplétion du champ de connexion.
  Les autres slugs fonctionnent toujours.
- **Connecter un toolkit** — crée un lien d'auth Composio pour
  l'identité du visionneur (admin pour la vue maison/guest ; un membre
  connecte le sien) et fait du polling jusqu'à ce que le compte
  apparaisse. Les guests ne peuvent pas se connecter seuls — l'admin
  sélectionne les comptes guests.

## Le tool `composio`

`POST /api/v1/tools/composio` — chaque action résout d'abord
l'identité de l'APPELANT (`ctx.user`) ; les appels vont avec la clé et
l'utilisateur Composio de cette identité :

| action | args | quoi |
|---|---|---|
| `kits` | — | toolkits connectés de l'identité de l'appelant avec leur statut — appelez d'abord quand on ne sait pas ce qui est disponible |
| `find` | `search`, optionnel `toolkit`, `limit` (1–20, défaut 6) | recherche des tools des toolkits connectés ; renvoie slug, nom, description et le schéma des paramètres (clés requis/optionnels) ; les guests ne voient que les slugs de l'allowlist |
| `run` | `tool` (slug issu de `find`), `args` (selon le schéma) | exécute le tool par le chemin d'exécution direct du SDK (versionnage `latest` à la session) ; pour les guests le slug doit être dans l'allowlist guest |

Flux d'agent typique : `find {search:"send email"}` → choisir
`GMAIL_SEND_EMAIL` → `run {tool:"GMAIL_SEND_EMAIL", args:{...}}`. Le
résultat de `run` est cité depuis le payload `data` de Composio lui-
même ; les échecs remontent le texte d'erreur de Composio (tronqué à
400 caractères).

## Routes (backend de la page du plugin)

| Méthode/Chemin | Rôle | Quoi |
|---|---|---|
| `GET /api/v1/plugins/composio/status` | user | l'identité résolue de l'appelant (source, clé masquée, policy, allowlist) |
| `GET /api/v1/plugins/composio/my-key` | user | l'état de l'identité membre propre |
| `PUT /api/v1/plugins/composio/my-key` | user | enregistrer/retirer sa clé d'API (`{apiKey}`) |
| `DELETE /api/v1/plugins/composio/my-key` | user | retirer sa clé |
| `GET /api/v1/plugins/composio/identities` | admin | état de la maison, policy, lignes de membres, ligne guest (toutes les clés masquées) |
| `PUT /api/v1/plugins/composio/identities` | admin | ligne de membre `{userId, apiKey}`, ligne guest `{guest:true, apiKey, allow}`, ou bascule de `{policy}` |
| `DELETE /api/v1/plugins/composio/identities` | admin | retirer une ligne de membre (`userId=`) ou l'identité guest (`guest=1`) |
| `GET /api/v1/plugins/composio/accounts` | guest | comptes connectés de l'identité du VISIONNEUR (toolkit, statut, créé) |
| `GET /api/v1/plugins/composio/kits` | guest | toolkits disponibles — triés selon l'usage de Composio, avec le drapeau "déjà connecté" |
| `POST /api/v1/plugins/composio/connect` | user | `{toolkit}` → lien d'auth Composio pour l'identité du visionneur (guests refusés) |
| `DELETE /api/v1/plugins/composio/accounts?id=…` | user | retirer un compte connecté — seulement quand il appartient à l'identité de l'appelant |

## Tests

`server/tests/composio.js` tourne complètement offline contre un
**faux backend Composio** (`node tests/composio.js`) — il vérifie
quelle clé d'API et quel utilisateur Composio les actions de chaque
appelant utilisent, la policy de fallback, l'allowlist guest (un refus
ne fait aucun appel cloud) et le comportement `req.user` au niveau des
routes.

## Résolution des problèmes

- **"This Composio API key is not valid"** — la clé utilisée a pris
  une 401 de Composio ; vérifiez à qui appartient la clé (la page du
  plugin montre la clé active masquée).
- **"No Composio identity of yours is set … (the house fallback is
  disabled)"** — l'admin a posé la policy `deny` ; ajoutez une clé
  personnelle ou demandez à l'admin de réactiver le fallback.
- **Guests : "Composio guest access is not configured"** — l'identité
  guest n'existe pas encore ; un admin l'ajoute dans le panneau
  Identités.
- **"Guests may only run allowlisted tools"** — le slug n'est pas dans
  l'allowlist ; l'admin l'ajoute (slugs en MAJUSCULES, séparés par des
  virgules).
- **Liens d'auth qui ne se terminent jamais** : vérifiez que le compte
  est arrivé dans le dashboard Composio ; retirez ici le compte périmé
  et reconnectez.
- **`find` ne renvoie rien** : le toolkit n'est pas connecté — `kits`
  montre ce qui existe ; les schémas d'auth personnalisés (toolkits
  non-OAuth) demandent que leur config d'auth soit créée d'abord dans
  le dashboard Composio.
- **Time-outs de 10 s des tools au premier lancement** : le SDK est
  énorme — le plugin échauffe l'import au démarrage ; un time-out
  juste après un build d'image/redémarrage signifiait que
  l'échauffement n'était pas fini, l'appel suivant est rapide.
