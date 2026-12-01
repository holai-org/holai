# google_docs — der Agent schreibt in Google Docs & Sheets

Der Agent kann **Daten in den Google-Account(s) des Nutzers speichern** —
z. B. „sichere diese Rechnung in mein Tabellenblatt" (Chat speist
Belege/Fotos/Stimme in Docs/Sheets). Ein Plugin, ein Tool: `google_docs`
mit einem `action`-Schalter.

## Installation

- Wähle das Plugin im Installer oder aktiviere es aus dem Plugins-Screen.
- Erstelle ein Google-Cloud-Projekt mit aktivierten **Docs, Sheets und
  Drive APIs**; lege OAuth-Consent-Credentials an (Typ *Web application*;
  der Consent-Screen bleibt standardmäßig im *Test*Modus und lässt nur
  Accounts hinein, die der Admin explizit als Testnutzer hinzufügt).
- Lege `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` auf dem Env-Variables-
  Screen ab.
- Registriere **die EINE gemeinsame Redirect-URI für ALLE holai-Google-
  Plugins**:

  ```text
  GET /api/v1/oauth/google/callback?state=<plugin>:<nonce>
  ```

  z. B. `http://<home>:8080/api/v1/oauth/google/callback`. Die Core-Route
  dispatcht über den Plugin-Präfix des einmaligen `state`-Nonce an den
  Callback des besitzenden Plugins — derselbe OAuth-Client funktioniert
  dann für jedes Google-Plugin (Documents/Sheets, Cameras, …). Legacy-
  Pfade pro Plugin (`…/plugins/<name>/oauth/callback`) bleiben als Aliasse
  bestehen.

## Accounts verbinden (Admin-Seite `#/pui/google_docs`)

- Die Seite zeigt einen **Connect Google**-Button pro Account mit einem
  optionalen Label („personal", „work", "bills") — das Label benennt den
  Account.
- Klick → die Google-Zustimmung öffnet in einem **Pop-up**; die Callback-
  Seite signalisiert dem Opener (`postMessage 'holai-oauth-done'`), schließt
  sich selbst, und die Account-Liste aktualisiert sich automatisch.
  **Nur-Pop-up**: blockiert der Browser das Pop-up, zeigt die Seite einen
  Hinweis („Pop-ups erlauben") statt sich selbst zu verlassen — die
  Admin-Seite verlässt das Dashboard nie.
- Tokens enthalten einen `refresh_token`
  (`access_type=offline&prompt=consent`); Access-Tokens werden vom Plugin
  still erneuert, nie den Clients gezeigt.
- Accounts werden in der zentralen SQLite-DB gespeichert (Zeile
  `plugin-google_docs-accounts` via `ctx.sqlStore`, überlebt Plugin-Updates). Jeder Account antwortet auf seinen **Namen**
  (Label oder E-Mail, case-insensitive); der zuerst Verbundene ist der
  Standard.
- Mehrere Accounts: den Flow mit (oder ohne) anderem Label wiederholen.

## Tool-Aktionen

`POST /api/v1/tools/google_docs { action, … }` (Rolle user; auditiert):

| action | params | Was passiert |
|--------|--------|--------------|
| `accounts` | — | verbundene Accounts (Labels/E-Mail), aus denen der Agent wählen darf |
| `save` | `text`, `title`, `account?` | hängt einen datierten Textblock an ein Google Doc an (fehlt es, nach Name angelegt; neuester Eintrag oben) |
| `record` | `title`, `values`, `account?` | hängt eine Zeile an ein Google Sheet an (fehlt es, nach Name angelegt; die Keys von `values` werden Spalten; neue Sheets bekommen eine Kopfzeile) |

- Explizite `docs/x`- oder `sheets/d<id>`-IDs springen direkt zu einem
  bekannten Ziel.
- Ohne verbundenen/autorisierten Account scheitert das Tool mit einem
  klaren, menschlich formulierten `error`-String (Plugins werfen nie rohe
  Fehler).
- Die [Diktat](../api.md)-Funktion fährt serverseitig über dieses Tool: der Text einer langen Sprachaufnahme wird über die Aktion `save` geliefert (Standardtitel "holai notes"), wenn der Nutzer in ein Dokument diktiert.

## Beispiel: gescannte Rechnung

Der Agent bittet das Vision-LLM, das Foto zu lesen (die `chat`-Route
hängt bereits eine strukturierte Notiz „der Nutzer hat ein Bild
bill.jpg angehängt" an), extrahiert Händler/Gesamt/Datum und ruft
`google_docs { action: "record", title: "bills-2026", values: { vendor: …,
total: …, date: … } }` auf — die Zeile landet im Standard-Google-Sheet des
Accounts. Jeder Provider, der `values` aus dem Chat-Kontext füllt,
funktioniert.

## Storage-Details

Ziele und Tokens leben nur in der zentralen SQLite-DB (`ctx.sqlStore`,
Zeile `plugin-google_docs-accounts`).
Das cameras-Plugin nutzt exakt dieselbe Connect-Button-Logik für sein
Drive-Clips-Ziel ([plugins/cameras.md](cameras.md)).
