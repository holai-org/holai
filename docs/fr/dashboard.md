# Tableau de bord d'administration

SPA web servie par le core à `/admin` (Vite + Svelte 5 runes + Tailwind v4 ;
le build vit dans `server/dashboard`, le bundle construit est cuit dans
l'image du core). La visibilité des écrans dépend du rôle de l'utilisateur —
seul `admin` voit l'ensemble complet.

```text
Login
└── Overview
    ├── Plugins ── Plugin detail
    ├── Marketplace (npm)
    ├── Voice console
    ├── Users & roles
    ├── AI provider
    ├── Env variables
    ├── Software updates (admin)
    ├── Remote access
    └── Audit log
```

1. **Login** — identifiant/mot de passe → JWT ; le rôle détermine les
   écrans visibles et les tools disponibles. Une session expirée est gérée
   sur N'IMPORTE QUELLE requête, mais un seul 401 ne déconnecte pas
   l'utilisateur de lui-même : l'app redemande d'abord `/auth/me` avec le
   même jeton — seule une session réellement morte déconnecte, atterrit
   sur l'écran de connexion et affiche un avis « session expirée » nommant
   la requête qui l'a terminée — aucune page ne reste en chargement infini
2. **Dashboard** — une grille de widgets sur une disposition à 4 colonnes
   (2 sur mobile, les widgets larges s'ajustent à la trame plus étroite).
   Une **barre système** fixe surmonte la grille (points de santé pulsants
   noyau / STT / TTS — la pulsation est cosmétique, la vérification suit le
   rafraîchissement de 30 s —, plugins activés et fournisseur d'IA actif
   alignés à droite sans points : des compteurs, pas des statuts vivants).
   Chaque **plugin
   peut proposer des widgets** (déclarés dans son manifest — voir
   [plugins-api.md](plugins-api.md), « Dashboard widgets ») : cameras
   affiche la dernière photo de mouvement, Tuya associe des interrupteurs
   rapides et des **graphiques de capteurs** — un sparkline de 24 h par
   mesure (température, tension, courant, puissance, énergie, humidité,
   éclairement, batterie) avec la valeur actuelle et un repère ↑/↓ contre
   la moyenne 24 h — et, via un hook à l'exécution, une **carte de
   graphiques par appareil** (à ajouter depuis le sélecteur, mêmes
   graphiques plus un interrupteur), scenarios des boutons d'exécution
   rapide, Orbit la
   météo du moment, backup l'âge de la dernière sauvegarde ; le noyau
   fournit aussi une tuile d'événements en direct. Chaque utilisateur
   arrange son propre tableau : **Edit layout** active le mode
   glisser-déposer (basé sur les pointer events, fonctionne au tactile) —
   glisser une tuile la déplace dans le flux, le bouton de taille cycle sa
   surface dans les limites min/max déclarées par le plugin (1×1, 2×1, 1×2,
   2×2 …), ✕ la retire et l'ajout passe par un sélecteur des widgets pas
   encore placés ; Save enregistre la disposition par utilisateur, Cancel
   l'annule. Le bouton ⚙ n'existe que sur les tuiles des widgets qui
   déclarent des réglages (voir [plugins-api.md](plugins-api.md),
   « Widget settings ») : un modal s'ouvre avec ses propres options — la
   vue d'ensemble Tuya filtre en-ligne-seulement contre tous les appareils
   plus une liste de cases par appareil, la carte de l'appareil choisit la
   période du graphique (24 h / 7 j / 30 j) et les paramètres tracés. La
   vue d'ensemble Tuya est interrupteurs-seulement et les cartes
   d'appareil graphiques-seulement ; son sélecteur de réglages ne liste
   que les appareils à interrupteur, et basculer un interrupteur depuis la
   tuile demande d'abord une confirmation ✓/✕ (auto-annulée après quelques
   secondes) ; le même widget peut être placé
   plusieurs fois avec des réglages différents — deux cartes d'un
   appareil, une pour la température, une pour l'humidité.
3. **Plugins** — table (nom, version, activé, scopes, `minRole`) avec
   activation/désactivation, mise à jour et rollback. Le flux de mise à
   jour affiche une **boîte de dialogue de diff de permissions** (« la
   nouvelle version demande `system:exec` — approuver ? ») et une barre de
   progression pour les étapes migrate → swap → health-check.
4. **Plugin detail** — visualiseur de manifest, historique des versions,
   état des migrations, piste d'audit par plugin.
5. **Marketplace (npm)** — recherche, installation et mise à jour des
   plugins depuis le registre npm ; chaque ligne porte son badge de
   confiance (officiel = scope npm de l’organisation, approuvé = liste
   examinée par l’organisation, non vérifié = confirmation explicite à ses
   risques) ; voir [marketplace.md](marketplace.md).
6. **Voice console** — enregistrement depuis le micro du navigateur →
   envoie un `.wav` à `/voice`, lit la réponse TTS ; affiche la
   transcription + le tool choisi + les args. L'écran principal pour
   déboguer la correspondance tool de l'agent.
7. **Users & roles** — membres du foyer, liste déroulante de rôles
   (admin/user/guest/kid), restrictions horaires pour les enfants,
   enrôlement de profils vocaux pour la reconnaissance du locuteur.
8. **AI provider** — changement de fournisseur (mock / Ollama local /
   Llama.cpp / OpenAI / Anthropic / OpenRouter), sélection du modèle, température,
   fournisseur fallback.
   Each provider keeps its own settings (model, base URL, key); the
   selected one is the default that answers requests.
9. **Env variables** — liste de clés avec valeurs masquées ; les secrets
   peuvent être écrasés mais ne sont plus jamais consultables après
   enregistrement.
10. **Mises à jour du logiciel** (admin) — version actuelle, canal stable/unstable, « vérifier les mises à jour », la version disponible avec ses notes et le flux confirmé **Mettre à jour** (instantané de la base → utilisateur hôte → vérification de santé, progression en direct) plus **Revenir en arrière** en un clic — les mises à jour se font uniquement ici ; en mode manuel la page renvoie à la documentation. Détails dans [deployment.md](deployment.md) → « Mises à jour du logiciel et retour arrière ».
11. **Remote access** — état du tunnel hub, code QR de connexion (encodé
    `holai://connect?hub=…&home=…&key=…&ek=…`), identifiants hub,
    enregistrement / rotation de la clé d'appairage ; voir
    [hub.md](hub.md). La rotation garde la clé de jumelage précédente vivante comme grâce legacy — les téléphones munis d'un ancien code continuent de fonctionner et se rafraîchissent seuls ; la révocation (« revoke old phones ») est la coupe dure, tous les anciens codes cessent de fonctionner.
12. **Audit log** — table filtrable : qui, quand, quel tool, args,
    résultat ; export CSV. La colonne Result montre la réponse
    enregistrée — le résultat du tool, la réponse de l'agent ou le corps
    JSON d'une route de plugin (texte complet dans l'infobulle) ;
    l'export CSV comporte aussi une colonne result.
    Une case au-dessus du champ tool le bascule entre « seulement » et
    « masquer » (cochée — ne montrer que ce tool, décochée — cacher ses
    entrées).
   Every chat/voice request also logs the AGENT step as tool "agent":
   which provider decided and answered (e.g. "openrouter/nvidia/…" —
   external LLM usage is visible here), the question, the language and
   the tool it called — plus the answer that came back.
13. **Priorités des événements** — les étiquettes d'événements de la maison : une règle fait correspondre le type, la source et/ou un fragment de texte et attribue `moderate` (une notification sur les téléphones — p. ex. une personne à la caméra) ou `alarm` (les téléphones jouent une sirène même en arrière-plan, l'enceinte lit le message — feu, gaz, eau). Les événements n'arrivent que dans le futur, donc les règles sont manuelles ; une liste « événements récents » (depuis le redémarrage) permet de marquer un événement passé pour préremplir une règle ; la liste est filtrable (type, source, priorité, recherche libre sur le texte et les paramètres) et affiche les paramètres de chaque événement — une ligne `tool.call` révèle quel outil a tourné, par qui et avec quel résultat. Le premier match gagne, sans règle c'est normal ; les événements moderate/alarm arrivent aussi dans le journal d'audit comme tool `events`.
14. **Permissions de l'IA** (admin) — ce que l'IA peut utiliser de sa propre initiative, par utilisateur
    ([architecture.md](architecture.md) « Permissions de l'IA et consentement ») : trois modes par sujet —
    `toujours autoriser`, `demander à chaque fois` (défaut : un dialogue dans l'app /
    un oui-non parlé sur l'enceinte) et `refuser`. La page liste les services d'IA externes,
    les actions de contrôle de chaque outil et les appareils tuya ; une demande en attente
    peut aussi être confirmée indirectement ici — le bouton « Toujours » du dialogue de l'app
    écrit dans le même magasin. Les changements de mode atterrissent dans l'audit.
15. **Pages de plugins** — tout plugin installé avec un bloc `ui` dans le
    manifest reçoit automatiquement un élément de navigation et se rend
    dans le dashboard à `#/pui/<plugin-name>` ; les tools communautaires
    avec une UI de configuration se comportent donc comme des écrans de
    première classe (contrat de la page :
    [plugins-api.md](plugins-api.md)).

## i18n du dashboard

L'interface embarque en/ru/es/de/pl/fr/nl. Les chaînes vivent dans un
fichier unique (`dashboard/src/lib/i18n.ts`) ; la langue se détecte
automatiquement depuis le paramétrage régional du navigateur, un sélecteur
de choix manuel se trouve en bas de la barre latérale et persiste dans
`localStorage 'holai_lang'` ; les clés absentes retombent sur l'anglais
(jamais de texte vide). `dashboard/tests/i18n-keys.mjs` garantit que chaque
langue couvre le MÊME jeu de clés. Changer la langue met à jour en direct
les pages de plugins ouvertes (événement storage, sans rechargement). Un
interrupteur soleil/lune à côté du sélecteur de langue bascule le thème
commun noir/blanc — le noir est la valeur par défaut, le choix persiste dans
le navigateur (localStorage) et les pages de plugins le suivent aussi.

## Notes de développement

- Mode dev : `npm run dev` dans `server/dashboard` (Vite proxifie `/api` +
  WS vers le port 8080).
- Un changement de style de composants n'est pas en vigueur dans `/admin`
  tant que `npm run build` n'a pas tourné dans `server/dashboard`, suivi
  d'un redémarrage/rebuild du core.
- Conventions : Svelte 5 runes (`$state`, `$derived`) — pas de réactivité
  `let` héritée ; primitives façon shadcn dans `src/lib/ui/*.svelte` ;
  tout le HTTP passe par `src/lib/api.ts` (JWT depuis le store d'auth).
