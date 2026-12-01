# Architecture

## Agent IA & pattern de Tools

Le cœur du système agit comme un **Agent** ; les plugins servent de
**Tools** que l'IA peut invoquer dynamiquement. Chaque plugin s'enregistre
avec une description JSON précise de ses capacités ; l'agent fait
correspondre la requête aux tools disponibles pour l'utilisateur courant et
exécute celui qui est choisi.

Parcours de la voix (le pipeline complet) :

1. Le client enregistre l'audio en `.wav` (16 kHz PCM) et le poste au core.
2. STT — le core transmet l'audio à un conteneur faster-whisper et reçoit
   le texte transcrit.
3. Agent — le texte est passé au modèle d'IA (mock matcher, LLM local ou
   cloud — voir [agent-and-language.md](agent-and-language.md)), qui fait
   correspondre la requête aux tools disponibles.
4. Exécution du tool — le core appelle le `execute()` du plugin ; le
   résultat est un objet `{success, message?, data?, error?}` dont le
   `message` est ce que l'utilisateur entend.
5. TTS & réponse — piper synthétise la réponse ; le client reçoit le JSON +
   l'audio de la réponse.

```mermaid
graph TD
    Client[Flutter Client] -->|1. POST .wav| Core[holai Core Node.js]
    Core -->|2. Transcribe| Whisper[Faster-Whisper]
    Core -->|3. Agent| Agent[AI Agent Layer]
    Agent -->|4. Tool| Plugins[Plugins Engine]
    Plugins -->|execute| Tool[Specific Plugin]
    Core -->|5. Synthesize| Piper[Piper TTS]
    Core -->|6. JSON + .wav| Client
```

État, plugins et détails du stockage se poursuivent ci-dessous ; la surface
REST est dans [api.md](api.md), l'interface d'administration dans
[dashboard.md](dashboard.md).

## L'état vit dans la base de données

Utilisateurs, réglages, variables d'env, la sélection des plugins on/off,
le lock des plugins et le JOURNAL D'AUDIT vivent dans la base de données
SQLite (`holai.db`) — table `store` (une ligne par magasin logique, valeur
JSON : users / settings / env / plugin-state / plugins-lock) et table
`audit` (colonnes de filtrage extraites + JSON complet de l'événement,
filtrage SQL réel). Les classes à interface `store` (`SqlStore`) sont
compatibles en remplacement direct avec les anciens magasins fichiers JSON,
de sorte que routes et services ne changent pas.

- `holai.db` est la SEULE couche d'état persistante — aucun fallback JSON
  et aucune migration depuis des fichiers historiques : une ligne de magasin
  manquante est simplement remplie avec les valeurs par défaut du magasin
  au démarrage. Le fichier vit dans le répertoire data (`data/holai.db`,
  `DB_PATH` pour le remplacer) ; une copie historique à la racine est
  déplacée au prochain démarrage.
- L'historique des messages/conversations n'est PAS persisté de cette façon
  volontairement (les réponses vocales sont un audio éphémère) ; la
  conservation du journal de chat appartient au magasin média.
- La sauvegarde de l'instance entière est le plugin **backup**
  ([plugins/backup.md](plugins/backup.md)) : il livre un zip planifié
  rien que du snapshot de la db (format 2 — l'état de chaque plugin est
  dans la db sous forme de lignes `ctx.sqlStore`) vers Google Drive
  (par défaut)/FTP/S3 et le restaure sur une instance neuve. À la main :
  copier `holai.db` (+ les répertoires média). Les zips historiques de
  format 1 qui embarquaient `data/plugin-data/**` se restaurent encore —
  les plugins réimportent leurs fichiers JSON dans la db à la première
  lecture. Supprimer le fichier de db remet en pratique le foyer à zéro
  (utilisateurs/réglages/env/sélection de plugins reviennent aux valeurs
  par défaut : admin/admin par défaut, fournisseur mock, aucune clé d'env).

## Permissions & rôles

Le contrôle d'accès est divisé en deux couches : **qui demande** (rôles
utilisateurs) et **ce qu'un plugin a le droit de faire** (scopes de
permission). Les deux sont appliqués par le core avant l'exécution de tout
tool.

### Rôles utilisateurs

| Rôle | Qui | Capacités |
|------|-----|--------------|
| `admin` | Propriétaire | Tout : installation/mise à jour/suppression de plugins, config des variables d'env, changement de fournisseur d'IA, gestion des utilisateurs |
| `user` | Membre de la famille | Invoque tous les plugins marqués `minRole: user`, consulte l'état des appareils |
| `guest` | Temporaire | Seulement les plugins avec `minRole: guest` (lumières, musique) ; pas d'accès à l'historique, pas de tools sensibles |
| `kid` | Enfants | Tools en liste blanche + restrictions horaires (heures calmes). La porte de rôle ne laisse passer que les outils déclarés au niveau `kid` — le plus bas, que franchissent aussi invités et utilisateurs (lumières, musique, heure/réveils) ; la liste blanche par utilisateur affine ensuite — serrures, caméras, backups etc. restent inatteignables |

Résolution du rôle :

1. Les clients s'authentifient avec un JWT (émis à la connexion) ; le rôle
   est inclus dans le token.
2. Pour la voix, une étape optionnelle de reconnaissance du locuteur
   (empreinte vocale) fait correspondre l'audio à un profil du foyer ; avec
   une faible confiance la requête retombe sur le rôle le moins privilégié
   (`guest`).

### Scopes de permission

Les plugins déclarent ce dont ils ont besoin dans `manifest.json`. L'Agent
ne voit que les tools que l'utilisateur courant a le droit d'appeler, et
l'exécution du tool revérifie les scopes au moment de l'exécution (défense
en profondeur) :

```json
{
  "name": "manage_light",
  "permissions": {
    "scopes": ["devices:lights:write"],
    "minRole": "user"
  }
}
```

Convention de scope : `<domain>:<resource>:<action>` — p. ex.
`devices:lights:write`, `media:music:play`, `system:exec`,
`data:history:read`, `network:external` (tout appel HTTP sortant depuis un
plugin).

Les opérations internes (core) utilisent la même convention :
`plugins:install` / `plugins:update` / `plugins:remove`, `env:write` (les
valeurs sont toujours masquées dans les réponses), `settings:ai-provider`.

### Flux d'application

```text
voice/HTTP request → auth token / speaker ID → role
    → tool list filtered by role (the LLM only sees allowed tools)
    → agent picks tool → callTool()
    → permission check: role ≥ minRole AND scopes ⊆ user's granted scopes
    → execute → audit log (who, which tool, args, result, timestamp)
```

Chaque exécution est écrite dans le journal d'audit, visible dans le
tableau de bord d'administration — il est donc toujours possible de
répondre à « quelle commande a éteint les lumières à 3 h du matin ».

### Configurer droits et permissions (mode d'emploi)

Tout vit dans le dashboard ; aucun fichier de configuration n'est nécessaire.

| Quoi | Où | Contrôle |
|---|---|---|
| Comptes & rôles | **Utilisateurs** | créer des utilisateurs, choisir le rôle (`admin`/`user`/`guest`/`kid`), mots de passe |
| Liste blanche d'outils par utilisateur | **Utilisateurs** → « outils autorisés » | multisélection parmi les outils actuellement installés (puces à bascule, enregistrée comme liste séparée par des virgules, `tuya, media_library`) ; vide = tout ce que le rôle permet. Les outils filtrés disparaissent de la liste du LLM ET sont refusés à l'exécution |
| Modes de permission IA | **Permissions de l'IA** | par utilisateur : `toujours autoriser` / `demander à chaque fois` / `refuser` pour les providers externes, les actions de contrôle des outils, des appareils précis, des scénarios précis (voir « Permissions de l'IA et consentement » ci-dessous) ; le bouton « Toujours » du dialogue de consentement écrit dans le même magasin |
| Heures calmes des enfants | **Utilisateurs** → bascule heures calmes + début/fin | pendant la fenêtre tout appel d'outil de l'enfant est refusé (403, avant tout outil) |
| Scopes des plugins | **Marketplace** à l'installation | les scopes déclarés sont affichés et approuvés une fois par installation/mise à jour ; pas par utilisateur |
| Identité de l'enceinte | `config.yaml` de l'enceinte (`core.username/password`) | chaque enceinte se connecte COMME un utilisateur du foyer — l'enceinte de la chambre de l'enfant se connecte avec le compte de l'enfant, donc rôle, liste blanche, heures calmes et consentement s'y appliquent aussi |

Un montage enfants concret :

1. Crée le compte de l'enfant avec le rôle `kid` (son propre login marche
   aussi dans une app téléphone/tablette qui lui est propre).
2. Liste blanche des outils que l'enfant peut utiliser — p. ex. `tuya` pour
   la lampe de sa chambre et `media_library` pour la musique. Attention à
   la restriction à deux couches : un `kid` doit d'abord passer le
   `minRole` de chaque outil (seules lumières, musique et heure/réveils
   sont déclarés au niveau `kid`, le plus bas (que franchissent aussi les
   invités) — serrures, caméras, backups, scénarios,
   actions web restent inatteignables pour les enfants quoi que dise la
   liste blanche), et la liste blanche affine ensuite ce qui reste.
3. Active les heures calmes (p. ex. 21 → 7) : la nuit l'IA ne répond qu'aux
   questions générales — tout appel d'outil est refusé avec un message clair.
4. Donne à l'enfant une **enceinte à lui** : pointe son `config.yaml` vers le
   core avec l'utilisateur/mot de passe de l'enfant. Les demandes vocales de
   cette enceinte tournent sous le rôle de l'enfant — liste blanche, heures
   calmes et modes de permission IA s'appliquent comme sur son téléphone. La
   nuit une question générale reçoit encore une réponse (pas d'outil, pas de
   provider quand le modèle local répond), actionner la maison non.
5. Consentement pour l'enfant : une demande en mode `ask` levée par l'enfant
   est répondue soit par le dialogue de sa propre app, soit par **n'importe
   quel admin** (le parent) — l'app du parent liste les demandes en attente
   de tout le foyer et peut les approuver ou refuser à distance. « Toujours
   autoriser » devient de facto une décision parentale.

Tout ce que fait l'enfant atterrit dans le même journal d'audit (utilisateur,
outil, arguments, résultat) — y compris quel provider externe a répondu,
quand le consentement a été demandé et qui l'a accordé.

## Où va le code modifié

Points saillants de l'organisation du code source (le core est
`server/src/`) :

| Domaine | Fichiers |
|---|---|
| Entrée HTTP + service des UI de plugins | `server/src/index.js` |
| Chargement des plugins, montage des routes, filtrage des tools | `server/src/core/PluginManager.js` |
| Mises à jour décalées de plugins, marketplace npm | `server/src/core/PluginUpdater.js` |
| État SQLite + audit | `server/src/core/sqlStore.js`, `server/src/core/audit.js` |
| Routes du pipeline de voix | `server/src/routes/voice.js`, `server/src/routes/chat.js` |
| Agent + fournisseurs LLM | `server/src/services/agent.js` |
| Tunnel d'accès distant | `server/src/services/hubSession.js`, `hub/server.js` |
| Auth de machine pour les appels plugin→core | `server/src/core/auth.js` (JWT_SECRET) |

## Confinement de l'IA et intégrité du code

Une IA externe injectée par prompt (ou simplement défaillante) ne doit jamais pouvoir patcher le code de holai ni atteindre l'OS. La défense est en couches :

- **La surface de l'agent est une liste fermée d'outils.** Le modèle ne peut émettre que `{tool, args}` contre les manifests qui lui sont donnés, et `callTool` revalide chaque appel : les paramètres inconnus sont rejetés, les champs à `enum` (p. ex. `action: on|off` de la lumière, `action: status|run` du backup) servent de liste blanche de valeurs, les types string/nombre sont strictement contrôlés (`PluginManager.validateArgs`). Aucun schéma ne contient de chaîne shell libre, de chemin ou de fragment de code — un outil « exécuter une commande » n'existe pas. Le rôle, les scopes et (pour les enfants) les heures calmes sont revérifiés à l'exécution, pas seulement à la construction de la liste.
- **Les primitives destructives ne sont jamais des outils d'agent.** Les écritures au niveau du code (installation marketplace, restauration de plugin, migrations) et le lancement de processus (compilation esphome, CLI de backup) ne vivent que derrière des routes admin du dashboard ; l'outil backup visible de l'agent ne sait que `status`/`run`. Les paquets de plugins viennent du marketplace choisi par l'admin — une installation par l'admin est une décision de confiance explicite.
- **Niveau OS (déploiement Docker).** Le conteneur du core tourne avec un **système de fichiers racine en lecture seule** (`read_only: true`, `/tmp` sur tmpfs) : `server/src`, `node_modules` et `dashboard/dist` sont physiquement inmodifiables à l'exécution — même un processus totalement compromis ne peut pas toucher au code ; seuls le bind mount des plugins, le volume de données et `/tmp` sont inscriptibles, et les capabilities Linux sont retirées (`cap_drop: [ALL]`, `no-new-privileges`). Un fichier de plugin falsifié est le seul chemin de code persistant restant — examinez le dossier plugins avec la même rigueur que le marketplace.
- **Sans Docker (bare metal).** Lancez `npm start` sous un utilisateur OS dédié non-admin et refusez-lui l'écriture (ACL NTFS / chmod) sur `server/src`, `server/dashboard` et `node_modules`. Le processus Node ne peut alors pas patcher son propre code, même si une couche cède.

L'intégrité est observable : chaque appel d'outil, installation/restauration de plugin et changement de permissions atterrit dans le journal d'audit avec l'utilisateur qui a agi.

## Permissions de l'IA et consentement

Couche distincte de l'intégrité du code ci-dessus : CE QUE l'IA peut utiliser de sa propre initiative, par utilisateur. Trois modes par sujet — **allow** (agit librement), **ask** (chaque usage attend une confirmation : un dialogue dans l'app, un oui-non parlé sur l'enceinte ; le défaut) et **deny** (l'IA ne doit pas y toucher). Sujets :

| genre | quoi |
|---|---|
| `provider` | un service d'IA externe (openrouter, openai, anthropic) — les requêtes ne quittent pas la maison sans consentement ; ollama/llamacpp locaux ne demandent jamais |
| `tool` | les actions de contrôle d'un outil (lire la musique, écrire dans le coffre, lancer un scénario …) — les requêtes en lecture seule ne demandent jamais |
| `device` | un appareil pilotable (tuya control par appareil résolu, pièces de manage_light) |
| `scenario` | un scénario défini par l'utilisateur (une exécution initiée par l'IA) |

Mécanique : la porte (`src/core/consent.js`) vérifie le mode ; en `ask` elle publie un événement `consent.request` et suspend la chaîne jusqu'à la réponse de l'utilisateur (`POST /consent/respond`, délai ~45 s → refus). Le client Flutter affiche le dialogue (autoriser une fois / toujours / refuser) ; le pont de l'enceinte prononce la question et analyse le oui-non parlé. « Toujours » élève le mode du sujet. Les changements de mode sont gérés par l'admin dans le dashboard (page Permissions de l'IA) et atterrissent dans l'audit.

La logique écrite par l'utilisateur ne demande jamais : l'auto-déclenchement des scénarios (événement, condition, programme) et les étapes enchaînées passent sans la porte — l'éditeur de scénarios est la volonté explicite de l'utilisateur. Mécaniquement : le noyau marque chaque appel de pseudouser de plugin avec `ctx.aiCall = false` (PluginManager) et les plugins à porte (tuya, manage_light, scenarios) sautent alors `ctx.confirm` — un appel du chat ou du dashboard par un utilisateur réel demande toujours. Ainsi une IA externe ne peut pas actionner un appareil sans consentement, et le consentement accordé se révoque en basculant le mode sur `deny` dans le dashboard.
