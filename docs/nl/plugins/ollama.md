# ollama — de interne lokale LLM van de assistent

Een kant-en-klare plugin die de grootste kloof van het
keyword-matcher-tijdperk dichtmaakt: ELK verzoek dat geen enkele tool kan
bedienen ("wat is het weer?", kleine praatjes, "vertel me over X") wordt
beantwoord door een LOKAAL model in plaats van de "sorry, geen tool"-zin.

## Hoe hij draait

- De plugin `server/plugins/ollama/` levert zijn eigen
  `docker-compose.yml` mee (service `ollama-local`, image ollama/ollama,
  named volume `ollama-local-data`) + een zusterbestand
  `docker-compose.gpu.yml` (GPU-reservering). Het installatieprogramma
  voegt ze samen in de stack ([deployment.md](../deployment.md)) — geen
  docker socket, geen host-SDK's, niets extra's te configureren.
- Een bare-metal-core start hetzelfde bestand zelf
  (`docker compose -f plugins/ollama/docker-compose.yml up -d` via de
  docker CLI; de gecontaineriseerde core spawnt nooit docker).
- Modellen worden gedownload via de Ollama-API (pull met voortgang) en
  BLIJVEN in het volume — een restart/update/herinstallatie van de plugin
  downloadt nooit opnieuw (de toestand leeft in de centrale db via
  `ctx.sqlStore`, de modellen in het docker-volume).
- URL-discovery-volgorde (de eerst antwoordende wint, gepersisteerd):
  gepersisteerde URL → `OLLAMA_URL` (env store / process env) →
  `http://ollama-local:11434` → `http://host.docker.internal:11434` →
  `http://localhost:11434`. Geen server → degradeert met een exacte
  starthin (statusendpoint + tool-bericht); de andere tools blijven
  werken.

## Setup

1. Installeer de plugin (het installatieprogramma zet hem op de lijst; of
   zet hem aan in het Plugins-scherm).
2. Start de modelcontainer: de dashboardpagina van de plugin biedt
   downloadvoortgang; draai bij het compose-deployment een keer
   `docker compose -f server/plugins/ollama/docker-compose.yml up -d`.
3. Het default-model `qwen3:1.7b` installeert zichzelf automatisch bij de
   eerste vraag.
4. Optioneel: wissel de AI-provider naar Ollama in het AI-provider-scherm,
   of houd de provider vast en laat het tool slechts een commandeerbare
   LLM zijn.

## Admin-pagina (`#/pui/ollama`)

Status (URL in gebruik, default-model, gereedheid), het modelmenu
(geïnstalleerde modellen + suggesties + default), asynchrone
modeldownloads met voortgang (`ollama.pull`-events; de UI pollt).

## Tool + fallback

`POST /api/v1/tools/ollama`:

| action | args | wat |
|---|---|---|
| `ask` | `prompt` | stuur de prompt, krijg het modelantwoord terug (de eerste ask installeert automatisch het default-model) |
| `models` | — | geïnstalleerde modellen + suggesties + default |
| `install` | `model` | start een download (async; voortgangsevents) |
| `set` | `model` | maak het model de default (installeert automatisch wanneer ontbrekend) |

Modelkeuzes (ALLE te installeren; menu bij setup + admin-pagina):
`qwen3:1.7b` (standaard), `gemma3:1b`, `llama3.2:1b`, `llama3.2:3b`,
`qwen3:0.6b`, `tinyllama`, of ELKE andere ollama.com-tag. Met elk request
wordt een taalprompt meegestuurd ("answer in the language the user wrote
in") — het model kiest; de TTS volgt de vraagtaal (zie
[../agent-and-language.md](../agent-and-language.md)).

## Als conversationele fallback

De plugin exporteert `chat(text, ctx)` en registreert zichzelf als
FALLBACK: de decide van de agent roept hem exact aan wanneer (a) de mock
matcher geen tool vond, of (b) de geconfigureerde LLM-provider een
uitzondering gooide. Eigen succesvolle antwoorden van een ECHTE provider
worden nooit vervangen. Als ook het fallback-model plat ligt, blijft de
gelokaliseerde "geen passend tool"-zin de laatste verdedigingslinie.

Wanneer de [orbit](orbit.md)-plugin is geïnstalleerd, ontvangt de fallback
ook een compacte grounding-regel (thuisplaats, lokale tijd, huidig weer,
de eerstvolgende feestdagen, komende verjaardagen, gezette alarmen) bij
elke beurt — binnen orbit 10 minuten gecached — zodat weer-/tijd-/
feestdagen-vragen met echte data worden beantwoord zonder een
tool-omweg.

## Testen

`server/tests/ollama.js` (fake ollama-server; install→ask→set + agent
beslist). De GPU/docker-compose-integratie wordt gevalideerd door de
doctor ([../getting-started.md](../getting-started.md)) in plaats van door
unit-tests.
