# backup — Zip-Backups für die Katastrophenrettung und deren Rückgängigmachen

Das Sicherheitsnetz der gesamten holai-Installation: Das Plugin packt
**ein einziges Zip** mit der vollständigen Konfiguration — nur den
SQLite-Snapshot, der nun alles enthält (Benutzer, Einstellungen,
Umgebungsvariablen, Plugin-Auswahl/Sperrung, die `config`-Tabelle und den
Zustand jedes Plugins) — sodass eine frische Installation auf neuer
Hardware nach der Wiederherstellung wieder dasselbe Zuhause ist. Stirbt die
Box, liegt das Zip in Google Drive (Standard) oder auf FTP/S3.

Das Plugin ist rein admin-only (admin-Scope); alles wird auf der Plugin-Seite
„Backup & restore" verwaltet.

## Was in dem Zip steckt

```
manifest.json          app "holai", kind "backup", createdAt, dbBytes
db/holai.db            konsistenter SQLite-Snapshot (WAL) mit dem gesamten Zustand
files/<plugin>/…       die Ordner, die ein Plugin für das Backup DEKLARIERT
```

Der ganze persistente Zustand von holai lebt in `data/` (siehe
[../architecture.md](../architecture.md)); der Zustand jedes Plugins sind
Zeilen der zentralen DB (`ctx.sqlStore`), keine separaten Dateien. Deshalb
ist das Zip plus eine frische Installation das komplette Zuhause: Benutzer,
Logins, Stimmen, Plugins, deren verbundene Konten und Einstellungen.
Zusätzlich trägt das Archiv jeden Ordner, den ein Plugin-Manifest als
`backup.include` deklariert (z. B. der [Obsidian-Tresor](obsidian.md) —
md-Dateien, die der Nutzer bearbeitet und die nur im Dateisystem leben);
das Kontrollkästchen **„Datenordner der Plugins mit sichern“** auf der
Plugin-Seite (standardmäßig an) entscheidet, ob sie mitreisen. Grenzen:
Einzelfile 12 MB, 192 MB pro Backup, größere Anhänge werden übersprungen.
Eine Wiederherstellung tauscht exakt die deklarierten Ordner; Plugins
ohne Deklaration behalten ihre aktuellen Dateien.

- Medien (`data/audio`, Kameraclips im eigenen Volume, Antwortsprache) sind
  bewusst **nicht** enthalten — sie sind regenerierbar, keine Konfiguration.
- Das Zip enthält **Geheimnisse** (Tokens, API-Schlüssel aus dem
  Env-Speicher) — lagere es nur in der verbundenen Cloud und mail es nicht herum.

## Zeitplan & Aufbewahrung

Periodizität (Plugin-Seite, auch per Sprache über den Agenten):

| Modus | Bedeutung |
|---|---|
| `change` | eine Sicherung nach jeder Einstellungsänderung — der mtime-Fingerprint der DB wird überwacht; 5 Minuten Ruhe fassen Bearbeitungs-Serien zu einer Sicherung zusammen |
| `daily` | einmal pro Tag (Standard) |
| `weekly` | einmal alle 7 Tage |
| `off` | nur über den Button „Jetzt sichern" / das Agent-Tool |

**Aufbewahrung** (Standard **3**): die letzten N Sicherungen bleiben —
sowohl als lokale Zips (`data/plugin-data/backup/backups/`) als auch in
jedem Cloud-Ziel; ältere werden automatisch gelöscht. Die Liste auf der
Seite ist ein **Laufprotokoll** (die letzten 50), nicht die Menge der
gespeicherten Sicherungen: Zeilen, deren zip von der Aufbewahrung entfernt
wurde, bleiben darin stehen — gedimmt, markiert „durch Aufbewahrung
entfernt", ohne Herunterladen/Anwenden — und lassen sich wie jede andere
Zeile mit Löschen entfernen.

## Speicherziele (Google Drive ist Standard)

- **Google Drive** (Standard, ausgeklappt): dasselbe Ein-Knopf-OAuth wie bei
  den übrigen Google-Plugins — *Verbinden* drücken, im Popup zustimmen, fertig.
  Benötigt `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` im Bildschirm der
  Env-Variablen sowie die registrierte Redirect-URL
  `/api/v1/oauth/google/callback` (siehe [../agent-and-language.md](../agent-and-language.md)).
  Uploads landen in einem Drive-Ordner (Name konfigurierbar, Standard
  `holai backups`, wird bei Bedarf angelegt). Mehrere Konten sind möglich;
  das erste lädt hoch.
- **FTP** (eingeklappt): Host, Port, Benutzer, Kennwort, optionales
  Verzeichnis. Einfaches FTP über TCP (kein FTPS), passiver Modus.
- **S3** (eingeklappt): Endpoint, Region, Bucket, Access Key, Secret Key,
  Präfix. Funktioniert mit AWS und jedem S3-kompatiblen Speicher
  (MinIO, B2, Scaleway …), Signatur V4.

Jede Sicherung wird zu **jedem konfigurierten Ziel** hochgeladen (bei einem
Hardware-Crash stirbt vielleicht auch das Netz — mehr als ein Ziel ist
billige Versicherung) plus die lokale Kopie auf der Box selbst.

## Wiederherstellung

1. **Hochladen** des Zips auf der Plugin-Seite (oder reinziehen) — das
   Plugin liest das Manifest, prüft die DB und zeigt eine Zusammenfassung:
   Zeitstempel der Sicherung, DB-Größe und die Pluginliste aus dem Manifest.
2. **Anwenden** — hinter einem Bestätigungsdialog, denn das Anwenden löscht
   die aktuelle Konfiguration (der Bestätigungstext sagt das deutlich;
   getippt wird nichts, der Knopf reicht). Vor dem Löschen erzeugt das
   Plugin automatisch eine **Sicherheitskopie** des aktuellen Zustands, so
   dass sich das Anwenden immer rückgängig machen lässt.
3. **Neustart** des Cores (die Seite weist darauf hin) — die DB-Datei wird
   auf der Platte getauscht (`holai.db.pending` verbraucht der Core vor der
   ersten Verbindung) und der frische Prozess lädt die wiederhergestellten
   Benutzer/Einstellungen. Nach jedem docker/Core-Restart lebt das
   restaurierte Zuhause (die Logindaten kommen aus der Sicherung zurück —
   inklusive des Admin-Passworts vom Zeitpunkt der Zip-Erstellung).
4. **Rückgängig** — solange die Sicherheitskopie existiert, macht „Letzte
   Wiederherstellung rückgängig" den Vorher-Zustand wieder applied (mit
   eigener Bestätigung + Neustart).

Frische Installation ohne Vorgänger: holai einmal starten, einloggen,
das backup-Plugin aktivieren, Zip hochladen, bestätigen, neu starten. Fertig.

## Agent-Tool (POST /api/v1/tools/backup, Admin-Rolle)

| action | Wirkung |
|---|---|
| `status` | aktueller Zeitplan, Aufbewahrungsanzahl, Ziele, letzte Sicherung (wann, Größe, wohin), letzte Wiederherstellung |
| `run` | jetzt eine Sicherung erzeugen (wie der Button) |

Die Wiederherstellung hat absichtlich **kein** Agent-Tool — das Löschen des
Zuhauses per Sprache ist eine reine UI-Operation mit Bestätigung.

## Fehlersuche

- Der Verbinden-Knopf meldet fehlende Zugangsdaten → zuerst
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` setzen (Env-Variablen-Bildschirm).
- „kein Speicherziel konfiguriert" → ein Drive-Konto verbinden (oder FTP/S3
  ausfüllen); lokale Sicherungen entstehen auch ohne jedes Ziel.
- Die Wiederherstellung lehnt das Zip ab → es muss ein holai-Backup sein
  (Manifest mit `app: "holai"`, `kind: "backup"`) und `db/holai.db` enthalten.
- Nach dem Anwenden stimmt etwas nicht → „Letzte Wiederherstellung
  rückgängig" drücken (stellt exakt den Zustand vor dem Anwenden her) oder
  ein älteres Zip aus der Cloud hochladen.
