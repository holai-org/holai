# Plugin-Marketplace (npm)

Plugins werden als normale npm-Pakete verteilt; Discovery, Installation und
Updates laufen über die öffentliche npm-Registry — keine eigene
Paket-Infrastruktur ist nötig. Der entwicklerseitige Vertrag (manifest,
ctx, routes, UI) ist [plugins-api.md](plugins-api.md); diese Seite deckt
Distribution und Lebenszyklus ab. Der entwicklerseitige Vertrag (manifest,
ctx, routes, UI) ist [plugins-api.md](plugins-api.md).

## Paketkonventionen

- **Namensgebung**: offizielle Plugins nutzen den Scope
  `@holai-org/plugin-<name>` (vom der Organisation kontrollierter npm-Scope); Community-Plugins nutzen `holai-plugin-<name>`.
  Beide müssen `"keywords": ["holai-plugin"]` in `package.json` enthalten,
  um von der Suche findbar zu sein.
- **Inhalt**: das Paket ist genau der Plugin-Ordner — `manifest.json`,
  `index.js`, optional `migrations/`, `ui/`. Die npm-Paket-`version` muss
  der Manifest-`version` entsprechen (wird bei der Validierung erzwungen).
  Der Modulcode ruft nie Core-Interna per `require()` auf — alles, was die
  Laufzeit anbietet, kommt über die Host-Plugin-API `ctx`
  ([plugins-api.md](plugins-api.md)); eigene npm-Dependencies stehen in der
  `package.json` des Pakets und werden mit dem Paket installiert.
- **Lock-Datei**: `server/plugins/plugins.lock.json` vermerkt jedes
  installierte Paket: Name, aufgelöste Version, Quell-URL, Checksumme,
  Installationsdatum — das Plugin-Äquivalent von `package-lock.json`. Der
  Rollback liest vorherige Einträge daraus.

## Discovery

Das Dashboard fragt die npm-Registry über den Core ab (der Browser spricht
nie direkt mit dem Internet):

```text
Marketplace search box → GET /api/v1/registry/search?q=light
    → core calls https://registry.npmjs.org/-/v1/search?text=keywords:holai-plugin+light
    → normalized results
```

Jede Ergebnis-Karte zeigt: Paketname, Beschreibung, neueste Version,
Autor/Publisher, Downloads pro Woche, letztes Veröffentlichungsdatum,
Repo-Link — und eine **Permissions-Vorschau** (die Scopes, die das Plugin
deklariert), geholt aus den Paket-Metadaten, ehe irgendetwas installiert
wird.

## Installations- & Update-Flow

Installation und Update nutzen beide den gestaffelten Lebenszyklus — npm ist
nur eine weitere Quelle, die `.staging` füttert:

1. **Fetch** — der Core führt `npm pack <pkg>@<version>` aus (Tarball nach
   `.staging/`, nie eine globale Installation).
2. **Verify & validate** — Checksumme gegen Lock-Datei / das
   registry-Integrity-Feld, Manifest-Schema-Prüfung, Version-Sync-Prüfung.
3. **Permission-Prompt** — Erstinstallation zeigt die angeforderten Scopes
   zur Admin-Freigabe; bei Updates wird eine **Permission-Diff** gezeigt,
   wenn die neue Version mehr Scopes verlangt.
4. **Migrate → swap → health check** — identisch zu einem lokalen Update;
   die alte Version wandert nach `.versions/`.
5. **Register** — das Tool steht dem Agent zur Verfügung (nach Rolle
   gefiltert); die Lock-Datei wird aktualisiert.

**Update-Prüfungen & Benachrichtigungen**: ein periodischer Job (alle 6 h;
dieselben Daten auf Anfrage über `GET /api/v1/plugins/updates`) gleicht
locked Versionswerte gegen die neuesten Registry-Versionen ab und
veröffentlicht ein `update.available`-Ereignis pro neuer Version — EINMAL
pro Version, damit Handys und Dashboard benachrichtigt werden, ohne Spam.
Nichts installiert sich automatisch: der Nutzer öffnet den Marketplace und
klickt selbst auf **Update**; der staged-Flow (mit seinem Scope-Freigabe-
Dialog) läuft wie immer. Semver-Policy: `PATCH`/`MINOR`-Updates werden als
Ein-Klick angeboten; `MAJOR`-Updates bekommen eine Markierung und verlangen
eine explizite Bestätigung.

**Mitgelieferte Plugins** (im Core-Image enthalten) haben kein
npm-Paket: sie erscheinen nie in der Update-Liste und aktualisieren
zusammen mit dem Core — der Plugins-Screen markiert sie als mitgeliefert,
und „Zurückrollen“ erscheint nur, wenn eine vorherige Version wirklich
gespeichert wurde.

## Plugin-Verifizierung & Vertrauen

npm ist offen — jeder kann ein `holai-plugin-*`-Paket veröffentlichen. Das
Zuhause muss kontrollierte Distribution von allem anderen unterscheiden
können:

| Stufe | Bedeutung | Tor |
|---|---|---|
| **offiziell** | das Paket lebt im **von der Organisation kontrollierten npm-Scope** `@holai-org/…` — nur holai-org-Mitglieder mit Veröffentlichungsrechten können dort etwas ablegen; die Organisation kontrolliert also, was unter ihrem Namen verbreitet wird | normale Installation (Scope-Freigabe-Dialog wie immer) |
| **geprüft** | ein Community-Paket, das die Organisation gesichtet und der kuratierten Liste `approved-plugins.json` im Repo `holai-org/holai` hinzugefügt hat (mit 24-h-Cache geladen; nicht erreichbarer Feed = NICHT geprüft — ehrlicher Standard) | normale Installation |
| **unverifiziert** | alles andere | die Installation (und das erste Update) verlangt eine explizite Bestätigung **„Installation auf eigenes Risiko“** (`acknowledgeRisk=true`); die Bestätigung liegt im Lock, spätere Updates desselben Pakets fragen nicht erneut — aber jedes Update läuft trotzdem durch den vollen staged-Flow mit seinem Permission-Diff |

Das Dashboard versieht jedes Suchergebnis und jede Update-Zeile mit der
entsprechenden Markierung (offiziell / geprüft / unverifiziert), und der
unverifizierte Flow zeigt einen Dialog, der genau erklärt, warum dem Paket
nicht zu trauen ist und welchen Zugriff es bekäme. Jeder Install-/Update-
Audit-Eintrag hält die Trust-Stufe des Pakets fest und ob das Risiko
bestätigt wurde. Stellschrauben für Forks: `HOLO_OFFICIAL_SCOPE`,
`HOLO_APPROVED_URL`.

## Versionierung & Migrationen

Jede `manifest.json` trägt ein `version`-Feld (semver). Plugins besitzen
ihren persistenten State (Konfig, Caches, Geräte-Mappen) in `ctx.dataDir`;
Formatänderungen zwischen Versionen kommen als nummerierte
`migrations/`-Skripte mit `up(state)` / `down(state)`:

```javascript
// migrations/002_add_schedules.js
module.exports = {
  up(state)   { state.schedules = []; return state; },
  down(state) { delete state.schedules; return state; }
};
```

- Der Plugin-Manager vermerkt angewendete Migrationsnummern in
  `.plugin-state.json` und führt vor der Aktivierung nur die ausstehenden
  aus — in Reihenfolge.
- Scheitert eine Migration, bricht das Update ab, `down` wird auf bereits
  migrierte Schritte angewendet, und die vorherige Plugin-Version bleibt
  aktiv — das Smart Home endet nie mit einem halb migrierten Plugin.
- `down`-Migrationen machen den Rollback sicher, selbst nach Datenänderungen.

### Signierter Swap-Lebenszyklus (gestaffelt, nie in-place)

1. **Stage** — die neue Version wird nach
   `plugins/.staging/<name>/` heruntergeladen/entpackt, während die alte
   Version weiterläuft.
2. **Validate** — Manifest-Schema-Prüfung; statische Permission-Diff: bittet
   die neue Version um *mehr* Scopes als zuvor, verlangt das Update die
   explizite Freigabe des Admins (Permission-Eskalation ist nie still).
3. **Migrate** — ausstehende Migrationen laufen gegen ein Backup des
   Plugin-States.
4. **Swap** — atomares Umbenennen: aktueller Ordner →
   `plugins/.versions/<name>/<old-version>/`, staging → aktiv. Der
   Plugin-Manager hot-reloads die Instanz und registriert das Tool-Schema
   neu, ohne Server-Restart.
5. **Health check** — ein optionaler `health()`-Hook in `index.js` wird
   aufgerufen; scheitert er innerhalb von N Sekunden, folgt der automatische
   Rollback auf die vorherige Version.

```text
staging → validate → migrate → atomic swap → health check
              ↓ (any failure)              ↓ (unhealthy)
              ←←←←←←← rollback ←←←←←←←←←←←←
```

## Lokale Patches schlagen npm-Pakete (Entwickler-Flow)

Zwei Dinge müssen IN EINER INSTANZ GLEICHZEITIG funktionieren:
**Entwickeln** (ein Plugin-Autor schreibt/testet direkt im `plugins/`-Ordner
und veröffentlicht genau diesen Ordner zu npm, wann er fertig ist) und
**Patchen** (ein Admin bearbeitet ein Paket-Plugin von Hand, um einen Bug zu
fixen, bevor der Maintainer ihn liefert).

Deshalb: **Der Plugin-Ordner auf der Platte hat höhere Priorität als jedes
npm-Paket.** Die Marketplace-Mechanik vermerkt bei Install/Update die
Checksummen jeder Datei, die das PAKET besitzt (`manifest.json`, `index.js`,
`package.json`, `migrations/*`), in `plugins.lock.json`:

- ein „updates prüfen / apply-update" führt zuerst einen Patch-Check aus;
  passen die aktiven Dateien nicht mehr zu den Lock-Checksummen, wird das
  Update verweigert (HTTP 409, nennt die geänderten Dateien) — der Patch
  des Nutzers geht nie still verloren;
- die absichtliche Überschreibung ist eine explizite Admin-Entscheidung:
  Aufruf mit `force: true` wiederholen (veröffentlicht als
  `patch.discard`-Event);
- ein Ordner, der nie aus npm kam, hat keine Lock-Checksummen und wird
  überhaupt nie berührt.

Deshalb koexistieren lokale Entwicklung und npm-verteilte Distribution:
entwickeln in `plugins/`, auf npm veröffentlichen, lokal weiter patchen —
Updates verlieren deine Arbeit nie stillschweigend.

## Die Plugin-Auswahl überlebt Restarts

Aktiviert/Deaktiviert gehört zur Installation, nicht zu einer Prozess-
Lebensdauer: Der PluginManager hält das im DB-Store („fehlender Eintrag =
aktiviert"), geschrieben von den Enable-/Disable-Routen. Restarts,
Container-Rebuilds und der Repair-Modus des Installers erhalten also, welche
Plugins das Haus wirklich nutzt; der Frischinstallations-Standard folgt dem
Installer — er aktiviert nur die gewählten Plugins, alles andere bleibt
deaktiviert (explizite `false`-Einträge).

## Optionale CLI (headless Server)

Spricht über dieselbe API mit einem Admin-Token (Format-Skizze):

```text
holai plugin list --outdated
holai plugin install @holai-org/plugin-light
holai plugin update --all
holai plugin rollback manage_light
```

## Dashboard-Screen

Der **Marketplace**-Screen hat zwei Tabs:

- **Browse** — Suchbox + Ergebnis-Karten; „Installed"-Badge bei
  vorhandenen Paketen; installieren öffnet einen Dialog mit der
  Permissions-Vorschau und der Zielversion.
- **Updates** — anstehende Updates mit alter → neuer Version, Changelog-
  Link und Permission-Diff; Ein-Klick für `PATCH`/`MINOR`,
  Bestätigungsdialog für `MAJOR`. Zeigt die jeweilige Update-Phase
  (migrate → swap → health check) als Fortschrittsbalken, wie auf dem
  Plugins-Screen.
