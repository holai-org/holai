# De agent en de antwoordtaal

## AI-providers

De Agent-laag zet een request om naar `{tool, args, reply}`. Wordt
geconfigureerd in het dashboard (AI-provider-scherm) en opgeslagen in de
settings store:

- **mock matcher** (standaard op een verse instance) — deterministische
  keyword-matching, geen netwerk; het voornaamste tool voor lokale
  ontwikkeling en CI-tests.
- **lokale Ollama** — de eigen container van de ollama-plugin of een extern
  Ollama / Llama.cpp-endpoint; zie [plugins/ollama.md](plugins/ollama.md).
- **cloud LLM** — OpenAI / Anthropic / OpenRouter.
  Sleutels worden rechtstreeks in het AI-provider-scherm ingevuld (na het
  opslaan gemaskeerd). Er kunnen meerdere providers tegelijk bewaard
  worden — elk met een eigen model, base URL en sleutel; de geselecteerde
  provider is de standaard die verzoeken beantwoordt, de fallback gebruikt
  zijn eigen opgeslagen invoer.
  OpenRouter is OpenAI-compatibel — standaard base URL
  https://openrouter.ai/api/v1, model-id's zien eruit als
  "openai/gpt-4o-mini".
  Een INLINE-vermelding is eenmalig: «vraag … Antwoord met openrouter»
  gebruikt de genoemde provider ALLEEN voor dit verzoek — de directieve
  wordt uit de vraag gesneden en nergens opgeslagen; niet-geconfigureerde
  providers worden genegeerd.
- **dynamische per-gebruiker override** — het gesproken commando «antwoord
  met openrouter» wisselt WELKE provider voor DEZE gebruiker antwoordt,
  tot «gebruik de standaardprovider» dat terugzet; de standaard van het
  dashboard blijft onaangetast. De doelprovider moet in het
  AI-provider-scherm geconfigureerd zijn (een niet-geconfigureerde wordt
  geweigerd, gelokaliseerd); de bevestiging wordt in de huidige taal
  uitgesproken.
- **fallback-provider** — wordt gebruikt wanneer de primary onbereikbaar is.

De agent ontvangt alleen de tools die de rol van de huidige gebruiker toestaat
(zie [architecture.md](architecture.md) → afdwingingsflow).

## De chat-fallback

Een plugin mag `chat(text, ctx)` exporteren — de EERSTE ingeschakelde plugin
die dat doet wordt de conversationele fallback: die beantwoordt elk request
dat bij geen enkel tool past (en elk geval waarin de geconfigureerde
LLM-provider faalde). De ollama-plugin is de referentie-implementatie. Geeft
`{reply, model?}` terug of `null` om te weigeren. Succesvolle antwoorden van
een ECHTE provider worden nooit vervangen — de fallback vult alleen het gat.
Als het fallback-model ook plat ligt, blijft de gelokaliseerde "geen passend
tool"-zin de laatste verdedigingslinie.

## Antwoordtaal (i18n)

Elke tekst die de core TERUGGEEFT aan een persoon — het antwoord van de
agent, de servicezinnen ("Done", "Sorry: …") en de gesproken audio — komt in
de taal van de vraag (`server/src/core/i18n.js`):

- het request mag een expliciete `language` meedragen (BCP-47, "de"); anders
  wordt de taal uit de vraagtekst zelf gedetecteerd (heuristieken per
  schrift: cyrillisch→ru; diakritiek en stopwoord-hints van
  spaans/duits/pools; standaard en) — een Russische tekstvraag heeft GEEN
  taalparameter nodig om in het Russisch beantwoord te worden met de
  piper-voice russian-match;
- `t(lang, key, vars)` — taalcatalogus → "en"-catalogus → de sleutel zelf.
  Geleverde sleutels: `DID_NOT_UNDERSTAND`, `NO_TOOL`, `DONE`,
  `SORRY_ERROR`, `TOOL_FAILED` (en, ru, es, de, pl, fr, nl — een nieuwe taal
  wordt toegevoegd als één nieuw catalogusblok; `server/tests/i18n.js`
  bewaakt detectie + fallbacks);
- de voice van het antwoord volgt DEZELFDE gedetecteerde taal (taal-mapping
  van de speech-instellingen);
- vrije antwoorden van de LLM-provider blijven in wat het model als antwoord
  geeft (meestal de taal van de gebruiker).

## Gesprekscontext (herhaal-/vervolgvragen)

De decide-stap draait altijd met de recente dialoog als eerdere berichten,
zodat "repeat the last message" / "wat zei je ook alweer over de ketel?"
hun context houden, in zowel de tekst- als de voice-pipeline:

- `/chat`-clients slepen hun eigen historie mee (`{mine, text}` — de
  laatste ~20 beurten; de historie van de client wint);
- `/voice`-clients sturen alleen audio — de core houdt een klein
  **rollend geheugen per gebruiker** bij (laatste 12 uitwisselingen, 6 h,
  in RAM) en onthoudt elke uitwisseling zelf; de decision-prompt zegt het
  model expliciet dat de eerdere berichten aanwezig zijn, zodat kleine
  lokale modellen ophouden te beweren dat ze geen historie hebben;
- de afgeplatte dialoog maakt dat zwakke lokale modellen antwoorden
  letterlijk herhalen — een vervolgvraag ("wat is de luchtvochtigheid daar?") zet
  hetzelfde tool-gesprek voort.

## Het "taal wijzigen"-commando (sessietaal)

Een gesproken commando wisselt de HUIDIGE pipelinetaal voor de gebruiker:
NL «verander de taal naar Nederlands» — dezelfde commandovorm bestaat in
elk van de zeven talen; vormen als "switch to …", kale
namen/codes en «auto» (terug naar detectie per opname) worden geaccepteerd.
De trigger-matching staat in `src/core/langCommand.js` (getest).

- Effect: de voorkeur wordt gepersisteerd in de database (per user id) — de
  gebruiker kan zo vaak wisselen als gewenst. Elke daaropvolgende
  chat/voice-request van die gebruiker gebruikt hem als pipelinetaal: de STT
  krijgt de taal-HINT (nauwkeurige transcript), gesproken zinnen en de
  TTS-voice volgen die taal.
- Prioriteit: expliciet `language`-veld van het request > sessietaal van de
  gebruiker > tekstdetectie > STT auto-gok.
- De bevestiging wordt uitgesproken in de NIEUWE taal («Vanaf nu antwoord
  ik in het Nederlands.»); `speech.language`-
  events gaan naar de clients. Onbekende taalnaam → de gelokaliseerde
  "niet herkend"-zin, niets verandert.
- Aanbeveling voor huishoudens met één hoofdstaal: pin in plaats daarvan de
  STT-taal in de speech-instellingen ("taal wijzigen" is het beste voor
  huishoudens die daadwerkelijk talen mixen).

## Dashboard-i18n

De admin-UI levert dezelfde taalset mee (en, ru, es, de, pl, fr, nl). De
strings staan in één bestand, `dashboard/src/lib/i18n.ts`; de taal
auto-detecteert uit de browser-locale, een override-selector staat onderin
de sidebar en persisteert in `localStorage 'holai_lang'`; ontbrekende
sleutels vallen terug op Engels. `dashboard/tests/i18n-keys.mjs` garandeert
dat elke taal DEZELFDE sleutelset dekt. Plugin-pagina's verwerken de
gedeelde loader `src/plugin-ui-i18n.js` — details voor plugin-auteurs:
[plugins-api.md](plugins-api.md).
