# Smart Speaker — Raspberry Pi + ReSpeaker

`speaker/` — ein dauerhaft laufendes LAN-Sprachterminal für den holai-Core.
Es macht aus einem Raspberry Pi mit ReSpeaker 2-Mic HAT einen Smart Speaker:
er lauscht lokal auf ein Weckwort, nimmt den gesprochenen Befehl auf, sendet
ihn durch **dieselbe** Voice-Pipeline wie der Flutter-Client (`POST /voice`)
und spielt die gesprochene Antwort ab. Ohne Cloud und ohne zusätzliche
Konten — das ganze Gespräch bleibt im Heim-LAN.

## Wie es funktioniert

Die Brücke ist ein einzelner Python-Prozess mit dieser Schleife:

| Zustand | LEDs | Was passiert |
|---|---|---|
| **Ruhe** | aus (gedimmt) | der Mikrofonstrom speist das openWakeWord-Modell |
| **Weckwort erkannt** | blau | der Bestätigungston spielt — eine kurze Schonfrist verwirft sein Nachklingen, damit es die Aufnahme nicht vorzeitig beendet — dann startet die Aufnahme |
| **Aufnahme** | blau | ein energiesbasierter VAD beendet die Aufnahme nach Stille (`silence_ms`) oder bei `max_ms`; eine Pause direkt nach einem KURZEN Sprachstoß (Weckwort-Schwanz, Fehlauslösung) beendet sie nicht — der echte Befehl darf nach einem Atemzug kommen (`max_gap_ms`) |
| **Diktat** | violett | langes Diktat — Daten, kein Befehl: wav-Segmente laden im Hintergrund hoch, während du weitersprichst; das Weckwort beendet es |
| **Denkt** | amber | das wav geht an `POST /voice` (Multipart-Feld `audio`, Bearer JWT) |
| **Spricht** | grün | die Antwort spielt: der `audioId` aus der Antwort wird über `GET /audio/:id` geholt und über den Line-Out des HAT wiedergegeben |
| **Folge-Fenster** | gedimmt grün | für `followup.window_ms` (Standard 10 s) startet jede weitere Sprache einen neuen Befehl **ohne** Weckwort — natürliches Gespräch; für `followup.echo_ms` direkt nach einer gespielten Antwort werden Auslösungen ignoriert — der Nachhall der Antwort kann keine Phantom-Aufnahme starten |
| **Fehler** | rot | Netzwerk-/Auth-/STT-TTS-Fehler — der Zustand erlischt nach wenigen Sekunden, die Schleife kehrt in Ruhe zurück |

**Lautstärke per Sprache.** Lautstärke-Befehle erreichen den Core nie: die
Brücke erkennt sie am zurückgegebenen Transkript und stellt ihren eigenen
ALSA-Mixer direkt, bestätigt den neuen Pegel über des Core `/tts`. "louder" /
"quieter" verschieben um ±10
Prozentpunkte vom AKTUELLEN Pegel (gedeckelt bei 100 / 0), "max volume" /
"min volume" springen an die Enden, und ein absoluter Prozentwert setzt den
Pegel exakt: "volume 30" — mit "to" oder ohne; Werte
über 100 werden auf 100 begrenzt.

**Diktat-Modus.** Sage das Weckwort und dann "Diktat" (ergänze "in mein
Dokument" oder "in eine Notiz" für die Ziele docs/obsidian): die LED wird
violett und der Lautsprecher nimmt MINUTEN oder STUNDEN lang auf — das
sind Daten (eine Sprachnachricht / Dokumenttext), kein KI-Befehl. Die
Aufnahme streamt in ~`dictation.chunk_seconds`-wav-Segmenten zum Core,
die im Hintergrund hochladen, während du weitersprichst (der Server
transkribiert jedes Segment sofort); nichts wird abgespielt und der VAD
schneidet dich nicht ab. Sage das Weckwort erneut, um das Diktat zu
BEENDEN: das letzte Teilsegment geht als finaler Chunk raus, der Core
liefert den Text — eine Karte im Gespräch mit der kompletten Aufnahme,
ein ergänztes Google-Dokument oder eine ergänzte Obsidian-Notiz — und
der Lautsprecher spielt die gesprochene Bestätigung. Beim 2-Stunden-Limit
finalisiert der Core selbst.


Befehl und Antwort folgen der gewöhnlichen `POST /voice`-Semantik: Multipart
`audio` (wav 16 kHz mono PCM) hinein, JSON + `audioId` heraus. Es gibt keinen
speaker-spezifischen Server-Code — die Brücke ist einfach ein weiterer
Voice-Client, deshalb funktionieren alle Pipeline-Features
(Sprachbefehle, dynamische Provider-Befehle, Tools, zweite Chance) vom
Speaker aus automatisch.

## Hardware & Systemvoraussetzungen

- Raspberry Pi (Zero 2 W / 3 / 4 / 5 — der Pi Zero 2 W genügt; openWakeWord
  ist der schwerste Teil)
- ReSpeaker 2-Mic HAT (SEEED, wm8960-Codec) — Mikrofonarray **und** Line-Out
  für die Antwort-Audio; die 3 onboard-APA102-LEDs dienen der Statusanzeige
- Lautsprecher oder Kopfhörer an der 3,5-mm-Buchse des HAT
- SPI am Pi aktiviert (`dtparam=spi=on`), der Seeed-wm8960-Treiber installiert
  (siehe [Installation auf dem HAT](#installation))
- Ein holai-Core im LAN erreichbar (Standard-Port `:8080`)

## Authentifizierung

Lege im Admin-Dashboard einen eigenen Benutzer für den Speaker an (z. B.
`speaker`, Rolle *user* — der Speaker braucht keine Admin-Rechte) und trage
die Zugangsdaten in `config.yaml` ein. Die Brücke meldet sich mit
`POST /auth/login` an und loggt sich bei 401 transparent neu ein — ein
ablaufender Token erfordert nie manuelles Zutun.

## Konfiguration

`speaker/config.example.yaml` nach `speaker/config.yaml` kopieren und
bearbeiten:

| Schlüssel | Standard | Bedeutung |
|---|---|---|
| `core.url` | `http://holai.local:8080` | Basis-URL des Core (LAN) |
| `core.username` / `core.password` | — | der eigene Speaker-Benutzer |
| `audio.mic_device` | `plughw:CARD=aic3104soundcar,DEV=0` | ALSA-Capture-Gerät (siehe `arecord -l`; install.sh erkennt und repariert es) |
| `audio.play_device` | `default` | ALSA-Wiedergabegerät für Antworten |
| `audio.channels` | `2` | das HAT nimmt stereo auf; die Kanäle werden zu mono gemischt |
| `audio.sample_rate` | `16000` | feste 16 kHz (Pipeline-Vertrag) |
| `audio.cue` | `true` | kurzer Zweiton-Piepser nach dem Weckwort — signalisiert, dass die Aufnahme läuft |
| `audio.debug_dump` | `false` | jeden Befehl nach `/tmp/holai-last-command.wav` sichern (Qualitätsprüfung) |
| `wake.model` | `hey_jarvis` | openWakeWord-Modell — ein mitgelieferter Name, ein Pfad oder der bloße Dateiname eines eigenen `.onnx`/`.tflite` neben `config.yaml` (ein explizites `.tflite` braucht tflite-runtime, auf Python ≥ 3.13 nicht verfügbar) |
| `wake.threshold` | `0.5` | Erkennungsscore, bei dem das Weckwort auslöst |
| `record.silence_ms` | `900` | abschließende Stille, die einen Befehl beendet |
| `record.min_ms` | `400` | kürzere Aufnahmen werden verworfen (Stöße/Klicks) |
| `record.max_ms` | `12000` | hartes Limit pro Befehl |
| `record.energy_threshold` | `600` | RMS oberhalb davon gilt als Sprache (am Fernseher erhöhen) |
| `record.min_level` | `600` | Aufnahmen mit niedrigerem RMS-Durchschnitt werden vor dem STT verworfen (sonst halluziniert Whisper) |
| `record.min_speech_ms` | `1000` | kürzere Sprache ist ein Weckwort-Schwanz / Fehlauslösung — die erste Stille danach beendet die Aufnahme NICHT, der Befehl darf nach einer Pause kommen |
| `record.max_gap_ms` | `2500` | Aufgabe-Grenze nach einem kurzen Sprachstoß: nichts folgte, also wird die Aufnahme verworfen (ein einzelnes Weckwort geht nie als Frage raus) |
| `record.no_speech_ms` | `2500` | Aufgabe-Grenze für eine Aufnahme ganz ohne gezählte Sprache |
| `followup.window_ms` | `10000` | wie lange nach einer Antwort die nächste Sprache das Weckwort überspringt (`0` = aus) |
| `followup.energy_threshold` | `800` | separater (höherer) Spracheinsatz-Schwellwert im Folge-Fenster |
| `followup.echo_ms` | `500` | direkt nach einer gespielten Antwort ignoriert das Folge-Fenster Spracheinsätze so lange (Nachhall-Schutz) |
| `dictation.chunk_seconds` | `120` | Segmentlänge, die während eines langen Diktats hochgeladen wird (siehe Diktat-Modus oben) |
| `alarms.enabled` | `true` | der Alarm-Wächter fragt den Core nach gefährlichen Ereignissen ab (Prioritätsregeln im Dashboard) und SPRICHT jedes ALARM-Ereignis sofort nach dem Veröffentlichen aus |
| `alarms.poll_seconds` | `5` | wie oft der Wächter `GET /events/alarms` fragt (ein simpler REST-Poll — kein offenes Websocket) |
| `speaker.name` | *(leer)* | der Name dieses Geräts — ein gezielter Wecker/Timer («Timer in der Küche») wird NUR auf dem passenden Lautsprecher angesagt; leer — dieses Gerät spielt Broadcast-Ereignisse (Gefahrenalarme + Wecker ohne Ziel). Der Name ist auch das Standard-Wiedergabeziel für Sprachbefehle („spiel Jazz“, hier gesagt, spielt hier) |
| `leds.enabled` | `true` | APA102-Statusanzeige (deaktiviert sich automatisch, wenn SPI fehlt) |
| `leds.spi_bus` / `leds.spi_dev` | `0` / `1` | der 2-Mic HAT legt seine LEDs auf `/dev/spidev0.1` (0.0 gehört dem Codec) |
| `leds.count` / `leds.brightness` | `3` / `31` | LED-Anzahl (Helligkeit auf Skala 0–31) |

Alle Schlüssel sind optional außer `core.url` + Zugangsdaten — die
Standardwerte decken den serienmäßigen 2-Mic-HAT-Aufbau ab.

## Alarme

Der Core versieht jedes veröffentlichte Ereignis mit einer Priorität — die Regeln werden im Dashboard von Hand definiert (Ereignisse passieren nur in der Zukunft): `moderate` = eine Mitteilung auf den Handys, `alarm` = Sofortreaktion.

Im Bridge läuft ein kleiner Wächter-Thread (nur requests, keine neuen Abhängigkeiten): alle `alarms.poll_seconds` liest er `GET /events/alarms?since=…` und synthetisiert für jedes **alarm**-Ereignis „Alarm! <Nachricht>“ über `POST /tts` und spielt es sofort auf dem Line-out. Moderate Ereignisse sind nur für die Handys — der Lautsprecher bleibt still. Orbit-Wecker und -Timer per Stimme tragen ein `speaker`-Ziel und das `speak`-Flag: sie werden OHNE den „Alarm! “-Präfix gesprochen und nur auf dem passenden Gerät (Teilstring-Abgleich mit `speaker.name`); ohne Ziel spielen alle Lautsprecher. Die Handys bekommen den Push trotzdem. Fällt das TTS aus, wird die Ansage mit einer Logzeile übersprungen (die Handys bekommen ihre Mitteilung weiterhin). Hinweis: eine gesprochene Alarmmeldung kann vom eigenen Mikrofon des Bridges aufgenommen werden, wenn sie in ein Follow-up-Fenster fällt; die Mindestsprach-Guards machen das harmlos (eine bloße Ansage ist nie ein gültiger Befehl — kein Wake-Wort, und der LLM antwortet einfach einmal).

## Consent (KI-Berechtigungen)

Das KI-Berechtigungstor des Core ([architecture.md](architecture.md) „KI-Berechtigungen & Consent“) hält einen Steuer-Aufruf eines Tools oder eines externen Providers an, bis der Benutzer antwortet. Auf den Handys ist die Antwort ein Dialog; der Lautsprecher fragt laut: ein Wächter-Thread (`consent.py`) pollt `GET /consent/pending` alle `consent.poll_seconds` und spricht für jede Anfrage „Berechtigungsanfrage. Darf ich <name> benutzen? Sage ja oder nein“ über `POST /tts`, nimmt `consent.answer_seconds` Audio vom geteilten Mikrofon-Stream auf und schickt es zum Auswerten an `POST /stt`. Ein klares Ja beantwortet `POST /consent/respond` mit `allow` (einmalig — „immer erlauben“ lebt im App-Dialog); eine unklare Antwort, Schweigen oder jeder Fehler ist eine **Ablehnung** — Consent wird nie geraten. Anfragen für den Lautsprecher-Benutzer entstehen nur, während der Haupt-Thread in `POST /voice` wartet, also ist das Mikrofon frei und kein Lesekonflikt entsteht; eine gesprochene Frage, die ins Mikrofon fällt, behandeln dieselben Guards wie die Alarmansagen (oben). Ist der Core älter als die Consent-Endpunkte, wartet der Wächter einfach (er loggt den 404 einmal).

| Schlüssel | Standard | was |
|---|---|---|
| `consent.enabled` | `true` | KI-Berechtigungsanfragen werden laut gesprochen und mit Ja/Nein-Aufnahme beantwortet |
| `consent.poll_seconds` | `2` | wie oft der Wächter den Core nach offenen Anfragen pollt |
| `consent.answer_seconds` | `5` | wie lange das Mikrofon die Ja/Nein-Antwort hört |

## LED-Zustände

| Zustand | Farbe |
|---|---|
| Ruhe | gedimmtes Weiß (kaum sichtbarer Herzschlag) |
| Weckwort / Aufnahme | blau |
| diktat | violett |
| denkt | amber |
| spricht | grün |
| Folge-Fenster | gedimmtes Grün |
| Fehler | rot |

## Installation

Auf dem Pi den Ordner `speaker/` aus dem Repo kopieren und EIN Skript
ausführen:

```bash
cd speaker
bash install.sh
```

`install.sh` erledigt die komplette Einrichtung und ist idempotent —
erneut ausführen, wenn es das verlangt, oder nach einem Bridge-Update:

1. installiert die apt-Abhängigkeiten und trägt die Busparameter in
   `/boot/firmware/config.txt` ein (`dtparam=spi=on` für die LEDs,
   `dtparam=i2c_arm=on` für den Codec — er muss unter der I²C-Adresse
   `0x1a` antworten, Prüfung: `i2cdetect -y 1`),
2. wenn `arecord -l` keine Capture-Karte zeigt, bringt es eine live hoch
   — zuerst den vom RPi-Kernel MITGELIEFERTEN Overlay
   `wm8960-soundcard`, dann (Clone antworten unter einer anderen
   I²C-Adresse, z. B. `0x18` statt `0x1a`) ein minimales Overlay, an die erkannte Adresse gebunden, mit
   Durchprob der bekannten Codec-Familien (wm8960, TLV320AIC3104) und
   in `config.txt` persistiert; erst als letzte Option den Seeed-Treiber außerhalb des
   Kernels (`respeaker/seeed-voicecard`, Tarball-Download — kein
   GitHub-Konto nötig; `install_arm64.sh` auf einem 64-bit-OS). Kein
   Reboot nötig; einer wird nur als Rückfallebene angefragt, wenn die
   Karte trotzdem nicht erscheint; sobald die Karte läuft, aktiviert
   **install.sh** auch die Capture-/Ausgabe-Mixerpfade des Codecs und
   speichert sie mit `alsactl store` — sonst werden sie bei jedem
   Neustart zurückgesetzt),
3. erzeugt das Python-venv mit allen Bridge-Abhängigkeiten (openWakeWord
   läuft auf onnxruntime — siehe Fehlerbehebung unten) und lädt die
   Weckwort-Modelle vorab,
4. generiert beim ersten Lauf eine `config.yaml` mit automatisch
   eingetragener Mikrofonkarte und LED-SPI-Gerät (eine bestehende
   `config.yaml` wird nie verändert — außer wenn `mic_device` ein
   nicht existierendes ALSA-Gerät nennt, z. B. einen übrigen Platzhalter
   oder eine veraltete Karten-Id: es wird automatisch auf die erkannte
   Karte repariert und der Dienst neu gestartet),
5. registriert den systemd-Dienst `holai-speaker`.

Danach:

```bash
nano config.yaml                       # core.url + Speaker-Zugangsdaten
sudo systemctl enable --now holai-speaker
journalctl -u holai-speaker -f
```

Eine `config.yaml` mit dem Standard-Passwort lässt den Dienst absichtlich
deaktiviert.

Manueller Start (ohne systemd):

```bash
cd speaker
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m holai_speaker --config config.yaml
```

Logs landen im Journal (`journalctl -u holai-speaker -f`) oder auf stdout;
jeder Austausch erscheint außerdem im Audit-Log des Core und im
Konversations-Feed des Telefon-Clients (Speaker-Benutzer) — wie bei jedem
anderen Voice-Client.

## Fehlerbehebung

- **`POST /voice` liefert 502 mit einer Service-URL** — die STT/TTS-Container
  sind vom Core aus nicht erreichbar; das ist erwartete Degradation, siehe
  [getting-started.md](getting-started.md).
- **Kein Capture-Gerät** — `arecord -l` listet keine Karten: der
  Seeed-Treiber fehlt (installiere `respeaker/seeed-voicecard`, siehe
  Installation) oder `dtparam=i2c_arm=on` ist nicht gesetzt. Eine Karte
  existiert, aber `arecord` meldet "Unknown PCM": setze
  `audio.mic_device` auf den echten Kartennamen, z. B.
  `plughw:CARD=wm8960soundcard,DEV=0` — die Brücke loggt die Kartenliste
  bei diesem Fehler.
- **Mikrofon nimmt nach einem Neustart Stille auf** — die Mixerpfade des
  Codecs (Eingangsschalter, Verstärkung, HPF) setzen sich bei jedem Boot
  zurück; install.sh aktiviert und speichert sie (`alsactl store`) —
  erneut ausführen oder manuell setzen und `sudo alsactl store`
  wiederholen.
- **Weckwort löst nie aus** — die Brücke loggt `wake scores peak …` alle
  3 s; setze `wake.threshold` knapp unter die Peaks, die deine Phrase
  erzeugt (erhöhe ihn, wenn er ohne dich auslöst).
- **LEDs leuchten nie** — prüfen, ob `/dev/spidev0.1` existiert (SPI aktiv)
  und der Benutzer in den Gruppen `spi` + `gpio` ist
  (`sudo usermod -aG spi,gpio <user>`); ohne LEDs läuft die Brücke weiter
  (sie schalten sich automatisch ab).
- **Folge-Fenster löst beim Fernsehgeräusch aus** — `record.energy_threshold`
  und `followup.energy_threshold` erhöhen oder `followup.window_ms: 0`
  setzen.
- **`capture discarded (…)` direkt nach dem Piepser** — das Log nennt den
  Grund: `no speech within 2.0 s` heißt, du hast später gesprochen, als
  die Brücke nach dem Signal wartet (sprich direkt nach dem Piepser);
  `too short` heißt, nur ein Klopfen oder Klicken wurde erfasst. Das
  Nachklingen des Tons und sein Echo verwirft eine kurze Schonfrist — sie
  können die Aufnahme nicht mehr beenden, bevor du sprichst.
- **Weckwort löst ständig / nie aus** — `wake.threshold` justieren (in
  kleinen Schritten erhöhen/senken); ein eigenes Keyword-Modell lässt sich
  mit openWakeWords Tooling trainieren und per Pfad in `wake.model`
  angeben.
- **`tflite-runtime` hat keine installierbare Version** ("No matching
  distribution found") — openWakeWords Standard-Backend liefert keine
  Wheels für Python ≥ 3.13 (Raspberry Pi OS Trixie); `install.sh`
  installiert openWakeWord ohne seine fixierten Abhängigkeiten und die
  Brücke läuft es automatisch auf onnxruntime mit der `.onnx`-Variante des
  Modells — nichts zu tun.
- **Antwort nur am Speaker mit falscher Lautstärke** — `alsamixer` am Pi
  (Karte `wm8960soundcard`) steuert den Ausgangspegel; die Brücke rührt ihn
  nicht an.

## Dateien

```
speaker/
├── config.example.yaml   # Konfigurationsvorlage (nach config.yaml kopieren)
├── install.sh            # Ein-Skript-Setup: Busse + Seeed-Treiber + Abhängigkeiten + Config + systemd
├── holai-speaker.service # systemd-Unit-Vorlage
├── fix-codec-card.sh      # Einmal-Overlay-Rettung für TLV320AIC3104-Platinen (v2.0)
├── requirements.txt
├── README.md             # kurzer Verweis auf diese Seite
└── holai_speaker/
    ├── __main__.py       # Einstiegspunkt + Haupt-Zustandsschleife
    ├── config.py         # Konfiguration laden + Defaults
    ├── core.py           # HTTP-Client des Core (login, /voice, /audio)
    ├── audio.py          # arecord-Strom, VAD, wav-Packing, Wiedergabe
    ├── wake.py           # openWakeWord-Wrapper (lazy import)
    ├── leds.py           # APA102-Statusanzeige (sanfte Degradation)
    └── volume.py         # lokale Lautstärkeregelung per Sprache (Mixer dieses Geräts)
```
