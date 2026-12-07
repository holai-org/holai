# Accès distant via un hub

Le core holai ne gère que des capteurs/appareils dans le LAN de la maison ;
il vit donc derrière un NAT/routeur. Mais l'utilisateur veut commander sa
maison depuis la route — depuis n'importe quelle connexion internet. C'est
ce qu'assure un petit service hub, optionnel.

## Contexte : deux rôles, pas de redirection de port

L'accès distant exige les deux rôles classiques de serveur : un
**rendezvous** (les deux pairs s'y annoncent) et un **relay** (il transporte
le trafic quand les pairs ne s'atteignent pas directement). Les deux bouts
ne font que des connexions *sortantes* vers le rendezvous, si bien que le
réseau de la maison n'a besoin d'aucune redirection de port. Le hub de
holai garde exactement ces deux rôles, adaptés aux API HTTP/WS (le trou de
nat direct n'apporte rien à des appels requête/réponse) :

- **home session** — le core ouvre toujours un WebSocket *sortant* vers le
  hub et reste rattaché sous son id de maison
- **tunnel** — le hub fait ponter le WebSocket d'un client avec celui de la
  maison ; les trames d'API circulent de bout en bout
- **clé d'appairage** — la maison se rattache avec un secret ; un client ne
  peut tunneler vers cette maison que si la clé du QR correspond

L'instance de la maison garde sa vie localhost (capteurs, appareils) ;
le hub ne sait rien du contenu de la maison — la maison « appelle » le
VPS, et chaque requête tunnelée porte toujours le vrai JWT de
l'utilisateur.

## Le hub (déployé sur un VPS)

`hub/` — un petit conteneur Node tenant les deux rôles (rendezvous +
relay) dans un seul
processus (`hub/server.js`, lancez-le comme conteneur simple sur un VPS ;
pas de socket docker, pas de données utilisateurs).

| Endpoint | Qui | Objet |
|----------|-----|---------|
| `GET /health` | tout le monde | `{ok, app:"holai-hub", homes}` — sert aussi de signature du hub pour la découverte côté client |
| `GET /admin/pubkey` | tout le monde | la clé publique ed25519 du hub (épinglage d'identité) |
| `POST /admin/homes` | token admin signé par le hub | enregistrer une maison / définir-retourner sa clé d'appairage (seul le hash est stocké ; un tableau optionnel `legacyKeys` garde la clé précédente vivante comme grâce legacy) |
| `DELETE /admin/homes/:id` | token admin signé par le hub | révoquer l'accès distant d'une maison |
| WS `/home-session?home=<id>&key=<pairKey>` | le *core de la maison* (sortant du LAN) | enregistrement + présence (heartbeat) ; l'id doit être enregistré par un admin |
| WS `/tunnel?home=<id>&key=<pairKey>` | un client depuis internet | valide clé + présence, puis ponte vers la session de la maison |

### Sécurité & anti-spam du hub (aucun mot de passe sur le fil)

- **Paire de clés ed25519 auto-générée une fois**, gardée dans `hub.json`
  sur le VPS ; le *token admin* (imprimé au premier boot) est signé par le
  hub et vérifié à la fois par la maison (contre la clé publique collée)
  et le hub lui-même.
- Les maisons se rattachent seulement avec un **id enregistré + clé
  d'appairage** ; ids inconnus / clés erronées sont refusés avant l'upgrade
  (HTTP 401) — aucun socket n'est jamais créé.
- **Limites de débit par IP** sur les upgrades (30/min) et les appels
  admin (10/min), cartes de tokens bornées, plafond de trame à 8 Mo.
- Les utilisateurs ne peuvent jamais frapper de clés eux-mêmes ; chaque
  opération admin est un token signé par le hub.
- Le hub ne persiste que la paire de clés + les maisons enregistrées dans
  `hub.json` (survit aux redémarrages ; la maison se rattache
  automatiquement) ; ni utilisateurs, ni payloads — un drop de la session
  d'une maison démonte ses tunnels clients.
- `wss://` (TLS) relève du reverse proxy du VPS.

### Protocole de trames (messages JSON texte, dans les deux sens)

```json
{"c":"hReq","id":1,"method":"POST","path":"/chat","headers":{...},"body":"..."}
{"c":"hRes","id":1,"status":200,"headers":{...},"body":"..."}
```

## Push (maison → téléphone) : notifications, messages de chat, médias

Les profils distants doivent aussi recevoir des données **émanant du
serveur**, exactement comme les clients LAN (qui écoutent
`ws /api/v1/events`). Le socket du tunnel est réservé 1:1 aux hReq/hRes —
les pushs utilisent donc leur propre **tunnel en mode écoute** :

- le client ouvre un second WS
  `GET /tunnel?home=<id>&key=<key>&listen=1` (même pare-feu avant
  l'upgrade) et il répond `{"c":"listenOk"}` ; ce socket ne porte que
  **maison → client**. Maximum `HUB_MAX_LISTENERS` (8) par maison.
- le core de la maison s'abonne à son bus d'événements local et encadre
  chaque événement en `{"c":"push","event":{type, ts, …}}` sur sa session
  principale ; le hub le transmet à chaque auditeur en ligne (plafond de
  64 Ko par événement).
- la chute de la session de la maison démonte ses auditeurs (close 4502) ;
  le client reconnecte automatiquement le socket d'écoute.

Types d'événements délivrés ainsi (forme identique en LAN et à distance) :

| type | payload | réaction du client |
|------|---------|-----------------|
| `chat` | transcript, tool, reply, audioId, media | bulle de chat + **voix** : récupère et joue `GET /api/v1/audio/:id` (en respectant le réglage « jouer toujours / muet ») |
| `media` | id, kind, name, url | vignette de la pièce jointe via `GET /api/v1/media/:id` (à travers le tunnel) |
| `notify` | title, body, audioId? | notification in-app (publiée par les plugins via `ctx.publish('notify', …)`) |

Les payloads du push sont de **petits pointeurs**, jamais des blobs :
l'audio/vidéo voyage à la demande via les endpoints hReq normaux du
tunnel, avec le JWT de l'utilisateur, si bien que le hub ne voit toujours
aucun payload et rien ne contourne l'autorisation.

## Chiffrement de bout en bout — le hub fonctionne en ws:// ou wss://

Le hub tourne très bien avec un simple `http://<vps-ip>:8091` (TLS
optionnel ; les id de maison + clés d'appairage en `ws://` plein restent
vérifiés par le pare-feu avant l'upgrade). Comme l'IP d'un VPS ne peut pas
obtenir gratuitement de certificat, et parce qu'un opérateur malveillant
du hub ne doit rien pouvoir lire, **tout le trafic de payloads est en plus
chiffré de bout en bout** entre le core de la maison et tout client
distant (téléphone Flutter, client web, enceinte connectée — tout ce qui
parle le protocole de trames) :

- **`ek` (clé de chiffrement)** : un second aléatoire de 256 bits,
  généré en même temps que la clé d'appairage à l'appairage/rotation.
  Il vit **uniquement dans le QR/chaîne de connexion**
  (`holai://connect?hub=…&home=…&key=<pairKey>&ek=<ek>`) et sur le
  téléphone — il n'est **jamais envoyé au hub**, qui reste donc hub-blind.
  Tourner la clé de jumelage GARDE `ek` stable (les téléphones scannés
  il y a longtemps continuent de déchiffrer et se rafraîchissent seuls) ;
  `ek` n'est régénéré que lors d'une révocation explicite — la coupe dure
  qui invalide tous les anciens QR.
- Les **trames** (hReq, hRes, événements push) sont enveloppées en
  `{"c":"enc","v":1,"n":<12B nonce b64url>,"ct":<ciphertext‖GCM-tag b64url>}`
  avec **AES-256-GCM**, clé = `ek` directement (32 octets). Chaque trame
  reçoit un nonce aléatoire frais ; les échecs de déchiffrement jettent la
  trame.
- **Compatibilité** : un client sans `ek` (ancien QR, outil LAN seul) peut
  se connecter et ouvrir des trames en clair — la maison détecte le
  support quand le client répond `{"c":"helo","enc":1}` juste après
  l'ouverture du tunnel et ne répond alors chiffré que sur ce canal. Les
  auditeurs de push reçoivent toujours des trames AES quand `ek` est
  configuré. L'accès LAN n'est pas affecté (aucune trame du tout).
- Ce que le hub voit encore : présence de l'id de la maison, tailles des
  trames, timing — ni URLs, ni corps, ni JWT, ni texte de notification.
  Combinez-le avec `wss://` quand c'est disponible pour cacher aussi les
  métadonnées.

### Modèle de menace : interruption contre man-in-the-middle

- **MITM lecture/modification : non.** Le TLS sur `wss://` plus les trames
  AES-256-GCM hub-aveugle ci-dessus : un attaquant sur le fil (ou un
  opérateur de hub totalement hostile) n'enregistre que du chiffré et des
  métadonnées ; chaque trame falsifiée échoue au tag GCM et est jetée, et un
  dial marqué E2E refuse des données lisibles (pas de rétrogradation). La
  maison épingle la clé ed25519 du hub à l'appariement et **refuse de
  ré-apparier si elle change** — un hub substitué ou typosquatté est rejeté ;
  la clé d'appariement n'est stockée au hub que comme hachage sha256.
- **Interruption (DoS) : oui — et cela reste une question de disponibilité
  seulement.** Le hub est un point public unique ; le faire tomber (ou
  jeter des trames) perd l'accès distant temporairement. Cela n'escalade
  pas : le contrôle LAN n'est pas touché, la session de la maison se
  reconnecte seule, aucun état ne vit au hub, les requêtes interrompues
  échouent honnêtement côté client.
- **La racine de confiance est le QR/code de connexion.** Il porte la clé
  d'appariement + `ek` — traitez-le comme un mot de passe : qui le tient
  tunnelise. La rotation dans le dashboard frappe une nouvelle clé
  d'appariement ; la clé PRÉCÉDENTE reste vivante sur le hub comme
  **clé legacy** (exactement une) : les téléphones munis d'un ancien code —
  peut-être des mois hors du LAN de la maison — peuvent toujours ouvrir le
  tunnel (tunnels de téléphones uniquement ; une clé legacy ne peut jamais
  s'attacher comme session principale de la maison) et aller chercher le
  code frais elles-mêmes. **Revoke old phones** est la coupe dure : pas de
  clé legacy, `ek` frais, tous les anciens QR cessent de fonctionner.
- Résiduel : une CA racine hostile sur un appareil casse la *vérification*
  TLS (la couche E2E tient) ; un hub en `ws://` nu garde le chiffrement E2E
  mais fuit les métadonnées — préférez les domaines TLS.

## Côté maison + côté client

- **Core de la maison** (`server/src/services/hubSession.js`) : WS sortant
  persistant avec backoff de reconnexion ; les trames qui arrivent par le
  tunnel sont rejouées contre `http://127.0.0.1:<port>/api/v1/…`, si bien
  que JWT/rôles/scopes/audit sont appliqués localement exactement comme en
  LAN. Configuration dans l'écran **Admin → Accès distant** : URL du hub,
  clé publique du hub + token admin (collé une fois par hub depuis la
  console du VPS), puis en un clic **Enregistrer / obtenir la clé
  d'appairage** (le hub vérifie le token avant que quoi que ce soit soit
  envoyé). L'id de la maison est alloué au premier appairage ; « tourner
  la clé d'appairage » re-déclenche l'appel signé à tout moment (la clé
  précédente reste vivante sur le hub comme grâce legacy) ; « Revoke old
  phones » est la coupe dure (pas de clé legacy, clé E2E fraîche).
- **Tableau de bord d'administration** : page Accès distant — état, le
  code QR de connexion, identifiants hub, enregistrer/tourner, copier la
  chaîne.
- **Client Flutter** ([client.md](client.md)) : l'écran de réglages gagne
  une option **Scanner le code QR** (`barcode_scan2`, plateformes
  mobiles) plus un champ de collage manuel `holai://...` comme repli web.
  Un profil relié au hub se comporte exactement comme un profil LAN :
  chaque appel API passe de façon transparente par le transport du
  tunnel.

## Tests

`hub/tests/e2e.js` prouve le cycle entier : appairage → rattache →
tunnel → redémarrage du hub + persistance → rotation de clé + révocation
+ trames push.
