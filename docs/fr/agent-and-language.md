# L'agent et la langue de réponse

## Fournisseurs d'IA

La couche Agent fait correspondre une requête à `{tool, args, reply}`. Elle
se configure dans le tableau de bord (écran du fournisseur d'IA) et se
stocke dans le magasin de réglages :

- **mock matcher** (valeur par défaut d'une instance neuve) —
  correspondance déterministe par mots-clés, sans réseau ; tool principal
  pour le développement local et les tests de CI.
- **Ollama local** — le conteneur du plugin ollama lui-même ou un endpoint
  externe Ollama / Llama.cpp ; voir [plugins/ollama.md](plugins/ollama.md).
- **LLM dans le cloud** — OpenAI / Anthropic / OpenRouter.
  Les clés se saisissent directement dans l'écran du fournisseur d'IA
  (masquées après enregistrement). Plusieurs fournisseurs peuvent être
  conservés à la fois — chacun avec son modèle, son base URL et sa clé ;
  le fournisseur sélectionné est celui par défaut qui répond aux
  requêtes, le fallback utilise sa propre entrée enregistrée.
  OpenRouter est compatible OpenAI — base URL par défaut
  https://openrouter.ai/api/v1, les identifiants de modèles ressemblent à
  "openai/gpt-4o-mini".
  Une mention INLINE est ponctuelle : «question … Réponds avec
  openrouter» utilise le fournisseur nommé pour CETTE requête
  uniquement — la directive est retirée de la question et rien n'est
  stocké ; les fournisseurs non configurés sont ignorés.
- **surcharge dynamique par utilisateur** — la commande vocale «réponds
  avec openrouter» change LE fournisseur qui répond pour CET utilisateur
  jusqu'à ce que «utilise le fournisseur par défaut» l'annule ; le défaut
  du tableau de bord reste intact. Le fournisseur cible doit être
  configuré dans l'écran du fournisseur d'IA (un fournisseur non
  configuré est refusé, avec un message localisé) ; la confirmation est
  énoncée dans la langue courante.
- **fournisseur fallback** — utilisé quand le principal est injoignable.

L'agent ne reçoit que les tools que le rôle de l'utilisateur courant
autorise (voir [architecture.md](architecture.md) → flux d'application).

## Le fallback de chat

Un plugin peut exporter `chat(text, ctx)` — le PREMIER plugin activé qui le
fait devient le fallback conversationnel : il répond à toute requête qui ne
correspond à aucun tool (et à tout cas où le fournisseur LLM configuré a
échoué). Le plugin ollama est l'implémentation de référence. Il renvoie
`{reply, model?}` ou `null` pour décliner. Les réponses réussies d'un
vrai fournisseur ne sont jamais remplacées — le fallback ne fait que
combler le vide. Si le modèle du fallback est aussi tombé, la phrase
localisée « aucun tool correspondant » reste la dernière ligne de défense.

## Langue de réponse (i18n)

Tout texte que le core RENVOIE à une personne — la réponse de l'agent, les
phrases de service (« Done », « Sorry: … ») et l'audio parlé — arrive dans
la langue de la question (`server/src/core/i18n.js`) :

- la requête peut porter un `language` explicite (BCP-47, « de ») ; sinon la
  langue est détectée à partir du texte même de la question (heuristiques
  d'écriture : cyrillique→ru ; diacritiques et mots d'arrêt
  espagnol/allemand/polonais ; anglais par défaut) — une question texte en
  russe N'A PAS besoin d'un paramètre de langue pour recevoir une réponse
  en russe avec la voix piper russian-match ;
- `t(lang, key, vars)` — catalogue de la langue → catalogue « en » → la clé
  elle-même. Clés livrées : `DID_NOT_UNDERSTAND`, `NO_TOOL`, `DONE`,
  `SORRY_ERROR`, `TOOL_FAILED` (en, ru, es, de, pl, fr, nl — une nouvelle
  langue s'ajoute comme un nouveau bloc de catalogue ;
  `server/tests/i18n.js` garantit la détection + les fallbacks) ;
- la voix de la réponse suit la MÊME langue détectée (correspondance de
  langue des réglages de la voix) ;
- les réponses libres du fournisseur LLM restent dans ce que le modèle
  répond (généralement la langue de l'utilisateur).

## Contexte de conversation (questions de répétition/continuation)

L'étape de décision s'exécute toujours avec le dialogue récent comme
messages antérieurs, si bien que "repeat the last message" / « qu'as-tu dit
à propos de la chaudière ? » conservent leur contexte, dans le pipeline
texte comme dans le pipeline voix :

- les clients `/chat` transportent leur propre historique
  (`{mine, text}` — les ~20 derniers tours ; l'historique du client
  l'emporte) ;
- les clients `/voice` n'envoient que l'audio — le core garde une petite
  **mémoire glissante par utilisateur** (12 derniers échanges, 6 h, en RAM)
  et se souvient lui-même de chaque échange ; le prompt de décision
  indique explicitement au modèle que les messages antérieurs sont
  présents, pour que les petits modèles locaux cessent de prétendre
  qu'ils n'ont pas d'historique ;
- le dialogue aplati fait répéter mot pour mot les réponses par les petits
  modèles locaux — une question de suivi (« quelle est l'humidité là-bas ? »)
  poursuit la même conversation du tool.

## La commande « changer de langue » (langue de session)

Une commande parlée change la langue ACTUELLE du pipeline pour
l'utilisateur : FR « change la langue en français » — la même forme de
commande existe dans chacune des sept langues ; les formes "switch to …", les
noms/codes isolés et « auto » (retour à la détection par enregistrement)
sont acceptées. La correspondance des déclencheurs vit dans
`src/core/langCommand.js` (testée).

- Effet : la préférence est persistée dans la base de données (par id
  d'utilisateur) — l'utilisateur peut changer de langue autant de fois
  qu'il le souhaite. Chaque requête chat/voice suivante de cet utilisateur
  l'utilise comme langue du pipeline : le STT reçoit l'INDICE de langue
  (transcription précise), les chaînes parlées et la voix du TTS le
  suivent.
- Priorité : champ `language` explicite de la requête > langue de session
  de l'utilisateur > détection par le texte > supposition automatique du
  STT.
- La confirmation est dite dans la NOUVELLE langue (« Désormais je réponds
  en français. ») ; les événements
  `speech.language` partent vers les clients. Nom de langue inconnu → la
  phrase localisée « non reconnu », rien ne change.
- Recommandation pour les foyers n'ayant qu'une seule langue principale :
  fixez plutôt la langue du STT dans les réglages de la voix
  (« change language » convient mieux aux foyers qui mélangent réellement
  les langues).

## i18n du tableau de bord

L'interface d'administration embarque le même jeu de langues (en, ru, es,
de, pl, fr, nl). Les chaînes vivent dans un fichier unique,
`dashboard/src/lib/i18n.ts` ; la langue se détecte automatiquement depuis
le paramétrage régional du navigateur, un sélecteur de choix manuel se
trouve en bas de la barre latérale et persiste dans
`localStorage 'holai_lang'` ; les clés absentes retombent sur l'anglais.
`dashboard/tests/i18n-keys.mjs` garantit que chaque langue couvre le MÊME
jeu de clés. Les pages de plugins intègrent le loader partagé
`src/plugin-ui-i18n.js` — détails pour les auteurs de plugins :
[plugins-api.md](plugins-api.md).
