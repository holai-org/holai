# scenarios — automatisations de la maison à partir des conditions d'appareils

Un plugin préconstruit qui transforme la maison en un ensemble
d'**automatisations** : un scénario surveille les données d'ENTRÉE
(états des appareils venus des plugins d'appareils, heure de la
journée, n'importe quel événement du **bus d'événements** de la maison)
et, quand ses conditions sont vraies, déclenche une CASCADE d'actions
(commuter des appareils, attendre entre les étapes, envoyer une
notification, appeler n'importe quel autre outil, publier un événement
retour sur le bus). Les scénarios se
créent et se lancent **à la voix** et s'éditent dans le **tableau de
bord** — la page du plugin sous `#/pui/scenarios`.

Les deux moitiés classiques de toute application de maison connectée,
réunies : un registre d'appareils (ce qui existe et ce que ça rapporte)
et un moteur d'automatisation (QUAND quelque chose → FAIRE quelque
chose). holai a déjà les appareils — ce plugin ajoute par-dessus la
couche QUAND→FAIRE.

## Modèle de scénario

```json
{
  "name": "Une personne à la porte d'entrée",
  "enabled": true,
  "trigger": { "type": "event", "event": "cameras.detect",
               "matches": [ { "path": "camera", "op": "==", "value": "Porte d'entrée" },
                            { "path": "labels", "op": "==", "value": "person" } ] },
  "conditions": [ { "device": "téléphone de papa", "attribute": "presence", "op": "==", "value": true } ],
  "actions": [
    { "type": "device", "provider": "tuya", "device": "Lumière du porche", "command": "on" },
    { "type": "notify", "text": "Une personne à la porte d'entrée." }
  ],
  "cooldownSeconds": 120
}
```

| partie | c'est quoi |
|---|---|
| `trigger` | CE QUI lance le scénario — exactement un parmi : **condition** (une lecture d'appareil franchit un seuil : `{device, provider, attribute, op, value, forSeconds?}`), **événement** (un événement du bus de la maison : `{event: "cameras.detect", matches?: [{path, op, value}]}`), **horaire** (`{kind:"daily", time:"22:00", weekdays:[1..7]?}` ou `{kind:"interval", minutes:30}`), **manuel** (phrase vocale ou bouton Lancer du tableau de bord) |
| `conditions` | conditions optionnelles qui doivent TOUTES être vraies au déclenchement : comparaisons d'appareils (même forme qu'un trigger de condition) et/ou une fenêtre horaire (`{window:{start,end}}`, les fenêtres de nuit enjambent minuit) |
| `actions` | la cascade ordonnée : `{type:"device", …}` (commander un appareil), `{type:"wait", seconds}` (pause entre les étapes, ≤ 300 s), `{type:"notify", text}` (push sur les téléphones), `{type:"tool", plugin, args}` (appeler n'importe quel autre outil holai), `{type:"event", event, payload?}` (publier un événement retour sur le bus — le prochain scénario à déclencheur d'événement le ramasse), `{type:"scenario", name}` (lancer un scénario existant — les chaînes sont plafonnées à la profondeur 3 et un scénario ne peut pas se lancer lui-même, donc une boucle accidentelle A→B→A s'arrête) |
| `phrases` | alias parlés supplémentaires pour l'appariement au lancement vocal (« je sors », « bonne nuit », …) |
| `cooldownSeconds` | secondes minimales entre deux déclenchements du même scénario (300 par défaut) — un capteur qui pique-du-yaourt ne doit pas mitrailler la cascade |

## Comment le moteur travaille

- Un **tick de minuterie** (toutes les 20 s par défaut, `checkSeconds`
  dans les réglages du plugin) évalue les scénarios activés dans le
  processus du noyau — le même motif de planificateur en processus avec
  fuseau que le plugin orbit. Pas de sidecar, pas de planificateur
  externe.
- Les lectures viennent des **plugins d'appareils** : à chaque tick le
  moteur rafraîchit un instantané par chaque **fournisseur** configuré
  (par défaut : AUTO — chaque plugin installé avec une action d'outil
  `devices`/`players` est interrogé, donc tuya, zigbee, zwave, matter et
  mqtt y sont tous sans configuration ; une liste explicite de
  fournisseurs dans les réglages la restreint) en appelant son action
  d'outil `devices`
  (l'instantané est mis en cache une minute — une maison calme ne coûte
  qu'un appel par fournisseur).
- **Les déclencheurs de condition partent à la TRANSITION** : la lecture
  doit sortir de la zone du seuil puis y revenir avant que le scénario
  puisse repartir (plus le temps de repos). `forSeconds` exige que la
  condition tienne aussi longtemps d'affilée (p. ex. « au-dessus de 30°
  pendant 2 minutes ») — un soubresaut du capteur ne déclenche pas la
  cascade.
- **Les horaires** partent une fois par minute correspondante (chaque
  jour, avec un masque de jours optionnel) ou toutes les N minutes
  (intervalle).
- **Les déclencheurs d'événement** n'attendent aucun tick : le moteur
  s'abonne au bus d'événements de la maison (`ctx.on`) et réagit dès
  qu'un événement correspondant est publié — une détection de caméra
  devient une lumière allumée en quelques millisecondes. Les mêmes
  gardes (comparaisons d'appareils, fenêtres horaires) et le temps de
  repos s'appliquent comme pour tout autre déclencheur.
- Les actions courent **dans l'ordre** ; une étape ratée est journalisée
  et la cascade continue (un appareil hors ligne ne bloque pas le
  reste) ; chaque déclenchement est consigné sur le scénario
  (`lastFiredAt`, `firedCount`, `lastError`) et poussé comme événement
  `scenarios.fired` vers les téléphones.

## Fournisseurs — d'où viennent les appareils

Le moteur parle UNE convention à chaque plugin d'appareils : son outil
doit accepter `devices` (→ `data.devices` : lignes avec `id`, `name`,
carte `status` de codes DP, `online`) et `control`
(`{device, command, value, outlet}` — noms appariés de façon floue).
`tuya` l'implémente aujourd'hui ; une future intégration d'appareils
n'a besoin que de ces deux actions, puis son nom d'outil entre dans la
liste des fournisseurs de la page du plugin (panneau Réglages) — et
tous ses appareils deviennent aussitôt du matériel à scénarios.

L'action `devices` montre le registre vivant — les appareils de chaque
fournisseur avec leurs grandeurs — et c'est aussi ainsi que l'assistant
apprend ce qu'on peut câbler dans un scénario.
Les références d’appareils survivent aux renommages : un scénario lie ses appareils par id (le nom n’est gardé que pour l’affichage), donc renommer un appareil chez son fournisseur ne bloque ni l’édition ni le déclenchement — l’éditeur montre les noms actuels et l’enregistrement canonise ceux qui sont stockés.

## Événements — le bus de la maison

Chaque plugin publie sur un bus d'événements interne (`ctx.publish`),
et le moteur de scénarios est côté réception (`ctx.on`). Un
déclencheur de type `event` part au moment où passe un événement
correspondant — pas de sondage, pas d'attente de tick. La charge
utile de l'événement est un objet simple dont le déclencheur peut
inspecter les champs et la cascade les réutiliser.

Événements disponibles aujourd'hui (chaque plugin invente ses noms
`<plugin>.<event>` ; `notify` est l'événement générique de push vers
les téléphones que tous les plugins parlent) :

| événement | publié par | champs notables |
|---|---|---|
| `notify` | cameras, backup, orbit, scenarios, … | `message`, `title`, `body`, `kind`, `source` |
| `cameras.detect` | cameras | `camera`, `camId`, `objects[]` (`label`, `score`), `labels`, `clip`, `snapshot` |
| `cameras.status` | cameras | `camera`, `camId`, `online` |
| `scenarios.fired` | scenarios | `name`, `reason`, `ok`, `results[]` |
| `orbit.location`, `orbit.alarm` | orbit | `place` / `alarm` |
| `ollama.pull` | ollama | `model`, `pct` / `status` |
| `tool.call` | noyau | `plugin`, `username`, `success`, `durationMs` |

L'action `events` de l'outil (et le sélecteur de déclencheurs de
l'éditeur) liste les derniers types d'événements que le moteur a
réellement vus — liez un déclencheur à ce qui coule vraiment, pas à une
devinette.
Le champ **Event type** de l'éditeur s'autocomplete aussi SANS trafic :
les plugins déclarent les événements qu'ils publient dans leur manifest
(`"events"`, voir [plugins-api.md](../../plugins-api.md)
"manifest.json"), et l'éditeur fusionne ces déclarations, les deux
événements du core (`notify`, `tool.call`) et l'anneau récent en une
seule liste — `cameras.detect` est proposé dès le démarrage à froid,
avant la première détection.

- **Correspondances du déclencheur** — `matches: [{path, op, value}]`
  optionnels sur des chemins de la charge utile (chemins à points,
  p. ex. `camera`, `objects.0.label`) : toutes doivent valoir, les
  opérateurs sont les habituels `> < >= <= == !=`. Un chemin absent ne
  correspond jamais.
  L'éditeur autocomplète le **chemin** pour le type d'événement choisi —
  à partir des `fields` déclarés par le plugin plus les chemins pointés
  que ses échantillons portaient réellement — ainsi une coquille ne se
  glisse pas ; un chemin erroné ne matche simplement jamais.
  La case **valeur** s'autocomplete aussi : des `values` statiques de la
  déclaration du plugin (p. ex. `true`/`false` pour online de
  cameras.status) et des noms vivants via `valuesFrom` — les vrais noms
  de scénarios pour `scenarios.fired`/`name`, les vrais noms de caméras
  pour `cameras.detect`/`camera`.
- **Gabarits de la charge utile** — `{{path}}` dans `notify.text`, les
  arguments `tool` en chaîne et les valeurs de payload d'`event` est
  remplacé par la valeur de l'événement (« Quelqu'un à la
  {{camera}} » → « Quelqu'un à la Porte d'entrée » ; un chemin inconnu
  reste visible en littéral).
- **Publier en retour** — l'action `event` écrit sur le bus
  (`{type:"event", event:"my.event", payload:{…}}`) — c'est ainsi qu'une
  cascade se ramifie vers d'autres scénarios à déclencheurs
  d'événement.

### Protection contre les boucles

Des chaînes à travers les événements pourraient tourner en rond
éternellement (A publie `x`, B réagit à `x` et publie `y`, C réagit à
`y` et publie `x` …). Deux barrières rendent cela impossible :

1. **Vérification de cycles à l'enregistrement** — avant qu'un
   scénario avec du câblage d'événements ne soit enregistré, le moteur
   parcourt le graphe d'événements de tous les scénarios enregistrés
   (qui écoute quel événement, qui publie lequel). Si le nouveau
   câblage referme un cycle vers l'un de ses propres événements
   déclencheurs — ou déclenche et publie le même événement —
   l'enregistrement est refusé avec une erreur explicite de « boucle
   d'événements » nommant la chaîne.
2. **Garde de chaîne à l'exécution** — chaque cascade tamponne les
   événements qu'elle publie (actions `event` comme `notify`) de sa
   lignée (les ids des scénarios qui l'ont produite) ; un déclencheur
   dont le scénario figure déjà dans la lignée d'un événement entrant
   est refusé, et une lignée plus profonde que le budget de sauts est
   abandonnée — ainsi aucun chemin de publication (notify inclus) ne
   peut refermer une boucle, même avec des scénarios enregistrés par un
   noyau plus ancien.

Le même plafond de profondeur borne toujours les chaînes simples
scénario→scénario (profondeur max 3, sans auto-lancement).

### Quand utiliser l'action event

Un scénario qui ne fait que PUBLIER (sans étape d'appareil) est un
**routeur** : un déclencheur, un endroit à maintenir, beaucoup de
consommateurs. « Veille gel » surveille un capteur et publie
`home.freeze_warning` avec la lecture dans le payload (`{{value}}`,
`{{device}}`, `{{attribute}}` — les déclencheurs de condition les
portent aussi) ; le push, le chauffage et tout ce que vous ajoutez
PLUS TARD se déclenchent sur `home.freeze_warning` — rebrancher le
capteur ou le renommer revient à éditer UN scénario, pas cinq. Pour
un simple passage de relais linéaire A→B, préférez l'action
`scenario` (elle signale les échecs sur la carte du scénario) ;
l'action `event` sert quand plusieurs automatisations doivent
réagir à la même détection, ou quand l'ensemble des consommateurs
peut grandir. Les boucles restent impossibles : la vérification de
cycles à la sauvegarde et le budget de lignée à l'exécution ci-dessus
refusent tout câblage dont les événements reviennent vers leurs
propres déclencheurs.

## À la voix

Phrases typiques (l'assistant compose le scénario structuré ; l'outil
valide les noms contre le registre et répond, en cas de raté, avec les
appareils existants les plus proches) :

- « Crée un scénario : si la température du couloir dépasse 30 degrés
  pendant deux minutes, coupe la prise du radiateur et dis-le-moi. »
- « Tous les soirs à vingt-trois heures éteins toutes les lumières et
  ferme les volets. » (un scénario-horaire ; l'assistant liste une action
  par lampe)
- « Quand la caméra de la porte voit une personne et que je suis à la
  maison, allume la lumière du porche. » (un scénario-événement :
  déclencheur `cameras.detect` avec correspondances, la vérification de
  présence comme garde d'appareil)
- « Lance le scénario Je sors. » — et la forme courte marche aussi :
  « **Je sors** » / « bonne nuit » lancent un scénario dont le NOM ou
  les `phrases` correspondent aux mots prononcés (exact → préfixe →
  recouvrement de mots). Si rien ne correspond, la réponse liste les
  noms disponibles — et le « crée-le » qui suit coule de source.
- « Quels scénarios y a-t-il ? », « Active/Désactive le scénario … »,
  « Supprime le scénario … ».

Un scénario part à la voix même si son déclencheur est une condition ou
un horaire — le lancement manuel exécute simplement la cascade tout de
suite.

## Page du tableau de bord (`#/pui/scenarios`)

- **Cartes de scénarios** — nom, résumé du déclencheur, conditions,
  liste d'actions, interrupteur, **Lancer**, info du dernier
  déclenchement (heure, compteur, dernière erreur), édition et
  suppression.
- **Éditeur** — nom + alias vocaux ; choix du déclencheur (manuel /
  condition / événement / chaque jour / intervalle) avec des listes
  fournisseur, appareil et grandeur alimentées par le registre vivant
  (un déclencheur d'événement reçoit un champ de nom d'événement
  alimenté par la liste des événements récents du bus plus des lignes
  de correspondance de payload) ; constructeur
  de conditions (conditions en plus + fenêtre horaire) ; constructeur
  d'actions (étape appareil, pause, notification, appel générique
  d'outil, publication d'événement) avec réordonnancement ; temps de
  repos.
  L'éditeur suit le registre vivant : les listes d'appareils ne
  montrent par défaut que les appareils en ligne (la case « inclure
  hors ligne » lève le filtre partout), les grandeurs proposent
  exactement les codes rapportés par l'appareil choisi, l'opérateur et
  le champ de valeur suivent le type de la grandeur (booléens →
  « = »/« ≠ » et un choix on/off, numériques → la gamme complète et un
  champ numérique), et les actions d'appareil ne listent que les
  appareils commandables — un capteur s'observe dans un déclencheur ou
  une garde, mais ne se commute pas. La fenêtre s'ouvre avec un guide
  bref : création manuelle, « maintenir (s) », temps de recharge et
  convention des secondes.
- **Débogage (essai à blanc)** — le bouton Déboguer (sur les cartes et
  dans l'éditeur) évalue le scénario contre le registre vivant : la
  condition du déclencheur vaut-elle maintenant (avec la mesure
  actuelle de l'appareil), quelles gardes valent, et que ferait chaque
  action — rien n'est exécuté ni enregistré. L'éditeur a une case
  « essai à blanc » (cochée par défaut) ; la décocher pour lancer
  vraiment la cascade (en arrière-plan). Le débogage de l'éditeur
  fonctionne sur l'état NON enregistré — testable avant l'enregistrement.
- **Réglages (admin)** — liste d'outils fournisseurs (séparés par des
  virgules) et l'intervalle de vérification.

## L'outil `scenarios`

`POST /api/v1/tools/scenarios` (rôles `user+`) :

| action | args | c'est quoi |
|---|---|---|
| `list` | — | les scénarios avec leurs résumés déclencheur/actions et l'état des déclenchements |
| `devices` | — | le registre vivant d'appareils (par fournisseur : appareils + codes de grandeurs) |
| `events` | — | les derniers types d'événements vus sur le bus (type, heure, source, échantillon de payload) — à quoi les déclencheurs d'événement peuvent se lier |
| `create` | `name`, `trigger`, `actions`, optionnels `phrases`, `conditions`, `cooldownSeconds`, `enabled` | créer un scénario (validé : aux appareils/grandeurs inconnus répondent les existants les plus proches ; le câblage d'événements est vérifié contre les cycles) |
| `run` | `name` ou `query` | lancer un scénario maintenant (appariement flou sur noms + phrases) |
| `enable` / `disable` | `name` | activer/désactiver un scénario |
| `delete` | `name` | supprimer un scénario |

## Routes (backend de la page du plugin)

| Méthode/Chemin | Rôle | C'est quoi |
|---|---|---|
| `GET /api/v1/plugins/scenarios/scenarios` | user | liste complète des scénarios |
| `POST /api/v1/plugins/scenarios/scenarios` | admin | créer/mettre à jour (le body porte `id` pour la mise à jour) |
| `DELETE /api/v1/plugins/scenarios/scenarios?id=` | admin | supprimer |
| `POST /api/v1/plugins/scenarios/run` | user | `{id}` — lancer maintenant |
| `POST /api/v1/plugins/scenarios/toggle` | admin | `{id, enabled}` |
| `GET /api/v1/plugins/scenarios/registry` | user | instantané d'appareils par fournisseur |
| `GET /api/v1/plugins/scenarios/events` | user | derniers types d'événements vus sur le bus (source du sélecteur de déclencheurs) |
| `GET /api/v1/plugins/scenarios/settings` | user | fournisseurs + intervalle de vérification |
| `PUT /api/v1/plugins/scenarios/settings` | admin | `{providers: [outils], checkSeconds}` |

## Stockage et limites

Tout vit dans `ctx.sqlStore('scenarios')` (la base centrale — elle
voyage dans le zip de sauvegarde avec le reste de l'état de la maison) ;
le moteur ne garde qu'en mémoire l'état d'exécution (marqueurs
« armé depuis », drapeaux de lancement), donc après un redémarrage les
déclencheurs de condition se rechargent à zéro — la comptabilité du
repos (`lastFiredAt`, `lastFiredDay`) est persistée et survit. Les
actions `notify` et les push de déclenchement réutilisent le bus
d'événements du noyau (type `notify`) — les téléphones les reçoivent
comme tout autre événement de la maison.

## Tester

`server/tests/scenarios.js` tourne entièrement hors ligne contre un
outil fournisseur factice (`node tests/scenarios.js`) : validation de la
création, sémantique transition + durée + repos, conditions et fenêtres
horaires, cascades ordonnées avec pauses, lancement flou sur noms et
phrases, horaires quotidiens/par intervalle, déclencheurs
d'événement (délivrance, correspondances de payload, gabarits), l'action
`event` avec publication, le refus des boucles d'événements à
l'enregistrement et la garde de chaîne à l'exécution,
activer/désactiver/
supprimer et survie au redémarrage du moteur.
