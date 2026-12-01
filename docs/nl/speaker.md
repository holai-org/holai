# Smart speaker — Raspberry Pi + ReSpeaker

`speaker/` — een permanent actieve LAN-spraaiterminal voor de holai-core.
Hij maakt van een Raspberry Pi met een ReSpeaker 2-Mic HAT een smart speaker:
hij luistert lokaal naar een wekwoord, neemt het gesproken commando op,
stuurt het door **dezelfde** spraakpijplijn als de Flutter-client
(`POST /voice`) en speelt het gesproken antwoord af. Zonder cloud en zonder
extra accounts — het hele gesprek blijft binnen het LAN van het huis.

## Hoe het werkt

De brug is één Python-proces met deze lus:

| Toestand | LEDs | Wat er gebeurt |
|---|---|---|
| **Rust** | uit (gedimd) | de microfoonstroom voedt het openWakeWord-model |
| **Wekwoord gedetecteerd** | blauw | het bevestigingssignaal speelt — een korte beveiliging laat zijn staart vallen zodat die de opname niet voortijdig beëindigt — daarna start de opname |
| **Opname** | blauw | een energie-VAD beëindigt de opname na stilte (`silence_ms`) of bij `max_ms`; een pauze direct na een KORTE spraakuitbarsting (wekwoord-staart, vals begin) beëindigt haar niet — het echte commando mag na een ademteug komen (`max_gap_ms`) |
| **Dicteert** | violet | lang dictaat — data, geen commando: wav-segmenten uploaden op de achtergrond terwijl je doorpraat; het wekwoord beëindigt het |
| **Denkt** | amber | de wav gaat naar `POST /voice` (multipart-veld `audio`, Bearer JWT) |
| **Spreekt** | groen | het antwoord wordt afgespeeld: de `audioId` uit de respons wordt via `GET /audio/:id` opgehaald en klinkt via de line-out van de HAT |
| **Vervolgraam** | gedimd groen | gedurende `followup.window_ms` (standaard 10 s) start elke spraak een nieuw commando **zonder** wekwoord — een natuurlijk gesprek; gedurende `followup.echo_ms` direct na een afgespeeld antwoord worden spraakbeginnen genegeerd — de nagalm van het antwoord kan geen phantom-opname starten |
| **Fout** | rood | netwerk-/auth-/STT-TTS-falen — de toestand dooft na enkele seconden en de lus keert terug naar rust |

**Volume per stem.** Volumeopdrachten bereiken de core nooit: de brug
herkent ze in het teruggegeven transcript en stelt zijn eigen ALSA-mixer
direct in, bevestigt het nieuwe niveau via de `/tts` van de core.
"louder" / "quieter" verschuiven
±10 procentpunten vanaf het HUIDIGE niveau (begrensd op 100 / 0),
"max volume" / "min volume" springen naar de uitersten, en een absoluut
percentage zet het niveau exact: "volume 30" — met
"to" of zonder; waarden boven 100 worden begrensd op 100.

**Dicteermodus.** Zeg het wekwoord en daarna "dictaat" (voeg "in mijn
document" of "in een notitie" toe voor de docs/obsidian-doelen): de LED
wordt violet en de speaker neemt MINUTEN of UREN op — dat zijn data (een
spraakbericht / documenttekst), geen AI-commando. De opname stroomt in
~`dictation.chunk_seconds`-wav-segmenten naar de core die op de
achtergrond uploaden terwijl je doorpraat (de server transcribeert elk
segment meteen); er wordt niets afgespeeld en de VAD onderbreekt je
niet. Zeg het wekwoord opnieuw om het dictaat te BEËINDIGEN: het laatste
deelsegment gaat als finale chunk eruit, de core levert de transcriptie
— een kaart in het gesprek met de volledige opname, een aangevuld
Google-document of een aangevulde Obsidian-notitie — en de speaker
speelt de gesproken bevestiging. Bij de limiet van 2 uur finaliseert de
core zelf.


Zowel het commando als het antwoord volgen de gewone `POST /voice`-semantiek:
multipart `audio` (wav 16 kHz mono PCM) erin, JSON + `audioId` eruit. Er is
geen serverspecifieke code voor de speaker — de brug is gewoon een extra
spraakclient, dus alle pijplijnfuncties (taalcommando's, dynamische
providercommando's, tools, tweede kans) werken vanaf de speaker automatisch.

## Hardware & systeemvereisten

- Raspberry Pi (Zero 2 W / 3 / 4 / 5 — een Pi Zero 2 W is genoeg; openWakeWord
  is het zwaarste onderdeel)
- ReSpeaker 2-Mic HAT (SEEED, wm8960-codec) — microfoonarray **en** line-out
  voor de antwoordaudio; de 3 onboard APA102-LEDs dienen als statusverlichting
- Luidsprekers of koptelefoon op de 3,5 mm-aansluiting van de HAT
- SPI ingeschakeld op de Pi (`dtparam=spi=on`), de Seeed-wm8960-driver
  geïnstalleerd (zie [installatie op de HAT](#installatie))
- Een holai-core bereikbaar in het LAN (standaardpoort `:8080`)

## Authenticatie

Maak in het beheerdersdashboard een dedicated gebruiker voor de speaker aan
(bijv. `speaker`, rol *user* — de speaker heeft geen adminrechten nodig) en
zet de inloggegevens in `config.yaml`. De brug logt in via
`POST /auth/login` en logt bij een 401 transparant opnieuw in — token-
verloop vraagt nooit handmatig ingrijpen.

## Configuratie

Kopieer `speaker/config.example.yaml` naar `speaker/config.yaml` en bewerk:

| Sleutel | Standaard | Betekenis |
|---|---|---|
| `core.url` | `http://holai.local:8080` | basis-URL van de core (LAN) |
| `core.username` / `core.password` | — | de dedicated speaker-gebruiker |
| `audio.mic_device` | `plughw:CARD=aic3104soundcar,DEV=0` | ALSA-captureapparaat (zie `arecord -l`; install.sh detecteert en herstelt het) |
| `audio.play_device` | `default` | ALSA-afspeelapparaat voor antwoorden |
| `audio.channels` | `2` | de HAT neemt stereo op; kanalen worden naar mono gemixt |
| `audio.sample_rate` | `16000` | vaste 16 kHz (pijplijncontract) |
| `audio.cue` | `true` | kort tweeklanksignaal na het wekwoord — laat weten dat de opname gestart is |
| `audio.debug_dump` | `false` | elke opdracht opslaan in `/tmp/holai-last-command.wav` voor kwaliteitscontrole |
| `wake.model` | `hey_jarvis` | openWakeWord-model — een meegeleverde naam, een pad, of de kale bestandsnaam van een eigen `.onnx`/`.tflite` naast `config.yaml` (een expliciete `.tflite` vereist tflite-runtime, niet beschikbaar op Python ≥ 3.13) |
| `wake.threshold` | `0.5` | detectiescore waarop het wekwoord afgaat |
| `record.silence_ms` | `900` | afsluitende stilte die een commando beëindigt |
| `record.min_ms` | `400` | kortere opnames worden weggegooid (stoten/klikken) |
| `record.max_ms` | `12000` | harde limiet per commando |
| `record.energy_threshold` | `600` | RMS daarboven telt als spraak (verhoog dichtbij de tv) |
| `record.min_level` | `600` | opnames met een lager gemiddeld RMS worden vóór STT weggegooid (anders hallucineert Whisper) |
| `record.min_speech_ms` | `1000` | kortere spraak is een wekwoord-staart / vals begin — de eerste stilte erna beëindigt de opname NIET, het commando mag na een pauze komen |
| `record.max_gap_ms` | `2500` | opgeeflimiet na een korte spraakuitbarsting: er volgde niets, dus de opname wordt weggegooid (een alleenstaand wekwoord gaat nooit als vraag de deur uit) |
| `record.no_speech_ms` | `2500` | opgeeflimiet voor een opname zonder enige getelde spraak |
| `followup.window_ms` | `10000` | hoe lang na een antwoord de volgende spraak het wekwoord overslaat (`0` = uit) |
| `followup.energy_threshold` | `800` | aparte (hogere) spraakstartdrempel binnen het vervolgraam |
| `followup.echo_ms` | `500` | direct na een afgespeeld antwoord negeert het vervolgraam spraakbeginnen zolang (nagalm-beveiliging) |
| `dictation.chunk_seconds` | `120` | segmentlengte die tijdens een lang dictaat wordt geüpload (zie Dicteermodus hierboven) |
| `alarms.enabled` | `true` | de alarmwachter pollt de core op gevaarlijke gebeurtenissen (prioriteitsregels in het dashboard) en SPREEKT elke ALARM-gebeurtenis direct na publicatie uit |
| `alarms.poll_seconds` | `5` | hoe vaak de wachter `GET /events/alarms` polt (een gewone REST-poll — geen open websocket) |
| `speaker.name` | *(leeg)* | de naam van dit apparaat — een gerichte alarm/timer («timer in de keuken») klinkt ALLEEN op de matching speaker; leeg — dit apparaat speelt broadcast-gebeurtenissen (gevaaralarmen + alarmen zonder doel). De naam is ook het standaard afspeeldoel voor stemcommando's («speel jazz», hier gezegd, speelt hier) |
| `leds.enabled` | `true` | APA102-statusfeedback (schakelt automatisch uit als SPI ontbreekt) |
| `leds.spi_bus` / `leds.spi_dev` | `0` / `1` | de 2-Mic HAT legt zijn LEDs op `/dev/spidev0.1` (0.0 is door de codec bezet) |
| `leds.count` / `leds.brightness` | `3` / `31` | aantal LEDs (helderheid op schaal 0–31) |

Alle sleutels zijn optioneel behalve `core.url` + inloggegevens — verstandige
standaardwaarden dekken de standaard 2-Mic-HAT-opstelling.

## Alarmen

De core tagt elk gepubliceerde gebeurtenis met een prioriteit — regels worden handmatig in het dashboard gedefinieerd (gebeurtenissen gebeuren pas in de toekomst): `moderate` = een melding op de telefoons, `alarm` = directe reactie.

De bridge draait een kleine wachter-thread (alleen requests, geen nieuwe dependencies): elke `alarms.poll_seconds` leest hij `GET /events/alarms?since=…` en voor elke **alarm**-gebeurtenis synthetiseert hij „Alarm! <boodschap>” via `POST /tts` en speelt die meteen op de line-out. Moderate-gebeurtenissen zijn alleen voor de telefoons — de luidspreker zwijgt. Orbit-alarmen en -timers die per stem zijn gezet dragen een `speaker`-doel en de `speak`-vlag: ze worden ZONDER het «Alarm! »-voorvoegsel gesproken en alleen op het matchende apparaat (substring-vergelijking met `speaker.name`); zonder doel spelen alle speakers. De telefoons krijgen de push hoe dan ook. Valt de TTS uit, dan wordt de aankondiging overgeslagen met een logregel (de telefoons krijgen hun melding nog steeds). Noot: een uitgesproken alarm kan door de eigen microfoon van de bridge worden opgepikt als het in een follow-up-venster valt; de minimaal-spraak-guards maken dat onschadelijk (een kale aankondiging is nooit een geldig commando — geen wake word, en de LLM antwoordt gewoon één keer).

## Consent (AI-rechten)

De AI-rechtenpoort van de core ([architecture.md](architecture.md) „AI-rechten & consent”) houdt een sturende tool-aanroep of een externe provider-aanroep aan tot de gebruiker antwoordt. Op de telefoons is het antwoord een dialoog; de luidspreker vraagt hardop: een wachter-thread (`consent.py`) pollt `GET /consent/pending` elke `consent.poll_seconds` en spreekt voor elk verzoek „Rechtenverzoek. Mag ik <name> gebruiken? Zeg ja of nee” via `POST /tts`, neemt `consent.answer_seconds` audio op van de gedeelde microfoonstroom en stuurt die naar `POST /stt` voor analyse. Een heldere ja antwoordt op `POST /consent/respond` met `allow` (eenmalig — „altijd toestaan” leeft in de app-dialoog); een onduidelijk antwoord, stilte of elke storing is een **weigering** — consent wordt nooit geraden. Verzoeken voor de speaker-gebruiker ontstaan alleen terwijl de hoofd-thread in `POST /voice` wacht, dus de microfoon is vrij en er is geen leesconflict; een uitgesproken vraag die in de microfoon valt behandelen dezelfde guards als de alarmaankondigingen (hierboven). Is de core ouder dan de consent-endpoints, dan wacht de wachter gewoon (hij logt de 404 één keer).

| sleutel | standaard | wat |
|---|---|---|
| `consent.enabled` | `true` | AI-rechtenverzoeken worden hardop uitgesproken en met een ja/nee-opname beantwoord |
| `consent.poll_seconds` | `2` | hoe vaak de wachter de core pollt op open verzoeken |
| `consent.answer_seconds` | `5` | hoe lang de microfoon naar het ja/nee-antwoord luistert |

## LED-toestanden

| Toestand | Kleur |
|---|---|
| rust | gedimd wit (nauwelijks zichtbare hartslag) |
| wekwoord / opname | blauw |
| dicteert | violet |
| denkt | amber |
| spreekt | groen |
| vervolgraam | gedimd groen |
| fout | rood |

## Installatie

Kopieer op de Pi de map `speaker/` uit de repository en draai ÉÉN script:

```bash
cd speaker
bash install.sh
```

`install.sh` doet de hele opstelling en is idempotent — draai het opnieuw
als het daarom vraagt of na een brug-update:

1. installeert de apt-afhankelijkheden en voegt de busparameters toe aan
   `/boot/firmware/config.txt` (`dtparam=spi=on` voor de LEDs,
   `dtparam=i2c_arm=on` voor de codec — die moet antwoorden op I²C-adres
   `0x1a`, controle: `i2cdetect -y 1`),
2. wanneer `arecord -l` geen capture-kaart toont, brengt het er een live
   omhoog — eerst de STOCK `wm8960-soundcard`-overlay die de RPi-kernel
   meelevert, daarna (klonen antwoorden op een ander I²C-adres, bijv.
   `0x18` in plaats van `0x1a`) een minimale overlay gebonden aan het gedetecteerde adres, met een
   probe van de bekende codecfamilies (wm8960, TLV320AIC3104) en
   vastgelegd in `config.txt`;
   en pas als laatste redmiddel de Seeed-driver buiten de kernel om
   (`respeaker/seeed-voicecard`, tarball-download — geen GitHub-account
   nodig; `install_arm64.sh` op een 64-bits OS). Geen herstart nodig;
   die wordt alleen als reserve gevraagd als de kaart toch niet
   verschijnt; zodra de kaart draait, schakelt **install.sh** ook de
   mixerpaden van de codec (capture/uitgang) in en bewaart ze met
   `alsactl store` — anders worden ze bij elke herstart gereset),
3. maakt de python-venv met alle brug-afhankelijkheden (openWakeWord
   draait op onnxruntime — zie probleemoplossing hieronder) en haalt de
   wekwoordmodellen vooraf op,
4. genereert bij de eerste run een `config.yaml` met de gedetecteerde
   mic-kaart en het LED-SPI-apparaat vooringevuld (een bestaande
   `config.yaml` wordt nooit aangepast — behalve als `mic_device` een
   ALSA-apparaat benoemt dat niet bestaat, bijv. een achtergebleven
   placeholder of een verouderde kaart-id: dat wordt automatisch
   hersteld naar de gedetecteerde kaart en de dienst herstart),
5. registreert de systemd-dienst `holai-speaker`.

Daarna:

```bash
nano config.yaml                       # core.url + speaker-inloggegevens
sudo systemctl enable --now holai-speaker
journalctl -u holai-speaker -f
```

Een `config.yaml` met het standaardwachtwoord laat de dienst met opzet
uitgeschakeld.

Handmatig draaien (zonder systemd):

```bash
cd speaker
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m holai_speaker --config config.yaml
```

Logs gaan naar de journal (`journalctl -u holai-speaker -f`) of naar stdout;
elke wissel verschijnt ook in het auditlog van de core en in de gespreksfeed
van de telefoonclient (speaker-gebruiker), net als bij elke andere
spraakclient.

## Problemen oplossen

- **`POST /voice` geeft 502 met een service-URL** — de STT/TTS-containers
  zijn vanaf de core onbereikbaar; dit is verwachte degradatie, zie
  [getting-started.md](getting-started.md).
- **Geen capture-apparaat** — `arecord -l` toont geen enkele kaart: de
  Seeed-driver ontbreekt (installeer `respeaker/seeed-voicecard`, zie
  installatie) of `dtparam=i2c_arm=on` staat er niet in. De kaart bestaat
  maar `arecord` meldt "Unknown PCM": zet in `audio.mic_device` de echte
  kaartnaam, bijv. `plughw:CARD=wm8960soundcard,DEV=0` — de brug logt de
  kaartenlijst bij deze fout.
- **De microfoon neemt stilte op na een herstart** — de mixerpaden van
  de codec (ingangsschakelaars, versterking, HPF) resetten bij elke boot;
  install.sh schakelt en bewaart ze (`alsactl store`) — draai het
  opnieuw, of zet ze handmatig en doe `sudo alsactl store` opnieuw.
- **Het wekwoord gaat nooit af** — de brug logt `wake scores peak …`
  elke 3 s; zet `wake.threshold` vlak onder de pieken die jouw zin
  geeft (verhoog hem als hij zonder jou afgaat).
- **De LEDs gaan nooit aan** — controleer of `/dev/spidev0.1` bestaat
  (SPI ingeschakeld) en of de gebruiker in de groepen `spi` + `gpio` zit
  (`sudo usermod -aG spi,gpio <user>`); zonder LEDs draait de brug gewoon
  door (ze schakelen zichzelf uit).
- **Het vervolgraam gaat af op tv-herrie** — verhoog
  `record.energy_threshold` en `followup.energy_threshold`, of zet
  `followup.window_ms: 0`.
- **`capture discarded (…)` vlak na de piep** — het log noemt de reden:
  `no speech within 2.0 s` betekent dat je later begon te praten dan de
  brug na het signaal wacht (praat meteen na de piep); `too short`
  betekent dat alleen een klopje of klikje is opgevangen. De staart van
  de piep en zijn echo vangt een korte beveiliging op — ze kunnen de
  opname niet meer beëindigen voordat jij praat.
- **Het wekwoord gaat voortdurend af / nooit** — stel `wake.threshold` af
  (in kleine stapjes verhogen/verlagen); een eigen keywordmodel kan met de
  tooling van openWakeWord getraind worden en via pad in `wake.model`
  worden verwezen.
- **`tflite-runtime` heeft geen installeerbare versie** ("No matching
  distribution found") — de standaard-backend van openWakeWord publiceert
  geen wheels voor Python ≥ 3.13 (Raspberry Pi OS Trixie); `install.sh`
  installeert openWakeWord zonder zijn vastgepinde afhankelijkheden en de
  brug draait hem automatisch op onnxruntime met de `.onnx`-variant van het
  model — niets te doen.
- **Het antwoord speelt alleen op de speaker met het verkeerde volume** —
  `alsamixer` op de Pi (kaart `wm8960soundcard`) regelt de uitgangsversterking;
  de brug raakt hem niet aan.

## Bestanden

```
speaker/
├── config.example.yaml   # configuratiesjabloon (kopieer naar config.yaml)
├── install.sh            # instelling in één script: bussen + Seeed-driver + afhankelijkheden + config + systemd
├── holai-speaker.service # systemd-unit-sjabloon
├── fix-codec-card.sh      # eenmalige overlay-redding voor TLV320AIC3104-borden (v2.0)
├── requirements.txt
├── README.md             # korte verwijzing naar deze pagina
└── holai_speaker/
    ├── __main__.py       # startpunt + hoofdlus met toestanden
    ├── config.py         # configuratie laden + standaardwaarden
    ├── core.py           # HTTP-client van de core (login, /voice, /audio)
    ├── audio.py          # arecord-stroom, VAD, wav-verpakking, weergave
    ├── wake.py           # openWakeWord-wrapper (luie import)
    ├── leds.py           # APA102-statusfeedback (nette degradatie)
    └── volume.py         # lokale volumeregeling per stem (mixer van dit apparaat)
```
