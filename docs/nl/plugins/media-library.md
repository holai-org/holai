# Muziekbibliotheek (Music Assistant)

De plugin `media_library` verbindt holai met een draaiende
[Music Assistant](https://music-assistant.io)-server: de muziekbibliotheek
van het huishouden (lokale bestanden, Spotify, YouTube Music, radio — wat
MA maar als bronnen heeft) wordt afspeelbaar vanuit het dashboard van holai
en via stem ("speel wat jazz in de keuken"). Een stemcommando van een
benoemde speaker speelt standaard op de speler van DIE speaker — noem een
andere kamer om elders af te spelen. De integratie spreekt de
**native JSON-API** van MA (`POST http://<ma-host>:8095/api`) — dezelfde
API als de Home Assistant-integratie gebruikt, hier in plain Node — dus
aan de Music Assistant-kant is geen MCP-setup nodig.

| | |
|---|---|
| Tool | `media_library` (rol user) |
| Dashboard | Spelers met transportknoppen, nu aan het spelen, bibliotheekzoekopdracht, recent gespeeld, link naar het MA-dashboard |
| Instellingen | MA-URL, langlevende token (write-only), standaardspeler |
| Toestand | db-rijen `plugin-media-library-config` / `-default-player` — geen bestanden op de schijf |
| Externe service | Music Assistant-server (Docker `ghcr.io/music-assistant/server`, web/API-poort **8095**) — degradeert netjes wanneer die er niet is |

## Eenmalige installatie

1. **Start de Music Assistant-server** (eenmaal, na het activeren van de
   plugin): de plugin levert een optionele compose-sidecar mee
   (`server/plugins/media_library/docker-compose.yml`). De installer
   merge hem in de hoofdstack (`COMPOSE_FILE` in `.env` —
   compose-autodetectie van plugins), maar hij draagt een compose-
   **profiel**, dus een gewone `docker compose up -d` installeert hem
   NIET. Start hem alleen als de plugin media_library is ingeschakeld:

   ```
   docker compose --profile media-assistant up -d music-assistant
   ```

   Zo start je hem op `http://localhost:8095` (web-dashboard + API) met
   zijn data in `server/data/music-assistant/`. MA wil **host
   networking** voor het ontdekken van spelers (mDNS/uPnP) — zet in
   Docker Desktop "Host networking" aan in diens instellingen; zonder
   dat blijven softwarespelers werken, maar AirPlay/Chromecast/Sonos-
   ontdekking niet. Net zo goed kun je MA ergens anders draaien — de plugin heeft alleen de URL nodig.

2. **Maak een langlevende token** in Music Assistant: Settings → Profile →
   Long-lived access tokens → aanmaken, kopiëren.

3. **Configureer de plugin** (dashboard → Media Library → Instellingen):
   MA-URL (in de container standaard `http://host.docker.internal:8095`,
   op bare metal `http://127.0.0.1:8095`) en de token. De token is
   write-only — het veld blijft leeg, een leeg veld opslaan houdt de
   bewaarde over. Kies de **standaardspeler** waarop de stemcommando's
   moeten gericht zijn.

## Dashboardpagina

- **Statusregel** — bereikbaarheidspunt, het adres van de MA-server en een
  knop **Open Music Assistant** die MAs eigen web-dashboard opent
  (snelkoppeling voor maximale integratie; bibliotheekbeheer, providers
  en MA-instellingen wonen daar).
- **Spelers** — één rij per MA-speler: naam, statuspunt, wat er speelt
  (titel · artiest, artwork), transportknoppen (play/pause, vorige,
  volgende, stop) en een volumeschuiver. Gegroepeerde spelers tonen hun
  groepsnaam.
- **Zoeken** — één invoer doorzoekt de hele bibliotheek (tracks, albums,
  artiesten, playlists, radio); elke treffer heeft een afspeelknop die
  het op de gekozen speler start.
- **Recent gespeeld** — de laatste dingen die MA onthoudt, één tik om
  opnieuw te spelen.

## Stem / agent

De tool `media_library` is aan de agent blootgesteld (rol user), dus
zinnen als deze werken in elke taal die holai spreekt:

| zeg | de agent doet |
|---|---|
| "speel <om het even wat>" / "speel wat jazz in de keuken" | `play` — doorzoekt de bibliotheek, speelt de beste match op de standaard- (of genoemde) speler |
| "pauzeer de muziek" / "hervat" / "stop" | `pause` / `resume` / `stop` |
| "volgende nummer" / "vorige" | `next` / `previous` |
| "zet volume op 30" / "harder" / "zachter" | `volume` (level / up / down) |
| "wat speelt er?" | `now` — huidige track en speler |
| "welke speakers zijn er?" | `players` — lijst met toestanden |
| "zoek <nummer>" | `search` — toont bibliotheekmatches, dan "speel de tweede" |

Acties: `play`, `pause`, `resume`, `play_pause`, `stop`, `next`,
`previous`, `volume`, `players`, `now`, `search`, `recent`, `status`.

## Gebruikte API-commando's

Alle aanroepen zijn `POST <ma-url>/api` met `{message_id, command, args}`
en `Authorization: Bearer <token>` (volledige commandocatalogus:
`http://<ma-host>:8095/api-docs`):

| commando | gebruikt voor |
|---|---|
| `players/all` | spelerslijst + toestanden (dashboard, tool) |
| `players/cmd/play_pause` · `pause` · `resume` · `stop` · `next` · `previous` | transport |
| `players/cmd/volume_set` · `volume_up` · `volume_down` | volume (0–100) |
| `player_queues/play_media` | media starten (uri uit de zoekopdracht) op een queue |
| `player_queues/all` · `player_queues/items` | nu aan het spelen / queue-inhoud |
| `music/search` | bibliotheekzoeksopdracht (`search_query`, `media_types`, `limit`) |
| `music/recently_played_items` | recent gespeeld |

Artwork wordt geproxied via de plugin-route (`GET …/artwork?u=…&token=…`)
omdat `<img>`-tags de Authorization-header niet kunnen meesturen.

## Notities

- Als MA onbereikbaar is, toont de statusregel een offline-punt met een
  Hint, en de tool antwoord met een uitvoerbare boodschap — de stem
  blijft voor al het andere werken.
- De holai-db bewaart alleen de configuratierijen hierboven; MAs eigen
  toestand (bibliotheek, spelers, queues) leeft volledig in de datamap
  van de MA-server.
- MA moet bereikbaar zijn vanuit de core-container — gebruik binnen het
  compose-netwerk `host.docker.internal:8095` (Docker Desktop) of de
  MA-containernaam / het host-IP van je installatie.
