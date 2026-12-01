# backup — zip de reprise après sinistre & restauration

Le filet de sécurité de l'installation holai entière : il pack **un fichier
zip** qui embarque la configuration complète — rien que la base de
données SQLite de la maison, qui contient tout (utilisateurs, réglages,
variables d'env, sélection/lock des plugins, table config et les lignes
d'état propres de chaque plugin), si bien qu'une instance neuve sur du
matériel neuf redevient la vieille maison après une restauration. Si la
boîte meurt, le zip est sur Google Drive (par défaut) ou FTP/S3.

Le plugin est réservé aux admins (scope admin), tout se gère sur la page
plugin « Backup & restore ».

## Ce qui va dans le zip

```
manifest.json          app "holai", kind "backup", createdAt, dbBytes
db/holai.db            consistent SQLite snapshot (WAL) with ALL state
files/<plugin>/…       les répertoires qu'un plugin DÉCLARE pour backup
```

Tout l'état persistant d'holai vit dans `data/` (voir
[../architecture.md](../architecture.md)) ; l'état de chaque plugin est des
lignes de la db centrale (`ctx.sqlStore`), pas des fichiers par plugin.
C'est pourquoi ce zip plus une installation neuve, c'est la maison
complète : utilisateurs, connexions, voix, plugins, leurs comptes
connectés et leurs réglages. En plus, l'archive emporte tout répertoire
que le manifest d'un plugin déclare comme `backup.include` (p. ex. le
[coffre obsidian](obsidian.md) — fichiers md modifiables par l'utilisateur
qui ne vivent que dans le système de fichiers) ; la case **« Sauvegarder
les dossiers de données des plugins »** de la page du plugin (activée par
défaut) décide si ces dossiers partent dans l'archive. Limites : fichier
unique 12 Mo, 192 Mo par sauvegarde, les pièces jointes plus lourdes sont
sautées. Une restauration échange exactement les dossiers déclarés ; les
plugins sans déclaration gardent leurs fichiers actuels.

- Les médias (`data/audio`, clips caméra dans leur volume propre,
  parole des réponses) ne sont **pas** inclus volontairement — c'est
  régénérable, pas de la configuration.
- Le zip contient des **secrets** (tokens, clés d'API du magasin d'env) —
  ne le stockez que dans le cloud connecté, ne le circulez pas par mail.

## Programmation & rétention

Périodicité (page plugin, réglable aussi par la voix via l'agent) :

| mode | signification |
|---|---|
| `change` | une sauvegarde après chaque changement de réglages — l'empreinte de mtime de la db du core est surveillée ; une période de 5 minutes de calme réduit les rafales d'éditions à une sauvegarde |
| `daily` | une fois par jour (défaut) |
| `weekly` | une fois tous les 7 jours |
| `off` | sauvegardes seulement via le bouton « Create backup now » / le tool de l'agent |

**Retient** (défaut **3**) : les N dernières sauvegardes sont conservées —
à la fois comme zips locaux
(`data/plugin-data/backup/backups/`) et dans chaque destination cloud ;
les plus anciennes sont supprimées automatiquement. La liste de la page
est un **journal des exécutions** (les 50 dernières), pas l'ensemble des
sauvegardes stockées : les lignes dont le zip a été supprimé par la
rétention y restent — grisées, marquées « supprimé par la rétention »,
sans téléchargement/application — et une telle ligne s'efface avec
Supprimer comme les autres.

## Destinations de stockage (Google Drive par défaut)

- **Google Drive** (défaut, déplié) : la même connexion OAuth à un seul
  bouton que les autres plugins Google — pressez *Connect*, consentement
  dans la popup, fini. Demande `GOOGLE_CLIENT_ID` /
  `GOOGLE_CLIENT_SECRET` dans l'écran Env variables (et la URI de
  redirection enregistrée
  `/api/v1/oauth/google/callback` — voir
  [../agent-and-language.md](../agent-and-language.md)). Les uploads vont
  dans un dossier Drive (nom configurable, défaut `holai backups`, créé
  s'il manque). N'importe quel nombre de comptes peut être connecté ; le
  premier fait l'upload.
- **FTP** (replié par défaut) : hôte, port, utilisateur, mot de passe,
  répertoire optionnel. FTP simple sur TCP (pas de FTPS), mode passif.
- **S3** (replié par défaut) : endpoint, région, bucket, access key,
  secret key, préfixe optionnel. Fonctionne avec AWS et tout stockage
  compatible S3 (MinIO, B2, Scaleway …), signature V4.

Chaque sauvegarde est téléversée en même temps à **toute destination
configurée** (un crash matériel peut tuer le réseau aussi — plus d'une
destination est une assurance peu coûteuse), plus la copie locale sur la
boîte.

## Restauration

1. **Téléversez** le zip sur la page plugin (ou glissez-le) — le plugin
   lit le manifest, valide la db et montre un résumé : horodatage de la
   sauvegarde, taille de la db et liste des plugins enregistrée dans le
   manifest.
2. **Appliquez** — derrière une boîte de confirmation, parce qu'appliquer
   efface la configuration courante (le texte de confirmation l'énonce ;
   taper n'est pas exigé, la question d'intention suffit). Avant
   l'effacement, le plugin crée automatiquement une **sauvegarde de
   sûreté** de l'état courant, si bien qu'un apply est toujours
   réversible.
3. **Redémarrez** le core (la page le dit) — le fichier SQLite est
   remplacé sur disque et le processus neuf charge les
   utilisateurs/réglages restaurés. Après tout redémarrage docker/core,
   la maison restaurée est en service (les données de connexion
   reviennent de la sauvegarde — y compris le mot de passe admin valide
   à la création du zip).
4. **Annuler** — tant qu'une copie de sûreté existe, « Undo last
   restore » applique à nouveau l'état d'avant la restauration (avec sa
   propre confirmation + redémarrage).

Installation neuve sans instance antérieure : lancez holai une fois,
connectez-vous, activez le plugin backup, téléversez le zip, confirmez,
redémarrez. Fini.

## Actions du tool (POST /api/v1/tools/backup, rôle admin)

| action | quoi |
|---|---|
| `status` | programmation courante, nombre retenu, destinations, dernière sauvegarde (quand, taille, où elle est allée), dernière restauration |
| `run` | créer une sauvegarde maintenant (comme le bouton) |

La restauration n'a volontairement **aucun** tool d'agent — effacer la
maison par la voix est une opération uniquement UI, confirmée.

## Résolution des problèmes

- Le bouton Connect signale des identifiants manquants → renseignez
  d'abord `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (écran Env variables).
- « no storage destination configured » → connectez un compte Drive (ou
  remplissez FTP/S3) ; les sauvegardes locales se créent quand même sans
  aucune destination.
- La restauration refuse le zip → il doit être une sauvegarde holai
  (manifest avec `app: "holai"`, `kind: "backup"`) et contenir
  `db/holai.db`.
- Après un apply tout se comporte bizarrement → lancez « Undo last
  restore » (il restaure exactement l'état d'avant l'apply) ou téléversez
  un zip plus ancien depuis le cloud.
