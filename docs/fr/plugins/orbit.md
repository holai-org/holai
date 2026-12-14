# orbit — le lieu, l'heure et la journée autour de vous

Le plugin combiné géo/date-heure/calendrier : il dit à l'assistant **où
se trouve la maison, l'heure qu'il y est, la météo, les jours fériés
publics et qui fête son anniversaire**. L'agent le choisit pour « quel
temps fait-il », « rappelle-moi à 7 h 30 », « quand est Pâques », « qui a
son anniversaire bientôt » — et le fallback de chat Ollama reçoit une
ligne `facts` concentrée sur tout ça à chaque tour, si bien que les
questions générales (« est-ce une semaine de jours fériés en Pologne ? »)
reçoivent une réponse avec de vraies données au lieu d'hallucinations.

Tout tourne sans clés d'API sur des services publics gratuits ; hors
ligne, le plugin signale ce qu'il n'a pas pu récupérer et ne fait jamais
échouer le tour vocal.

## Installation

Plugin intégré (écran Plugins → activer). Il utilise :

- Le géocodage et les prévisions **Open-Meteo**
  (`api.open-meteo.com`, `geocoding-api.open-meteo.com`) — sans clé, sans
  quota ;
- **Nager.Date** (`date.nager.at`) pour les jours fériés publics par code
  de pays ISO (le pays du lieu de la maison est dérivé automatiquement du
  lieu défini).

## Configuration

1. Voix : « set the home location to [*Berlin*] » — ou l'UI admin.
2. UI admin : le champ Place géocode le nom (suggestions d'Open-Meteo,
   cliquez-en une). L'enregistrement stocke lat/lon, le pays et le fuseau
   horaire local — tout date/heure/alarmes ultérieures est évalué dans ce
   fuseau, pas celui du serveur. La langue des pushs planifiés (alarmes,
   rappels d'anniversaires et de jours fériés) se change sur la page du
   plugin — défaut anglais.

La page du plugin est divisée par logique : une **ligne d'état** (date et
heure locales et température actuelle) et la section **domicile** —
l'adresse actuelle (nom, région, pays, coordonnées, fuseau horaire)
s'affiche immédiatement dans une seule carte, et le **sélecteur de carte
sans clé** — une carte Leaflet intégrée (tuiles OpenStreetMap,
vendorisées, sans clés d'API) — la remplace **dans la même carte**
seulement s'il n'y a pas encore de lieu ou après un clic sur « Modifier »
(« Fermer » ramène à la vue d'adresse) : cliquez pour poser l'épingle et
confirmer « Set as home », ou pressez « My location » (géolocalisation du
navigateur). La carte s'initialise en différé — la page ne charge pas de
tuiles tant que le sélecteur n'est pas vraiment ouvert. Les coordonnées
de l'épingle reçoivent un nom lisible par l'humain via le reverse
geocoding de Nominatim (lui aussi sans clé), si bien que l'action du tool
`set_location` accepte aussi bien un nom de `place` que `latitude` +
`longitude`. La **langue des pushs** pour les notifications planifiées vit
dans sa propre section en bas de la page — elle fixe la langue des seuls
pushs proactifs du plugin (alarmes, anniversaires, jours fériés) ; les
réponses vocales suivent toujours la langue de la demande de
l'utilisateur.

## Actions du tool (POST /api/v1/tools/orbit)

| action | params supplémentaires | quoi |
|---|---|---|
| `status` | – | l'instantané tout-en-un : lieu, heure locale, météo maintenant, alarmes, prochains anniversaires/fériés |
| `facts` | – | la même chose en une seule ligne compacte — c'est ainsi que l'appelle Ollama |
| `now` | – | date, heure, jour de la semaine, fuseau horaire de la maison |
| `set_location` | `place` | géocode un nom de lieu et en fait le lieu de la maison |
| `weather` | `days?` (1–7, défaut 3), `place?` | prévisions pour la maison (ou un autre lieu) |
| `alarms` | – | liste des alarmes posées |
| `alarm_add` | `time` (HH:MM) OU BIEN `in` (`15`, `"15m"`, `"2h30"`, `"1:30"` = minutes/intervalle — la forme « pose une alarme dans 15 minutes »), `date?` (`YYYY-MM-DD`, `DD.MM.`, `today`/`tomorrow` — défaut aujourd'hui), `label?`, `repeat?` (`once`/`daily`/`weekdays`), `weekdays?` (`Mon,Wed` ou `1,3`) | pose une alarme (les intervalles relatifs se résolvent en heure absolue dans le fuseau de la maison ; les alarmes datées ne peuvent pas être dans le passé) ; se déclenche comme un push téléphone (event bus `notify`) et énoncé sur la colonne cible (`speaker?`, p. ex. « cuisine ») — ou sur toutes quand aucune cible |
| `alarm_remove` | `id` ou `all: true` | supprimer une alarme / toutes les alarmes |
| `birthdays` | – | anniversaires par jours restants |
| `birthday_add` | `name`, `date` (YYYY-MM-DD ou DD.MM.) | ajouter une personne (aussi par la voix) |
| `birthday_remove` | `name` | retirer une personne |
| `birthdays_import` | `text` | coller une liste de contacts (une par ligne : `Name, YYYY-MM-DD` ; tolérant CSV/point-virgule/deux-points) |
| `holidays` | `country?` (ISO-2), `year?` | jours fériés publics de Nager.Date avec les énoncés « prochain dans N jours » |

La forme du résultat est le standard `{success, message, data}` — le
message est ce que l'agent prononce : « alarme des jours de semaine posée
à 7 h 30 pour les lumières de la cuisine », « 3 anniversaires cette
semaine : Anna dans 3 jours (le 22), … ».

## Rappels d'anniversaires & alarmes (event bus de l'hôte)

Le plugin maintient un planificateur qui tourne dans le processus du
core :

- chaque alarme qui correspond à la minute courante dans le fuseau de la
  maison se déclenche exactement une fois
  (`ctx.publish('notify', …)` → le hub pousse aux téléphones) ;
  les alarmes `once` sont marquées faites ensuite ; la colonne l'annonce au déclenchement : avec une cible `speaker`
  (« cuisine »), seule cette colonne la joue, sans cible — toutes ; les
  événements de danger de priorité `alarm` sonnent comme « Alarme ! … »
  sur toutes les colonnes (voir [speaker.md](../speaker.md) « Alarmes »).
- anniversaires : une fois par jour (9 h heure de la maison) — qui en a
  un **aujourd'hui** et qui dans les 7 prochains jours ;
- fériés : quand le prochain férié public est à moins de 3 jours, un
  avis quotidien unique.

L'état de déclenchement est persisté (magasin SQLite
`plugin-orbit-…`), si bien que le redémarrage du core ne peut pas
dédoubler le déclenchement de la même minute. La suppression des données
du plugin remet alarmes et anniversaires à vide.

## UI admin

Écran Plugins → page orbit : ligne de statut, recherche de lieu, table
des alarmes (ajout/suppression/activation), table des anniversaires avec
import (coller une liste ou charger un fichier CSV/JSON du disque) et les
fériés de l'année. Entièrement traduite (toutes les sept langues) comme
le reste du dashboard.

## Résolution des problèmes

- « no location set … » → le lieu n'a jamais été défini (`set_location`
  ou UI).
- Les erreurs météo/fériés sont répondues textuellement quand leur
  service est tombé — réessayez plus tard ; les alarmes et les rappels
  ne sont pas affectés (ils n'ont besoin que de l'heure locale).
- Un push silencieusement absent → vérifiez le hub des téléphones
  ([../hub.md](../hub.md)) ; le type du bus d'événements est `notify`.
