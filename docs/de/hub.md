# Fernzugriff über einen Hub

Der holai-Core verwaltet nur Sensoren/Geräte im Heim-LAN, lebt also hinter
einem NAT/Router. Aber der Nutzer will das Haus von unterwegs steuern —
von wo mit Internet. Das liefert ein kleiner, optionaler Hub-Dienst.

## Hintergrund: zwei Rollen, kein Port-Forwarding

Fernzugriff braucht die zwei klassischen Serverrollen: ein **Rendezvous**
(beide Enden melden sich dort an) und ein **Relay** (trägt Verkehr, wenn die
Enden einander nicht direkt erreichen). Beide Enden gehen ausschließlich
*outbound* zum Rendezvous, so dass das Heimnetz kein Port-Forwarding braucht.
Der holai-Hub übernimmt genau diese zwei Rollen, angepasst auf HTTP/WS-
APIs (direktes Hole-Punching bringt für Request-Response-Aufrufe nichts):

- **home session** — der Core öffnet immer einen *outbound*-WebSocket zum
  Hub und bleibt unter seiner Home-ID hängen
- **tunnel** — der Hub verbrückt einen Client-WebSocket mit dem des Homes;
  API-Frames fließen Ende-zu-Ende
- **pairing key** — das Home hängt sich mit einem Secret an; ein Client darf
  nur zu diesem Home tunneln, wenn der QR-Key passt

Die Heiminstanz behält ihr Localhost-Leben (Sensoren, Geräte); der Hub weiß
nichts vom Inhalt des Homes — das Home „telefoniert" zum VPS, und jede
getunnelte Anfrage trägt weiterhin den echten Nutzer-JWT.

## Der Hub (deployt auf einem VPS)

`hub/` — ein kleiner Node-Container, der beide Rollen (Rendezvous + Relay)
in einem einzigen Prozess
spielt (`hub/server.js`; starte ihn als schlichten Container auf einem VPS;
kein Docker-Socket, keine Nutzerdaten).

| Endpoint | Wer | Zweck |
|----------|-----|---------|
| `GET /health` | jeder | `{ok, app:"holai-hub", homes}` — auch die Hub-Signatur für die Client-Discovery |
| `GET /admin/pubkey` | jeder | der ed25519-public key des Hubs (ID-Pinning) |
| `POST /admin/homes` | hub-signierter Admin-Token | ein Home registrieren / seinen Pair-Key setzen und rotieren (nur der Hash wird gespeichert; ein optionales `legacyKeys`-Array hält den vorherigen Schlüssel als Legacy-Gnadenfrist lebendig) |
| `DELETE /admin/homes/:id` | hub-signierter Admin-Token | den Fernzugriff eines Homes widerrufen |
| WS `/home-session?home=<id>&key=<pairKey>` | der *Home-Core* (outbound aus dem LAN) | Registrierung + Anwesenheit (Heartbeat); die ID muss admin-registriert sein |
| WS `/tunnel?home=<id>&key=<pairKey>` | ein Client aus dem Internet | validiert Key + Anwesenheit, baut dann die Brücke zur Home-Session |

### Hub-Sicherheit & Anti-Spam (keine Passwörter auf der Leitung)

- **ed25519-Keypair einmal automatisch erzeugt**, abgelegt in `hub.json` auf
  dem VPS; der *Admin-Token* (beim ersten Boot ausgeprintet) ist
  hub-signiert und wird sowohl vom Home (gegen den eingefügten Public Key)
  als auch vom Hub selbst verifiziert.
- Homes hängen sich nur mit **registrierter ID + Pair-Key** an; unbekannte
  IDs / falsche Keys werden vor dem Upgrade abgewiesen (HTTP 401) — es wird
  nie ein Socket erzeugt.
- **Rate-Limits pro IP** bei Upgrades (30/min) und Admin-Aufrufen (10/min),
  begrenzte Token-Maps, 8-MB-Frame-Cap.
- Nutzer können selbst nie Keys prägen; jeder Admin-Vorgang ist ein
  hub-signierter Token.
- Der Hub persistiert nur das Keypair + registrierte Homes in `hub.json`
  (überlebt Restarts; das Home hängt sich automatisch wieder an); keine
  Nutzer, keine Payloads — ein Abbruch der Home-Session reißt seine Client-Tunnel mit.
- `wss://` (TLS) gehört dem Reverse-Proxy des VPS.

### Frame-Protokoll (Text-JSON-Nachrichten, beide Richtungen)

```json
{"c":"hReq","id":1,"method":"POST","path":"/chat","headers":{...},"body":"..."}
{"c":"hRes","id":1,"status":200,"headers":{...},"body":"..."}
```

## Push (home → Telefon): Benachrichtigungen, Chat-Nachrichten, Media

Remote-Profile müssen auch **server-seitig veranlasste** Daten erhalten,
genau wie LAN-Clients (die auf `ws /api/v1/events` lauschen). Der
Tunnel-Socket ist 1:1 für hReq/hRes reserviert — Pushes nutzen daher ihren
eigenen **Listen-Mode-Tunnel**:

- der Client öffnet einen zweiten WS
  `GET /tunnel?home=<id>&key=<key>&listen=1` (dieselbe Pre-Upgrade-Firewall)
  und antwortet `{"c":"listenOk"}`; dieser Socket trägt **nur home →
  client**. Max `HUB_MAX_LISTENERS` (8) pro Home.
- Der Home-Core abonniert seinen lokalen Event-Bus und rahmt jedes Event als
  `{"c":"push","event":{type, ts, …}}` über seine Main-Session; der Hub
  reicht es an jeden lebenden Listener weiter (Frame-Cap 64 KB pro Event).
- Ein Abbruch der Home-Session reißt die Listener ab (close 4502); der
  Client verbindet den Listen-Socket automatisch neu.

Event-Typen auf diesem Weg (identische Form auf LAN und remote):

| type | payload | Reaktion des Clients |
|------|---------|-----------------|
| `chat` | transcript, tool, reply, audioId, media | Chat-Bubble + **Voice**: `GET /api/v1/audio/:id` holen & abspielen (mit der Einstellung „immer abspielen/stumm") |
| `media` | id, kind, name, url | Anhangs-Thumbnail über `GET /api/v1/media/:id` (durch den Tunnel) |
| `notify` | title, body, audioId? | In-App-Benachrichtigung (veröffentlicht von Plugins via `ctx.publish('notify', …)`) |

Push-Payloads sind **kleine Pointer**, nie Blobs: Audio/Video fährt bei
Bedarf über die normalen hReq-Tunnel-Endpunkte mit dem JWT des Nutzers, so
dass der Hub weiterhin keine Payloads sieht und nichts um die
Autorisierung herum läuft.

## Ende-zu-Ende-Verschlüsselung — der Hub funktioniert mit ws:// oder wss://

Der Hub läuft problemlos auf nacktem `http://<vps-ip>:8091` (TLS ist
optional; schlichte `ws://`-Home-ID + Pair-Keys bleiben trotzdem
Firewall-geprüft vor dem Upgrade). Weil eine VPS-IP kein Zertifikat gratis
bekommt, und weil ein böswilliger Hub-Betreiber nichts lesen darf, ist
**sämtlicher Payload-Verkehr zusätzlich Ende-zu-Ende verschlüsselt** zwischen
dem Home-Core und jedem Remote-Client (Flutter-Telefon, Web-Client, Smart
Speaker — alles, was das Frame-Protokoll spricht):

- **`ek` (encryption key)**: ein zweites 256-bit Random, zusammen mit dem
  Pair-Key beim Pairing/der Rotation erzeugt. Es lebt **nur im QR-/
  Verbindungs-String**
  (`holai://connect?hub=…&home=…&key=<pairKey>&ek=<ek>`) und auf dem
  Telefon — es geht **niemals an den Hub**, sodass der Hub hub-blind bleibt.
  Die Paar-Schlüssel-Rotation hält `ek` STABIL (lange zuvor gescannte
  Telefone entschlüsseln weiter und aktualisieren sich selbst); `ek` wird
  nur bei einer expliziten Sperrung neu erzeugt — dem harten Schnitt, der
  alle alten QR ungültig macht.
- **Frames** (hReq, hRes, Push-Events) werden gehüllt als
  `{"c":"enc","v":1,"n":<12B nonce b64url>,"ct":<ciphertext‖GCM-tag b64url>}`
  mit **AES-256-GCM**, Key = `ek` direkt (32 Bytes). Jeder Frame bekommt
  einen frischen Zufalls-Nonce; Entschlüsselungsfehler werfen den Frame weg.
- **Kompatibilität**: ein Client ohne `ek` (alter QR, LAN-only-Tool) darf
  verbinden und Klartext-Frames öffnen — das Home erkennt die Unterstützung
  daran, dass der Client direkt nach dem Tunnel-Öffnen
  `{"c":"helo","enc":1}` sagt, und antwortet erst dann verschlüsselt auf
  dieser Einwahl. Push-Listener erhalten immer AES-Frames, wenn `ek`
  konfiguriert ist. LAN-Zugriff bleibt unbeeinflusst (gar keine Frames).
- Was der Hub weiterhin sehen kann: die Anwesenheit der Home-ID, Frame-Größen,
  Timing — keine URLs, keine Body-Daten, kein JWT, kein
  Benachrichtigungstext. Kombiniere mit `wss://`, falls verfügbar, um auch
  Metadaten zu verstecken.

### Bedrohungsmodell: Unterbrechung gegen Man-in-the-middle

- **MITM Lesen/Ändern: nein.** Das TLS auf `wss://` plus die obigen
  hub-blinde AES-256-GCM-Frames: ein Angreifer auf der Leitung (oder ein
  völlig feindlicher Hub-Betreiber) zeichnet nur Chiffrat und Metadaten auf;
  jeder manipulierte Frame scheitert am GCM-Tag und wird verworfen, und ein
  E2E-markierter Dial verweigert lesbare Daten (keine Absenkung). Das Zuhause
  pinnt den ed25519-Schlüssel des Hubs beim Pairing und **verweigert das
  Neu-Pairing, wenn er sich ändert** — ein ausgetauschter oder getyposquatteter
  Hub wird abgelehnt; der Paar-Schlüssel liegt im Hub nur als sha256-Hash.
- **Unterbrechung (DoS): ja — und sie bleibt eine reine Verfügbarkeitsfrage.**
  Der Hub ist ein einziger öffentlicher Endpunkt; ihn lahmzulegen (oder Frames
  zu verwerfen) verliert den Fernzugriff vorübergehend. Es eskaliert nicht:
  LAN-Steuerung ist unberührt, die Home-Session verbindet sich von selbst neu,
  im Hub lebt kein Zustand, unterbrochene Anfragen scheitern ehrlich beim Client.
- **Die Vertrauenswurzel ist der QR/Verbindungscode.** Er trägt den
  Paar-Schlüssel + `ek` — behandle ihn wie ein Passwort: wer ihn hat,
  tunnelisiert. Die Rotation im Dashboard schlägt einen frischen
  Paar-Schlüssel; der VORHERIGE Schlüssel bleibt am Hub als
  **Legacy-Schlüssel** lebendig (genau einer): Telefone mit altem Code —
  womöglich monatelang außerhalb des Heim-LAN — können den Tunnel weiter
  öffnen (nur Telefon-Tunnel; ein Legacy-Schlüssel kann sich niemals als
  Haupt-Session des Homes anhängen) und sich den frischen Code selbst
  holen. **Revoke old phones** ist der harte Schnitt: kein Legacy-Schlüssel,
  frisches `ek`, alle alten QR funktionieren nicht mehr.
- Residuell: eine feindliche Root-CA auf einem Gerät bricht die
  TLS-*Verifizierung* (die E2E-Schicht hält); ein nackter `ws://`-Hub behält
  die E2E-Verschlüsselung, leckt aber Metadaten — bevorzuge TLS-Domänen.

## Home-Seite + Client-Seite

- **Home-Core** (`server/src/services/hubSession.js`): persistent
  outbound-WS mit Reconnect-Backoff; Frames, die durch den Tunnel kommen,
  werden gegen `http://127.0.0.1:<port>/api/v1/…` gespieelt — JWT/Rollen/
  Scopes/Audit werden lokal exakt wie im LAN erzwungen. Konfiguriert im
  Screen **Admin → Remote access**: Hub-URL, Hub-Public-Key + Admin-Token
  (einmal pro Hub aus der VPS-Konsole eingefügt), dann mit einem Klick
  **Register / get pair key** (der Hub verifiziert den Token, bevor etwas
  gesendet wird). Die Home-ID wird beim ersten Pairing zugeteilt;
  „Rotate pair key" feuert den signierten Aufruf jederzeit erneut (der
  vorherige Schlüssel bleibt am Hub als Legacy-Gnadenfrist lebendig);
  „Revoke old phones" ist der harte Schnitt (kein Legacy-Schlüssel, frischer
  E2E-Schlüssel).
- **Admin-Dashboard**: Remote-access-Seite — Status, der Verbindungs-QR-Code,
  Hub-Credentials, register/rotate, String kopieren.
- **Flutter-Client** ([client.md](client.md)): Der Settings-Screen bekommt
  eine **Scan-QR-Code**-Option (`barcode_scan2`, mobile Platforms) plus ein
  manuelles `holai://...`-Einfügefeld als Web-Fallback. Ein
  hub-verbundenes Profil verhält sich exakt wie ein LAN-Profil: jeder
  API-Aufruf fährt transparent auf dem Tunnel-Transport mit.

## Testen

`hub/tests/e2e.js` beweist den ganzen Zyklus: Pairing → Anbindung → Tunnel →
Hub-Restart + Persistence → Key-Rotation + Widerruf + Push-Frames.
