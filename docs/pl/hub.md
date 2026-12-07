# Zdalny dostęp przez hub

Rdzeń holai zarządza tylko czujnikami/urządzeniami wewnątrz domowej LAN, więc mieszka
za NAT/routerem. Ale użytkownik chce sterować domem z drogi —
z dowolnego połączenia internetowego. Dostarcza to mała,
opcjonalna usługa hub.

## Tło: dwie role, zero przekierowań portów

Zdalny dostęp potrzebuje dwóch klasycznych ról serwera: **rendezvous**
(oboje peeringi zgłaszają się tam) i **relay** (niesie ruch, gdy peeringi
nie osiągają się bezpośrednio). Oba końce wykonują tylko *wychodzące*
połączenia do rendezvous, więc sieć domowa nie potrzebuje przekierowań portów.
Hub holai zachowuje dokładnie te dwie role, zaadaptowane do HTTP/WS API
(bezpośrednie hole punching nic nie daje dla żądania/odpowiedzi):

- **sesja domu** — rdzeń zawsze otwiera *wychodzący* WebSocket do huba i
  pozostaje podpięty pod swoim id domu
- **tunel** — hub łączy WebSocket klienta z WebSocketem domu; ramki API
  przepływają end-to-end
- **klucz parowania** — dom podpina się sekretem; klient może tunelować do
  tego domu tylko wtedy, gdy klucz z QR pasuje

Instancja domowa zachowuje swoje życie na localhost (czujniki, urządzenia); hub
nic nie wie o zawartości domu — dom „telefonuje” do VPS, a każde
tunelowane żądanie nadal niesie prawdziwy JWT użytkownika.

## Hub (wdrożony na VPS)

`hub/` — jeden mały kontener Node pełniący obie role (rendezvous + relay)
w jednym procesie
(`hub/server.js`, uruchom go jako zwykły kontener na VPS; bez socketa docker,
bez danych użytkowników).

| Endpoint | Kto | Cel |
|----------|-----|---------|
| `GET /health` | każdy | `{ok, app:"holai-hub", homes}` — także sygnatura huba do wykrywania przez klienta |
| `GET /admin/pubkey` | każdy | klucz publiczny ed25519 huba (przypinanie id) |
| `POST /admin/homes` | hub-podpisany token admina | rejestracja domu / ustawienie-rotacja jego klucza par (przechowywany jest tylko skrót; opcjonalna tablica `legacyKeys` zostawia poprzedni klucz żywy jako gracja legacy) |
| `DELETE /admin/homes/:id` | hub-podpisany token admina | odwołanie zdalnego dostępu domu |
| WS `/home-session?home=<id>&key=<pairKey>` | *rdzeń domu* (wychodząco z LAN) | rejestracja + obecność (heartbeat); id musi być admin-rejestrowany |
| WS `/tunnel?home=<id>&key=<pairKey>` | klient z internetu | waliduje klucz + obecność, po czym mostkuje do sesji domu |

### Bezpieczeństwo i anty-spam huba (bez haseł na przewodzie)

- **Para kluczy ed25519 generowana automatycznie raz**, trzymana w `hub.json` na VPS;
  *token admina* (wypisany przy pierwszym starcie) jest hub-podpisany i weryfikowany
  zarówno przez dom (względem wklejonego klucza publicznego), jak i sam hub.
- Domy podpinają się tylko z **zarejestrowanym id + kluczem par**; nieznane id / złe
  klucze są odrzucane przed upgrade (HTTP 401) — żaden socket nigdy nie powstaje.
- **Limity szybkości per IP** na upgrade'y (30/min) i wywołania admina (10/min),
  ograniczone mapy tokenów, limit ramki 8 MB.
- Użytkownicy nigdy mogą sami wykuć klucze; każda operacja admina to hub-podpisany
  token.
- Hub utrwala tylko parę kluczy + zarejestrowane domy w `hub.json`
  (przeżywa restarty; dom podpina się ponownie automatycznie); brak użytkowników, brak
  payloadów — porzucenie sesji domu niszczy jej tuneli klientów.
- `wss://` (TLS) należy do reverse proxy na VPS.

### Protokół ramek (tekstowe wiadomości JSON, w obu kierunkach)

```json
{"c":"hReq","id":1,"method":"POST","path":"/chat","headers":{...},"body":"..."}
{"c":"hRes","id":1,"status":200,"headers":{...},"body":"..."}
```

## Push (dom → telefon): powiadomienia, wiadomości czatu, media

Zdalne profile też muszą odbierać dane **rozpoczynane przez serwer**, dokładnie jak
klienci LAN (słuchający na `ws /api/v1/events`). Socket tunelu jest
zarezerwowany 1:1 dla hReq/hRes — więc pushy używają własnego **tunelu trybu
listen**:

- klient otwiera drugi WS
  `GET /tunnel?home=<id>&key=<key>&listen=1` (ta sama zapora przed upgrade) i
  odpowiada `{"c":"listenOk"}`; ten socket niesie **wyłącznie dom → klient**. Maks.
  `HUB_MAX_LISTENERS` (8) na dom.
- rdzeń domu subskrybuje lokalną magistralę zdarzeń i pakuje każde zdarzenie jako
  `{"c":"push","event":{type, ts, …}}` przez swoją główną sesję; hub
  przekazuje je każdemu żywemu słuchaczowi (limit ramki 64 KB na zdarzenie).
- Upuszczenie sesji domu niszczy jej słuchaczy (close 4502); klient
  automatycznie podłącza socket listen ponownie.

Typy zdarzeń dostarczane tą drogą (identyczny kształt na LAN i zdalnie):

| type | payload | reakcja klienta |
|------|---------|-----------------|
| `chat` | transcript, tool, reply, audioId, media | bąbelek czatu + **głos**: pobierz i odtwórz `GET /api/v1/audio/:id` (respektując ustawienie „zawsze/wyciszone”) |
| `media` | id, kind, name, url | miniatura załącznika przez `GET /api/v1/media/:id` (przez tunel) |
| `notify` | title, body, audioId? | powiadomienie w aplikacji (publikowane przez pluginy przez `ctx.publish('notify', …)`) |

Payloads push to **małe wskaźniki**, nigdy bloby: audio/wideo podróżuje na
żądanie przez zwyczajne endpointy tunelu hReq z JWT użytkownika, więc hub
nadal nie widzi payloadów i nic nie omija autoryzacji.

## Szyfrowanie end-to-end — hub działa z ws:// lub wss://

Hub sprawnie działa na gołym `http://<vps-ip>:8091` (TLS jest opcjonalny; zwykłe
`ws://` id domu + klucze par nadal są sprawdzane przez zaporę przed upgrade).
Ponieważ IP VPS nie może za darmo dostać certyfikatu, a złośliwy operator huba
nie może nic odczytać, **cały ruch payloadów jest dodatkowo szyfrowany end-to-end**
między rdzeniem domu a dowolnym zdalnym klientem
(telefon Flutter, klient web, inteligentny głośnik — cokolwiek mówi protokołem ramek):

- **`ek` (klucz szyfrowania)**: druga losowość 256-bitowa, generowana razem
  z kluczem par przy parowaniu/rotacji. Żyje **wyłącznie w
  ciągu QR/połączenia**
  (`holai://connect?hub=…&home=…&key=<pairKey>&ek=<ek>`) i na telefonie —
  jest **nigdy wysyłany do huba**, więc hub pozostaje hub-blind. Rotacja
  klucza par ZACHOWUJE `ek` stabilny (telefony zeskanowane dawno temu dalej
  deszyfrują i aktualizują się same); `ek` generuje się od nowa tylko przy
  jawnej rewokacji — twardym odcięciu, które unieważnia wszystkie stare QR.
- **Ramki** (hReq, hRes, zdarzenia push) są owijane jako
  `{"c":"enc","v":1,"n":<12B nonce b64url>,"ct":<ciphertext‖GCM-tag b64url>}`
  z **AES-256-GCM**, klucz = wprost `ek` (32 bajty). Każda ramka dostaje
  świeży losowy nonce; awarie deszyfrowania zrzucają ramkę.
- **Kompatybilność**: klient bez `ek` (stary QR, narzędzie tylko LAN) może
  się podłączyć i otwierać ramki plaintext — dom wykrywa wsparcie po tym, jak
  klient zaraz po otwarciu tunelu powie `{"c":"helo","enc":1}` i dopiero wtedy
  odpowiada szyfrowane na tym wywołaniu. Słuchacze push zawsze dostają ramki AES,
  gdy `ek` jest skonfigurowany. Dostęp LAN jest nietknięty (żadnych ramek
  w ogóle).
- Co hub wciąż widzi: obecność id domu, rozmiary ramek, timing — bez
  URL, bez treści, bez JWT, bez tekstu powiadomień. Połącz z `wss://`, gdy jest
  dostępne, aby ukryć także metadane.

### Model zagrożeń: przerwanie kontra man-in-the-middle

- **MITM odczyt/modyfikacja: nie.** TLS na `wss://` plus powyższe hub-ślepe
  ramy AES-256-GCM: atakujący na linii (lub całkowicie wrogi operator huba)
  rejestruje tylko szyfrogram i metadane; każda zmanipulowana rama zawodzi
  na tagu GCM i jest odrzucana, a dial oflagowany jako E2E odmawia czytelnych
  danych (bez obniżenia). Rdzeń pinuje klucz ed25519 huba przy parowaniu
  i **odmawia ponownego sparowania, gdy się zmieni** — podmieniony lub
  typosquatowany hub jest odrzucany; klucz parowania leży w hubie wyłącznie
  jako hash sha256.
- **Przerwanie (DoS): tak — i pozostaje wyłącznie kwestią dostępności.**
  Hub to pojedynczy publiczny punkt; położenie go (lub wyrzucanie ramek)
  tymczasowo traci zdalny dostęp. Nie eskaluje: sterowanie po LAN nietknięte,
  sesja rdzenia łączy się sama od nowa, w hubie nie ma stanu, przerwane
  zapytania uczciwie padają po stronie klienta.
- **Korzeniem zaufania jest QR/kod połączenia.** Niesie klucz parowania +
  `ek` — traktuj go jak hasło: kto go trzyma, tunneluje. Rotacja w panelu
  bije świeży klucz parowania; POPIOCHEDNY klucz pozostaje żywy na hubie
  jako **klucz legacy** (dokładnie jeden): telefony ze starym kodem —
  być może miesiące poza domową LAN — wciąż mogą otworzyć tunel (tylko
  tunele telefonów; klucz legacy nigdy nie może podpiąć się jako główna
  sesja domu) i same pobrać świeży kod. **Revoke old phones** to twarde
  odcięcie: bez klucza legacy, świeży `ek`, wszystkie stare QR przestają
  działać.
- Reszta: wrogi główny CA na urządzeniu łamie *weryfikację* TLS (warstwa E2E
  trzyma); goły hub `ws://` zachowuje szyfrowanie E2E, ale rzuca metadanymi —
  preferuj domeny TLS.

## Strona domu + strona klienta

- **Rdzeń domu** (`server/src/services/hubSession.js`): trwały wychodzący
  WS z backoffem ponownego łączenia; ramki przychodzące przez tunel są odtwarzane
  względem `http://127.0.0.1:<port>/api/v1/…`, więc JWT/role/zakresy/audyt są
  egzekwowane lokalnie dokładnie jak na LAN. Konfiguracja na ekranie
  **Admin → Remote access**: hub URL, klucz publiczny huba + token admina
  (wklejany raz per hub z konsoli VPS), po czym jedno kliknięcie
  **Register / get pair key** (hub weryfikuje token, zanim cokolwiek
  zostanie wysłane). Id domu jest przydzielany przy pierwszym parowaniu; „Rotate pair key”
  ponownie odpala podpisane wywołanie w dowolnym momencie (poprzedni klucz
  pozostaje żywy na hubie jako gracja legacy); „Revoke old phones” to
  twarde odcięcie (bez klucza legacy, świeży klucz E2E).
- **Panel administratora**: strona Remote access — stan, kod QR połączenia,
  poświadczenia huba, rejestracja/rotacja, kopiowanie ciągu.
- **Klient Flutter** ([client.md](client.md)): ekran ustawień dostaje opcję
  **Scan QR code** (`barcode_scan2`, platformy mobilne) plus ręczne
  pole wklejenia `holai://...` jako awaryjne na web. Profil podłączony do huba
  zachowuje się dokładnie jak profil LAN: każde wywołanie API przezroczyście jedzie
  transportem tunelu.

## Testy

`hub/tests/e2e.js` dowodzi całego cyklu: parowanie → podpięcie → tunel → restart huba
+ trwałość → rotacja klucza + odwołanie + ramki push.
