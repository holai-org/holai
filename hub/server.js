/**
 * holai hub — rendezvous + relay in one process.
 *
 * Roles:
 *   rendezvous (signaling) → /home-session  (the home core attaches from
 *                            inside the LAN; nothing listens inbound)
 *   relay                  → /tunnel         (internet client ↔ home pair)
 *
 * Security model:
 *   - The hub generates an ed25519 keypair ONCE and persists it (hub.json,
 *     private side on the VPS). The public key is copied into the home admin
 *     dashboard — a hub-signed token can only be minted by the hub itself.
 *   - Admin operations (register a home / set + rotate its pair key) require
 *     `Authorization: HolaiAdmin <token>` where <token> is hub-signed
 *     ("v1:<nonce>:<sig>") and verified against the hub's own keypair.
 *   - Homes can ONLY attach when the admin registered them — unknown ids are
 *     rejected; a wrong pair key is rejected.
 *   - Spam protection: per-IP rate limits for websocket upgrades and admin
 *     calls (bounded maps, old entries pruned).
 *
 * Everything persistable lives in $HUB_DATA (mounted volume): hub.json
 * (keypair + registered homes). Sessions themselves are transient sockets.
 * TLS (wss) belongs to the VPS reverse proxy in front.
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.HUB_PORT || 8091);
const DATA = process.env.HUB_DATA || path.join(__dirname, 'data');
const ID_OK = /^[a-z0-9-]{2,64}$/;
const MAX_WS_PER_IP_MIN = Number(process.env.HUB_MAX_WS_PER_IP_MIN || 30);
const MAX_ADMIN_PER_IP_MIN = Number(process.env.HUB_ADMIN_PER_IP_MIN || 10);
const MAX_LISTENERS = Number(process.env.HUB_MAX_LISTENERS || 8);
// ---- public mode: self-service pairing for a HOSTED hub (e.g. wss://hub.holai.org) —
// users paste just the hub URL in the home dashboard and get a QR code. The pair
// key + ek are generated INSIDE the home core; only a sha256(key) hex is sent
// here, so the hub never holds a usable secret (see docs/hub.md "Public mode").
const PUBLIC_ON = process.env.HUB_PUBLIC === '1';
const PUBLIC_QUOTA = Number(process.env.HUB_PUBLIC_QUOTA || 0); // homes cap, 0 = unlimited
const PUBLIC_REG_PER_IP_HR = Number(process.env.HUB_PUBLIC_REG_PER_IP_HR || 3);
const ADMIN_PREFIX = 'holai-admin/'; // signed payload prefix (scope binding)

// ---------- persistence: hub.json = keypair + admin token + homes ----------
let store = { privateKey: null, publicKey: null, adminToken: null, homes: {} };
try {
  store = JSON.parse(fs.readFileSync(path.join(DATA, 'hub.json'), 'utf8'));
} catch { /* first boot below */ }

function persist() {
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = path.join(DATA, 'hub.json.tmp');
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, path.join(DATA, 'hub.json'));
}

/** ed25519 keypair for admin-token signing; generated once, never rotated here. */
function ensureKeypair() {
  if (store.privateKey && store.publicKey) return;
  const kp = crypto.generateKeyPairSync('ed25519');
  store.privateKey = kp.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  store.publicKey = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const nonce = crypto.randomBytes(12).toString('hex');
  store.adminToken = signAdminToken(nonce);
  persist();
  console.log('\n=== holai hub first boot ===');
  console.log('public key (paste into the home admin dashboard, "Hub public key"):');
  console.log('  ' + store.publicKey);
  console.log('admin token (paste into the home admin dashboard once — hub-signed, verified by the hub against its own keypair):');
  console.log('  ' + store.adminToken);
  console.log('(both are also stored in ' + path.join(DATA, 'hub.json') + ')\n');
}

function signAdminToken(nonce) {
  const key = crypto.createPrivateKey({
    key: Buffer.from(store.privateKey, 'base64'), type: 'pkcs8', format: 'der',
  });
  const sig = crypto.sign(null, Buffer.from(ADMIN_PREFIX + nonce), key);
  return `v1:${nonce}:${sig.toString('base64url')}`;
}

let priv;
function privateKeyObj() {
  priv ||= crypto.createPrivateKey({ key: Buffer.from(store.privateKey, 'base64'), type: 'pkcs8', format: 'der' });
  return priv;
}
/** Verifies `HolaiAdmin <token>` against the hub's own keypair. */
function verifyAdminToken(token) {
  const m = /^v1:([0-9a-f]{16,64}):([A-Za-z0-9_-]+)$/.exec(String(token || ''));
  if (!m) return false;
  const sig = Buffer.from(m[2], 'base64url');
  try {
    return crypto.verify(null, Buffer.from(ADMIN_PREFIX + m[1]), privateKeyObj(), sig);
  } catch {
    return false;
  }
}

ensureKeypair();
for (const [id, h] of Object.entries(store.homes || {})) {
  if (!ID_OK.test(id)) delete store.homes[id];
}

/** homeId -> { keyHash, legacy: [keyHash], main, pending, listeners } (sockets transient).
 *  `legacy` holds the PREVIOUS pair key's hash after a rotation: phones that
 *  scanned the old connection code (possibly months ago, out of the home LAN)
 *  can still open the tunnel and fetch the fresh code themselves. */
const homes = new Map();
for (const id of Object.keys(store.homes)) {
  homes.set(id, {
    keyHash: store.homes[id].keyHash,
    legacy: Array.isArray(store.homes[id].legacy) ? store.homes[id].legacy : [],
    main: null,
    pending: new Map(),
    listeners: new Set(),
  });
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** The presented pair key matches the current OR the legacy registration. */
const keyOk = (home, key) =>
  home.keyHash === sha256(key) ||
  (home.legacy || []).includes(sha256(key));

/** homes registered through the public (self-service) endpoint — quota basis. */
const publicUsed = () => Object.values(store.homes).filter((h) => h.public).length;

// ---------- per-IP rate limits (anti-spam, bounded memory) ----------
const attempts = new Map(); // "ip:kind" -> { count, resetAt }
function ipAllowed(ip, kind, max, windowMs = 60000) {
  const now = Date.now();
  const k = `${ip}:${kind}`;
  let e = attempts.get(k);
  if (!e || e.resetAt < now) {
    e = { count: 0, resetAt: now + windowMs };
    attempts.set(k, e);
    if (attempts.size > 5000) prune(now);
  }
  e.count += 1;
  return e.count <= max;
}

function prune(now) {
  for (const [k, e] of attempts) if (e.resetAt < now - 3600000) attempts.delete(k);
}

const ipOf = (req) => (req.socket.remoteAddress || '?').replace(/^::ffff:/, '');

setInterval(() => prune(Date.now()), 120000).unref();

// ---------- http: health + admin API ----------
const server = http.createServer((req, res) => {
  const u = new URL('http://x' + req.url);
  const ip = ipOf(req);

  if (u.pathname === '/health') {
    let online = 0;
    for (const h of homes.values()) if (h.main && h.main.readyState === 1) online += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    const out = { ok: true, app: 'holai-hub', homes: homes.size, online };
    if (PUBLIC_ON) out.public = { quota: PUBLIC_QUOTA, used: publicUsed() };
    res.end(JSON.stringify(out));
    return;
  }

  // ---------- public mode: self-service home registration (no token) ----------
  if (u.pathname === '/public/info') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, app: 'holai-hub', public: PUBLIC_ON, quota: PUBLIC_QUOTA, used: publicUsed() }));
    return;
  }
  if (u.pathname === '/public/register' && req.method === 'POST') {
    // rate limit FIRST (attempt counting, even if the body is garbage)
    if (!ipAllowed(ip, 'public', PUBLIC_REG_PER_IP_HR, 3600000)) {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'registration rate limited' }));
      return;
    }
    (async () => {
      let payload = {};
      await new Promise((resolve) => {
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 65536) req.destroy(); });
        req.on('end', () => { try { payload = JSON.parse(body || '{}'); } catch {} resolve(); });
        req.on('error', resolve);
        req.on('close', resolve);
      });
      if (!PUBLIC_ON) throw Object.assign(new Error('public mode is off on this hub'), { status: 403 });
      const keyHash = String(payload.keyHash || '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(keyHash)) {
        throw Object.assign(new Error('keyHash (sha256 hex of the pair key) required'), { status: 400 });
      }
      if (PUBLIC_QUOTA && publicUsed() >= PUBLIC_QUOTA) {
        throw Object.assign(new Error('public quota reached'), { status: 429 });
      }
      let id;
      do { id = `p-${crypto.randomBytes(4).toString('hex')}`; } while (store.homes[id]);
      store.homes[id] = { keyHash, createdAt: new Date().toISOString(), public: true };
      // live map too (fresh from disk at boot — normally only in-memory here)
      if (!homes.has(id)) homes.set(id, { keyHash, main: null, pending: new Map(), listeners: new Set() });
      persist();
      console.log(`[hub] public register ${id} (from ${ip})`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, homeId: id, publicKey: store.publicKey, quota: PUBLIC_QUOTA, used: publicUsed() }));
    })().catch((e) => {
      res.writeHead(e.status || 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    });
    return;
  }

  if (u.pathname.startsWith('/admin/')) {
    // public: the ed25519 public key (verified identity of this hub)
    if (u.pathname === '/admin/pubkey') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, app: 'holai-hub', publicKey: store.publicKey }));
      return;
    }
    const authed = verifyAdminToken(String(req.headers.authorization || '').replace(/^HolaiAdmin\s+/i, ''));
    if (!authed) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'admin token required (hub-signed)' }));
      return;
    }
    if (!ipAllowed(ip, 'admin', MAX_ADMIN_PER_IP_MIN)) {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'too many admin requests' }));
      return;
    }

    (async () => {
      // register a home / set (rotate) its pair keyhash — admin-signed action
      if (u.pathname === '/admin/homes' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 65536) req.destroy(); });
        req.on('end', () => {
          let payload = {};
          try { payload = JSON.parse(body || '{}'); } catch {}
          const id = String(payload.homeId || crypto.randomBytes(4).toString('hex')).toLowerCase();
          if (!ID_OK.test(id) || !payload.key) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'homeId (a-z0-9-regex) and pair key required' }));
            return;
          }
          const isNew = !store.homes[id];
          const keyHash = sha256(String(payload.key));
          // legacy grace: the home may hand over the PREVIOUS pair key so
          // phones holding it (scanned long ago, away from the LAN) keep
          // tunnel access and can fetch the fresh code themselves
          const legacyKeys = (Array.isArray(payload.legacyKeys) ? payload.legacyKeys : [])
            .map((k) => sha256(String(k)))
            .filter((h) => h !== keyHash)
            .slice(-1); // at most the immediately-previous key stays alive
          store.homes[id] = {
            keyHash,
            legacy: legacyKeys,
            createdAt: store.homes[id]?.createdAt || new Date().toISOString(),
          };
          const live = homes.get(id);
          if (live) {
            live.keyHash = keyHash; // rotate: next attach must present the new key
            live.legacy = legacyKeys;
          } else {
            homes.set(id, { keyHash, legacy: legacyKeys, main: null, pending: new Map(), listeners: new Set() });
          }
          persist();
          console.log(`[hub] admin ${isNew ? 'registered' : 'rotated'} home ${id} (from ${ip})`);
          res.end(JSON.stringify({ ok: true, homeId: id, new: isNew }));
        });
        return;
      }
      // list homes (admin)
      if (u.pathname === '/admin/homes' && req.method === 'GET') {
        res.end(JSON.stringify({ ok: true, homes: Object.keys(store.homes) }));
        return;
      }
      // remove a home (admin) — revokes remote access for that instance
      const del = /^\/admin\/homes\/([\w-]+)$/.exec(u.pathname);
      if (del && req.method === 'DELETE') {
        delete store.homes[del[1]];
        homes.delete(del[1]); // live map too
        persist();
        console.log(`[hub] admin revoked home ${del[1]} (from ${ip})`);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unknown admin op' }));
    })().catch((e) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', app: 'holai-hub' }));
});

// ---------- websocket server ----------
// Pre-upgrade firewall: unknown homes / wrong keys / bad ids are rejected at
// the HTTP layer (clients see HTTP 401, they never get a socket) — this also
// closes the "connect free ids" spam vector without any close-frame races.
server.on('upgrade', (req, socket) => {
  const u = new URL('http://x' + req.url);
  const route = u.pathname;
  const homeId = String(u.searchParams.get('home') || '');
  const home = homes.get(homeId);
  let deny = route !== '/home-session' && route !== '/tunnel';
  deny ||= !ID_OK.test(homeId) || !home;
  if (!deny && route === '/tunnel') {
    const key = String(u.searchParams.get('key') || '');
    deny = !home.keyHash
      || !keyOk(home, key)
      || !(home.main && home.main.readyState === 1);
  }
  if (deny) {
    if (process.env.HUB_DEBUG) console.log(`[hub] upgrade refused: ${route} home=${homeId || '-'}`);
    const body = JSON.stringify({ ok: false, app: 'holai-hub', error: 'unauthorized / unknown home' });
    socket.write(`HTTP/1.1 401 Forbidden\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    socket.destroy();
    return;
  }
  // otherwise fall through to the WebSocketServer upgrade handler (which was
  // registered after ours, so ours runs first and must NOT consume `head`)
});

const wss = new WebSocketServer({ server, maxPayload: 8 * 1024 * 1024 });

wss.on('connection', (ws, req) => {
  const ip = ipOf(req);
  if (!ipAllowed(ip, 'ws', MAX_WS_PER_IP_MIN)) {
    console.log(`[hub] ws spike throttled from ${ip}`);
    ws.close(4429, 'rate limited');
    return;
  }
  const u = new URL('http://x' + req.url);
  const route = u.pathname;
  const q = u.searchParams;
  if (route !== '/home-session' && route !== '/tunnel') { ws.close(4404, 'unknown route'); return; }
  const homeId = String(q.get('home') || '');
  const key = String(q.get('key') || '');
  const tp = q.get('tp'); // set = tunnel socket dialed by the home, pair it
  if (!ID_OK.test(homeId)) { ws.close(4400, 'bad home id'); return; }
  let home = homes.get(homeId);
  if (!home) {
    // homes must be REGISTERED by a hub-admin action first — free id spam dies here
    ws.close(4402, 'unknown home (admin must register it)');
    return;
  }
  // heartbeat diagnostics: remember the socket's role, so a kill line can
  // name it (main/tunnel-dial/tunnel/listen) instead of just "a socket"
  const listen = q.get('listen') === '1';
  ws.__role = `${route}${listen ? '?listen=1' : ''}${tp ? '?tp' : ''} home=${homeId}`;
  console.log(`[hub] ${route} home=${homeId} tp=${tp ? 'yes' : '-'} from ${ip}`);

  if (tp !== null) {
    // 1:1 tunnel side dialed by the home — bind with the waiting client
    const client = home.pending.get(String(tp));
    if (!client) { ws.close(); return; }
    home.pending.delete(String(tp));
    if (client.readyState !== 1) { ws.close(); return; }
    pipe(ws, client);
    return;
  }

  if (route === '/tunnel') {
    // internet client: key must equal the home's (current or legacy) key,
    // home must be attached
    if (!home.keyHash || !keyOk(home, key)) { ws.close(4401, 'wrong key'); return; }
    if (!home.main || home.main.readyState !== 1) { ws.close(4500, 'home not connected'); return; }

    // listen mode: receive-only server→client push (chat/media/notify)
    if (q.get('listen') === '1') {
      if (home.listeners.size >= MAX_LISTENERS) { ws.close(4429, 'too many listeners'); return; }
      home.listeners.add(ws);
      ws.isAlive = true;
      ws.on('pong', () => { ws.isAlive = true; });
      try { ws.send(JSON.stringify({ c: 'listenOk', home: homeId })); } catch {}
      ws.on('close', () => home.listeners.delete(ws));
      return;
    }

    const fresh = crypto.randomBytes(4).toString('hex');
    home.pending.set(fresh, ws);
    // frames the client sends before the home's dial pairs up (helo!)
    // would be lost — the forwarders do not exist yet; buffer them
    ws.__buffered = [];
    ws.on('message', (m) => { if (!ws.__piped) ws.__buffered.push(m); });
    try { home.main.send(JSON.stringify({ c: 'tunnel', tp: fresh })); } catch {}
    return;
  }

  // main session (presence) — id is registered, key must match the CURRENT
  // registration exactly: the legacy grace is for phone tunnels only, a
  // legacy key must never let a client impersonate the home (rotation is an
  // ADMIN operation against /admin/homes, not a socket handshake, so a key
  // can never be swapped by whoever connects first).
  if (home.keyHash && sha256(key) !== home.keyHash) {
    console.log(`[hub] main-attach key mismatch for ${homeId} from ${ip}`);
    ws.close(4401, 'wrong key');
    return;
  }
  if (home.main && home.main.readyState === 1) {
    // one session per home: a second home instance steals it (reconnect storm —
    // two processes with the same pair key ping-pong forever, hence the loud log)
    try { home.main.send(JSON.stringify({ c: 'closed', why: 'replaced' })); } catch {}
    home.main.terminate();
    console.log(`[hub] main REPLACED: ${homeId} — a second same-key session attached (two cores running?)`);
  }
  home.main = ws;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  // push relay: the home's bus events arrive either as legacy
  // {"c":"push"} plaintext frames or — when the home has an ek from the QR —
  // as OPAQUE {"c":"enc"} envelopes; the hub relays them VERBATIM (hub-blind).
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.c !== 'push' && msg.c !== 'enc') return;
    const live = [...home.listeners].filter((l) => l.readyState === 1);
    console.log(`[hub] push ${msg.c} → ${live.length} listener(s)`);
    for (const l of live) {
      try { l.send(String(raw)); } catch {}
    }
  });

  ws.on('close', () => {
    if (home.main === ws) {
      console.log(`[hub] main session dropped: ${homeId}`);
      home.main = null;
      for (const client of home.pending.values()) {
        if (client.readyState === 1) client.close(4502, 'home disconnected');
      }
      home.pending.clear();
      // listeners have nothing to listen to without the home
      for (const l of home.listeners) {
        if (l.readyState === 1) { try { l.close(4502, 'home disconnected'); } catch {} }
      }
      home.listeners.clear();
    }
  });
});

/** Raw 1:1 pipe between a home dialed socket and an internet client socket. */
function pipe(homeTs, client) {
  // flush frames the client sent before this pairing (buffered since attach)
  client.__piped = true;
  const early = client.__buffered || [];
  client.__buffered = null;
  const closed = () => {
    try { homeTs.close(); } catch {}
    try { client.close(); } catch {}
  };
  // forward as TEXT always: the server-side ws 'message' event hands us a
  // Buffer, and `send(buffer)` would emit a BINARY frame — the Flutter client
  // crashes casting that to String and its tunnel never resolves
  homeTs.on('message', (m) => { if (client.readyState === 1) client.send(m.toString()); });
  client.on('message', (m) => {
    if (process.env.HUB_DEBUG) console.log(`[hub] pipe client→home ${m.length}B`);
    if (homeTs.readyState === 1) homeTs.send(m.toString());
  });
  for (const m of early) {
    if (homeTs.readyState === 1) { try { homeTs.send(m.toString()); } catch {} }
  }
  client.on('close', closed);
  homeTs.on('close', closed);
}

/** Heartbeat: drop dead sockets (mobile clients losing signal). */
const interval = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) {
      console.log(`[hub] heartbeat killed (${ws.__role || 'unknown socket'}) — no pong in 30 s`);
      ws.terminate();
      return;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  });
}, 30000);
interval.unref();

server.listen(PORT, () => {
  console.log(`[holai-hub] listening on :${PORT} — GET /health (public), WS /home-session + WS /tunnel, /admin/* (hub-signed token)`);
});
