# Référence de l'API

URL de base : `/api/v1` (port 8080, même hôte que le tableau de bord).
Toutes les routes sauf `/auth/login` et `/health` exigent
`Authorization: Bearer <JWT>` ; l'application des scopes suit
[architecture.md](architecture.md).

## Auth & santé

| Méthode | Chemin | Scope | Description |
|--------|------|-------|-------------|
| POST | `/auth/login` | public | `{username, password, remember?}` → `{token, user}` (JWT, rôle inclus) |
| POST | `/auth/guest` | public | Session guest sans mot de passe (rôle le moins privilégié) ; accepte le même flag `remember` |
| GET | `/health` | public | État du core + STT + TTS + plugins |

Par défaut le JWT émis expire après `JWT_TTL` (12 h). Passer
`"remember": true` émet à la place un jeton longue durée
(`JWT_LONG_TTL`, 90 jours par défaut) pour que les clients mobiles
conservent la session d'un lancement d'application à l'autre —
ils la stockent déjà localement et la réutilisent via `/auth/me`.
Le jeton est autoportant : un changement de rôle/mot de passe ne
prend effet qu'à la reconnexion, et tous les jetons émis
précédemment sont invalidés d'un coup en effectuant une rotation de
`JWT_SECRET`.

## Voix & exécution

| Méthode | Chemin | Scope | Description |
|--------|------|-------|-------------|
| POST | `/voice` | tout utilisateur authentifié | Multipart `.wav` (16 kHz PCM), champ **`audio`** — pipeline complet STT → Agent → Tool → TTS ; champ multipart optionnel `history` (`chaîne JSON de [{mine, text}]`, comme pour `/chat`) pour que l'assistant conserve le dialogue dans le pipeline vocal ; sans lui, la mémoire glissante par utilisateur du core fournit le contexte. Renvoie JSON + `audioId` |
| POST | `/chat` | tout utilisateur authentifié | Variante texte : JSON `{text, language?, history?}` **ou** multipart avec `text` + un fichier `media` joint (photo/vidéo). `history` est le contexte récent de la conversation (`[{mine, text}, …]`, ~20 derniers tours) que les clients envoient pour que l'Agent voie le dialogue en cours, et pas seulement le message actuel. Le média joint est stocké, audité et montré à l'Agent dans le contexte du message |
| POST | `/tts` | tout utilisateur authentifié | `{text, language?}` — synthétise du texte arbitraire côté client via le pipeline piper ; renvoie des octets `audio/wav`. La voix est choisie de la même manière que pour les réponses enregistrées (map par langue via `/settings/speech`) ; sans le conteneur TTS → 502. L'emphase Markdown dans `text` est retirée de la version parlée, comme pour les réponses |
| POST | `/tools/:name` | scopes par plugin | Invocation directe d'un tool sans la voix ; args validés contre le `parameters` du manifest |
| GET | `/tools` | tout utilisateur authentifié | Tools disponibles pour *l'utilisateur courant* (déjà filtrés par rôle) |
| GET | `/audio/:id` | tout utilisateur authentifié | Récupère une réponse TTS générée, par id |
| POST | `/media` | tout utilisateur authentifié | Téléversement autonome d'une pièce jointe de chat (multipart `file`, ≤ 25 Mo) — renvoie `{id, kind, mime, size, url}` |
| GET | `/media/:id` | tout utilisateur authentifié | Média déjà téléversé |
| POST | `/notify` | tout utilisateur authentifié | `{title, body, audioId?}` — publie une notification in-app (push téléphone quand distant) |
| POST | `/dictation` | tout utilisateur authentifié | Un chunk wav d'une **dictée longue** — une voix enregistrée pendant des minutes voire des heures et livrée comme DONNÉE, jamais comme commande. Multipart `audio` (chunk wav) ou JSON `{id, audioBase64, target, doc, final}` (la voie du tunnel du hub). Champs : `id` (id de session, généré par le client), `target` (`message` \| `docs` \| `obsidian` — honoré sur le PREMIER chunk), `doc` (nom du document/note, optionnel), `final` (`1` sur le dernier chunk ; un final sans audio finalise la transcription telle quelle). Chaque chunk est transcrit immédiatement (faster-whisper par chunk garde la latence plate ; la langue détectée dans le premier chunk épingle l'indice pour les suivants) ; une réponse avec `final: true` porte `{text, minutes, chars, reply, confirmAudioId, audioId, delivered}` — `audioId` est une entrée `/media/:id` avec l'enregistrement FUSIONNÉ (cible message), `confirmAudioId` une courte confirmation parlée. Les sessions vivent sous `data/dictation/<id>/` et survivent à un redémarrage du noyau ; la limite dure est 2 h (la session s'auto-finalise à la limite) |
| GET | `/dictation/:id` | tout utilisateur authentifié | Statut de session : `{id, target, doc, language, seconds, chars, final, text}` — la transcription jusqu'ici |

Une dictée terminée est diffusée à tous les clients comme événement
**`dictation`** (`{by, id, minutes, chars, target, doc, audioId, text
(4000 premiers caractères), truncated}`) — les autres appareils la
rendent en carte du fil ; la transcription complète reste disponible via
`GET /dictation/:id`. Cibles de livraison : `message` → carte du fil
plus l'enregistrement complet (entrée média) ; `docs` → le texte passe
par l'outil [google_docs](plugins/google_docs.md) (bloc daté en haut du
document, titre par défaut « holai notes ») ; `obsidian` → le texte est
ajouté à une note (par défaut `Dictation.md`) via l'outil
[obsidian](plugins/obsidian.md). Quand le plugin cible n'est pas
installé/connecté, la dictée se dégrade honnêtement en carte message.

Le pipeline `/voice` porte aussi le DÉBUT de la dictée : des phrases comme
« dictée », "dictation", "dictation to my document" correspondent AVANT
l'agent et répondent `tool: "dictation"`, `args: {action: "start",
target}` (confirmation parlée) — le pont de l'enceinte entre alors dans
son état d'enregistrement long ; le mot d'éveil (enceinte) ou le bouton
stop (client) TERMINE la dictée.

Exemple de réponse `/voice` :

```json
{
  "transcript": "turn off the lights in the kitchen",
  "tool": "manage_light",
  "args": { "room": "kitchen", "action": "off" },
  "result": { "success": true, "message": "The lighting in the kitchen is off." },
  "audioId": "resp_ab12cd"
}
```

Sans conteneurs STT/TTS joignables, `/voice` renvoie 502 avec l'URL du
service — c'est la dégradation voulue, pas un bug ; `/chat` fonctionne
autonome (l'échec du TTS perd seulement `audioId`).

## Plugins

| Méthode | Chemin | Scope | Description |
|--------|------|-------|-------------|
| GET | `/plugins` | tout utilisateur authentifié | Plugins installés : version, état activé, scopes accordés, `minRole` |
| GET | `/plugins/:name/manifest` | tout utilisateur authentifié | `manifest.json` brut |
| POST | `/plugins/:name/enable` | `plugins:update` | Enregistre le tool auprès de l'Agent |
| POST | `/plugins/:name/disable` | `plugins:update` | Désenregistre le tool, instance déchargée |
| POST | `/plugins/install` | `plugins:install` | Paquet npm (name/version) → installation décalée ; les paquets non vérifiés (hors scope @holai-org et hors liste approuvée) exigent `acknowledgeRisk: true` (docs/marketplace.md « Vérification des plugins et confiance ») |
| POST | `/plugins/:name/apply-update` | `plugins:update` | Exécute validate → migrate → swap → health check ; renvoie le diff de permissions si une approbation admin est exigée |
| POST | `/plugins/:name/rollback` | `plugins:update` | Revient à la version précédente |
| GET | `/plugins/:name/migrations` | tout utilisateur authentifié | Liste des migrations appliquées / en attente |
| GET | `/plugins/updates` | tout utilisateur authentifié | Versions installées vs dernières pour les paquets lockés |
| DELETE | `/plugins/:name` | `plugins:remove` | Désinstallation (l'état est conservé pour une réinstallation) |
| * | `/plugins/<plugin>/<path>` | rôle/scope par route | Routes HTTP propres au plugin — le contrat est dans [plugins-api.md](plugins-api.md) |

Les pages UI des plugins sont servies (statiques) à
`GET /plugins-ui/<plugin>/<path>` ; elles s'authentifient en appelant
l'API ci-dessus avec le token du dashboard.

## Réglages, utilisateurs, audit, registry

| Méthode | Chemin | Scope | Description |
|--------|------|-------|-------------|
| GET/PUT | `/settings/ai-provider` | `settings:ai-provider` | Fournisseur, modèle, température, fallback |
| GET/PUT | `/settings/env` | `env:read` / `env:write` | Variables d'env ; les secrets sont écrits seuls (write-only) et masqués en GET |
| GET/POST | `/users` | `users:manage` | Profils du foyer, rôles, restrictions pour les enfants, enrôlement vocal |
| GET | `/audit` | `audit:read` | Journal requêtable (filtre par utilisateur, tool, plage de dates de/à ; pagination via `limit` + `offset`).Le filtre par tool inclut par défaut ; `toolExclude=1` retire au contraire les entrées du tool. Chaque ligne porte aussi la réponse : résultat du tool, réponse de l'agent, corps JSON d'une route de plugin |
| GET/PUT | `/events/priorities` | `settings:events` | Règles de priorité des événements (tableau → Priorités des événements) : une règle fait correspondre le type, la source et/ou un fragment de texte et attribue `moderate` ou `alarm` ; le premier match gagne, sans règle c'est `normal` |
| GET | `/events/recent` | `settings:events` | Les ~200 derniers événements publiés (anneau, depuis le redémarrage) — le « marquer un événement passé » de l'éditeur de règles |
| GET | `/events/alarms?since=ISO` | tout utilisateur authentifié |  — sondé par les clients légers (l'enceinte énonce les événements ALARM à voix haute) ; `deep=1` lit aussi l'historique persistant de l'audit pour la mise à jour d'un téléphone après une absence |
| GET | `/consent/pending` | tout utilisateur authentifié | Demandes de permission IA ouvertes ([architecture.md](architecture.md) « Permissions de l'IA et consentement ») — les siennes ; l'admin voit tout. Réponse `{requests: [{id, userId, username, kind, key, name, at}]}` |
| POST | `/consent/respond` | propriétaire ou admin | `{id, allow, always?}` répond à une demande en attente ; `always:true` élève le mode du sujet à `allow`. Erreurs : 403 (pas le propriétaire), 404 (déjà répondue/expirée) |
| GET/PUT | `/permissions/:userId` | `settings:ai-permissions` | Modes de permission IA par utilisateur : maps `{provider, tool, device, scenario}` de `allow/ask/deny` (défaut `ask`) ; le PUT prend `{kind, key, mode}` |
| GET | `/permissions/catalog` | `settings:ai-permissions` | Ce qui peut être permis : providers externes + actions `control` de chaque outil ; les clés d'appareils viennent de `GET /plugins/tuya/devices` |
| POST | `/stt` | tout utilisateur authentifié | Transcription nue : multipart `audio` (wav 16 kHz PCM) → `{text, language}` — les réponses de consentement parlées de l'enceinte ; sans agent ni outils |
| GET | `/registry/search?q=` | `plugins:install` | Recherche dans la marketplace npm |
| GET | `/registry/:pkg` | `plugins:install` | Détails du paquet + aperçu du manifest + scopes + `trust` (officiel/approuvé/non vérifié) |
| GET | `/updates` | tout utilisateur authentifié | État de mise à jour du noyau : version actuelle, canal, dernière version du canal, `updateAvailable`, requête en attente, état vivant de l'utilisateur hôte, historique (docs/deployment.md « Mises à jour du logiciel et retour arrière ») |
| POST | `/updates/check` | tout utilisateur authentifié | Forcer maintenant une consultation des versions GitHub (cache du flux de 10 min ; `HOLO_GH_API` remplace la base de l'API — pour les tests/forks) |
| PUT | `/updates/channel` | `settings:updates` | `{channel: stable\|unstable, repo?: owner/name}` — le canal décide si les préversions comptent |
| POST | `/updates/apply` | `settings:updates` | `{version?}` (défaut : la plus récente du canal) — instantané de la base → requête en attente pour l'utilisateur hôte ; mode docker uniquement (sinon 409 avec les commandes manuelles) |
| POST | `/updates/rollback` | `settings:updates` | `{version?}` (défaut : la version précédente) — dépose la même requête de retour arrière (image précédente + instantané de la base pris avant la mise à jour) |

**WebSocket** `ws://…/api/v1/events` — pousse les événements en direct vers
le dashboard : changement d'état de plugin, progression des mises à jour,
étapes de migration, erreurs, commandes entrantes, bascules
`speech.language`. Les téléphones distants reçoivent les mêmes événements
en trames `push` via le hub (voir [hub.md](hub.md)). Chaque événement porte une `priority` quand une règle correspond (`moderate`/`alarm` — voir `/events/priorities`).
La porte de permissions IA publie `consent.request` (un dialogue dans l'app / une question parlée sur l'enceinte) et `consent.done` (la réponse ou le délai dépassé) pour chaque appel contrôlé — voir docs/architecture.md.

## Tokens de machine (auth plugin → core / sidecar)

`ctx.token(ttl='10m')` frappe un JWT de courte durée avec le rôle admin et
`sub: plugin-<name>` — l'authentification standard entre un plugin, l'API
du core et ses propres conteneurs workers. Cameras-worker est
l'utilisateur de référence ; les appels d'ingest du worker vers le core
portent un JWT de machine qu'il frappe lui-même ; révoquer = tourner
`JWT_SECRET`.
