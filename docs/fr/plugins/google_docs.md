# google_docs — l'agent écrit dans Google Docs & Sheets

L'agent peut **stocker des données dans le(s) compte(s) Google de
l'utilisateur** — p. ex. « range cette facture dans ma feuille » (le chat
alimente documents/photos/voix vers docs/sheets). Un plugin, un tool :
`google_docs` avec un commutateur `action`.

## Installation

- Sélectionnez le plugin dans l'installateur, ou activez-le depuis
  l'écran Plugins.
- Créez un projet Google Cloud avec les API **Docs, Sheets et Drive**
  activées ; créez des identifiants de consentement OAuth (type
  *Web application* ; l'écran de consentement reste par défaut en mode
  *test* et ne laisse entrer que les comptes que l'admin ajoute
  explicitement comme test users).
- Mettez `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` dans l'écran Env
  variables.
- Enregistrez **LA seule URI de redirection partagée pour TOUS les
  plugins Google de holai** :

  ```text
  GET /api/v1/oauth/google/callback?state=<plugin>:<nonce>
  ```

  p. ex. `http://<home>:8080/api/v1/oauth/google/callback`. La route du
  core aiguise sur le préfixe de plugin du nonce `state` à usage unique
  vers le callback du plugin propriétaire — le même client OAuth
  fonctionne alors pour chaque plugin Google (Documents/Sheets, Cameras,
  …). Les chemins historiques par plugin
  (`…/plugins/<name>/oauth/callback`) restent des alias.

## Connexion des comptes (page admin `#/pui/google_docs`)

- La page montre un bouton **Connect Google** par compte, avec une
  étiquette optionnelle (« personal », « work », « bills ») — l'étiquette
  nomme le compte.
- Clic → le consentement Google s'ouvre dans une **popup** ; la page de
  callback signale l'ouvreuse (`postMessage 'holai-oauth-done'`), se
  ferme elle-même, et la liste des comptes se rafraîchit
  automatiquement. **Popup seule** : si le navigateur bloque la popup,
  la page affiche une astuce (« allow popups ») au lieu de s'éloigner
  d'elle-même — la page admin ne quitte jamais le dashboard.
- Les tokens incluent un `refresh_token`
  (`access_type=offline&prompt=consent`) ; les access tokens sont
  rafraîchis silencieusement par le plugin, jamais montrés aux clients.
- Les comptes sont stockés dans la db SQLite centrale (ligne
  `plugin-google_docs-accounts` via `ctx.sqlStore`, survit aux mises à
  jour du plugin). Chaque compte répond à son **nom** (étiquette ou
  email, insensible à la casse) ; le premier connecté est le défaut.
- Plusieurs comptes : répétez le flux avec (ou sans) une étiquette
  différente.

## Actions du tool

`POST /api/v1/tools/google_docs { action, … }` (rôle user ; audité) :

| action | params | ce qui se passe |
|--------|--------|--------------|
| `accounts` | — | comptes connectés (labels/email) parmi lesquels l'agent peut choisir |
| `save` | `text`, `title`, `account?` | ajoute un bloc de texte daté à un Google Doc (créé par nom s'il manque ; nouvelle entrée en haut) |
| `record` | `title`, `values`, `account?` | ajoute une ligne à un Google Sheet (créé par nom s'il manque ; les clés de `values` deviennent les colonnes ; les feuilles créées reçoivent une ligne d'en-tête) |

- Les ids `docs/x` ou `sheets/d<id>` explicites vont droit à une cible
  connue.
- Sans compte connecté/autorisé, le tool échoue avec une chaîne `error`
  claire et rédigée humainement (les plugins ne jettent jamais d'erreurs
  brutes).
- La fonction de [dictée](../api.md) passe par cet outil côté serveur : la transcription d'un enregistrement vocal long est livrée via l'action `save` (titre par défaut « holai notes ») quand l'utilisateur dicte vers un document.

## Exemple : facture scannée

L'agent demande au LLM de vision de lire la photo (la route `chat`
attache déjà une note structurée « l'utilisateur a joint une image
bill.jpg »), extrait marchand/total/date et appelle
`google_docs { action: "record", title: "bills-2026", values: { vendor: …,
total: …, date: … } }` — la ligne atterrit dans le Google Sheet par
défaut du compte. N'importe quel fournisseur remplissant `values` depuis
le contexte du chat convient.

## Détails du stockage

Les destinations et les tokens vivent seulement dans la db SQLite
centrale (`ctx.sqlStore`, ligne `plugin-google_docs-accounts`). Le plugin
cameras réutilise exactement la même logique de bouton Connect pour sa
destination Drive des clips ([plugins/cameras.md](cameras.md)).
