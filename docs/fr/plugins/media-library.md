# Bibliothèque musicale (Music Assistant)

Le plugin `media_library` connecte holai à un serveur
[Music Assistant](https://music-assistant.io) en marche : la bibliothèque
musicale du foyer (fichiers locaux, Spotify, YouTube Music, radio — ce que
MA a comme sources) devient jouable depuis le dashboard de holai et à la
voix (« mets un peu de jazz dans la cuisine »). Une commande vocale depuis
une enceinte nommée joue sur le lecteur de CETTE enceinte par défaut —
nomme une autre pièce pour jouer ailleurs. L'intégration parle l'**API
JSON native** de MA (`POST http://<ma-host>:8095/api`) — la même API que
celle utilisée par l'intégration Home Assistant, ici en Node pur — donc
aucun setup MCP n'est nécessaire côté Music Assistant.

| | |
|---|---|
| Tool | `media_library` (rôle user) |
| Dashboard | Lecteurs avec contrôles de transport, en lecture, recherche dans la bibliothèque, joué récemment, lien vers le dashboard de MA |
| Réglages | URL de MA, jeton de longue durée (write-only), lecteur par défaut |
| État | lignes de la db `plugin-media-library-config` / `-default-player` — aucun fichier sur disque |
| Service externe | Serveur Music Assistant (Docker `ghcr.io/music-assistant/server`, port web/API **8095**) — se dégrade sans douleur quand il est absent |

## Configuration initiale (une seule fois)

1. **Fais tourner le serveur Music Assistant** (une fois, après avoir
   activé le plugin) : le plugin embarque un sidecar compose optionnel
   (`server/plugins/media_library/docker-compose.yml`). L'installeur le
   merge dans le stack principal (`COMPOSE_FILE` dans `.env` —
   autodécouverte du compose des plugins), mais il porte un **profil**
   compose, donc un `docker compose up -d` simple NE l'installera pas.
   Démarre-le seulement quand le plugin media_library est activé :

   ```
   docker compose --profile media-assistant up -d music-assistant
   ```

   Il le démarre sur `http://localhost:8095` (web-dashboard + API) avec
   ses données dans `server/data/music-assistant/`. MA veut le **host
   networking** pour la découverte des lecteurs (mDNS/uPnP) — dans
   Docker Desktop active « Host networking » dans ses réglages ; sans
   lui, les lecteurs logiciels marchent toujours, mais la découverte
   AirPlay/Chromecast/Sonos ne marche pas. Tu peux tout aussi bien
   faire tourner MA ailleurs — le plugin n'a besoin
   que de l'URL.

2. **Crée un jeton de longue durée** dans Music Assistant : Settings →
   Profile → Long-lived access tokens → créer, copier.

3. **Configure le plugin** (dashboard → Media Library → Réglages) : l'URL
   de MA (par défaut `http://host.docker.internal:8095` dans le
   conteneur, `http://127.0.0.1:8095` sur bare metal) et le jeton. Le
   jeton est write-only — le champ reste vide, sauvegarder un champ vide
   conserve celui mémorisé. Choisis le **lecteur par défaut** que les
   commandes vocales doivent cibler.

## Page du dashboard

- **Ligne de statut** — point d'atteignabilité, l'adresse du serveur MA et
  un bouton **Ouvrir Music Assistant** qui ouvre le web-dashboard de MA
  lui-même (raccourci d'intégration maximale ; la gestion de la
  bibliothèque, les providers et les réglages de MA vivent là).
- **Lecteurs** — une ligne par lecteur MA : nom, point d'état, ce qui joue
  (titre · artiste, artwork), boutons de transport (play/pause, précédent,
  suivant, stop) et un curseur de volume. Les lecteurs groupés montrent
  leur nom de groupe.
- **Recherche** — une seule entrée cherche dans toute la bibliothèque
  (morceaux, albums, artistes, playlists, radio) ; chaque hasard a un
  bouton de lecture qui le lance sur le lecteur choisi.
- **Joué récemment** — les derniers éléments dont MA se souvient, un tap
  pour rejouer.

## Voix / agent

Le tool `media_library` est exposé à l'agent (rôle user), si bien que des
phrases comme celles-ci marchent dans chaque langue que holai parle :

| dis | l'agent fait |
|---|---|
| « joue <n'importe quoi> » / « mets un peu de jazz dans la cuisine » | `play` — cherche dans la bibliothèque, joue la meilleure correspondance sur le lecteur par défaut (ou nommé) |
| « mets la musique en pause » / « reprends » / « stop » | `pause` / `resume` / `stop` |
| « morceau suivant » / « précédent » | `next` / `previous` |
| « volume sur 30 » / « plus fort » / « plus doux » | `volume` (level / up / down) |
| « qu'est-ce qui joue ? » | `now` — le morceau et le lecteur actuels |
| « quels haut-parleurs y a-t-il ? » | `players` — liste avec états |
| « trouve <chanson> » | `search` — liste les correspondances, puis « joue le deuxième » |

Actions : `play`, `pause`, `resume`, `play_pause`, `stop`, `next`,
`previous`, `volume`, `players`, `now`, `search`, `recent`, `status`.

## Commandes d'API utilisées

Tous les appels sont des `POST <ma-url>/api` avec `{message_id, command,
args}` et `Authorization: Bearer <token>` (catalogue complet des
commandes : `http://<ma-host>:8095/api-docs`) :

| commande | utilisée pour |
|---|---|
| `players/all` | liste des lecteurs + états (dashboard, tool) |
| `players/cmd/play_pause` · `pause` · `resume` · `stop` · `next` · `previous` | transport |
| `players/cmd/volume_set` · `volume_up` · `volume_down` | volume (0–100) |
| `player_queues/play_media` | démarrer des médias (uri de la recherche) dans une queue |
| `player_queues/all` · `player_queues/items` | en lecture / contenu de la queue |
| `music/search` | recherche bibliothèque (`search_query`, `media_types`, `limit`) |
| `music/recently_played_items` | joué récemment |

L'artwork est proxifié via la route du plugin (`GET …/artwork?u=…&token=…`)
parce que les balises `<img>` ne peuvent pas envoyer l'entête
Authorization.

## Notes

- Quand MA est injoignable, la ligne de statut montre un point hors ligne
  avec un indice, et le tool répond par un message actionnable — la voix
  continue de fonctionner pour tout le reste.
- La db de holai ne stocke que les lignes de configuration ci-dessus ;
  l'état propre de MA (bibliothèque, lecteurs, queues) vit entièrement
  dans le répertoire data du serveur MA.
- MA doit être joignable depuis le conteneur du core — dans le réseau
  compose utilise `host.docker.internal:8095` (Docker Desktop) ou le nom
  du conteneur MA / l'IP de l'hôte de ton installation.
