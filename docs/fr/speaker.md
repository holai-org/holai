# Enceinte intelligente — Raspberry Pi + ReSpeaker

`speaker/` — un terminal vocal LAN toujours allumé pour le noyau holai. Il
transforme un Raspberry Pi équipé d'un ReSpeaker 2-Mic HAT en enceinte
intelligente : il écoute localement un mot d'éveil, enregistre la commande
parlée, l'envoie par le **même** pipeline vocal que le client Flutter
(`POST /voice`) et joue la réponse parlée. Sans cloud ni comptes
supplémentaires — toute la conversation reste dans le LAN de la maison.

## Fonctionnement

Le pont est un unique processus Python exécutant cette boucle :

| État | LEDs | Ce qui se passe |
|---|---|---|
| **Repos** | éteintes (tamisées) | le flux du micro alimente le modèle openWakeWord |
| **Mot d'éveil détecté** | bleu | le signal de confirmation joue — une courte garde écarte sa traînée pour qu'elle ne termine pas la capture trop tôt — puis l'enregistrement démarre |
| **Enregistrement** | bleu | un VAD à énergie termine la capture après le silence (`silence_ms`) ou à `max_ms` ; une pause juste après une COURTE rafale de parole (traînée du mot d'éveil, faux départ) ne la termine pas — la vraie commande peut suivre après une respiration (`max_gap_ms`) |
| **Dictée** | violet | dictée longue — des données, pas une commande : les segments wav partent en arrière-plan pendant que vous parlez ; le mot d'éveil la termine |
| **Réflexion** | ambre | le wav part vers `POST /voice` (champ multipart `audio`, JWT Bearer) |
| **Parole** | vert | la réponse est jouée : l'`audioId` de la réponse est récupéré via `GET /audio/:id` et joué sur la sortie ligne du HAT |
| **Fenêtre de relance** | vert tamisé | pendant `followup.window_ms` (10 s par défaut), toute parole lance une nouvelle commande **sans** mot d'éveil — conversation naturelle ; pendant `followup.echo_ms` juste après une réponse jouée, les départs de parole sont ignorés — la réverbération de la réponse ne peut pas lancer une capture fantôme |
| **Erreur** | rouge | échec réseau / authentification / STT-TTS — l'état s'éteint après quelques secondes et la boucle revient au repos |

**Volume à la voix.** Les commandes de volume n'atteignent jamais le noyau :
le pont les reconnaît dans le transcript retourné et règle son propre
mixeur ALSA, puis confirme le nouveau niveau via `/tts` du noyau.
"louder" / "quieter" décalent de
±10 points de pourcentage depuis le niveau ACTUEL (plafonné à 100 / 0),
"max volume" / "min volume" sautent aux extrêmes, et un pourcentage
absolu fixe le niveau exactement : "volume 30" — avec
"to" ou sans ; les valeurs au-dessus de 100 sont plafonnées à 100.

**Mode dictée.** Dites le mot d'éveil puis « dictée » (ajoutez « dans mon
document » ou « dans une note » pour les cibles docs/obsidian) : la LED
passe au violet et l'enceinte enregistre pendant des MINUTES voire des
HEURES — ce sont des données (un message vocal / du texte de document),
pas une commande IA. L'enregistrement part vers le noyau en segments wav
de ~`dictation.chunk_seconds`, envoyés en arrière-plan pendant que vous
continuez de parler (le serveur transcrit chaque segment immédiatement) ;
rien n'est rejoué et le VAD ne vous coupe pas. Redites le mot d'éveil
pour TERMINER la dictée : le dernier segment partiel part comme chunk
final, le noyau livre la transcription — une carte dans la conversation
avec l'enregistrement complet, un document Google enrichi ou une note
Obsidian — et l'enceinte joue la confirmation parlée. À la limite de
2 heures, le noyau finalise tout seul.


La commande comme la réponse suivent la sémantique normale de `POST /voice` :
multipart `audio` (wav 16 kHz mono PCM) en entrée, JSON + `audioId` en
sortie. Il n'existe aucun code serveur spécifique à l'enceinte — le pont est
simplement un autre client vocal, donc toutes les fonctions du pipeline
(commandes de langue, commandes dynamiques de fournisseur, outils, seconde
chance) fonctionnent depuis l'enceinte automatiquement.

## Matériel et prérequis système

- Raspberry Pi (Zero 2 W / 3 / 4 / 5 — le Pi Zero 2 W suffit ; openWakeWord
  est la partie la plus lourde)
- ReSpeaker 2-Mic HAT (SEEED, codec wm8960) — array de micros **et** sortie
  ligne pour l'audio de réponse ; ses 3 LEDs APA102 embarquées servent à
  l'état
- Haut-parleurs ou casque branchés sur le jack 3,5 mm du HAT
- SPI activé sur le Pi (`dtparam=spi=on`), le pilote Seeed wm8960 installé
  (voir [installation sur le HAT](#installation))
- Un noyau holai joignable sur le LAN (port par défaut `:8080`)

## Authentification

Créez un utilisateur dédié à l'enceinte dans le tableau de bord admin (p. ex.
`speaker`, rôle *user* — l'enceinte n'a pas besoin de droits admin) et
renseignez les identifiants dans `config.yaml`. Le pont se connecte avec
`POST /auth/login` et se reconnecte de façon transparente sur un 401 —
l'expiration du token ne demande jamais d'action manuelle.

## Configuration

Copiez `speaker/config.example.yaml` en `speaker/config.yaml` puis éditez :

| Clé | Défaut | Signification |
|---|---|---|
| `core.url` | `http://holai.local:8080` | URL de base du noyau (LAN) |
| `core.username` / `core.password` | — | l'utilisateur dédié de l'enceinte |
| `audio.mic_device` | `plughw:CARD=aic3104soundcar,DEV=0` | périphérique de capture ALSA (voir `arecord -l` ; install.sh le détecte et le répare) |
| `audio.play_device` | `default` | périphérique de lecture ALSA pour les réponses |
| `audio.channels` | `2` | le HAT capture en stéréo ; les canaux sont mixés en mono |
| `audio.sample_rate` | `16000` | 16 kHz fixes (contrat du pipeline) |
| `audio.cue` | `true` | court bip à deux tons après le mot d'éveil — indique que l'enregistrement a commencé |
| `audio.debug_dump` | `false` | enregistrer chaque commande dans `/tmp/holai-last-command.wav` pour inspection |
| `wake.model` | `hey_jarvis` | modèle openWakeWord — un nom intégré, un chemin, ou le nom simple d'un `.onnx`/`.tflite` personnalisé posé à côté de `config.yaml` (un `.tflite` explicite exige tflite-runtime, indisponible sur Python ≥ 3.13) |
| `wake.threshold` | `0.5` | score de détection déclenchant le mot d'éveil |
| `record.silence_ms` | `900` | silence final qui termine une commande |
| `record.min_ms` | `400` | les captures plus courtes sont écartées (chocs/clics) |
| `record.max_ms` | `12000` | plafond strict d'une commande |
| `record.energy_threshold` | `600` | un RMS au-dessus compte comme de la parole (augmentez près de la TV) |
| `record.min_level` | `600` | les captures dont le RMS moyen est plus bas sont écartées avant le STT (sinon Whisper hallucine) |
| `record.min_speech_ms` | `1000` | une parole plus courte est une traînée du mot d'éveil / un faux départ — le premier silence qui suit NE termine PAS la capture, la commande peut suivre après une pause |
| `record.max_gap_ms` | `2500` | délai d'abandon après une courte rafale de parole : rien n'a suivi, donc la capture est écartée (un mot d'éveil seul ne part jamais comme question) |
| `record.no_speech_ms` | `2500` | délai d'abandon pour une capture sans aucune parole comptée |
| `followup.window_ms` | `10000` | combien de temps après une réponse la parole suivante saute le mot d'éveil (`0` = désactivé) |
| `followup.energy_threshold` | `800` | seuil (plus élevé) de démarrage de parole dans la fenêtre de relance |
| `followup.echo_ms` | `500` | juste après une réponse jouée, la fenêtre de relance ignore les départs de parole pendant ce temps (garde anti-réverbération) |
| `dictation.chunk_seconds` | `120` | longueur du segment envoyé pendant une longue dictée (voir Mode dictée ci-dessus) |
| `alarms.enabled` | `true` | le veilleur d'alarmes interroge le core sur les événements dangereux (règles de priorité dans le tableau) et LIT chaque événement ALARM à voix haute dès sa publication |
| `alarms.poll_seconds` | `5` | la fréquence d'interrogation de `GET /events/alarms` (un simple sondage REST — pas de websocket ouvert) |
| `speaker.name` | *(vide)* | le nom de cet appareil — une alarme/minuteur ciblé (« minuteur dans la cuisine ») n'est énoncé QUE sur la colonne correspondante ; vide — cet appareil joue les événements diffusés (alarmes de danger + alarmes sans cible). Le nom sert aussi de cible de lecture par défaut pour les commandes vocales (« mets du jazz », dit ici, joue ici) |
| `leds.enabled` | `true` | retour d'état APA102 (auto-désactivé si SPI indisponible) |
| `leds.spi_bus` / `leds.spi_dev` | `0` / `1` | le 2-Mic HAT expose ses LEDs sur `/dev/spidev0.1` (0.0 est pris par le codec) |
| `leds.count` / `leds.brightness` | `3` / `31` | nombre de LEDs (luminosité sur échelle 0–31) |

Toutes les clés sont optionnelles sauf `core.url` + identifiants — des
valeurs par défaut raisonnables couvrent l'installation standard du 2-Mic
HAT.

## Alarmes

Le core étiquette chaque événement publié d’une priorité — les règles se définissent à la main dans le tableau (les événements n’arrivent que dans le futur) : `moderate` = une notification sur les téléphones, `alarm` = réaction immédiate.

Le pont fait tourner un petit thread veilleur (requests uniquement, aucune dépendance nouvelle) : toutes les `alarms.poll_seconds` il lit `GET /events/alarms?since=…` et, pour chaque événement **alarm**, synthétise « Alarme ! <message> » via `POST /tts` et le joue immédiatement sur le line-out. Les événements moderate sont pour les téléphones seulement — l’enceinte se tait. Les alarmes et minuteurs d’orbit dictés à la voix portent une cible `speaker` et un drapeau `speak` : ils sont énoncés SANS le préfixe « Alarme ! » et seulement sur la colonne correspondante (comparaison en sous-chaîne avec `speaker.name`) ; sans cible, toutes les colonnes les jouent. Les téléphones reçoivent la poussée dans tous les cas. Si le TTS est en panne, l’annonce est sautée avec une ligne de log (les téléphones reçoivent quand même leur notification). Remarque : une alarme lue peut être captée par le propre micro du pont si elle tombe dans une fenêtre follow-up ; les gardes de parole minimale rendent cela inoffensif (une simple annonce n’est jamais une commande valide — pas de wake word, et le LLM répond juste une fois).

## Consentement (permissions de l'IA)

La porte de permissions IA du core ([architecture.md](architecture.md) « Permissions de l'IA et consentement ») suspend un appel de contrôle d'un outil ou d'un provider externe jusqu'à la réponse de l'utilisateur. Sur les téléphones la réponse est un dialogue ; l'enceinte demande à voix haute : un thread veilleur (`consent.py`) interroge `GET /consent/pending` toutes les `consent.poll_seconds` et, pour chaque demande, prononce « Demande de permission. Puis-je utiliser <name> ? Dis oui ou non » via `POST /tts`, capture `consent.answer_seconds` d'audio du flux micro partagé et l'envoie à `POST /stt` pour l'analyser. Un oui clair répond à `POST /consent/respond` avec `allow` (une fois — « toujours autoriser » vit dans le dialogue de l'app) ; une réponse peu claire, le silence ou toute panne est un **refus** — le consentement n'est jamais deviné. Les demandes de l'utilisateur de l'enceinte n'apparaissent que pendant que le thread principal attend dans `POST /voice`, donc le micro est libre et la lecture des images sans conflit ; une question parlée qui tombe dans le micro est traitée par les mêmes gardes que les annonces d'alarme (ci-dessus). Si le core est plus ancien que les endpoints de consentement, le veilleur attend simplement (il logge le 404 une fois).

| clé | défaut | quoi |
|---|---|---|
| `consent.enabled` | `true` | les demandes de permission IA sont prononcées et répondues par une capture oui/non |
| `consent.poll_seconds` | `2` | à quelle fréquence le veilleur interroge le core sur les demandes ouvertes |
| `consent.answer_seconds` | `5` | combien de temps le micro écoute la réponse oui/non |

## États des LEDs

| État | Couleur |
|---|---|
| repos | blanc tamisé (pulsation à peine visible) |
| mot d'éveil / enregistrement | bleu |
| dictée | violet |
| réflexion | ambre |
| parole | vert |
| fenêtre de relance | vert tamisé |
| erreur | rouge |

## Installation

Sur le Pi, copiez le dossier `speaker/` du dépôt et lancez UN script :

```bash
cd speaker
bash install.sh
```

`install.sh` fait toute la configuration et est idempotent — relancez-le
quand il le demande ou après une mise à jour du pont :

1. installe les dépendances apt et ajoute les paramètres de bus dans
   `/boot/firmware/config.txt` (`dtparam=spi=on` pour les LEDs,
   `dtparam=i2c_arm=on` pour le codec — il doit répondre à l'adresse I²C
   `0x1a`, vérification : `i2cdetect -y 1`),
2. quand `arecord -l` ne montre aucune carte de capture, en monte une à
   chaud — d'abord l'overlay STANDARD `wm8960-soundcard` fourni par le
   noyau RPi, puis (les clones répondent à une autre adresse I²C, p. ex.
   `0x18` au lieu de `0x1a`) un overlay minimal lié à l'adresse détectée, essayant les familles
   de codecs connues (wm8960, TLV320AIC3104) et persisté dans
   `config.txt` ; et seulement en
   dernier recours le pilote hors-noyau Seeed
   (`respeaker/seeed-voicecard`, téléchargement tarball — sans compte
   GitHub ; `install_arm64.sh` sur un OS 64 bits). Aucun reboot n'est
   nécessaire ; il n'est demandé qu'en secours si la carte n'apparaît
   quand même pas ; une fois la carte active, **install.sh** active aussi les
   chemins de mixeur capture/sortie du codec et les enregistre avec
   `alsactl store` — sinon ils sont réinitialisés à chaque redémarrage),
3. crée le venv python avec toutes les dépendances du pont (openWakeWord
   tourne sur onnxruntime — voir dépannage plus bas) et précharge les
   modèles de mot d'éveil,
4. génère au premier lancement un `config.yaml` avec la carte micro
   détectée et le périphérique SPI des LEDs pré-remplis (un
   `config.yaml` existant n'est jamais modifié — sauf si `mic_device`
   désigne un périphérique ALSA inexistant, p. ex. un placeholder oublié
   ou un id de carte obsolète : il est auto-réparé vers la carte
   détectée et le service est redémarré),
5. enregistre le service systemd `holai-speaker`.

Ensuite :

```bash
nano config.yaml                       # core.url + identifiants de l'enceinte
sudo systemctl enable --now holai-speaker
journalctl -u holai-speaker -f
```

Un `config.yaml` qui porte encore le mot de passe par défaut laisse le
service volontairement désactivé.

Lancement manuel (sans systemd) :

```bash
cd speaker
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m holai_speaker --config config.yaml
```

Les journaux vont dans le journal (`journalctl -u holai-speaker -f`) ou sur
stdout ; chaque échange apparaît aussi dans le journal d'audit du noyau et
dans le fil du client téléphone (utilisateur de l'enceinte), comme pour tout
autre client vocal.

## Dépannage

- **`POST /voice` renvoie 502 avec l'URL d'un service** — les conteneurs
  STT/TTS sont inatteignables depuis le noyau ; c'est une dégradation
  attendue, voir [getting-started.md](getting-started.md).
- **Aucun périphérique de capture** — `arecord -l` ne liste aucune carte :
  le pilote Seeed manque (installez `respeaker/seeed-voicecard`, voir
  installation) ou `dtparam=i2c_arm=on` n'est pas activé. Une carte
  existe mais `arecord` se plaint "Unknown PCM" : mettez dans
  `audio.mic_device` le vrai nom de la carte, p. ex.
  `plughw:CARD=wm8960soundcard,DEV=0` — le pont journalise la liste des
  cartes sur cette erreur.
- **Le micro enregistre le silence après un redémarrage** — les chemins
  de mixeur du codec (interrupteurs d'entrée, gain, HPF) reviennent aux
  valeurs par défaut à chaque boot ; install.sh les active et les
  enregistre (`alsactl store`) — relancez-le, ou réglez-les à la main et
  refaites `sudo alsactl store`.
- **Le mot d'éveil ne se déclenche jamais** — le pont journalise `wake
  scores peak …` toutes les 3 s ; mettez `wake.threshold` juste sous les
  pics que produit votre phrase (augmentez-le s'il se déclenche sans
  vous).
- **Les LEDs ne s'allument jamais** — vérifiez que `/dev/spidev0.1` existe
  (SPI activé) et que l'utilisateur est dans les groupes `spi` + `gpio`
  (`sudo usermod -aG spi,gpio <user>`) ; sans LEDs le pont continue de
  tourner (elles se désactivent automatiquement).
- **La fenêtre de relance se déclenche avec le bruit de la TV** — augmentez
  `record.energy_threshold` et `followup.energy_threshold`, ou mettez
  `followup.window_ms: 0`.
- **`capture discarded (…)` juste après le bip** — le journal nomme la
  raison : `no speech within 2.0 s` signifie que vous avez parlé plus
  tard que le délai qu'attend le pont après le signal (parlez juste
  après le bip) ; `too short` signifie qu'un simple choc ou clic a été
  capté. La traînée du bip et son écho sont écartés par une courte garde
  — ils ne peuvent plus terminer la capture avant que vous parliez.
- **Le mot d'éveil se déclenche tout le temps / jamais** — ajustez
  `wake.threshold` (par petits pas) ; un modèle de mot-clé personnalisé peut
  être entraîné avec les outils d'openWakeWord et référencé par chemin dans
  `wake.model`.
- **`tflite-runtime` n'a aucune version installable** ("No matching
  distribution found") — le backend par défaut d'openWakeWord ne publie pas
  de wheels pour Python ≥ 3.13 (Raspberry Pi OS Trixie) ; `install.sh`
  installe openWakeWord sans ses dépendances épinglées et le pont l'exécute
  automatiquement sur onnxruntime avec la variante `.onnx` du modèle — rien
  à faire.
- **La réponse joue avec un volume différent seulement sur l'enceinte** —
  `alsamixer` sur le Pi (carte `wm8960soundcard`) contrôle le gain de
  sortie ; le pont n'y touche pas.

## Fichiers

```
speaker/
├── config.example.yaml   # modèle de configuration (copier en config.yaml)
├── install.sh            # installation en un script : bus + pilote Seeed + dépendances + config + systemd
├── holai-speaker.service # modèle d'unité systemd
├── fix-codec-card.sh      # sauvetage d'overlay en une commande pour les cartes TLV320AIC3104 (v2.0)
├── requirements.txt
├── README.md             # renvoi court vers cette page
└── holai_speaker/
    ├── __main__.py       # point d'entrée + boucle d'états principale
    ├── config.py         # chargement de la configuration + valeurs par défaut
    ├── core.py           # client HTTP du noyau (login, /voice, /audio)
    ├── audio.py          # flux arecord, VAD, assemblage wav, lecture
    ├── wake.py           # enveloppe openWakeWord (import différé)
    ├── leds.py           # retour d'état APA102 (dégradation gracieuse)
    └── volume.py         # contrôle local du volume à la voix (mixeur de cet appareil)
```
