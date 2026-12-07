const crypto = require('crypto');
const WebSocket = require('ws');

/**
 * Remote access client: the home core's *outbound* persistent
 * session to the hub — the rendezvous attach. Nothing inbound
 * is opened; the NAT/router needs no rule. When the hub signals a tunnel
 * request (`{"c":"tunnel","tp":…}`), a second socket is dialed and 1:1-piped
 * with the internet client; request frames are replayed against
 * http://127.0.0.1:<port>/api/v1 so JWT/roles/scopes/audit are enforced
 * exactly like for LAN calls.
 */
class HubSession {
  constructor({ settingsStore, port, log = console }) {
    this.settingsStore = settingsStore;
    this.port = port;
    this.log = log;
    this.ws = null;          // main session
    this.dials = new Set();  // per-client tunnel sockets
    this.retry = 0;
    this.timer = null;
    this.pingTimer = null;
  }

  config() {
    const ra = this.settingsStore.get('remoteAccess') || {};
    return {
      enabled: ra.enabled === true,
      hubUrl: String(ra.hubUrl || ''),
      homeId: String(ra.homeId || ''),
      key: String(ra.key || ''),
      // hub-signed admin credential + the pasted hub public key: with
      // this the home can register itself and rotate its pair key at the hub
      adminToken: String(ra.adminToken || ''),
      hubPubKey: String(ra.hubPubKey || '').trim(),
      // registered through a public (hosted) hub's self-service endpoint
      // instead of an admin token — no rotation via token available
      publicMode: ra.publicMode === true,
      // E2E encryption key: lives only in the QR/connection code,
      // NEVER at the hub — AES-256-GCM key for hReq/hRes + push frames
      ek: String(ra.ek || ''),
    };
  }

  status() {
    const c = this.config();
    return {
      enabled: c.enabled && !!c.hubUrl && !!c.key,
      connected: !!(this.ws && this.ws.readyState === WebSocket.OPEN),
      homeId: c.homeId,
      hubUrl: c.hubUrl,
      key: c.key,
      canPair: !!(c.hubPubKey && (c.adminToken || c.publicMode)),
      mode: c.publicMode ? 'public' : (c.adminToken ? 'admin' : ''),
      activeTunnels: this.dials.size,
    };
  }

  connectionCode() {
    const c = this.config();
    const key = c.key;
    if (!c.hubUrl || !c.homeId || !key) return null;
    let code = `holai://connect?hub=${encodeURIComponent(c.hubUrl)}&home=${encodeURIComponent(c.homeId)}&key=${encodeURIComponent(key)}`;
    if (c.ek) code += `&ek=${encodeURIComponent(c.ek)}`; // E2E AES key — hub-blind
    return code;
  }

  /** Verifies the pasted hub public key against the credential it just minted. */
  _verifyAdmin(token, pub64send) {
    const pub = crypto.createPublicKey({
      key: Buffer.from(pub64send, 'base64'), type: 'spki', format: 'der',
    });
    const m = /^v1:([0-9a-f]{16,64}):([A-Za-z0-9_-]+)$/.exec(String(token || ''));
    if (!m) return false;
    try {
      return crypto.verify(null, Buffer.from('holai-admin/' + m[1]), pub, Buffer.from(m[2], 'base64url'));
    } catch {
      return false;
    }
  }

  /**
   * Remote-access pairing (GET/ROTATE the home's pair key on the hub) — needs
   * once-on-the-machine setup: the hub's public key + its admin token, both
   * pasted into the dashboard from the hub console / hub.json.
   * Step 1: fetch the hub's public key and PIN-compare with the stored one
   *         (declines a hub swap/typosquat before anything is sent).
   * Step 2: register/rotate (POST /admin/homes with the Bearer admin token);
   *         the generated pair key never leaves the pairing body over TLS.
   */
  async pair({ rotate = false, revoke = false } = {}) {
    const c = this.config();
    if (!c.hubUrl) throw Object.assign(new Error('hub URL required'), { status: 400 });
    if (!c.hubPubKey && !c.adminToken) {
      throw Object.assign(new Error('paste the hub public key + admin token first (from the hub console)'), { status: 400 });
    }

    // 1) pin the hub identity against its public key
    const base = String(c.hubUrl).replace(/\/+$/, '');
    if (c.hubPubKey) {
      let live = null;
      try {
        const res = await fetch(`${base}/admin/pubkey`, { signal: AbortSignal.timeout(10000) });
        live = (await res.json()).publicKey || null;
      } catch { /* below */ }
      if (live && live !== c.hubPubKey) {
        throw Object.assign(new Error('the hub public key changed — refusing to pair (check the pasted key / hub integrity)'), { status: 403 });
      }
      if (live === null) {
        // fetch failed (offline hub / TLS) — still verify locally, stay safe
        this.log.log('[hub] /admin/pubkey unreachable — relying on the stored key');
      }
    }
    if (c.adminToken && !this._verifyAdmin(c.adminToken, c.hubPubKey)) {
      throw Object.assign(new Error('admin token does not validate against the hub public key — refuse to pair'), { status: 403 });
    }

    // 2) create or rotate on the hub (admin-signed)
    // rotate=true, or no key stored yet (first pairing) — generate pair key;
    // Rotation semantics (scan-once phones, docs/hub.md): the pair key
    // rotates, but the PREVIOUS key stays alive at the hub as a legacy key —
    // a phone that scanned the old code (possibly months away from the home
    // LAN) can still open the tunnel and fetch the fresh code itself. The
    // E2E key `ek` stays STABLE across rotations: regenerating it would
    // orphan exactly those phones mid-recovery. A hard cut (stolen phone,
    // "revoke") = rotate with revoke=true: no legacy key, fresh ek — every
    // old code stops working and phones must rescan / visit the LAN.
    const oldKey = c.key;
    const key = rotate || !c.key ? crypto.randomBytes(12).toString('base64url') : c.key;
    const ek = !c.ek || revoke ? crypto.randomBytes(32).toString('base64url') : c.ek;
    const homeId = c.homeId || crypto.randomBytes(4).toString('hex');
    const body = { homeId, key };
    if (rotate && !revoke && oldKey && oldKey !== key) body.legacyKeys = [oldKey];
    const res = await fetch(`${base}/admin/homes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `HolaiAdmin ${c.adminToken}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) {
      throw Object.assign(new Error(out.error ? `hub: ${out.error}` : `hub admin call failed (HTTP ${res.status})`), { status: res.status === 401 ? 403 : 502 });
    }
    this.settingsStore.set('remoteAccess', { ...this.settingsStore.get('remoteAccess'), homeId: out.homeId || homeId, key, ek, enabled: true });
    this.log.log(`[hub] home registered/rotated: ${out.homeId || homeId} (${out.new ? 'new' : 'rotate'})`);
    this.restart();
    return this.status();
  }

  /**
   * Public-hub pairing — self-service attach to a HOSTED hub without any
   * admin token: the user pastes only the hub URL in the dashboard
   * ("public mode", quota-metered plus per-IP rate limited on the hub).
   * Everything secret (pair key + ek) is generated HERE and never
   * transmitted; the hub receives just the sha256 hex to register the
   * home id it assigns back, together with its ed25519 public key
   * (identity pinning as in the admin flow). Idempotent: an existing
   * public registration re-returns the live QR without touching the hub.
   */
  async pairPublic() {
    const c = this.config();
    if (!c.hubUrl) throw Object.assign(new Error('hub URL required'), { status: 400 });
    if (c.homeId && c.key && !c.publicMode && c.adminToken) {
      throw Object.assign(new Error('already paired with admin credentials — use those (rotate) instead'), { status: 409 });
    }
    if (c.publicMode && c.homeId && c.key) {
      // already registered at this hub — a hit on Register just re-shows the QR
      this.restart();
      return this.status();
    }
    const base = String(c.hubUrl).replace(/\/+$/, '');
    const httpBase = base.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:'); // admin plane is plain HTTP(S)
    const key = crypto.randomBytes(12).toString('base64url');
    const ek = crypto.randomBytes(32).toString('base64url');
    const keyHash = crypto.createHash('sha256').update(key).digest('hex');
    let out;
    try {
      const res = await fetch(`${httpBase}/public/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keyHash }),
        signal: AbortSignal.timeout(15000),
      });
      out = await res.json().catch(() => ({}));
      if (!res.ok || !out.ok || !out.homeId) {
        throw Object.assign(new Error(out.error ? `hub: ${out.error}` : `hub public register failed (HTTP ${res.status})`), { status: res.status === 400 ? 400 : 502 });
      }
    } catch (err) {
      if (err.status) throw err;
      throw Object.assign(new Error(`hub unreachable: ${err.message}`), { status: 502 });
    }
    // pin the hub identity with the key it self-reported (over TLS this is
    // anchored; on plain ws:// IP it is advisory only)
    let pub = String(out.publicKey || '');
    try {
      crypto.createPublicKey({ key: Buffer.from(pub, 'base64'), type: 'spki', format: 'der' });
    } catch {
      throw Object.assign(new Error('hub sent an invalid public key — refusing'), { status: 502 });
    }
    this.settingsStore.set('remoteAccess', {
      ...this.settingsStore.get('remoteAccess'),
      homeId: out.homeId, key, ek, hubPubKey: pub, publicMode: true, enabled: true,
    });
    this.log.log(`[hub] public-mode registered: home ${out.homeId} (quota ${out.used}/${out.quota || '∞'})`);
    this.restart();
    return this.status();
  }

  /** Applies admin changes; (re)starts or stops the session as needed. */
  apply(patch = {}) {
    const ra = { ...(this.settingsStore.get('remoteAccess') || {}), ...patch };
    if (patch.hubUrl !== undefined) ra.hubUrl = String(patch.hubUrl || '').trim();
    if (patch.enabled !== undefined) ra.enabled = patch.enabled === true;
    if (patch.hubPubKey !== undefined) ra.hubPubKey = String(patch.hubPubKey || '').trim();
    if (patch.adminToken !== undefined) ra.adminToken = String(patch.adminToken || '').trim();
    // note: pair-key rotation is now an HUB admin action (`pair({rotate})`);
    delete ra.rotate;
    delete ra.pendingKey;
    this.settingsStore.set('remoteAccess', ra);
    this.restart();
    return this.status();
  }

  restart() {
    this.stopSocket();
    clearTimeout(this.timer);
    const c = this.config();
    if (!(c.enabled && c.hubUrl && c.key)) {
      this.log.log('[hub] remote access off');
      return;
    }
    if (!c.homeId) {
      // first enable: allocate the identity once, server-side
      const ra = { ...this.settingsStore.get('remoteAccess'), homeId: crypto.randomBytes(4).toString('hex') };
      this.settingsStore.set('remoteAccess', ra);
    }
    this.connect();
  }

  stop() {
    clearTimeout(this.timer);
    clearInterval(this.pingTimer);
    this.stopSocket();
  }

  stopSocket() {
    for (const d of this.dials) { try { d.close(); } catch {} }
    this.dials.clear();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.stopped = true; // deliberate close — the close handler must not retry
      try { old.close(); } catch {}
    }
  }

  connect() {
    const c = this.config();
    const base = String(c.hubUrl).replace(/\/+$/, '').replace(/^http/, 'ws');
    const params = new URLSearchParams({ home: c.homeId, key: c.key });
    const url = `${base}/home-session?${params}`;
    this.log.log(`[hub] connecting ${c.hubUrl} as home "${c.homeId}" …`);
    let ws;
    try {
      ws = new WebSocket(url, { handshakeTimeout: 15000 });
    } catch (err) {
      return this.scheduleRetry();
    }

    ws.on('open', () => {
      this.ws = ws;
      this.retry = 0;
      this.log.log('[hub] home session attached');
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ c: 'ping' })); } catch {}
        }
      }, 25000);
    });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.c === 'tunnel' && msg.tp) this.dialTunnel(msg.tp);
      // 'closed' (why=replaced) → the hub assigned this home to a newer
      // session; the close handler must not race-reconnect afterwards
      if (msg.c === 'closed') {
        // two same-key sessions exist — log loudly, the hub already says
        // "main REPLACED" on its side; check for a double-running core
        this.log.log('[hub] main replaced by a newer same-key session (two cores running?)');
        ws.replaced = true;
      }
    });

    ws.on('ping', () => {
      // the hub probes control frames every 30 s; the ws lib auto-pongs —
      // log if we DO NOT see them at all through the network path
      this.log.log('[hub] hub ping received (auto-pong)');
    });
    ws.on('error', (err) => this.log.log(`[hub] ws error: ${err.message}`));
    ws.on('close', (code, reason) => {
      this.log.log(`[hub] session closed: code=${code} reason=${String(reason || '')}`);
      clearInterval(this.pingTimer);
      if (this.ws === ws) this.ws = null;
      // a replaced / deliberately stopped session must not retry
      if (ws.skipped || ws.replaced || ws.stopped) return;
      // only reconnect if still enabled
      if (this.config().enabled) this.scheduleRetry();
    });
  }

  scheduleRetry() {
    if (this.retry > 12) this.retry = 12;
    const wait = Math.min(30000, 1000 * 2 ** this.retry++);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), wait);
  }

  /**
   * Server→client push: forwards a local event-bus event
   * through the hub to every listening client (LAN and remote look the same).
   * Small pointers only — oversized frames are dropped, never queued.
   */
  push(event) {
    const ws = this.ws;
    const up = ws && ws.readyState === WebSocket.OPEN;
    this.log.log(`[hub] push ${event.type ?? '?'} → ${up ? 'sent' : 'DROP (no open session)'}`);
    if (!up) return;
    try {
      const frame = JSON.stringify(this._encFrame({ c: 'push', event }));
      if (frame.length <= 64 * 1024) ws.send(frame);
    } catch { /* pushing is best-effort */ }
  }

  dialTunnel(tp) {
    const c = this.config();
    const base = String(c.hubUrl).replace(/\/+$/, '').replace(/^http/, 'ws');
    const url = `${base}/home-session?home=${encodeURIComponent(c.homeId)}&key=${encodeURIComponent(c.key)}&tp=${encodeURIComponent(tp)}`;
    let dial;
    try {
      dial = new WebSocket(url, { handshakeTimeout: 15000 });
    } catch {
      return;
    }
    this.dials.add(dial);
    dial.on('message', (raw) => this.handleFrame(dial, raw));
    dial.on('error', (err) => this.log.log(`[hub] dial error: ${err.message}`));
    dial.on('close', () => { this.dials.delete(dial); this.log.log('[hub] tunnel dial closed'); });
  }

  // ---------- E2E frame encryption ----------

  /** The 32-byte AES key from the QR `ek` — or null (no E2E possible). */
  _keyBuf() {
    const ek = this.config().ek;
    if (!ek) return null;
    try {
      const k = Buffer.from(ek, 'base64url');
      return k.length === 32 ? k : null;
    } catch {
      return null;
    }
  }

  /** Wraps a frame object as {"c":"enc","v":1,"n":iv,"ct":ct‖tag}. */
  _encFrame(obj) {
    const key = this._keyBuf();
    if (!key) return obj; // no ek configured → plaintext (LAN-style) behavior
    const n = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, n);
    const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final(), c.getAuthTag()]);
    return { c: 'enc', v: 1, n: n.toString('base64url'), ct: ct.toString('base64url') };
  }

  /** Unwraps an enc envelope (or passes plain frames through). */
  _decFrame(msg) {
    if (msg?.c !== 'enc') return msg;
    try {
      const ct = Buffer.from(String(msg.ct || ''), 'base64url');
      const d = crypto.createDecipheriv('aes-256-gcm', this._keyBuf(), Buffer.from(String(msg.n || ''), 'base64url'));
      const tag = ct.subarray(ct.length - 16);
      d.setAuthTag(tag);
      return JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8'));
    } catch {
      return null; // tampered / wrong key — drop
    }
  }

  /** hReq frame → local HTTP replay → hRes frame. */
  async handleFrame(dial, raw) {
    let req;
    try { req = JSON.parse(String(raw)); } catch { return; }
    if (req.c === 'helo') {
      // the client introduced itself: everything from now on on THIS
      // dial travels inside `enc` envelopes — if the home has an ek to use
      this.log.log(`[hub] helo on dial (enc=${!!req.enc}, ekReady=${!!this._keyBuf()})`);
      if (req.enc && this._keyBuf()) {
        dial.e2e = true;
        try { dial.send(JSON.stringify({ c: 'ok', enc: true })); } catch {}
      }
      return;
    }
    if (req.c === 'enc') {
      const inner = this._decFrame(req);
      if (!inner) {
        this.log.log('[hub] enc frame dropped (bad tag / wrong key)');
        return;
      }
      req = inner;
    } else if (dial.e2e && req.c !== 'ping') {
      // an e2e-flagged dial must not carry readable payloads (no downgrade)
      return;
    }
    if (req.c !== 'hReq') {
      if (req.c === 'pong') return;
      return;
    }
    this.log.log(`[hub] hReq#${req.id} ${req.method} ${req.path}`);
    const method = String(req.method || 'GET').toUpperCase();
    const path = String(req.path || '/').startsWith('/api/v1')
      ? String(req.path)
      : `/api/v1${req.path || ''}`;
    const headers = { ...(req.headers || {}) };
    delete headers.host; delete headers.connection; delete headers['content-length'];
    delete headers['accept-encoding'];

    let body;
    if (req.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      body = Buffer.from(String(req.body || ''), 'base64');
      if (body.length) headers['content-type'] = headers['content-type'] || 'application/json';
    }

    let status = 502, resBody = Buffer.alloc(0), out = { 'content-type': 'application/json' };
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}${path}`, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
        signal: AbortSignal.timeout(90 * 1000),
      });
      status = res.status;
      resBody = Buffer.from(await res.arrayBuffer());
      // copy safe response headers back
      out = {};
      for (const [k, v] of res.headers) {
        if (!['transfer-encoding', 'content-length', 'connection'].includes(k.toLowerCase())) out[k] = v;
      }
    } catch (err) {
      this.log.log(`[hub] replay failed: ${err.message}`);
      status = 502;
      resBody = Buffer.from(JSON.stringify({ error: `home replay failed: ${err.message}` }));
    }

    if (dial.readyState !== WebSocket.OPEN) {
      this.log.log('[hub] dial gone before hRes');
      return;
    }
    dial.send(JSON.stringify(dial.e2e
      ? this._encFrame({ c: 'hRes', id: req.id, status, headers: out, body: resBody.toString('base64') })
      : { c: 'hRes', id: req.id, status, headers: out, body: resBody.toString('base64') }));
    this.log.log(`[hub] hRes#${req.id} status=${status} bytes=${resBody.length}`);
  }
}

module.exports = { HubSession };
