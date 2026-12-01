# composio — acties in online SaaS-apps

Een kant-en-klare plugin die de assistent handen geeft in **1000+ online
apps** (gmail, google_calendar, slack, github, notion, todoist, spotify,
linkedin, …) via het [Composio](https://composio.dev/)-platform. De
agent kiest een toolkit, vindt de exacte tool voor de taak en voert hem
uit — de OAuth-handshakes en de token-opslag leven aan Composio-kant;
het huis bewaart alleen API-keys.

## Identiteiten — één project per persoon

Een Composio-API-key hoort bij één project, en iedereen die hem heeft
kan elk verbonden account in dat project bereiken. De plugin routeert
daarom elke aanroeper naar diens eigen identiteit:

- **Huisleden** (user/admin/kid) mogen hun **persoonlijke API-key**
  (hun eigen Composio-project) op de pluginpagina opslaan —
  tool-aanroepen gebruiken dan hun key en hun eigen verbonden accounts
  onder de Composio-gebruiker `holai-<userId>`, zodat gmail/drive van
  niemand bereikbaar is via iemand anders.
- **De huis-key** (env `COMPOSIO_API_KEY`) is de fallback voor
  huisleden zonder eigen key. Hij is optioneel, en de admin kan de
  fallback uitzetten (policy `deny`), zodat een huislid zonder eigen
  key helemaal geen Composio-tooltoegang krijgt.
- **Guests** raken nooit aan huislid- of huis-identiteiten. Ze draaien
  alleen wat de aparte **guest-identiteit** toestaat: eigen API-key
  (eigen project), door de admin samengestelde accounts onder de
  Composio-gebruiker `composio-guest`, en een **allowlist van
  tool-slugs** die guests mogen draaien. Typische setup: een speciaal,
  minimaal geprivilegieerd Google-account waar precies ÉÉN document
  gedeeld is (het feedback-document) — de Google-deeling beperkt het
  tot dat ene document; Composio verbindt hele accounts, geen aparte
  documenten — en een allowlist met alleen de docs-append-tool.

Identiteit per aanroeper is mogelijk omdat de core de aanroepende
gebruiker in de tool-ctx stopt (`ctx.user`, zie
[plugins-api.md](../plugins-api.md)).

## Hoe het werkt

- De plugin is een dun omhulsel rond de officiële
  [`@composio/core`](https://www.npmjs.com/package/@composio/core) SDK
  (dependency van het npm-pakket; gedeclareerd in het `package.json`
  van de plugin, geïnstalleerd bij de plugin-installatie).
- De SDK is ESM-only en vraagt node ≥ 22 — het core-image levert
  bijgevolg node 22. Hij wordt lazy geladen (`import()`), bij het
  opstarten één keer opgewarmd (`warmup()`), zodat de eerste
  stemvraag niet voor de import betaalt.
- `COMPOSIO_BASE_URL` (env store / process env) wijst de SDK op een
  ander backend — gebruikt door de offline test en door self-hosted
  setups.
- Keys leven in de centrale db (`ctx.sqlStore`) — één key-suffix in
  gemaskeerde weergave, nooit die van iemand anders; elke operatie op
  verbonden accounts is van de aanroeper (een huislid kan alleen
  accounts verwijderen die in zijn eigen identiteit zichtbaar zijn).

## Setup

1. **Installeer de plugin** (marketplace of het Plugins-scherm; de
   lokale map `server/plugins/composio/` is de bron van waarheid).
2. **Huis-key (optioneel)**: maak een Composio-account aan → kopieer de
   API-key (composio.dev → Settings → API Keys) → dashboard →
   Settings → Env variables → `COMPOSIO_API_KEY = <key>`. Het is alleen
   de fallback voor huisleden; guests gebruiken hem nooit.
3. **Huisleden**: elk persoon maakt een eigen (gratis)
   Composio-project aan, kopieert de API-key en slaat hem op in het
   **Jouw Composio-key**-paneel van de pluginpagina, en verbindt dan
   zijn toolkits voor `holai-<userId>`.
4. **Guest-feedback**: maak een tweede project aan voor de
   guest-identiteit → sla zijn key + allowlist op in het admin-paneel
   **Identiteiten**; deel in Google het ene feedback-document met een
   speciaal Google-account en verbind dat account voor de
   guest-identiteit.
5. Zonder key voor de aanroeper degradeert alles tot bruikbare
   hints in plaats van te falen.

## Admin-pagina (`#/pui/composio`)

- **Jouw Composio-key** — de eigen key van het ingelogde huislid
  (opslaan/verwijderen) plus een "acting as"-regel die toont naar
  welke identiteit tool-aanroepen opgelost worden (eigen key /
  huis-key / guest-identiteit) met de gemaskeerde key.
- **Identiteiten (admin)** — de status van de huis-key +
  fallback-policy (`allow`/`deny`), huislid-rijen als user id +
  key-paren, en de guest-identiteit (key blijft bewaard als het veld
  leeg blijft, allowlist als komma-gescheiden slugs).
- **Verbonden toolkits** — accounts van de identiteit van de BEKIJKER
  met hun Composio-status (`ACTIVE`-verbindingen zijn die welke tools
  kunnen uitvoeren).
- **Beschikbare toolkits** — de meestgebruikte Composio-toolkits
  (gesorteerd op gebruik) als klikbare chips met een filtervak;
  dezelfde lijst voedt ook het automatisch aanvullen van het
  verbindingsveld. Andere slugs blijven werken.
- **Toolkit verbinden** — maakt een Composio-auth-link voor de
  identiteit van de bekijker (admin voor de huis-/guestweergave; een
  huislid verbindt zijn eigen) en pollt tot het account verschijnt.
  Guests kunnen niet zelf verbinden — de admin stelt de
  guest-accounts samen.

## De `composio`-tool

`POST /api/v1/tools/composio` — elke actie lost eerst de identiteit
van de AANROEPER op (`ctx.user`); de aanroepen gaan met de key en de
Composio-gebruiker van die identiteit:

| action | args | wat |
|---|---|---|
| `kits` | — | verbonden toolkits van de identiteit van de aanroeper met hun status — roep eerst aan als je niet weet wat er beschikbaar is |
| `find` | `search`, optioneel `toolkit`, `limit` (1–20, default 6) | doorzoekt de tools van de verbonden toolkits en geeft slug, naam, beschrijving en het parameterschema terug (verplichte/optionele keys); guests zien alleen slugs uit de allowlist |
| `run` | `tool` (slug uit `find`), `args` (volgens het schema) | voert de tool uit via het directe uitvoeringspad van de SDK (versiebeheer `latest` à la session); voor guests moet de slug in de guest-allowlist staan |

Typieke agent-flow: `find {search:"send email"}` → `GMAIL_SEND_EMAIL`
kiezen → `run {tool:"GMAIL_SEND_EMAIL", args:{...}}`. Het
`run`-resultaat wordt geciteerd uit Composio's eigen `data`-payload;
mislukkingen tonen de fouttekst van Composio (afgekapt op 400 tekens).

## Routes (backend van de pluginpagina)

| Methode/Pad | Rol | Wat |
|---|---|---|
| `GET /api/v1/plugins/composio/status` | user | de opgeloste identiteit van de aanroeper (bron, gemaskeerde key, policy, allowlist) |
| `GET /api/v1/plugins/composio/my-key` | user | de status van de eigen huislid-identiteit |
| `PUT /api/v1/plugins/composio/my-key` | user | eigen API-key opslaan/verwijderen (`{apiKey}`) |
| `DELETE /api/v1/plugins/composio/my-key` | user | de eigen key verwijderen |
| `GET /api/v1/plugins/composio/identities` | admin | huisstatus, policy, huislid-rijen, guest-rij (alle keys gemaskeerd) |
| `PUT /api/v1/plugins/composio/identities` | admin | huislid-rij `{userId, apiKey}`, guest-rij `{guest:true, apiKey, allow}` of `{policy}`-schakelaar |
| `DELETE /api/v1/plugins/composio/identities` | admin | een huislid-rij verwijderen (`userId=`) of de guest-identiteit (`guest=1`) |
| `GET /api/v1/plugins/composio/accounts` | guest | verbonden accounts van de identiteit van de BEKIJKER (toolkit, status, aangemaakt) |
| `GET /api/v1/plugins/composio/kits` | guest | beschikbare toolkits — gesorteerd op Composio-gebruik, met de vlag "al verbonden" |
| `POST /api/v1/plugins/composio/connect` | user | `{toolkit}` → Composio-auth-link voor de identiteit van de bekijker (guests afgewezen) |
| `DELETE /api/v1/plugins/composio/accounts?id=…` | user | een verbonden account verwijderen — alleen als het tot de identiteit van de aanroeper behoort |

## Testen

`server/tests/composio.js` draait volledig offline tegen een **nep-
Composio-backend** (`node tests/composio.js`) — hij controleert welke
API-key en welke Composio-gebruiker de acties van elke aanroeper
gebruiken, de fallback-policy, de guest-allowlist (een weigering doet
geen cloud-aanroep) en het `req.user`-gedrag op routeniveau.

## Troubleshooting

- **"This Composio API key is not valid"** — de gebruikte key kreeg
  een 401 van Composio; controleer wiens key het is (de pluginpagina
  toont de gemaskeerde actieve key).
- **"No Composio identity of yours is set … (the house fallback is
  disabled)"** — de admin heeft policy `deny` gezet; voeg een
  persoonlijke key toe of vraag de admin de fallback weer aan te
  zetten.
- **Guests: "Composio guest access is not configured"** — de
  guest-identiteit bestaat nog niet; een admin voegt haar toe in het
  Identiteiten-paneel.
- **"Guests may only run allowlisted tools"** — de slug staat niet in
  de allowlist; de admin zet hem erbij (slugs in HOOFDLETTERS,
  komma-gescheiden).
- **Auth-links die nooit aflopen**: controleer of het account in het
  Composio-dashboard is aangekomen; verwijder het verlopen account
  hier en verbind opnieuw.
- **`find` geeft niets terug**: de toolkit is niet verbonden — `kits`
  toont wat er bestaat; eigen auth-schema's (niet-OAuth-toolkits)
  vragen dat hun auth-config eerst in het Composio-dashboard wordt
  aangemaakt.
- **10 s tool-timeouts bij de eerste run**: de SDK is enorm — de
  plugin warmt de import bij het opstarten op; een timeout vlak na een
  image-build/restart betekende dat het opwarmen nog niet klaar was,
  de volgende aanroep is snel.
