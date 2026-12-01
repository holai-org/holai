# holai hub — rendezvous + relay

Remote access relay for holai (see `../docs/hub.md`): a public **VPS-side**
service that lets you control your home holai core from the internet
**without opening any port in your home router**.

- **home session** (rendezvous): the home core keeps one *outbound*
  WebSocket attached here with its home id + pair key
- **tunnel** (relay): phone clients from anywhere attach here and the
  hub pairs their socket 1:1 with the home's; API frames flow end-to-end
  (every request still carries the user's own JWT and is authorized by the
  home core itself)

## Security model (no passwords on the wire)

The hub generates an **ed25519 keypair once** (first boot) and keeps it in
`data/hub.json` (persisted volume). The **admin token** it prints is signed by
the hub's *private* key — possession of the token is proof you run the hub,
because BOTH sides verify it:

- the home admin dashboard verifies the token against the **public key** you
  pasted there before using it;
- the hub verifies the same token on every admin call.

Only hub-signed admin tokens can **register / rotate / revoke** homes
(`POST|DELETE /admin/homes[/:id]`). A WS client can only attach to a *known*
home id (pre-upgrade firewall → HTTP 401) and must present the exact pair key.
This includes the **push listen socket** `GET /tunnel?…&listen=1` (§12.4):
receive-only, `HUB_MAX_LISTENERS` (8) per home; the home frames its local
event bus (`chat` / `media` / `notify` / `plugin.*`) as `{"c":"push",…}` and
the hub relays it to live listeners.
Spam is bounded: per-IP rate limits on websocket upgrades
(`HUB_MAX_WS_PER_IP_MIN`, default 30/min) and admin calls
(`HUB_ADMIN_PER_IP_MIN`, 10/min) + `maxPayload` 8 MB.

If the VPS is replaced, paste the new hub's public key + admin token again —
the home refuses to pair with a hub whose key changed ("hub swap" protection).

### End-to-end encryption — even on a plain ws:// IP address

The hub runs fine on `ws://<vps-ip>:8091` without any TLS setup, but then the
wire is not protected by a certificate — so **payload privacy is enforced at
the application layer**: every frame (`hReq` / `hRes` / push events) is
wrapped as `{"c":"enc","v":1,"n":<nonce>,"ct":<AES-256-GCM ct‖tag>}` with an
`ek` key that comes **inside the QR code only** (`…&key=<pairKey>&ek=<ek>`)
and is NEVER sent to the hub — the hub stores just a membership hash of the
pair key and stays permanently unable to read your traffic. TLS (`wss://` via
a reverse proxy) is still recommended when available, to hide metadata.

## Persistence

`data/hub.json` holds the keypair, the admin token and all registered homes
(homeId → pair-key hash). Registered homes survive restarts — the home core
re-attaches automatically (retry with backoff). Live sessions/frames are not
persisted (they are sockets, not state).

## Deploy on the VPS

```bash
cd hub
HUB_PORT=8091 docker compose up -d --build
docker compose logs hub | head -10   # ← the public key + admin token
```

### Pair your home

Dashboard → *Remote access*: hub URL, paste the public key + admin token,
**Register / get pair key**. The home then attaches and the screen shows the
QR code for the phone client (Client settings → Scan).

### Public mode (hosted, self-service)

For a public hub (`hub.holai.org`-style) users pair WITHOUT any admin token:
set `HUB_PUBLIC=1` (optionally `HUB_PUBLIC_QUOTA=1000`,
`HUB_PUBLIC_REG_PER_IP_HR=3`) and they paste **only the hub URL** in the
dashboard ("Public hub" card) — `POST /public/register` (the pair key never
leaves their machine, only its sha256 hex travels) + `GET /public/info`
(quota/usage). See `docs/hub.md` → "Public mode".

## Tests

The full regression lives here in `tests/`: `node tests/e2e.js`
(boots a fresh hub on the data dir, needs the home core on :8090, wipes its
data afterwards). Every holai part keeps its tests inside its own
part folder: `hub/tests/`, `server/tests/`, `dashboard/tests/`,
`client/tests/` — none at the workspace root.


### TLS / wss (production)

Put a reverse proxy in front. Anything that terminates TLS and forwards the upgrade works:

```nginx
server {
  listen 443 ssl; server_name hub.example.com;
  location / { proxy_pass http://127.0.0.1:8091; proxy_http_version 1.1;
               proxy_set_header Upgrade $http_upgrade;
               proxy_set_header Connection "upgrade"; }
}
```

Caddy is even shorter: `hub.example.com { reverse_proxy :8091 }`.
The address you give to the home admin + the QR code is then
`wss://hub.example.com`.
