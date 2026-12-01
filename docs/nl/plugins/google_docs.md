# google_docs — agent schrijft in Google Docs & Sheets

De agent kan **data opslaan in de Google-account(s) van de gebruiker** —
bijv. "sla deze rekening op in mijn spreadsheet" (chat voert kassabonnen/
foto's/voice door naar docs/sheets). Eén plugin, één tool: `google_docs`
met een `action`-switch.

## Installatie

- Selecteer de plugin in het installatieprogramma, of zet hem aan vanaf
  het Plugins-scherm.
- Maak een Google Cloud-project aan met de **Docs-, Sheets- en
  Drive-API's** ingeschakeld; maak OAuth consent-credentials aan (type *Web
  application*; het consent-scherm blijft standaard in de *test*-modus en
  laat alleen accounts toe die de admin expliciet als testgebruikers
  toevoegt).
- Zet `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` in het scherm Env
  variables.
- Registreer **de ÉÉN gedeelde redirect URI voor ALLE holai
  Google-plugins**:

  ```text
  GET /api/v1/oauth/google/callback?state=<plugin>:<nonce>
  ```

  bijv. `http://<home>:8080/api/v1/oauth/google/callback`. De core-route
  verstuurt op basis van het plugin-prefix van de eenmalige `state`-nonce
  door naar de callback van de bezittende plugin — dezelfde OAuth-client
  werkt dan voor elke Google-plugin (Documents/Sheets, Cameras, …). Oude
  per-plugin-paths (`…/plugins/<name>/oauth/callback`) blijven als
  aliassen bestaan.

## Accounts koppelen (admin-pagina `#/pui/google_docs`)

- De pagina toont één **Connect Google**-knop per account met een optioneel
  label ("persoonlijk", "werk", "rekeningen") — het label is de naam van
  het account.
- Klik → de Google-toestemming opent in een **popup**; de callback-pagina
  seint naar de opener (`postMessage 'holai-oauth-done'`), sluit zichzelf
  en de accountlijst ververst automatisch. **Alleen popup**: als de
  browser de popup blokkeert, toont de pagina een hint ("sta popups toe")
  in plaats van zichzelf weg te laten navigeren — de admin-pagina verlaat
  nooit het dashboard.
- Tokens bevatten een `refresh_token` (`access_type=offline&prompt=consent`);
  access tokens worden stil door de plugin ververst, nooit aan clients
  getoond.
- Accounts worden opgeslagen in de centrale SQLite-db (rij
  `plugin-google_docs-accounts` via `ctx.sqlStore`, overleeft
  plugin-updates). Elk account antwoordt op zijn **naam** (label of email,
  niet-casegevoelig); het eerst gekoppelde is de default.
- Meerdere accounts: herhaal de flow met (of zonder) een ander label.

## Tool-acties

`POST /api/v1/tools/google_docs { action, … }` (rol user; geaudite):

| action | parameters | wat er gebeurt |
|--------|--------|--------------|
| `accounts` | — | gekoppelde accounts (labels/email) waaruit de agent kan kiezen |
| `save` | `text`, `title`, `account?` | voegt een gedateerd tekstblok toe aan een Google Doc (op naam aangemaakt wanneer ontbrekend; nieuwste entry bovenaan) |
| `record` | `title`, `values`, `account?` | voegt een rij toe aan een Google Sheet (op naam aangemaakt wanneer ontbrekend; de keys van `values` worden kolommen; aangemaakte sheets krijgen een header-rij) |

- Expliciete `docs/x`- of `sheets/d<id>`-id's springen direct naar een
  bekend doel.
- Zonder gekoppeld/geautoriseerd account faalt het tool met een duidelijke,
  menselijk geformuleerde `error`-string (plugins gooien nooit raw-fouten).
- De [dictaat](../api.md)-functie rijdt serverzijdig via deze tool: de transcriptie van een lange stemopname wordt geleverd via actie `save` (standaardtitel "holai notes") wanneer de gebruiker naar een document dicteert.

## Voorbeeld: gescande kassabon

De agent vraagt de vision-LLM de foto te lezen (de `chat`-route voegt al
een gestructureerde notitie toe "de gebruiker voegde een image bill.jpg
toe"), haalt handelaar/totaal/datum eruit en roept aan:
`google_docs { action: "record", title: "bills-2026", values: { vendor: …,
total: …, date: … } }` — de rij belandt in de default-Google-Sheet van het
account. Elke provider die `values` uit de chatcontext vult, werkt.

## Opslagdetails

Bestemmingen en tokens leven uitsluitend in de centrale SQLite-db
(`ctx.sqlStore`, rij `plugin-google_docs-accounts`). De cameras-plugin
hergebruikt exact dezelfde Connect-knop-logica voor zijn Drive-bestemming
voor clips ([plugins/cameras.md](cameras.md)).
