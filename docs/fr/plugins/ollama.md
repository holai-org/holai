# ollama — le LLM local interne de l'assistant

Un plugin préconstruit qui comble la plus grande lacune de l'ère du
keyword-matcher : TOUTE requête qu'aucun tool ne peut servir (« quel temps
fait-il ? », conversation, « parle-moi de X ») reçoit la réponse d'un
modèle LOCAL au lieu de la phrase « désolé, aucun tool ».

## Comment il tourne

- Le plugin `server/plugins/ollama/` embarque son propre
  `docker-compose.yml` (service `ollama-local`, image ollama/ollama,
  volume nommé `ollama-local-data`) plus un `docker-compose.gpu.yml`
  voisin (réservation GPU). L'installateur les fusionne dans la pile
  ([deployment.md](../deployment.md)) — pas de socket docker, pas de SDK
  sur l'hôte, rien de plus à configurer.
- Un core bare-metal démarre le même fichier lui-même
  (`docker compose -f plugins/ollama/docker-compose.yml up -d` par le CLI
  docker ; le core conteneurisé ne spawn jamais docker).
- Les modèles se téléchargent via l'API Ollama (pull avec progression) et
  RESTENT dans le volume — redémarrer/mettre à jour/réinstaller le plugin
  ne retélécharge jamais (l'état vit dans la db centrale via
  `ctx.sqlStore`, les modèles dans le volume docker).
- Ordre de découverte de l'URL (la première qui répond gagne, persistée) :
  URL persistée → `OLLAMA_URL` (magasin d'env / process env) →
  `http://ollama-local:11434` → `http://host.docker.internal:11434` →
  `http://localhost:11434`. Pas de serveur → se dégrade avec une invite
  de démarrage exacte (endpoint de statut + message du tool) ; les
  autres tools continuent de fonctionner.

## Configuration

1. Installez le plugin (l'installateur le liste ; ou activez-le dans
   l'écran Plugins).
2. Démarrez le conteneur du modèle : la page dashboard du plugin offre la
   progression du téléchargement ; sur le déploiement compose, exécutez
   `docker compose -f server/plugins/ollama/docker-compose.yml up -d`
   une fois.
3. Le modèle par défaut `qwen3:1.7b` s'auto-installe à la première
   question.
4. Optionnel : passé le fournisseur d'IA à Ollama dans l'écran AI
   provider, ou gardez le fournisseur et laissez le tool n'être qu'un
   LLM commandable.

## Page admin (`#/pui/ollama`)

Statut (URL en usage, modèle par défaut, disponibilité), le menu des
modèles (modèles installés + suggestions + défaut), téléchargements de
modèles asynchrones avec progression (événements `ollama.pull` ; l'UI
interroge).

## Tool + fallback

`POST /api/v1/tools/ollama` :

| action | args | quoi |
|---|---|---|
| `ask` | `prompt` | envoie le prompt, renvoie la réponse du modèle (la première question installe automatiquement le modèle par défaut) |
| `models` | — | modèles installés + suggestions + défaut |
| `install` | `model` | démarre un téléchargement (asynchrone ; événements de progression) |
| `set` | `model` | fait du modèle le défaut (s'auto-installe s'il manque) |

Choix de modèles (TOUS installables ; menu à la configuration + page
admin) : `qwen3:1.7b` (défaut), `gemma3:1b`, `llama3.2:1b`,
`llama3.2:3b`, `qwen3:0.6b`, `tinyllama`, ou N'IMPORTE quel autre tag
d'ollama.com. Une consigne de langue est envoyée à chaque requête
(« réponds dans la langue où l'utilisateur a écrit ») — le modèle
choisit ; le TTS suit la langue de la question (voir
[../agent-and-language.md](../agent-and-language.md)).

## Comme fallback conversationnel

Le plugin exporte `chat(text, ctx)` et s'enregistre comme FALLBACK :
les décisions de l'agent l'appellent exactement quand (a) le mock matcher
n'a trouvé aucun tool, ou (b) le fournisseur LLM configuré a jeté une
erreur. Les réponses réussies d'un VRAI fournisseur ne sont jamais
remplacées. Si le modèle du fallback est aussi tombé, la phrase
localisée « aucun tool correspondant » reste la dernière ligne de
défense.

Quand le plugin [orbit](orbit.md) est installé, le fallback reçoit
AUSSI une ligne compacte de grounding (lieu de la maison, heure locale,
météo courante, prochains jours fériés publics, anniversaires à venir,
alarmes posées) à chaque tour — mise en cache dans orbit pendant 10
minutes — si bien que les questions météo/heure/fériés reçoivent une
réponse avec de vraies données sans détour par un tool.

## Tests

`server/tests/ollama.js` (faux serveur ollama ; install→ask→set +
décisions de l'agent). L'intégration GPU/docker-compose est validée par
le doctor ([../getting-started.md](../getting-started.md)) plutôt que par
des tests unitaires.
