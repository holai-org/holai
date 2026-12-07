# Externe toegang via een hub

De holai-core beheert alleen sensoren/apparaten binnen het LAN van het huis,
dus het leeft achter een NAT/router. Maar de gebruiker wil het huis onder
weg bedienen — vanaf elke internetverbinding.
Dat wordt geleverd door een kleine, optionele hub-service.

## Achtergrond: twee rollen, geen port forwarding

Externe toegang heeft de twee klassieke serverrollen nodig: een
**rendezvous** (beide peers melden zich daar aan) en een **relay**
(vervoert verkeer wanneer de peers elkaar niet direct bereiken). Beide
uiteinden maken uitsluitend *uitgaande* verbindingen naar het rendezvous,
dus het thuisnetwerk heeft geen port forwarding nodig. De holai-hub houdt
precies die twee rollen aan, aangepast naar HTTP/WS-API's
(direct hole punching levert niets op voor request/response-calls):

- **home-session** — de core opent altijd een *uitgaande* WebSocket naar de
  hub en blijft daaronder hangen met zijn home-id
- **tunnel** — de hub verbindt een client-WebSocket als brug met die van het
  huis; API-frames stromen end-to-end
- **pairing-key** — het huis koppelt zich met een secret vast; een client
  mag alleen naar dat huis tunnelen wanneer de QR-key overeenkomt

De home-instance houdt zijn localhost-leven (sensoren, apparaten); de hub
weet niets van de inhoud van het huis — het huis "belt" de VPS, en elk
getunneld request draagt nog steeds de echte gebruikers-JWT.

## De hub (geïnstalleerd op een VPS)

`hub/` — één klein Node-containerproces dat beide rollen (rendezvous +
relay) in een enkel proces
verzorgt (`hub/server.js`, draai het als een gewone container op een VPS;
geen docker socket, geen gebruikersdata).

| Endpoint | Wie | Doel |
|----------|-----|---------|
| `GET /health` | iedereen | `{ok, app:"holai-hub", homes}` — ook de hub-signatuur voor client-discovery |
| `GET /admin/pubkey` | iedereen | de ed25519-publieke sleutel van de hub (id-pinning) |
| `POST /admin/homes` | door de hub ondertekend admin-token | een huis registreren / de pair-key ervan zetten of roteren (alleen de hash wordt opgeslagen; een optionele `legacyKeys`-array houdt de vorige sleutel levend als legacy-genade) |
| `DELETE /admin/homes/:id` | door de hub ondertekend admin-token | de externe toegang van een huis intrekken |
| WS `/home-session?home=<id>&key=<pairKey>` | de *home-core* (uitgaand vanuit het LAN) | registratie + aanwezigheid (heartbeat); het id moet ingeschreven zijn |
| WS `/tunnel?home=<id>&key=<pairKey>` | een client vanaf internet | valideert key + aanwezigheid, verbindt daarna als brug met de home-session |

### Hub-beveiliging & anti-spam (geen wachtwoorden op de lijn)

- **ed25519-keypair één keer automatisch gegenereerd**, bewaard in
  `hub.json` op de VPS; het *admin-token* (geprint bij de eerste boot) is
  hub-ondertekend en wordt zowel door het huis (tegen de geplakte publieke
  sleutel) als door de hub zelf geverifieerd.
- Huizen hangen zich alleen vast met een **geregistreerd id + pair-key**;
  onbekende ids / verkeerde keys worden afgewezen vóór de upgrade
  (HTTP 401) — er wordt nooit een socket aangemaakt.
- **Per-IP-rate limits** op upgrades (30/min) en admin-calls (10/min),
  begrensde token-maps, frame-cap van 8 MB.
- Gebruikers kunnen zelf nooit keys smeden; elke admin-operatie is een
  hub-ondertekend token.
- De hub persisteert alleen het keypair + de geregistreerde huizen in
  `hub.json` (overleeft restarts; het huis hangt zich automatisch weer
  vast); geen gebruikers, geen payloads — een wegvallende home-session
  scheurt de client-tunnels van dat huis neer.
- `wss://` (TLS) hoort bij de reverse proxy van de VPS.

### Frame-protocol (tekst-JSON-berichten, beide richtingen)

```json
{"c":"hReq","id":1,"method":"POST","path":"/chat","headers":{...},"body":"..."}
{"c":"hRes","id":1,"status":200,"headers":{...},"body":"..."}
```

## Push (huis → telefoon): notificaties, chatberichten, media

Externe profielen moeten ook **door de server geïnitieerde** data
ontvangen, precies zoals LAN-clients (die luisteren naar
`ws /api/v1/events`). De tunnel-socket is 1:1 gereserveerd voor hReq/hRes —
dus pushes gebruiken hun eigen **listen-mode-tunnel**:

- de client opent een tweede WS
  `GET /tunnel?home=<id>&key=<key>&listen=1` (zelfde firewall-controle vóór
  de upgrade) en antwoordt `{"c":"listenOk"}`; deze socket vervoert
  **uitsluitend huis → client**. Max `HUB_MAX_LISTENERS` (8) per huis.
- de home-core abonneert zich op zijn lokale event bus en pakt elk event
  in als `{"c":"push","event":{type, ts, …}}` over zijn main-session; de
  hub stuurt het door naar elke live listener (frame-cap van 64 KB per
  event).
- een wegvallende home-session scheurt zijn listeners neer (close 4502);
  de client herverbindt de listen-socket automatisch.

Op deze wijze afgeleverde event-typen (identieke vorm op LAN en extern):

| type | payload | clientreactie |
|------|---------|-----------------|
| `chat` | transcript, tool, reply, audioId, media | chat-bubbel + **stem**: `GET /api/v1/audio/:id` ophalen & afspelen (volgens de "play always/mute"-instelling) |
| `media` | id, kind, naam, url | bijlage-thumbnail via `GET /api/v1/media/:id` (door de tunnel) |
| `notify` | title, body, audioId? | in-app-notificatie (gepubliceerd door plugins via `ctx.publish('notify', …)`) |

Push-payloads zijn **kleine verwijzingen**, nooit blobs: audio/video reist
op verzoek via de normale hReq-tunnelendpoints met de JWT van de gebruiker,
zodat de hub nog steeds geen payloads ziet en niets de autorisatie omzeilt.

## End-to-end-versleuteling — de hub werkt met ws:// of wss://

De hub draait prima op een kale `http://<vps-ip>:8091` (TLS is optioneel;
kale `ws://` home-id's + pair-keys worden óók gecontroleerd op de firewall
vóór de upgrade). Omdat een VPS-IP niet gratis aan een certificaat kan
komen, en omdat een kwaadwillige hub-operator niets mag lezen, wordt **al
het payload-verkeer bovendien end-to-end versleuteld** tussen de home-core
en elke externe client (Flutter-telefoon, webclient, slimme speaker —
alles wat het frame-protocol spreekt):

- **`ek` (encryption key)**: een tweede 256-bits willekeurige waarde,
  tegelijk met de pair-key gegenereerd bij pairing/rotatie. Hij leeft
  **uitsluitend in de QR-/verbindingsstring**
  (`holai://connect?hub=…&home=…&key=<pairKey>&ek=<ek>`) en op de telefoon —
  hij wordt **nooit naar de hub gestuurd**, dus de hub blijft hub-blind.
  Rotatie van de pair-key houdt `ek` STABIEL (lang geleden gescande
  telefoons ontsleutelen verder en vernieuwen zichzelf); `ek` wordt alleen
  bij een expliciete intrekking opnieuw gegenereerd — de harde snede die
  elke oude QR ongeldig maakt.
- **Frames** (hReq, hRes, push-events) worden verpakt als
  `{"c":"enc","v":1,"n":<12B nonce b64url>,"ct":<ciphertext‖GCM-tag b64url>}`
  met **AES-256-GCM**, key = `ek` direct (32 bytes). Elk frame krijgt een
  verse willekeurige nonce; decryptiefalen laat het frame vallen.
- **Compatibiliteit**: een client zonder `ek` (oude QR, LAN-only tool) mag
  verbinden en plaintext-frames openen — het huis detecteert de
  ondersteuning doordat de client meteen na het openen van de tunnel
  `{"c":"helo","enc":1}` zegt en antwoordt dan pas versleuteld op die
  verbinding. Push-listeners ontvangen altijd AES-frames wanneer `ek` is
  geconfigureerd. LAN-toegang is onaangetast (helemaal geen frames).
- Wat de hub nog steeds kan zien: de aanwezigheid van het home-id, framegroottes,
  timing — geen URL's, geen bodies, geen JWT, geen notificatietekst.
  Combineer met `wss://` wanneer beschikbaar om óók metadata te verbergen.

### Bedreigingsmodel: onderbreking tegen man-in-the-middle

- **MITM lezen/wijzigen: nee.** TLS op `wss://` plus de hub-blinde
  AES-256-GCM-frames hierboven: een aanvaller op de draad (of een volkomen
  vijandige hub-beheerder) registreert alleen cijfertekst en metadata; elke
  gemanipuleerde frame faalt op de GCM-tag en wordt weggegooid, en een als
  E2E-gemarkeerde dial weigert leesbare data (geen afwaardering). Het huis
  pint de ed25519-sleutel van de hub bij het koppelen en **weigert opnieuw te
  koppelen wanneer die verandert** — een vervangen of getyposquatte hub wordt
  geweigerd; de koppelsleutel ligt in de hub uitsluitend als sha256-hash.
- **Onderbreking (DoS): ja — en het blijft puur een beschikbaarheidskwestie.**
  De hub is één publiek eindpunt; hem platleggen (of frames weggooien) verliest
  externe toegang tijdelijk. Het escaleert niet: LAN-bediening is onaangeroerd,
  de huis-sessie verbindt vanzelf opnieuw, er leeft geen staat in de hub en
  onderbroken verzoeken falen eerlijk bij de client.
- **De vertrouwenswortel is de QR/verbindingscode.** Hij draagt de
  koppelsleutel + `ek` — behandel hem als een wachtwoord: wie hem heeft,
  tunnelt. Rotatie in het dashboard slaat een verse koppelsleutel; de
  VORIGE sleutel blijft levend op de hub als **legacy-sleutel** (precies
  één): telefoons met een oude code — mogelijk maanden buiten de thuis-LAN
  — kunnen de tunnel nog openen (alleen telefoontunnels; een legacy-sleutel
  kan zich nooit als de hoofd-sessie van het huis anhaken) en halen de
  verse code zelf op. **Revoke old phones** is de harde snede: geen
  legacy-sleutel, verse `ek`, elke oude QR stopt met werken.
- Residueel: een vijandige root-CA op een apparaat breekt TLS-*verificatie*
  (de E2E-laag houdt); een kale `ws://`-hub behoudt E2E-versleuteling maar
  lekt metadata — geef de voorkeur aan TLS-domeinen.

## Huis-kant + clientkant

- **Home-core** (`server/src/services/hubSession.js`): persistente
  uitgaande WS met reconnect-backoff; frames die via de tunnel binnenkomen
  worden opnieuw afgespeeld tegen `http://127.0.0.1:<port>/api/v1/…`, dus
  JWT/rollen/scopes/audit worden lokaal afgedwongen precies zoals op het
  LAN. Geconfigureerd in het scherm **Admin → Remote access**: hub-URL,
  hub-publieke sleutel + admin-token (per hub een keer geplakt vanuit de
  VPS-console), daarna met één klik **Register / pair-key ophalen** (de hub
  verifieert het token voordat er iets wordt verzonden). Het home-id wordt
  bij de eerste koppeling toegewezen; "Rotate pair key" vuurt de
  ondertekende call op ieder moment opnieuw af (de vorige sleutel blijft
  levend op de hub als legacy-genade); "Revoke old phones" is de harde
  snede (geen legacy-sleutel, verse E2E-sleutel).
- **Admin-dashboard**: de Remote access-pagina — status, de
  verbindings-QR-code, hub-credentials, register/rotate, de string
  kopiëren.
- **Flutter-client** ([client.md](client.md)): het instellingenscherm
  krijgt een optie **QR-code scannen** (`barcode_scan2`, mobiele
  platformen) plus een handmatig `holai://...`-plakveld als web-fallback.
  Een hub-gekoppeld profiel gedraagt zich precies zoals een LAN-profiel:
  elke API-call rijdt transparant over het tunnel-transport.

## Testen

`hub/tests/e2e.js` bewijst de hele cyclus: koppelen → vasthangen → tunnel →
hub-restart + persistentie → key-rotatie + intrekking + push-frames.
