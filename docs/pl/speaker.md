# Głośnik inteligentny — Raspberry Pi + ReSpeaker

`speaker/` — stale włączony głosowy terminal LAN dla rdzenia holai. Zamienia
Raspberry Pi z ReSpeaker 2-Mic HAT w inteligentny głośnik: lokalnie nasłuchuje
słowa aktywacji, nagrywa wypowiedzoną komendę, wysyła ją przez **ten sam**
głosowy pipeline co klient Flutter (`POST /voice`) i odtwarza wypowiedzaną
odpowiedź. Bez chmury i bez dodatkowych kont — cała rozmowa zostaje w LAN-ie
domu.

## Jak to działa

Most to jeden proces Pythona z taką pętlą:

| Stan | LED | Co się dzieje |
|---|---|---|
| **Bezczynność** | zgaszone (przygaszone) | strumień mikrofonu zasila model openWakeWord |
| **Wykryto słowo aktywacji** | niebieski | odtwarzany jest sygnał potwierdzenia — krótka blokada odrzuca jego ogon, żeby nie zakończył nagrania za wcześnie — potem startuje nagrywanie |
| **Nagrywanie** | niebieski | energiczny VAD kończy zapis po ciszy (`silence_ms`) lub przy `max_ms`; pauza tuż po KRÓTKIM zrywie mowy (ogon słowa aktywacji, fałszywy start) nie kończy zapisu — prawdziwa komenda może przyjść po oddechu (`max_gap_ms`) |
| **Dyktowanie** | fioletowy | długie dyktowanie — dane, nie komenda: segmenty wav idą w tle, podczas gdy mówisz dalej; słowo aktywacji je kończy |
| **Myśli** | bursztynowy | wav idzie do `POST /voice` (pole multipart `audio`, JWT Bearer) |
| **Mówi** | zielony | odpowiedź jest odtwarzana: `audioId` z odpowiedzi pobiera się przez `GET /audio/:id` i gra na wyjściu liniowym HAT |
| **Okno kontynuacji** | przygaszony zielony | przez `followup.window_ms` (domyślnie 10 s) każda mowa zaczyna nową komendę **bez** słowa aktywacji — naturalna rozmowa; przez `followup.echo_ms` tuż po odtworzonej odpowiedzi początki mowy są ignorowane — pogłos odpowiedzi nie może zacząć fantomowego zapisu |
| **Błąd** | czerwony | awaria sieci / autoryzacji / STT-TTS — stan gaśnie po kilku sekundach, pętla wraca do bezczynności |

**Głośność głosem.** Komendy głośności nigdy nie docierają do rdzenia: most
rozpoznaje je po zwróconym transkrypcie i sam reguluje swój mikser ALSA,
potwierdzając nowy poziom przez `/tts` rdzenia. "louder" / "quieter"
przesuwają poziom o ±10 punktów procentowych
od AKTUALNEGO (ograniczone do 100 / 0), "max volume" / "min volume" skaczą
do skrajów, a procent bezwzględny ustawia poziom dokładnie: "volume 30" — z „na” lub bez; wartości powyżej 100 ogranicza się do 100.

**Tryb dyktowania.** Powiedz słowo aktywacji, a potem „dyktowanie” (dodaj
„do dokumentu” albo „do notatki” dla celów docs/obsidian): dioda świeci
na fioletowo, a głośnik nagrywa MINUTY lub GODZINY — to dane (wiadomość
głosowa / tekst dokumentu), a nie komenda AI. Nagranie płynie do rdzenia
segmentami po ~`dictation.chunk_seconds`, wysyłanymi w tle, dopóki
mówisz dalej (serwer transkrybuje każdy segment od razu); nic nie jest
odtwarzane, a VAD cię nie ucina. Powiedz słowo aktywacji ponownie, aby
ZAKOŃCZYĆ dyktowanie: ostatni częściowy segment idzie jako finalny
chunk, rdzeń dostarcza transkrypcję — kartę w rozmowie z pełnym
nagraniem, dopisany dokument Google albo notatkę Obsidian — a głośnik
odtwarza potwierdzenie głosowe. Przy limicie 2 godzin rdzeń kończy
dyktowanie sam.


Zarówno komenda, jak i odpowiedź to zwykła semantyka `POST /voice`: wejście
multipart `audio` (wav 16 kHz mono PCM), wyjście JSON + `audioId`. Nie ma
serwerowego kodu dla głośnika — most jest po prostu kolejnym klientem głosu,
dlatego wszystkie funkcje pipeline'u (komendy języka, dynamiczne komendy
dostawcy, narzędzia, druga szansa) działają z głośnika automatycznie.

## Sprzęt i wymagania systemowe

- Raspberry Pi (Zero 2 W / 3 / 4 / 5 — Pi Zero 2 W wystarczy; openWakeWord to
  najcięższa część)
- ReSpeaker 2-Mic HAT (SEEED, kodek wm8960) — macierz mikrofonów **oraz**
  wyjście liniowe dla audio odpowiedzi; jego 3 wbudowane LED APA102 służą
  do statusu
- Głośniki lub słuchawki podłączone do jacka 3,5 mm HAT
- SPI włączone na Pi (`dtparam=spi=on`), zainstalowany sterownik Seeed wm8960
  (patrz [instalacja na HAT](#instalacja))
- Rdzeń holai osiągalny w LAN-ie (domyślny port `:8080`)

## Autoryzacja

Utwórz w panelu administratora dedykowanego użytkownika dla głośnika (np.
`speaker`, rola *user* — głośnik nie potrzebuje praw admina) i wpisz dane
logowania do `config.yaml`. Most loguje się przez `POST /auth/login` i
przezroczyście loguje ponownie przy 401, więc wygaśnięcie tokenu nie wymaga
działań ręcznych.

## Konfiguracja

Skopiuj `speaker/config.example.yaml` do `speaker/config.yaml` i edytuj:

| Klucz | Domyślnie | Znaczenie |
|---|---|---|
| `core.url` | `http://holai.local:8080` | bazowy URL rdzenia (LAN) |
| `core.username` / `core.password` | — | dedykowany użytkownik głośnika |
| `audio.mic_device` | `plughw:CARD=aic3104soundcar,DEV=0` | urządzenie nagrywania ALSA (patrz `arecord -l`; install.sh wykrywa i naprawia je) |
| `audio.play_device` | `default` | urządzenie odtwarzania ALSA dla odpowiedzi |
| `audio.channels` | `2` | HAT nagrywa stereo; kanały są miksowane do mono |
| `audio.sample_rate` | `16000` | stałe 16 kHz (kontrakt pipeline'u) |
| `audio.cue` | `true` | krótki dwutonowy sygnał po słowie aktywacji — wiesz, że nagrywanie się rozpoczęło |
| `audio.debug_dump` | `false` | zapisuj każdą komendę do `/tmp/holai-last-command.wav` do inspekcji jakości |
| `wake.model` | `hey_jarvis` | model openWakeWord — wbudowana nazwa, ścieżka albo „goła” nazwa pliku własnego `.onnx`/`.tflite` położonego obok `config.yaml` (jawne `.tflite` wymaga tflite-runtime, niedostępnego na Pythonie ≥ 3.13) |
| `wake.threshold` | `0.5` | wynik detekcji, przy którym słowo aktywacji odpala |
| `record.silence_ms` | `900` | cisza na końcu kończąca komendę |
| `record.min_ms` | `400` | krótsze zapisy są odrzucane (stuknięcia/kliknięcia) |
| `record.max_ms` | `12000` | twardy limit jednej komendy |
| `record.energy_threshold` | `600` | RMS powyżej tej wartości liczy się jako mowa (podnieś obok telewizora) |
| `record.min_level` | `600` | nagrania o niższym średnim RMS są odrzucane przed STT (inaczej whisper halucynuje) |
| `record.min_speech_ms` | `1000` | krótsza mowa to ogon słowa aktywacji / fałszywy start — pierwsza po niej cisza NIE kończy zapisu, komenda może przyjść po pauzie |
| `record.max_gap_ms` | `2500` | limit oczekiwania po krótkim zrywie mowy: nic nie nastąpiło, więc zapis jest odrzucany (samotne słowo aktywacji nigdy nie wychodzi jako pytanie) |
| `record.no_speech_ms` | `2500` | limit dla zapisu bez żadnej policzonej mowy |
| `followup.window_ms` | `10000` | jak długo po odpowiedzi następna mowa omija słowo aktywacji (`0` = wyłączone) |
| `followup.energy_threshold` | `800` | osobny (wyższy) próg początku mowy w oknie kontynuacji |
| `followup.echo_ms` | `500` | tuż po odtworzonej odpowiedzi okno kontynuacji przez tyle ignoruje początki mowy (blokada pogłosu) |
| `dictation.chunk_seconds` | `120` | długość segmentu wysyłanego podczas długiego dyktowania (patrz tryb dyktowania wyżej) |
| `alarms.enabled` | `true` | obserwator alarmów odpytuje rdzeń o niebezpieczne zdarzenia (zasady priorytetów w panelu) i WYPOWIADA każde zdarzenie ALARM od razu po publikacji |
| `alarms.poll_seconds` | `5` | jak często obserwator odpytuje `GET /events/alarms` (zwykły odpyt REST — bez otwartego websocket) |
| `speaker.name` | *(puste)* | nazwa tego urządzenia — budzik/tajmer z celem («tajmer w kuchni») odtwarza TYLKO pasujący głośnik; puste — urządzenie gra zdarzenia rozgłoszeniowe (alarmy zagrożeń + budziki bez celu). Nazwa to też domyślny cel odtwarzania dla komend głosowych („włącz jazz”, powiedziane tutaj, gra tutaj) |
| `leds.enabled` | `true` | statusowa sygnalizacja APA102 (auto-wyłączenie, gdy SPI niedostępne) |
| `leds.spi_bus` / `leds.spi_dev` | `0` / `1` | 2-Mic HAT wystawia LED na `/dev/spidev0.1` (0.0 zajęty przez kodek) |
| `leds.count` / `leds.brightness` | `3` / `31` | liczba LED (jasność w skali 0–31) |

Wszystkie klucze są opcjonalne poza `core.url` + danymi logowania — sensowne
domyślne wartości pokrywają fabryczną konfigurację 2-Mic HAT.

## Alarmy

Rdzeń taguje każde publikowane zdarzenie priorytetem — zasady definiuje się ręcznie w panelu (zdarzenia dzieją się tylko w przyszłości): `moderate` = powiadomienie na telefonach, `alarm` = natychmiastowa reakcja.

Bridge trzyma wątek obserwatora (tylko requests, bez nowych zależności): co `alarms.poll_seconds` czyta `GET /events/alarms?since=…` i dla każdego zdarzenia **alarm** syntetyzuje „Alarm! <komunikat>” przez `POST /tts` i natychmiast gra na line-out. Zdarzenia moderate są tylko dla telefonów — głośnik milczy. Budziki i tajmere orbit ustawione głosem niosą cel (`speaker`) i flagę `speak`: są wypowiadane BEZ prefiksu «Alarm!» i tylko na pasującym głośniku (porównanie podciągu z `speaker.name`); bez celu grają wszystkie głośniki. Telefony i tak dostają push. Gdy TTS padnie, ogłoszenie jest pomijane z wpisem w logu (telefony i tak dostaną powiadomienie). Uwaga: wypowiedziany alarm może zostać złapany przez własny mikrofon bridge’a, jeśli wpadnie w okno follow-up; gardy minimalnej mowy czynią to nieszkodliwym (same ogłoszenie nigdy nie jest poprawną komendą — nie ma wake słowa, a LLM po prostu odpowie raz).

## Zgoda (uprawnienia AI)

Brama uprawnień AI rdzenia ([architecture.md](architecture.md) „Uprawnienia AI i zgoda”) wstrzymuje wywołanie sterujące narzędzia lub zewnętrznego providera, aż użytkownik odpowie. Na telefonach odpowiedzią jest dialog; głośnik pyta na głos: wątek obserwatora (`consent.py`) odpytuje `GET /consent/pending` co `consent.poll_seconds` i dla każdej prośby wypowiada „Prośba o pozwolenie. Czy mogę użyć <name>? Powiedz tak albo nie” przez `POST /tts`, nagrywa `consent.answer_seconds` sekund ze wspólnego strumienia mikrofonu i wysyła na `POST /stt` do analizy. Wyraźne „tak” odpowiada na `POST /consent/respond` z `allow` (jednorazowo — „zezwól zawsze” mieszka w dialogu aplikacji); niejasna odpowiedź, milczenie albo jakikolwiek błąd to **odmowa** — zgoda nigdy nie jest zgadywana. Prośby dla użytkownika-głośnika pojawiają się tylko, gdy główny wątek czeka wewnątrz `POST /voice`, więc mikrofon jest wolny i czytanie ramek bezkonfliktowe; wypowiedziane pytanie, które wpadnie w mikrofon, obsługują te same gardy co ogłoszenia alarmów (wyżej). Gdy rdzeń jest starszy niż endpointy zgody, obserwator po prostu bezczynnie czeka (loguje 404 raz).

| klucz | domyślnie | co |
|---|---|---|
| `consent.enabled` | `true` | prośby o pozwolenie AI są wypowiadane i odpowiadane zapisem tak/nie |
| `consent.poll_seconds` | `2` | jak często obserwator odpytuje rdzeń o otwarte prośby |
| `consent.answer_seconds` | `5` | jak długo mikrofon słucha odpowiedzi tak/nie |

## Stany LED

| Stan | Kolor |
|---|---|
| bezczynność | przygaszona biel (ledwo widoczny puls) |
| słowo aktywacji / nagrywanie | niebieski |
| dyktowanie | fioletowy |
| myśli | bursztynowy |
| mówi | zielony |
| okno kontynuacji | przygaszony zielony |
| błąd | czerwony |

## Instalacja

Na Pi skopiuj z repozytorium katalog `speaker/` i uruchom JEDEN skrypt:

```bash
cd speaker
bash install.sh
```

`install.sh` robi całą konfigurację i jest idempotentny — uruchamiaj
ponownie, gdy sam o to prosi, albo po aktualizacji mostu:

1. instaluje zależności apt i dopisuje parametry magistral do
   `/boot/firmware/config.txt` (`dtparam=spi=on` dla LED,
   `dtparam=i2c_arm=on` dla kodeka — kodek musi odpowiadać pod adresem
   I²C `0x1a`, sprawdzenie: `i2cdetect -y 1`),
2. gdy `arecord -l` nie pokazuje żadnej karty nagrywania, podnosi kartę
   na żywo — najpierw SZTATNY overlay `wm8960-soundcard` z jądra RPi,
   potem (klony odpowiadają pod innym adresem I²C, np. `0x18` zamiast
   `0x1a`) minimalny overlay związany z wykrytym adresem, z próbą znanych
   rodzin kodeków (wm8960, TLV320AIC3104) i zapisany w `config.txt`; dopiero ostatecznie sterownik Seeed
   poza-jądrowy (`respeaker/seeed-voicecard`, pobranie tarballa — bez
   konta GitHub; `install_arm64.sh` na 64-bitowym OS). Restart nie jest
   potrzebny; proszony jest tylko awaryjnie, gdy karta mimo to się nie
   pojawi; gdy karta już działa, **install.sh** włącza także mikserowe ścieżki
   zapisu/odtworzenia kodeka i zapisuje je przez `alsactl store` —
   inaczej resetują się przy każdym restarcie),
3. tworzy python-venv ze wszystkimi zależnościami mostu (openWakeWord
   działa na onnxruntime — patrz rozwiązywanie problemów niżej) i
   pobiera wcześniej modele słowa aktywacji,
4. przy pierwszym uruchomieniu generuje `config.yaml` z auto-wypełnioną
   wykrytą kartą mikrofonu i LED SPI (istniejący `config.yaml` nie jest
   nigdy modyfikowany — poza przypadkiem, gdy `mic_device` wskazuje na
   nieistniejące urządzenie ALSA, np. zapomniany placeholder albo
   przestarzały id karty: jest automatycznie naprawiane na wykrytą kartę
   i usługa restartuje się),
5. rejestruje usługę systemd `holai-speaker`.

Potem:

```bash
nano config.yaml                       # core.url + dane logowania głośnika
sudo systemctl enable --now holai-speaker
journalctl -u holai-speaker -f
```

`config.yaml` ze standardowym hasłem celowo nie uruchamia usługi.

Ręczne uruchomienie (bez systemd):

```bash
cd speaker
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m holai_speaker --config config.yaml
```

Logi trafiają do journal (`journalctl -u holai-speaker -f`) albo na stdout;
każda wymiana pojawia się też w dzienniku audytu rdzenia i w wątku klienta
telefonicznego (użytkownik głośnika) — jak u każdego innego klienta głosu.

## Rozwiązywanie problemów

- **`POST /voice` zwraca 502 z URL serwisu** — kontenery STT/TTS są
  nieosiągalne z rdzenia; to oczekiwana degradacja, patrz
  [getting-started.md](getting-started.md).
- **Brak urządzenia nagrywania** — `arecord -l` nie pokazuje żadnej karty:
  brakuje sterownika Seeed (zainstaluj `respeaker/seeed-voicecard`, patrz
  instalacja) albo nie ustawiono `dtparam=i2c_arm=on`. Karta jest, ale
  `arecord` zgłasza "Unknown PCM": wpisz w `audio.mic_device` realną nazwę
  karty, np. `plughw:CARD=wm8960soundcard,DEV=0` — most loguje listę kart
  przy tym błędzie.
- **Mikrofon nagrywa ciszę po restarcie** — ścieżki miksera kodeka
  (przełączniki wejść, wzmocnienie, HPF) resetują się przy każdym
  uruchomieniu; install.sh włącza i zapisuje je (`alsactl store`) —
  uruchom ponownie albo ustaw ręcznie i powtórz `sudo alsactl store`.
- **Słowo aktywacji nigdy nie odpala** — most loguje `wake scores peak …`
  co 3 s; ustaw `wake.threshold` tuż pod pikami, które daje Twoja fraza
  (podnieś, jeśli odpala bez Ciebie).
- **LED nigdy się nie zapalają** — sprawdź, czy istnieje `/dev/spidev0.1`
  (SPI włączone) i czy użytkownik jest w grupach `spi` + `gpio`
  (`sudo usermod -aG spi,gpio <user>`); bez LED most dalej działa (same się
  wyłączają).
- **Okno kontynuacji odpala od szumu telewizora** — podnieś
  `record.energy_threshold` i `followup.energy_threshold` albo ustaw
  `followup.window_ms: 0`.
- **`capture discarded (…)` tuż po piknięciu** — log podaje powód:
  `no speech within 2.0 s` znaczy, że zacząłeś mówić później, niż most
  czeka po sygnale (mów od razu po piku); `too short` znaczy, że
  złapano tylko stuknięcie lub trzask. Ogon piknięcia i jego echo
  odrzuca krótka blokada — nie mogą już zakończyć nagrania, zanim
  zaczniesz mówić.
- **Słowo aktywacji odpala stale / nigdy** — dostosuj `wake.threshold`
  (podnoś/obniżaj małymi krokami); własny model słowa kluczowego można
  wytrenować narzędziami openWakeWord i podać ścieżką w `wake.model`.
- **`tflite-runtime` nie ma instalowalnej wersji** ("No matching
  distribution found") — domyślny backend openWakeWord nie ma wheel-i dla
  Pythona ≥ 3.13 (Raspberry Pi OS Trixie); `install.sh` instaluje
  openWakeWord bez jego przypiętych zależności, a most uruchamia go
  automatycznie na onnxruntime z wariantem `.onnx` modelu — nic nie trzeba
  robić.
- **Odpowiedź gra z inną głośnością tylko na głośniku** — `alsamixer` na Pi
  (karta `wm8960soundcard`) steruje wzmocnieniem wyjścia; most go nie rusza.

## Pliki

```
speaker/
├── config.example.yaml   # szablon konfiguracji (skopiuj do config.yaml)
├── install.sh            # instalacja jednym skryptem: magistrale + sterownik Seeed + zależności + konfiguracja + systemd
├── holai-speaker.service # szablon jednostki systemd
├── fix-codec-card.sh      # jednorazowa ratunkowa nakładka dla płytek z TLV320AIC3104 (v2.0)
├── requirements.txt
├── README.md             # krótki odnośnik do tej strony
└── holai_speaker/
    ├── __main__.py       # punkt wejścia + główna pętla stanów
    ├── config.py         # ładowanie konfiguracji + wartości domyślne
    ├── core.py           # klient HTTP rdzenia (login, /voice, /audio)
    ├── audio.py          # strumień arecord, VAD, pakowanie wav, odtwarzanie
    ├── wake.py           # wrapper openWakeWord (leniwy import)
    ├── leds.py           # statusowa sygnalizacja APA102 (łagodna degradacja)
    └── volume.py         # lokalna regulacja głośności głosem (mikser tego urządzenia)
```
