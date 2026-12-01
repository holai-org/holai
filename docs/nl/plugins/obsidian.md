# obsidian — de kennisbank van het huis ("tweede brein")

Een kant-en-klare plugin die een **[Obsidian-kluis](https://obsidian.md/)**
omsmelt tot het langetermijngeheugen van de AI: feiten, recepten,
garanties, routines, ideeën — gewone markdown-notities die de agent kan
doorzoeken, lezen, uitbreiden en snoeien. De familie werkt ermee in de
**echte Obsidian-app**; de agent werkt ermee via de
**obsidian-mcp-server**, en alles staat onder git-versiebeheer en wordt
meegedragen door elke backup-zip.

## Waar de kluis leeft

Alle md-bestanden leven in de data dir van de plugin:

```text
<data>/plugin-data/obsidian/vault/     # ← the Obsidian vault
```

- De bewerkingen van de agent landen hier; elke kluiswijziging wordt
  gecommit in een lokale git-repo binnen de kluis (`isomorphic-git`,
  berichten zoals `agent: Remembered.md (append)` /
  `vault sync (file changes)`).
- De kluis is een skin die Obsidian direct opent — geen import/export,
  geen sync-service: Obsidian bewerkt dezelfde bestanden die de agent
  schrijft.
- De manifest declareert `backup.include: ["vault"]`, waardoor de
  format-3-zip van de backup-plugin elk md-bestand inpakt
  ([plugins/backup.md](backup.md)). `.git` en node_modules worden nooit
  ingepakt — de historie is een lokaal sync-gemak, de zip is de
  noodherstellaag.

## Hoe de AI-kant verbindt (drie transports)

Het zware werk wordt gedaan door `obsidian-mcp-server` — de plugin
reimplementeert de kluislogica nooit, hij spreekt het MCP-protocol
tegen hem:

| transport | hoe | wanneer |
|---|---|---|
| `sidecar` (HTTP) | de plugin levert zijn eigen `docker-compose.yml` mee die de voorgebouwde image `ghcr.io/cyanheads/obsidian-mcp-server` draait (service `obsidian-mcp`, poort 3010); de core roept `http://obsidian-mcp:3010/mcp` aan | Docker-deployment (aanbevolen — de core-image draait Node 20, de MCP-server-image draait op zijn eigen runtime) |
| `spawn` (stdio) | de plugin start de vendored obsidian-mcp-server als MCP-childproces (vereist Node ≥ 24 op die HOST — een bare-metal `npm start`-host komt meestal in aanmerking; de Docker-core-container niet) | bare metal |
| `off` / fallback | helemaal geen MCP — de agent leest en schrijft de markdownbestanden direct | altijd beschikbaar als de gedegradeerde modus |

Werking:

- obsidian-mcp-server praat met je **Obsidian-app**, die de
  community-plugin **"Local REST API with MCP"** moet draaien. De
  API-key wordt plugin-zijde bewaard (write-only in de UI) of via de
  env-variabele `OBSIDIAN_API_KEY`.
- **De bridge bereikt de app via diens HTTPS-poort (27124)** — die staat
  altijd aan, niets extra's te activeren; het zelfondertekend certificaat
  wordt geaccepteerd omdat de certificaatcontrole standaard uit staat
  (`OBSIDIAN_VERIFY_SSL=false`, zowel bij de sidecar als bij de gestarte
  server).
- **Loopback-notitie**: vanuit de Docker-core is `127.0.0.1` de container
  zelf — de plugin zet de REST-URL in de Docker-deployment daarom
  standaard op `https://host.docker.internal:27124` (bare metal houdt
  `https://127.0.0.1:27124`). Hetzelfde geldt voor de `OBSIDIAN_BASE_URL`
  van de sidecar.
- Wanneer de Obsidian-app gesloten is (of de sidecar neer is), neemt de
  file-fallback automatisch over: search/read/write/append/list/tags
  blijven op de platte bestanden werken. `status` vermeldt welke kant
  antwoordde (`via: mcp` vs `via: file-fallback`).
- Extra endpoints/tools van de MCP-server (frontmatter-chirurgie,
  tags-beheer, latest-file-introspectie) zijn ook bereikbaar als de
  MCP-server ze aanbiedt — het aan de agent gerichte oppervlak blijft
  de kleine enum hieronder.

## Setup (de gebruikerskant)

1. Installeer/activeer de plugin. De kluismap bestaat meteen (een
   `Welcome.md` legt dezelfde stappen uit).
2. **Maak de werkruimte-koppeling**: installeer Obsidian op je
   computer, open het, → *File → Open folder as vault* → kies de
   kluismap op de pc die op de plugin-pagina staat: in de
   Docker-deployment bindt het compose-bestand de kluis al op de host
   als `<repo>/server/data/plugin-data/obsidian/vault`; een
   bare-metal-server serves diezelfde map native.
3. In Obsidian: *Settings → Community plugins → enable community
   plugins → install "Local REST API with MCP" → enable it*, maak een
   API-key in diens instellingen (de HTTPS-poort 27124 staat altijd
   aan — niets anders te activeren).
4. Plak dezelfde key in de plugin-pagina (bridge-sectie) of zet
   `OBSIDIAN_API_KEY` in *Dashboard → Settings → Env variables*. Kies
   het transport en druk op **Test connection**.

De docker-bind-mount zit standaard in `docker-compose.yml` (één regel
op de service `core`, zoals het mediavolume van de cameras) — geen
handmatige bewerking nodig:

```yaml
services:
  core:
    volumes:
      - ./server/data/plugin-data/obsidian/vault:/app/data/plugin-data/obsidian/vault
```

## Admin-pagina (`#/pui/obsidian`)

- Status: aantal notities, kluisgrootte, de op de pc in Obsidian te
  openen map en het serverpad van de kluis, bridge-toestand (bereikbaar /
  niet bereikbaar / alleen file-fallback).
- Bridge-instellingen: transport (`sidecar` / `spawn` / `off`), MCP-URL,
  Local REST API with MCP-URL (spawn-modus), API-key (write-only), auto-commit
  aan/uit, knop **Test connection**.
- Git: sync-toestand, **Commit now** (berichtvak), historielijst (hash,
  tijd, auteur, bericht).

## Tool-acties (`POST /api/v1/tools/obsidian`)

| action | args | wat |
|---|---|---|
| `search` | `query`, `limit` | overeenkomende notities vinden (fragmenten; hoofd-ingang van de agent) |
| `read` | `path` | de markdown van één notitie |
| `write` | `path`, `content` | een notitie aanmaken of volledig vervangen |
| `append` | `path`, `content`, `heading?` | tekst aan het einde toevoegen (of onder een heading); ontbrekende notitie → aangemaakt |
| `list` | `path?` | notities en mappen onder een pad |
| `tags` | `limit` | kluistags op gebruik |
| `delete` | `path`, `confirm=true` | één notitie verwijderen (geweigerd zonder `confirm`) |
| `history` | `limit` | recente git-commits van de kluis |
| `status` | — | kluisstatistieken + welke kant antwoordde |

De aan de agent gerichte manifest-omschrijving stuurt de huis-AI
hierheen voor "onthoud dat …", "wat weten we over …" — met de lokale
Ollama-fallback krijgt zo het kleine model een doorzoekbaar
langetermijngeheugen.
De [dictaat](../api.md)-functie gebruikt de `append`-actie serverzijdig: de transcriptie van een lange stemopname wordt toegevoegd aan een notitie (standaard `Dictation.md`) wanneer de gebruiker naar de vault dicteert.

## Troubleshooting

- **"bridge niet bereikbaar"** — de Obsidian-app is gesloten, Local
  REST API staat uit, de key verschilt of de sidecar is niet met de
  stack meegekomen: `curl -k https://<host>:27124/` vanaf de serverhost
  toont of de app antwoordt; `docker compose ps obsidian-mcp` de
  sidecar. Ondertussen blijft het tool in bestandsmodus werken.
- **`fetch failed` op een `127.0.0.1`-URL** — er is een loopback-URL
  gebruikt vanuit een container, waar `127.0.0.1` de container zelf is.
  De REST-URL moet `https://host.docker.internal:27124` zijn (de plugin
  zet die standaard in de Docker-deployment; bare metal houdt de
  loopback).
- **spawn faalt** — de host draait Node < 24 (de vendored
  obsidian-mcp-server vereist ≥ 24): gebruik het sidecar-transport of
  zet de modus op `off`.
- **Notities niet zichtbaar in Obsidian** — de desktop-app heeft een
  ANDERE map als kluis geopend. Het kluispad moet exact dat op de
  plugin-pagina zijn.
- **Restore veegde een notitie weg** — kijk eerst in de git-historie op
  de plugin-pagina; de backup-zip herstelt de hele kluis zoals die was
  bij de backup, notities die daarna bewerkt zijn leven voort in de
  lokale git-historie.
