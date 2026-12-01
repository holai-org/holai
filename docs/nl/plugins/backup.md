# backup — noodherstel-zip & restore

Het vangnet voor de hele holai-installatie: het pakt **één zip-bestand** dat
de volledige configuratie bevat — uitsluitend de SQLite-homedatabase, die
alles omvat (gebruikers, instellingen, env-variabelen,
plugin-selectie/lock, config-tabel en de eigen toestandsrijen van elke
plugin), zodat een verse instance op nieuwe hardware na een restore weer
het oude huis wordt. Gaat de box dood, dan staat de zip op Google Drive
(standaard) of FTP/S3.

De plugin is admin-only (admin-scope), alles wordt beheerd op de
plugin-pagina "Backup & restore".

## Wat er in de zip gaat

```
manifest.json          app "holai", kind "backup", createdAt, dbBytes
db/holai.db            consistent SQLite snapshot (WAL) with ALL state
files/<plugin>/…       de mappen die een plugin DECLAREERT voor backup
```

De hele persistente toestand van holai leeft in `data/` (zie
[../architecture.md](../architecture.md)); de toestand van elke plugin zijn
rijen van de centrale db (`ctx.sqlStore`), geen per-plugin-bestanden.
Daarom is deze zip plus een verse installatie het complete huis:
gebruikers, logins, voices, plugins, gekoppelde accounts en hun
instellingen. Bovendien draagt het archief elke map die het manifest van
een plugin declareert als `backup.include` (bijv. de
[obsidian-kluis](obsidian.md) — door de gebruiker bewerkte md-bestanden die
alleen in het bestandssysteem leven); het vinkje **„Ook back-ups maken van
de plugin-datamappen“** op de plugin-pagina (standaard aan) bepaalt of ze
meereizen. Beperkingen: één bestand 12 MB, 192 MB per backup, grotere
bijlagen worden overgeslagen. Een restore verwisselt precies de
gedeclareerde dirs; plugins zonder declaratie houden hun huidige
bestanden.

- Media (`data/audio`, cameraclips in hun eigen volume, antwoordspraak) is
  bewust **niet** inbegrepen — het is regenereerbaar, geen configuratie.
- De zip bevat **secrets** (tokens, API-sleutels van de env-store) — berg
  hem uitsluitend op in de gekoppelde cloud, mail hem niet rond.

## Schema & retentie

Periodiciteit (plugin-pagina, ook per voice in te stellen via de agent):

| modus | betekenis |
|---|---|
| `change` | een backup na elke instellingswijziging — de mtime-fingerprint van de core-db wordt gemonitord; een stille periode van 5 minuten klapt een bundel bewerkingen samen tot één backup |
| `daily` | één keer per dag (standaard) |
| `weekly` | één keer per 7 dagen |
| `off` | backups alleen via de knop "Maak nu een backup" / het agent-tool |

**Retentie** (standaard **3**): de laatste N backups blijven bewaard —
zowel als lokale zips (`data/plugin-data/backup/backups/`) als in elke
cloud-bestemming; oudere worden automatisch verwijderd. De lijst op de
pagina is een **uitvoeringslogboek** (de laatste 50), niet de set
opgeslagen back-ups: rijen waarvan de zip door retentie is verwijderd
blijven erin staan — gedimd, gemarkeerd „verwijderd door retentie",
zonder downloaden/toepassen — en zo'n rij verdwijnt net als elke andere
met Verwijderen.

## Opslagbestemmingen (Google Drive standaard)

- **Google Drive** (standaard, uitgeklapt): dezelfde één-knop
  OAuth-koppeling als bij de andere Google-plugins — druk op *Connect*,
  geef in de popup toestemming, klaar. Vereist `GOOGLE_CLIENT_ID` /
  `GOOGLE_CLIENT_SECRET` in het scherm Env variables (en de geregistreerde
  redirect `/api/v1/oauth/google/callback` — zie
  [../agent-and-language.md](../agent-and-language.md)). Uploads gaan naar
  een Drive-map (naam configureerbaar, standaard `holai backups`, aangemaakt
  wanneer ontbrekend). Er kunnen willekeurig veel accounts worden
  gekoppeld; de eerste uploadt.
- **FTP** (standaard ingeklapt): host, poort, gebruiker, wachtwoord,
  optionele map. Plain FTP over TCP (geen FTPS), passieve modus.
- **S3** (standaard ingeklapt): endpoint, regio, bucket, access key,
  secret key, optionele prefix. Werkt met AWS en elke S3-compatibele store
  (MinIO, B2, Scaleway …), signature V4.

Elke backup wordt tegelijk geüpload naar **elke geconfigureerde
bestemming** (een hardwarecrash kan ook het netwerk meenemen — meer dan
één bestemming is een goedkope verzekering), plus de lokale kopie op de
box.

## Restore

1. **Upload** de zip op de plugin-pagina (of sleep hem erin) — de plugin
   leest de manifest, valideert de db en toont een overzicht:
   backup-tijdstempel, db-grootte en de in de manifest opgenomen
   pluginlijst.
2. **Toepassen** — achter een bevestigingsdialoog, want toepassen wist de
   huidige configuratie (de bevestigingstekst verwoordt dit; typen is niet
   vereist, de intentievraag is genoeg). Vóór het wissen maakt de plugin
   automatisch een **safety-backup** van de huidige toestand, dus elke
   toepassing is altijd omkeerbaar.
3. **Herstart** de core (de pagina zegt dat) — het SQLite-bestand wordt op
   schijf verwisseld en het verse proces laadt de herstelde
   gebruikers/instellingen. Na elke docker/core-restart is het herstelde
   huis live (de logingegevens komen uit de backup terug — inclusief het
   admin-wachtwoord dat gold toen de zip werd gemaakt).
4. **Ongedaan maken** — zolang er een safety-kopie bestaat, laat "Laatste
   restore ongedaan maken" de toestand van vóór de restore weer
   gelden (met een eigen bevestiging + restart).

Verse installatie zonder eerdere instance: draai holai een keer, log in,
zet de backup-plugin aan, upload de zip, bevestig, herstart. Klaar.

## Tool-acties (POST /api/v1/tools/backup, admin-rol)

| action | wat |
|---|---|
| `status` | lopend schema, retentie-aantal, bestemmingen, laatste backup (wanneer, grootte, waar hij heen ging), laatste restore |
| `run` | nu een backup maken (zelfde als de knop) |

De restore heeft opzettelijk **geen** agent-tool — het huis per voice
wissen is een UI-only operatie met bevestiging.

## Troubleshooting

- De Connect-knop meldt ontbrekende credentials → zet eerst
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (Env variables-scherm).
- "no storage destination configured" → koppel een Drive-account (of vul
  FTP/S3 in); lokale backups worden zonder bestemming toch gemaakt.
- De restore weigert de zip → het moet een holai-backup zijn (manifest met
  `app: "holai"`, `kind: "backup"`) die `db/holai.db` bevat.
- Na een toepassing gedraagt alles zich vreemd → voer "Laatste restore
  ongedaan maken" uit (herstelt precies de toestand van vóór de
  toepassing) of upload een oudere zip uit de cloud.
