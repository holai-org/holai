# composio — Aktionen in Online-SaaS-Apps

Ein fertig gebautes Plugin, das dem Assistenten Hände in **1000+ Online-
Apps** gibt (gmail, google_calendar, slack, github, notion, todoist,
spotify, linkedin, …) über die
[Composio](https://composio.dev/)-Plattform. Der Agent wählt ein
Toolkit, findet das exakte Tool für die Aufgabe und führt es aus — die
OAuth-Handshakes und die Token-Speicherung leben auf Composios Seite,
das Home behält nur API-Keys.

## Identitäten — ein Projekt pro Person

Ein Composio-API-Key gehört zu einem Projekt, und jeder, der ihn hat,
kann jeden verbundenen Account in diesem Projekt erreichen. Das Plugin
routet daher jeden Anrufer zu seiner eigenen Identität:

- **Mitglieder** (user/admin/kid) dürfen ihren **persönlichen API-Key**
  (ihr eigenes Composio-Projekt) auf der Plugin-Seite hinterlegen —
  Tool-Aufrufe laufen dann mit ihrem Key und ihren eigenen verbundenen
  Accounts unter dem Composio-User `holai-<userId>`, so dass der
  Gmail/Drive eines anderen über niemanden sonst erreichbar ist.
- **Der Haus-Key** (env `COMPOSIO_API_KEY`) ist der Fallback für
  Mitglieder ohne persönlichen Key. Er ist optional, und der Admin kann
  den Fallback abschalten (Policy `deny`), so dass ein Mitglied ohne
  eigenen Key gar keinen Composio-Tool-Zugriff bekommt.
- **Gäste** fassen Mitglieder- oder Haus-Identitäten nie an. Sie
  starten nur, was die separate **Gast-Identität** erlaubt: einen
  eigenen API-Key (eigenes Projekt), vom Admin kuratierte Accounts
  unter dem Composio-User `composio-guest`, und eine **Allowlist von
  Tool-Slugs**, die Gäste starten dürfen. Typisches Setup: ein
  dediziertes, minimal privilegiertes Google-Konto, das genau EINE
  Freigabe hat (das Feedback-Dokument) — Googles Freigabe beschränkt
  es auf dieses Dokument; Composio verbindet ganze Accounts, nicht
  einzelne Dokumente — und eine Allowlist mit nur dem
  Dokument-Anhängen-Tool.

Identität pro Anrufer ist möglich, weil der Core den aufrufenden User
in den Tool-ctx steckt (`ctx.user`, siehe
[plugins-api.md](../plugins-api.md)).

## Wie es funktioniert

- Das Plugin ist eine dünne Hülle um das offizielle
  [`@composio/core`](https://www.npmjs.com/package/@composio/core) SDK
  (Abhängigkeit des npm-Pakets; im `package.json` des Plugins erklärt,
  installiert bei der Plugin-Installation).
- Das SDK ist ESM-only und braucht node ≥ 22 — das Core-Image liefert
  entsprechend node 22. Es wird lazy geladen (`import()`), beim Start
  einmal aufgewärmt (`warmup()`), damit die erste Voice-Anfrage den
  Import nicht bezahlt.
- `COMPOSIO_BASE_URL` (Env-Store / process env) zeigt das SDK auf ein
  anderes Backend — genutzt vom Offline-Test und von selbstgehosteten
  Setups.
- Keys leben in der zentralen DB (`ctx.sqlStore`) — ein Key-Suffix in
  maskierter Ansicht, nie das eines anderen; jede Operation an
  verbundenen Accounts gehört dem Anrufer (ein Mitglied kann nur
  Accounts entfernen, die in seiner eigenen Identität sichtbar sind).

## Einrichtung

1. **Installiere das Plugin** (Marketplace oder Plugins-Screen; der
   lokale Ordner `server/plugins/composio/` ist die Quelle der Wahrheit).
2. **Haus-Key (optional)**: Composio-Account anlegen → API-Key kopieren
   (composio.dev → Settings → API Keys) → Dashboard → Settings → Env
   variables → `COMPOSIO_API_KEY = <key>`. Er ist nur der Fallback für
   Mitglieder; Gäste benutzen ihn nie.
3. **Mitglieder**: jede Person legt ein eigenes (kostenloses)
   Composio-Projekt an, kopiert den API-Key und speichert ihn im Panel
   **Dein Composio-Key** der Plugin-Seite, verbindet dann ihre Toolkits
   für `holai-<userId>`.
4. **Gäste-Feedback**: ein zweites Projekt für die Gast-Identität
   anlegen → Key + Allowlist im Admin-Panel **Identitäten** speichern;
   in Google das eine Feedback-Dokument mit einem dedizierten
   Google-Konto teilen und dieses Konto für die Gast-Identität
   verbinden.
5. Ohne Key für den Anrufer degradiert alles zu handlungsreichen
   Hinweisen statt zu scheitern.

## Admin-Seite (`#/pui/composio`)

- **Dein Composio-Key** — der eigene Key des angemeldeten Mitglieds
  (speichern/entfernen) plus eine „acting as“-Zeile, die zeigt, auf
  welche Identität Tool-Aufrufe aufgelöst werden (eigener Key /
  Haus-Key / Gast-Identität) mit dem maskierten Key.
- **Identitäten (Admin)** — der Zustand des Haus-Keys + Fallback-Policy
  (`allow`/`deny`), Mitglied-Zeilen als User-ID + Key-Paare, und die
  Gast-Identität (Key bleibt erhalten, wenn das Feld leer bleibt,
  Allowlist als kommaseparierte Slugs).
- **Verbundene Toolkits** — Accounts der Identität des BETRACHTERS mit
  ihrem Composio-Status (`ACTIVE`-Verbindungen sind die, die Tools
  ausführen).
- **Verfügbare Toolkits** — die meistgenutzten Composio-Toolkits (nach
  Nutzung sortiert) als Klick-Chips mit einem Filterfeld; dieselbe
  Liste speist auch die Autovervollständigung des Verbindungsfelds.
  Andere Slugs funktionieren weiterhin.
- **Toolkit verbinden** — erzeugt einen Composio-Auth-Link für die
  Identität des Betrachters (Admin für die Haus-/Gast-Ansicht; ein
  Mitglied verbindet seinen eigenen) und pollt, bis der Account
  auftaucht. Gäste können nicht selbst verbinden — der Admin kuratiert
  die Gast-Accounts.

## Das `composio`-Tool

`POST /api/v1/tools/composio` — jede Aktion löst zuerst die Identität
des ANRUFERS auf (`ctx.user`); die Aufrufe laufen gegen den Key und den
Composio-User dieser Identität:

| action | args | Was |
|---|---|---|
| `kits` | — | verbundene Toolkits der Identität des Anrufers mit ihrem Status — zuerst aufrufen, wenn unklar ist, was verfügbar ist |
| `find` | `search`, optional `toolkit`, `limit` (1–20, Standard 6) | die Tools der verbundenen Toolkits durchsuchen und Slug, Name, Beschreibung und das Parameter-Schema zurückgeben (Pflicht-/Optionalschlüssel); Gäste sehen nur Slugs aus der Allowlist |
| `run` | `tool` (Slug aus `find`), `args` (dem Schema entsprechend) | das Tool über den direkten Ausführungspfad des SDK ausführen (Session-Stil `latest`-Versionierung); für Gäste muss der Slug in der Gast-Allowlist stehen |

Typischer Agent-Flow: `find {search:"send email"}` → `GMAIL_SEND_EMAIL`
wählen → `run {tool:"GMAIL_SEND_EMAIL", args:{...}}`. Das `run`-Ergebnis
wird aus Composios eigenem `data`-Payload zitiert; Fehler geben
Composios Fehlertext wieder (auf 400 Zeichen gekürzt).

## Routen (Backend der Plugin-Seite)

| Methode/Pfad | Rolle | Was |
|---|---|---|
| `GET /api/v1/plugins/composio/status` | user | die aufgelöste Identität des Anrufers (Quelle, maskierter Key, Policy, Allowlist) |
| `GET /api/v1/plugins/composio/my-key` | user | Zustand der eigenen Mitglieder-Identität |
| `PUT /api/v1/plugins/composio/my-key` | user | eigenen API-Key speichern/löschen (`{apiKey}`) |
| `DELETE /api/v1/plugins/composio/my-key` | user | den eigenen Key entfernen |
| `GET /api/v1/plugins/composio/identities` | admin | Haus-Zustand, Policy, Mitglieder-Zeilen, Gast-Zeile (alle Keys maskiert) |
| `PUT /api/v1/plugins/composio/identities` | admin | Mitglieder-Zeile `{userId, apiKey}`, Gast-Zeile `{guest:true, apiKey, allow}` oder `{policy}`-Umschalter |
| `DELETE /api/v1/plugins/composio/identities` | admin | eine Mitglieder-Zeile entfernen (`userId=`) oder die Gast-Identität (`guest=1`) |
| `GET /api/v1/plugins/composio/accounts` | guest | verbundene Accounts der Identität des BETRACHTERS (Toolkit, Status, erstellt) |
| `GET /api/v1/plugins/composio/kits` | guest | verfügbare Toolkits — nach Composio-Nutzung sortiert, mit dem Flag "bereits verbunden" |
| `POST /api/v1/plugins/composio/connect` | user | `{toolkit}` → Composio-Auth-Link für die Identität des Betrachters (Gäste abgewiesen) |
| `DELETE /api/v1/plugins/composio/accounts?id=…` | user | einen verbundenen Account entfernen — nur wenn er zur Identität des Anrufers gehört |

## Testen

`server/tests/composio.js` läuft komplett offline gegen ein **falsches
Composio-Backend** (`node tests/composio.js`) — es prüft, welchen
API-Key und welchen Composio-User die Aktionen jedes Anrufers nutzen,
die Fallback-Policy, die Gast-Allowlist (Ablehnung macht keinen
Cloud-Aufruf) und das `req.user`-Verhalten auf Routenebene.

## Fehlersuche

- **"This Composio API key is not valid"** — der genutzte Key bekam
  von Composio eine 401; prüfen, wessen Key es ist (die Plugin-Seite
  zeigt den maskierten aktiven Key).
- **"No Composio identity of yours is set … (the house fallback is
  disabled)"** — der Admin hat Policy `deny` gesetzt; einen
  persönlichen Key hinzufügen oder den Admin bitten, den Fallback
  wieder zu aktivieren.
- **Gäste: "Composio guest access is not configured"** — die
  Gast-Identität existiert noch nicht; ein Admin legt sie im
  Identitäten-Panel an.
- **"Guests may only run allowlisted tools"** — der Slug ist nicht in
  der Allowlist; der Admin trägt ihn nach (Slugs in Großbuchstaben,
  kommasepariert).
- **Auth-Links, die nie fertig werden**: prüfen, ob der Account im
  Composio-Dashboard ankam; den abgelaufenen Account hier entfernen
  und neu verbinden.
- **`find` liefert nichts**: das Toolkit ist nicht verbunden — `kits`
  zeigt, was existiert; eigene Auth-Schemata (nicht-OAuth-Toolkits)
  brauchen erst eine im Composio-Dashboard angelegte Auth-Config.
- **10-s-Tool-Timeouts beim ersten Start**: das SDK ist riesig — das
  Plugin wärmt den Import beim Start auf; ein Timeout direkt nach
  einem Image-Build/Restart bedeutete, dass die Aufwärmphase noch
  nicht fertig war, der nächste Aufruf ist schnell.
