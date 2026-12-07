# API-referentie

Basis-URL: `/api/v1` (poort 8080, zelfde host als het dashboard). Alle routes
behalve `/auth/login` en `/health` vereisen `Authorization: Bearer <JWT>`;
scope-afdwanging volgt [architecture.md](architecture.md).

## Auth & health

| Methode | Path | Scope | Omschrijving |
|--------|------|-------|-------------|
| POST | `/auth/login` | public | `{username, password, remember?}` → `{token, user}` (JWT, ingebedde rol) |
| POST | `/auth/guest` | public | Wachtloze guest-sessie (rol met de minste rechten); accepteert dezelfde `remember`-flag |
| GET | `/health` | public | Status van core + STT + TTS + plugins |

Standaard verloopt het uitgegeven JWT na `JWT_TTL` (12 h). Het meegeven
van `"remember": true` geeft in plaats daarvan een langlevende token
(`JWT_LONG_TTL`, standaard 90 dagen), zodat mobiele clients de sessie
over app-herstarts heen behouden — ze slaan hem al lokaal op en
hergebruiken hem via `/auth/me`. De token is zelfvoorzienend: een
rol-/wachtwoordwijziging gaat pas in na het opnieuw inloggen, en alle
eerder uitgegeven tokens worden tegelijk ongeldig gemaakt door
`JWT_SECRET` te roteren.

## Voice & uitvoering

| Methode | Path | Scope | Omschrijving |
|--------|------|-------|-------------|
| POST | `/voice` | elke geauthenticeerde | Multipart `.wav` (16 kHz PCM), veld **`audio`** — volledige pipeline STT → Agent → Tool → TTS; optioneel multipart-veld `history` (`JSON-string van [{mine, text}]`, zoals bij `/chat`) zodat de assistent de dialoog in de voice-pipeline houdt; zonder levert het rollende per-gebruiker geheugen van de core de context. Geeft JSON + `audioId` terug |
| POST | `/chat` | elke geauthenticeerde | Tekstvariant: JSON `{text, language?, history?}` **of** multipart met `text` + een bijgevoegd `media`-bestand (foto/video). `history` is de recente gesprekscontext (`[{mine, text}, …]`, laatste ~20 beurten) die clients meesturen zodat de Agent het lopende dialoog ziet, en niet alleen het huidige bericht. Bijgevoegde media wordt opgeslagen, geaudite en aan de Agent getoond als onderdeel van de berichtcontext |
| POST | `/tts` | elke geauthenticeerde | `{text, language?}` — synthetiseert willekeurige tekst aan clientzijde via de piper-pipeline; geeft `audio/wav`-bytes terug. De stem wordt op dezelfde manier gekozen als voor opgeslagen antwoorden (map per taal via `/settings/speech`); zonder de TTS-container → 502. Markdown-nadruk in `text` wordt uit de gesproken versie verwijderd, zoals bij antwoorden |
| POST | `/tools/:name` | per-plugin scopes | Directe tool-aanroep zonder voice; args worden gevalideerd tegen de manifest-`parameters` |
| GET | `/tools` | elke geauthenticeerde | Tools beschikbaar voor de *huidige gebruiker* (al gefilterd op rol) |
| GET | `/audio/:id` | elke geauthenticeerde | Haalt een gegenereerd TTS-antwoord op id op |
| POST | `/media` | elke geauthenticeerde | Losse upload van een chat-bijlage (multipart `file`, ≤ 25 MB) — geeft `{id, kind, mime, size, url}` terug |
| GET | `/media/:id` | elke geauthenticeerde | Eerder geüploade media |
| POST | `/notify` | elke geauthenticeerde | `{title, body, audioId?}` — publiceert een in-app-notificatie (telefoonpush bij extern gebruik) |
| POST | `/dictation` | elke geauthenticeerde | Eén wav-chunk van een **lang dictaat** — minuten- tot urenlang opgenomen stem, geleverd als DATA, nooit als commando. Multipart `audio` (wav-chunk) of JSON `{id, audioBase64, target, doc, final}` (de hubtunnelweg). Velden: `id` (sessie-id, clientgegenereerd), `target` (`message` \| `docs` \| `obsidian` — gehonoreerd op de EERSTE chunk), `doc` (document-/notitienaam, optioneel), `final` (`1` op de laatste chunk; een final zonder audio finaliseert de transcriptie zoals die is). Elke chunk wordt meteen getranscribeerd (faster-whisper per chunk houdt de latency vlak; de in de eerste chunk gedetecteerde taal pint de hint voor de rest); een respons met `final: true` draagt `{text, minutes, chars, reply, confirmAudioId, audioId, delivered}` — `audioId` is een `/media/:id`-item met de SAMENGEBRECHTE opname (doel message), `confirmAudioId` een korte gesproken bevestiging. Sessies leven onder `data/dictation/<id>/` en overleven een core-herstart; de harde limiet is 2 h (de sessie finaliseert zichzelf op de limiet) |
| GET | `/dictation/:id` | elke geauthenticeerde | Sessiestatus: `{id, target, doc, language, seconds, chars, final, text}` — de transcriptie tot nu toe |

Een afgerond dictaat wordt naar alle clients uitgezonden als
**`dictation`-gebeurtenis** (`{by, id, minutes, chars, target, doc,
audioId, text (eerste 4000 tekens), truncated}`) — andere apparaten
renderen het als feedkaart; de volledige transcriptie blijft beschikbaar
via `GET /dictation/:id`. Afleverdoelen: `message` → feedkaart plus de
volledige opname (media-item); `docs` → de tekst gaat via de
[google_docs](plugins/google_docs.md)-tool (gedateerd blok bovenaan het
document, standaardtitel "holai notes"); `obsidian` → de tekst wordt
toegevoegd aan een notitie (standaard `Dictation.md`) via de
[obsidian](plugins/obsidian.md)-tool. Is het doelplugin niet
geïnstalleerd/verbonden, dan degradeert het dictaat eerlijk naar een
berichtkaart.

De `/voice`-pipeline draagt ook de dictaat-START: zinnen als "dictation",
"dictation to my document" matchen VÓÓR de agent en
antwoorden met `tool: "dictation"`, `args: {action: "start", target}`
(gesproken bevestiging) — de speakerbrug gaat hierdoor in zijn
lange-opname-toestand; het wekwoord (speaker) of de stopknop (client)
EINDIGT het dictaat.

Voorbeeld-response van `/voice`:

```json
{
  "transcript": "turn off the lights in the kitchen",
  "tool": "manage_light",
  "args": { "room": "kitchen", "action": "off" },
  "result": { "success": true, "message": "The lighting in the kitchen is off." },
  "audioId": "resp_ab12cd"
}
```

Zonder bereikbare STT/TTS-containers geeft `/voice` 502 terug met de service-
URL — dat is de bedoelde degradatie, geen bug; `/chat` werkt zelfstandig
(TTS-falen laat alleen `audioId` vallen).

## Plugins

| Methode | Path | Scope | Omschrijving |
|--------|------|-------|-------------|
| GET | `/plugins` | elke geauthenticeerde | Geïnstalleerde plugins: versie, enabled-status, toegekende scopes, `minRole` |
| GET | `/plugins/:name/manifest` | elke geauthenticeerde | Raw `manifest.json` |
| POST | `/plugins/:name/enable` | `plugins:update` | Registreert het tool bij de Agent |
| POST | `/plugins/:name/disable` | `plugins:update` | Schrijft het tool uit, instance wordt ontladen |
| POST | `/plugins/install` | `plugins:install` | npm-package (naam/versie) → staged install; ongeverifieerde packages (niet in de @holai-org-scope, niet op de goedgekeurde lijst) vereisen `acknowledgeRisk: true` (docs/marketplace.md „Plugin-verificatie & vertrouwen”) |
| POST | `/plugins/:name/apply-update` | `plugins:update` | Voert validate → migrate → swap → health check uit; geeft de permission-diff terug als admin-goedkeuring nodig is |
| POST | `/plugins/:name/rollback` | `plugins:update` | Keert terug naar de vorige versie |
| GET | `/plugins/:name/migrations` | elke geauthenticeerde | Lijst van toegepaste / openstaande migrations |
| GET | `/plugins/updates` | elke geauthenticeerde | Geïnstalleerde vs. nieuwste versies voor gelockte packages |
| DELETE | `/plugins/:name` | `plugins:remove` | De-installatie (status blijft bewaard voor herinstallatie) |
| * | `/plugins/<plugin>/<path>` | per-route role/scope | Eigen HTTP-routes van de plugin — het contract staat in [plugins-api.md](plugins-api.md) |

Plugin-UI-pagina's worden (statisch) geserveerd op
`GET /plugins-ui/<plugin>/<path>`; ze authenticeren door bovenstaande API aan
te roepen met het dashboard-token.

## Instellingen, gebruikers, audit, registry

| Methode | Path | Scope | Omschrijving |
|--------|------|-------|-------------|
| GET/PUT | `/settings/ai-provider` | `settings:ai-provider` | Provider, model, temperature, fallback |
| GET/PUT | `/settings/env` | `env:read` / `env:write` | Env-variabelen; secrets zijn write-only en gemaskeerd in GET |
| GET/POST | `/users` | `users:manage` | Huishoudprofielen, rollen, kid-beperkingen, voice-enrollment |
| GET | `/audit` | `audit:read` | Raadpleegbare log (filter op gebruiker, tool, periode van/tot; paginering via `limit` + `offset`).De tool-filter omvat standaard; `toolExclude=1` laat in plaats daarvan de items van de tool weg. Elke rij draagt ook de reactie: tool-resultaat, antwoord van de agent, JSON van een plugin-route |
| GET/PUT | `/events/priorities` | `settings:events` | Prioriteitsregels voor gebeurtenissen (dashboard → Gebeurtenisprioriteiten): een regel matcht type, bron en/of een tekstfragment en wijst `moderate` of `alarm` toe; de eerste match wint, zonder regel geldt `normal` |
| GET | `/events/recent` | `settings:events` | De laatste ~200 gepubliceerde gebeurtenissen (ring, sinds de herstart) — de „markeer een voorbije gebeurtenis”-lijst van de regeleditor |
| GET | `/events/alarms?since=ISO` | elke geauthenticeerde |  — door thin clients gepolld (de speaker spreekt ALARM-events uit); `deep=1` leest ook de persistente auditgeschiedenis voor het bijhalen van een telefoon na offline-tijd |
| GET | `/consent/pending` | elke geauthenticeerde | Open AI-rechtenverzoeken ([architecture.md](architecture.md) „AI-rechten & consent”) — eigen verzoeken; de admin ziet alles. Antwoord `{requests: [{id, userId, username, kind, key, name, at}]}` |
| POST | `/consent/respond` | eigenaar of admin | `{id, allow, always?}` beantwoordt een open verzoek; `always:true` verheft de modus van het object naar `allow`. Fouten: 403 (niet de eigenaar), 404 (al beantwoord/verlopen) |
| GET/PUT | `/permissions/:userId` | `settings:ai-permissions` | AI-rechtenmodi per gebruiker: maps `{provider, tool, device, scenario}` met `allow/ask/deny` (standaard `ask`); de PUT neemt `{kind, key, mode}` |
| GET | `/permissions/catalog` | `settings:ai-permissions` | Wat überhaupt toegestaan kan worden: externe providers + de `control`-acties van elke tool; apparaatsleutels levert `GET /plugins/tuya/devices` |
| POST | `/stt` | elke geauthenticeerde | Naakte transcriptie: multipart `audio` (wav 16 kHz PCM) → `{text, language}` — de gesproken consent-antwoorden van de luidspreker; zonder agent en tools |
| GET | `/registry/search?q=` | `plugins:install` | npm-marketplace-zoekopdracht |
| GET | `/registry/:pkg` | `plugins:install` | Package-details + manifest-preview + scopes + `trust` (officieel/goedgekeurd/ongeverifieerd) |
| GET | `/updates` | elke geauthenticeerde | Software-updatestatus van de core: huidige versie, kanaal, nieuwste release van het kanaal, `updateAvailable`, verzoek in de wachtrij, live status van de updater, geschiedenis (docs/deployment.md „Software-updates & terugrollen”) |
| POST | `/updates/check` | elke geauthenticeerde | GitHub-releases nu forceren (feedcache 10 min; `HOLO_GH_API` vervangt de API-basis — voor tests/forks) |
| PUT | `/updates/channel` | `settings:updates` | `{channel: stable\|unstable, repo?: owner/name}` — het kanaal beslist of voorversies meetellen |
| POST | `/updates/apply` | `settings:updates` | `{version?}` (standaard: de nieuwste van het kanaal) — momentopname van de db → verzoek in de wachtrij voor de host-updater; alleen docker-modus (anders 409 met de handmatige commando's) |
| POST | `/updates/rollback` | `settings:updates` | `{version?}` (standaard: de vorige versie) — legt hetzelfde vormgegeven terugrolverzoek neer (vorige image + momentopname van de db van vóór de update) |

**WebSocket** `ws://…/api/v1/events` — pusht live events naar het dashboard:
plugin-status gewijzigd, update-voortgang, migration-stappen, fouten,
inkomende commando's, `speech.language`-wissels. Externe telefoons ontvangen
dezelfde events als `push`-frames via de hub (zie [hub.md](hub.md)). Elke gebeurtenis draagt een `priority` wanneer een regel past (`moderate`/`alarm` — zie `/events/priorities`).
De AI-rechtenpoort publiceert `consent.request` (een dialoog in de app / een gesproken vraag op de luidspreker) en `consent.done` (het antwoord of de timeout) voor elke gecontroleerde aanroep — zie docs/architecture.md.

## Machine-tokens (plugin → core / sidecar-auth)

`ctx.token(ttl='10m')` smeedt een kortlopende JWT met admin-rol en
`sub: plugin-<name>` — de standaard-auth tussen een plugin, de core-API
en de eigen worker-containers. Cameras-worker is de referentiegebruiker:
worker → core ingest-calls dragen een zelfgesmade machine-JWT; revoke =
`JWT_SECRET` roteren.
