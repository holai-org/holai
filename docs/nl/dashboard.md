# Admin-dashboard

Web-SPA geserveerd door de core op `/admin` (Vite + Svelte 5 runes +
Tailwind v4; de build staat in `server/dashboard`, de gebouwde bundle zit
ingebakken in de core-image). De zichtbaarheid van schermen hangt af van de
gebruikersrol — alleen `admin` ziet de volledige set.

```text
Login
└── Overview
    ├── Plugins ── Plugin detail
    ├── Marketplace (npm)
    ├── Voice console
    ├── Users & roles
    ├── AI provider
    ├── Env variables
    ├── Software updates (admin)
    ├── Remote access
    └── Audit log
```

1. **Login** — gebruikersnaam/wachtwoord → JWT; de rol bepaalt zichtbare
   schermen en beschikbare tools. Een verlopen sessie wordt bij ELKE
   request afgehandeld, maar één enkele 401 gooit de gebruiker niet uit
   eigen beweging: de app vraagt eerst opnieuw `/auth/me` met hetzelfde
   token — pas een echt dode sessie meldt de gebruiker af, landt op het
   loginscherm en toont een melding „sessie verlopen” met de request die
   haar beëindigde — geen enkele pagina blijft eeuwig laden.
2. **Dashboard** — een widgetraster op een indeling van 4 kolommen (2 op
   telefoons, brede widgets passen zich aan de smallere trama aan). Boven
   het raster staat vast een **systeembalk** (pulserende health-punten
   kern / STT / TTS — de puls is puur cosmetisch, de controle zelf loopt
   mee met de 30 s-verversing —, ingeschakelde plugins en de actieve
   AI-provider rechts uitgelijnd zonder punten: tellers, geen live
   statussen). Elk **plugin kan
   widgets aanbieden** (gedeclareerd in zijn manifest — zie
   [plugins-api.md](plugins-api.md), "Dashboard widgets"): cameras toont de
   laatste bewegingsfoto, Tuya paart snelle apparaatschakelaars met
   **sensorgrafieken** — een 24 u sparkline per meting (temperatuur,
   spanning, stroom, vermogen, energie, luchtvochtigheid, verlichtingssterkte,
   batterij) met de actuele waarde en een ↑/↓-teken tegen het 24 u-gemiddelde
   — en via een runtime-hook een **grafiekkaart per apparaat** (uit de
   kiezer toe te voegen, zelfde grafieken plus een schakelaar), scenarios
   snelstartknoppen, Orbit het huidige weer, backup de leeftijd
   van de laatste backup; de kern levert ook een live
   gebeurtenissentegel. Elke gebruiker legt zijn eigen dashboard vast:
   **Edit layout** activeert de sleepmodus (op pointer events, werkt op
   touch) — een tegel verslepen verplaatst hem in de flow, de
   grootteknop wisselt zijn oppervlak binnen de door de plugin verklaarde
   min/max (1×1, 2×1, 1×2, 2×2 …), ✕ haalt hem weg en toevoegen gaat via
   een kiezer van nog niet geplaatste widgets; Save slaat de indeling per
   gebruiker op, Cancel draait hem terug. Elke tegel heeft ook een
   ⚙-knop: alleen op tegels van widgets die instellingen declareren (zie
   [plugins-api.md](plugins-api.md), "Widget settings"), dan opent een
   modal met zijn eigen opties — het Tuya-overzicht filtert
   alleen-online tegen alle apparaten plus een vinklijst per apparaat, de
   apparaatkaart kiest de grafiekperiode (24 u / 7 d / 30 d) en de
   geplotte parameters. Het Tuya-overzicht is alleen schakelaars en de
   apparaatkaarten alleen grafieken; zijn instellingenkiezer toont alleen
   apparaten met een schakelaar, en het omschakelen vanaf de tegel vraagt
   eerst een ✓/✕-bevestiging (vanzelf geannuleerd na enkele seconden);
   dezelfde widgetsoort kan meerdere
   keren met verschillende instellingen geplaatst worden — twee kaarten
   van één apparaat, een voor temperatuur, een voor luchtvochtigheid.
3. **Plugins** — tabel (naam, versie, enabled, scopes, `minRole`) met
   enable/disable, update en rollback. De update-flow toont een
   **permission-diff-dialoog** ("de nieuwe versie vraagt `system:exec` —
   goedkeuren?") en een voortgangsbalk voor de fasen migrate → swap →
   health-check.
4. **Plugin detail** — manifest-viewer, versiegeschiedenis,
   migration-status, audit trails per plugin.
5. **Marketplace (npm)** — plugins zoeken, installeren en bijwerken uit de
   npm-registry; elke rij draagt zijn trust-badge (officieel = npm-scope van
   de organisatie, goedgekeurd = door de organisatie bekeken lijst,
   ongeverifieerd = expliciete eigen-risico-bevestiging); zie
   [marketplace.md](marketplace.md).
6. **Voice console** — opnemen via de browser-microfoon → stuurt `.wav`
   naar `/voice`, speelt het TTS-antwoord af; toont transcript + gekozen
   tool + args. Het hoofdscherm voor het debuggen van de tool-matching van
   de agent.
7. **Users & roles** — huishoudleden, rol-dropdown (admin/user/guest/kid),
   tijdsbeperkingen voor kids, voice-profile-enrollment voor
   sprekerherkenning.
8. **AI provider** — providerwissel (mock / lokale Ollama / Llama.cpp /
   OpenAI / Anthropic / OpenRouter), modelkeuze, temperature, fallback-provider.
   Each provider keeps its own settings (model, base URL, key); the
   selected one is the default that answers requests.
9. **Env variables** — sleutellijst met gemaskeerde waarden; secrets
   kunnen worden overschreven maar zijn na het opslaan nooit meer te
   bekijken.
10. **Software-updates** (admin) — huidige versie, kanaal stable/unstable, „zoek naar updates”, de beschikbare release met zijn notities en de bevestigde **Nu bijwerken**-stroom (momentopname van de db → host-updater → gezondheidscheck, live voortgang) plus **Terugrollen** met één klik — bijwerken gebeurt alleen hier; in de handmatige modus verwijst de pagina naar de documentatie. Details in [deployment.md](deployment.md) → „Software-updates & terugrollen”.
11. **Remote access** — status van de hub-tunnel, verbindings-QR-code
    (gecodeerd als `holai://connect?hub=…&home=…&key=…&ek=…`),
    hub-credentials, register / pair key roteren; zie [hub.md](hub.md). De rotatie houdt de vorige koppelsleutel levend als legacy-genade — telefoons met een oude code werken verder en vernieuwen zichzelf; intrekken („revoke old phones”) is de harde snede, alle oude codes stoppen.
12. **Audit log** — filterbare tabel: wie, wanneer, welk tool, args,
    resultaat; CSV-export. De kolom Result toont de opgeslagen reactie —
    het resultaat van het tool, het antwoord van de agent of de JSON van
    een plugin-route (volledige tekst in de tooltip); de CSV-export heeft
    ook een result-kolom.
    Een vinkje boven het tool-veld schakelt tussen „alleen” en
    „verbergen” (aangevinkt — alleen dit tool tonen, uitgevinkt — zijn
    items verbergen).
   Every chat/voice request also logs the AGENT step as tool "agent":
   which provider decided and answered (e.g. "openrouter/nvidia/…" —
   external LLM usage is visible here), the question, the language and
   the tool it called — plus the answer that came back.
13. **Gebeurtenisprioriteiten** — de gebeurtenistags van het huis: een regel matcht type, bron en/of een tekstfragment en wijst `moderate` (een melding op de telefoons — bijv. een persoon op de camera) of `alarm` (de telefoons spelen een sirene zelfs op de achtergrond, de luidspreker spreekt de boodschap — brand, gas, water) toe. Gebeurtenissen gebeuren pas in de toekomst, dus regels zijn handmatig; een lijst „recente gebeurtenissen” (sinds de herstart) laat je een voorbije gebeurtenis markeren om een regel voor te vullen; de lijst is filterbaar (type, bron, prioriteit, vrij zoeken in tekst en parameters) en toont de parameters van elke gebeurtenis — een `tool.call`-regel onthult welke tool draaide, door wie en met welk resultaat. De eerste match wint, zonder regel is het normal; moderate/alarm-gebeurtenissen komen ook in het auditlog als tool `events`.
14. **AI-rechten** (admin) — wat de AI zelfstandig mag gebruiken, per gebruiker
    ([architecture.md](architecture.md) „AI-rechten & consent”): drie modi per object —
    `altijd toestaan`, `elke keer vragen` (standaard: een dialoog in de app /
    een gesproken ja-nee op de luidspreker) en `weigeren`. De pagina toont de externe
    AI-diensten, de stuuracties van elke tool en de tuya-apparaten; een open verzoek
    kan ook hier indirect beantwoord worden — de „Altijd”-knop in de app-dialoog
    schrijft naar dezelfde opslag. Moduswijzigingen komen in het auditlog.
15. **Plugin-pagina's** — elke geïnstalleerde plugin met een `ui`-blok in
    het manifest krijgt automatisch een navigatie-item en rendert binnen
    het dashboard op `#/pui/<plugin-name>`; community-tools met een
    configuratie-UI gedragen zich daardoor als screens van de eerste klas
    (paginacontract: [plugins-api.md](plugins-api.md)).

## Dashboard-i18n

De UI levert en/ru/es/de/pl/fr/nl mee. De strings staan in één bestand
(`dashboard/src/lib/i18n.ts`); de taal auto-detecteert uit de browser-locale,
een override-selector staat onderin de sidebar en persisteert in
`localStorage 'holai_lang'`; ontbrekende sleutels vallen terug op het Engels
(nooit lege tekst). `dashboard/tests/i18n-keys.mjs` garandeert dat elke
taal DEZELFDE sleutelset dekt. Een taalwissel werkt open plugin-pagina's
live bij (storage-event, zonder reload). Een zon/maan-schakelaar naast de
taalselectie wisselt het gemeenschappelijke zwart/wit-thema — zwart is de
standaard, de keuze persisteert in de browser (localStorage) en
plugin-pagina's volgen die ook.

## Development-notities

- Dev mode: `npm run dev` in `server/dashboard` (Vite proxied `/api` + WS
  naar poort 8080).
- Een componentstijl-wijziging is pas live in `/admin` na
  `npm run build` in `server/dashboard` en een core-restart/rebuild.
- Conventies: Svelte 5 runes (`$state`, `$derived`) — niet de legacy
  `let`-reactivity; shadcn-stijl-primitieven in `src/lib/ui/*.svelte`; alle
  HTTP via `src/lib/api.ts` (JWT uit de auth store).
