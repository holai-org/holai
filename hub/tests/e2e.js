const path = require('path');
/* e2e for hub persistence + hub-signed admin pairing + push + E2E frames
fresh hub (empty data dir) · home core:8090 expected running */
process.env.NODE_PATH = (path.join(__dirname, '..', '..', 'server', 'node_modules'));
require('module').Module._initPaths();
const crypto = require('crypto');
const fs = require('fs');
const { spawn } = require('child_process');
const WebSocket = require('ws');

process.on('unhandledRejection', (e) => { console.error('UNHANDLED:', e?.stack || e); process.exit(9); });
process.on('uncaughtException', (e) => { console.error('UNCAUGHT:', e?.stack || e); process.exit(8); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const coreBase = 'http://localhost:8090/api/v1';
const HUB_DIR = path.join(__dirname, '..');
const HUB_DATA = `${HUB_DIR}/data`;
const readHubJson = () => JSON.parse(fs.readFileSync(`${HUB_DATA}/hub.json`, 'utf8'));

let hub;
function startHub() {
  hub = spawn('node', ['server.js'], {
    cwd: HUB_DIR,
    env: {
      ...process.env, HUB_DATA, NODE_PATH: (path.join(__dirname, '..', '..', 'server', 'node_modules')),
      // public mode on for the self-service section (§10): tiny quota so the
      // cap + revoke-frees-slot paths both trigger, generous per-IP budget
      HUB_PUBLIC: '1', HUB_PUBLIC_QUOTA: '3', HUB_PUBLIC_REG_PER_IP_HR: '10',
    },
    stdio: 'inherit',  // hub's own [hub] logs interleave with ours, timestamped
  });
}

async function waitHealth(timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const r = await fetch('http://localhost:8091/health');
      const j = await r.json();
      if (j.ok) return j;
    } catch {}
    await sleep(300);
  }
  throw new Error('hub did not come up');
}

const sleep2 = sleep;
async function coreStatus(token, tries = 20, gap = 500) {
  for (let i = 0; i < tries; i += 1) {
    const s = await core('/relay/status', 'GET', null, token);
    if (s.connected) return s;
    await sleep(gap);
  }
  throw new Error('home session not attached (poll timeout)');
}
const sleep3 = sleep;

async function core(path, method = 'GET', body, token) {
  const res = await fetch(coreBase + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ...json };
}

/** Try to open a client tunnel with given home+key; resolves with {ok, code|ws}. */
function tryTunnel(homeId, key, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:8091/tunnel?home=${encodeURIComponent(homeId)}&key=${encodeURIComponent(key)}`);
    const done = (r, close = true) => { if (close) { try { ws.close(); } catch {} } resolve(r); };
    ws.on('open', () => done({ ok: true, ws }, false));
    ws.on('close', (code, reason) => done({ ok: false, code, reason: String(reason) }));
    // handshake refusal (HTTP 401/upgrade blocked) → 'unexpected-response'
    ws.on('unexpected-response', (req, res) => done({ ok: false, code: res.statusCode, reason: 'handshake refused' }));
    ws.on('error', (e) => done({ ok: false, reason: e.message || 'error' }));
    setTimeout(() => done({ ok: false, reason: 'timeout' }), timeoutMs);
  });
}

(async () => {
  // ---- 0. fresh hub, fresh core state ----
  fs.rmSync(HUB_DATA, { recursive: true, force: true });
  // wipe the home core's leftover remote-access state (fresh pairing story)
  const settingsPath = path.join(__dirname, '..', '..', 'server', 'data', 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  settings.remoteAccess = {};
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  startHub();
  await waitHealth(12000);
  const loaded = readHubJson();
  if (!loaded.publicKey || !loaded.adminToken) throw new Error('hub.json missing credentials');

  // ---- 1. admin: store hub credentials on the home core ----
  const login = await core('/auth/login', 'POST', { username: 'admin', password: 'admin' });
  const H = login.token;
  const cfg = await core('/relay/config', 'PUT', {
    hubUrl: 'http://localhost:8091',
    hubPubKey: loaded.publicKey,
    adminToken: loaded.adminToken,
  }, H);
  if (!cfg.canPair) throw new Error('credentials not stored: ' + JSON.stringify(cfg));
  console.log('1. hub credentials stored on the home, canPair=true ✓');

  // ---- 2. admin: register/obtain the pair key at the hub (hub-signed) ----
  const pair = await core('/relay/pair', 'POST', {}, H);
  if (!pair.homeId || !pair.key) throw new Error('pair failed: ' + JSON.stringify(pair));
  console.log(`2. registered: homeId=${pair.homeId} pairKey=${pair.key.slice(0, 4)}… enabled=${pair.enabled} ✓`);

  // ---- 3. attach + verification (poll generously) ----
  const st = await coreStatus(H);
  console.log('3. home attached to hub ✓');

  // negative tests: unknown home id + wrong key
  const unknown = await tryTunnel('nonexistent-home', 'x');
  if (unknown.ok) throw new Error('unknown home should be rejected');
  if (unknown.code !== 401 && unknown.code !== 4402) throw new Error(`unknown home code ${unknown.code} — expected 401/4402`);
  console.log('4a. unknown home id rejected 4402 ✓');
  const wrong = await tryTunnel(st.homeId, 'wrong-key');
  if (wrong.ok || (wrong.code !== 401 && wrong.code !== 4401)) throw new Error(`wrong key should be 401/4401, got ${JSON.stringify(wrong)}`);
  console.log('4b. wrong pair key rejected 4401 ✓');

  // ---- 5. real tunnel: /api/v1/health through the relay ----
  const good = await tryTunnel(st.homeId, st.key);
  if (!good.ok) throw new Error('legit tunnel rejected: ' + JSON.stringify(good));
  console.log(`5a. legit tunnel open (state=${good.ws.readyState})`);
  const token = login.token;
  good.ws.send(JSON.stringify({ c: 'hReq', id: 7, method: 'GET', path: '/health', headers: {}, body: '' }));
  await sleep(300);
  console.log(`5b. after send, client state=${good.ws.readyState}`);
  good.ws.send(JSON.stringify({ c: 'hReq', id: 7, method: 'GET', path: '/health', headers: {}, body: '' }));
  const hRes = await new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('no hRes')), 8000);
    good.ws.on('message', (m) => { clearTimeout(to); res(JSON.parse(String(m))); });
  });
  const payload = JSON.parse(Buffer.from(hRes.body, 'base64'));
  if (payload.status !== 'ok' || payload.app !== 'holai-core') throw new Error('bad tunneled payload');
  console.log('5. tunneled GET /health → 200, app=holai-core ✓');
  good.ws.close();

  // ---- 6. hub restart: persistence of homes/keys; home auto-reconnects ----
  hub.kill('SIGTERM');
  await sleep(600);
  const persisted = readHubJson();
  if (!persisted.homes[st.homeId]) throw new Error('home NOT persisted in hub.json');
  startHub();
  await waitHealth(8000);
  const st2 = await coreStatus(H);
  console.log('6. hub restarted → session persisted (hub.json) + home auto-re-attached ✓');

  // ---- 7. rotate at the hub via admin token: legacy grace + fresh primary ----
  const rot = await core('/relay/pair', 'POST', { rotate: true }, H);
  if (rot.key === st.key) throw new Error('rotate produced the same key');
  // legacy grace: a phone holding the PREVIOUS code (months away from the
  // home LAN) still opens the tunnel and can fetch the fresh code itself
  const legacyKey = await tryTunnel(st.homeId, st.key);
  if (!legacyKey.ok) throw new Error(`previous key rejected after rotate (legacy grace broken): ${JSON.stringify(legacyKey)}`);
  legacyKey.ws.close();
  const newKey = await tryTunnel(st.homeId, rot.key);
  if (!newKey.ok) throw new Error('new key rejected after rotate');
  newKey.ws.close();
  console.log('7. rotated pair key: previous key accepted (legacy grace), new key works ✓');

  // ---- 7b. revoke = hard cut: legacy key dies, ek regenerates ----
  const codeBefore = (await core('/relay/status', 'GET', null, H)).code;
  const ekBefore = String(codeBefore || '').match(/ek=([^&]+)/)?.[1];
  const rev = await core('/relay/pair', 'POST', { rotate: true, revoke: true }, H);
  if (!rev.key || rev.key === rot.key) throw new Error('revoke must mint a fresh pair key');
  const revokedOld = await tryTunnel(st.homeId, st.key);
  if (revokedOld.ok) throw new Error('legacy key still accepted after revoke');
  const revokedPrev = await tryTunnel(st.homeId, rot.key);
  if (revokedPrev.ok) throw new Error('primary key still accepted after revoke');
  const codeAfter = (await core('/relay/status', 'GET', null, H)).code;
  const ekAfter = String(codeAfter || '').match(/ek=([^&]+)/)?.[1];
  if (!ekAfter || ekAfter === ekBefore) throw new Error('revoke must regenerate the E2E key');
  console.log('7b. revoked: both old keys rejected, ek regenerated ✓');
  await coreStatus(H); // revoke restarted the home session — wait for re-attach

  // ---- 8. push: server-initiated events reach a listening client ----
  // E2E frame codec — the same AES-256-GCM the Flutter client runs;
  // ek right out of the FRESH connection code (revoke regenerates ek,
  // rotate keeps it stable so scan-once phones keep decrypting).
  const stNow = await core('/relay/status', 'GET', null, H);
  const codecSource = stNow.code;
  const ekRaw = String(codecSource || '').match(/ek=([^&]+)/)?.[1] || '';
  if (!ekRaw) throw new Error('connection code without ek — dashboard QR must carry it');
  const e2eKey = Buffer.from(decodeURIComponent(ekRaw), 'base64url');
  if (e2eKey.length !== 32) throw new Error('bad ek length');
  const encOf = (obj) => {
    const n = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', e2eKey, n);
    const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final(), c.getAuthTag()]);
    return JSON.stringify({ c: 'enc', v: 1, n: n.toString('base64url'), ct: ct.toString('base64url') });
  };
  const decOf = (msg) => {
    const ct = Buffer.from(msg.ct, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', e2eKey, Buffer.from(msg.n, 'base64url'));
    d.setAuthTag(ct.subarray(ct.length - 16));
    return JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8'));
  };

  // ---- 8. push: server-initiated events reach a listening client ----
  const listen = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:8091/tunnel?home=${encodeURIComponent(st.homeId)}&key=${encodeURIComponent(rev.key)}&listen=1`);
    const finish = (r) => { resolve(r); };
    ws.on('open', () => finish({ ok: true, ws }));
    ws.on('unexpected-response', (req, res) => finish({ ok: false, code: res.statusCode }));
    ws.on('error', (e) => finish({ ok: false, reason: e.message }));
    setTimeout(() => finish({ ok: false, reason: 'timeout' }), 5000);
  });
  if (!listen.ok) throw new Error('listen tunnel rejected: ' + JSON.stringify(listen));
  const waitPush = (timeoutMs) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error(`no push after ${timeoutMs}ms`)), timeoutMs);
    listen.ws.on('message', (m) => {
      const f = JSON.parse(String(m));
      if (f.c === 'enc' || f.c === 'push') console.log('  [listen] frame:', String(m).slice(0, 90));
      let frame = f;
      if (f.c === 'enc') frame = decOf(f); // pushes are E2E encrypted
      if (frame.c === 'push') { clearTimeout(to); res(frame.event); }
    });
  });
  const ntf = await core('/notify', 'POST', { title: 'Doorbell', body: 'Someone is at the door' }, H);
  if (ntf.status !== 200) throw new Error('notify call failed: ' + JSON.stringify(ntf));
  const ev = await waitPush(6000);
  if (ev.type !== 'notify' || ev.title !== 'Doorbell') throw new Error('bad push: ' + JSON.stringify(ev));
  console.log('8a. /notify through the hub push channel → client got the event ✓');
  const ch = await core('/chat', 'POST', { text: 'hello push' }, H);
  if (ch.status !== 200) throw new Error('chat failed: ' + JSON.stringify(ch));
  const ev2 = await waitPush(15000);
  if (ev2.type !== 'chat' || ev2.transcript !== 'hello push') throw new Error('bad chat push: ' + JSON.stringify(ev2));
  console.log('8b. chat event push (reply="' + (ev2.reply || '').slice(0, 24) + '…", audioId=' + (ev2.audioId ? 'yes' : 'no') + ') ✓');
  listen.ws.close();

  // ---- 9. end-to-end encryption: the hub must NOT read payloads ----
  // The e2e emulates exactly what the Flutter client does: helo announce, then
  // every frame inside an enc envelope (hReq + hRes), readable ONLY with the ek.
  const waitFor = async (fn, ms = 3000) => {
    const until = Date.now() + ms;
    while (!fn()) {
      if (Date.now() > until) return false;
      await sleep(100);
    }
    return true;
  };
  const eT = await tryTunnel(st.homeId, rev.key);
  if (!eT.ok) throw new Error('e2e request tunnel rejected');
  let heloOk = false, hResInner = null;
  eT.ws.on('message', (m) => {
    const f = JSON.parse(String(m));
    if (f.c === 'ok' && f.enc) heloOk = true;
    if (f.c === 'enc') hResInner = decOf(f);
  });
  eT.ws.send(JSON.stringify({ c: 'helo', enc: 1 }));
  if (!await waitFor(() => heloOk)) throw new Error('home did not confirm enc support');
  eT.ws.send(encOf({ c: 'hReq', id: 11, method: 'GET', path: '/health', headers: {}, body: '' }));
  if (!await waitFor(() => hResInner)) throw new Error('e2e hRes missing');
  if (hResInner.status !== 200) throw new Error('e2e hRes broken: ' + JSON.stringify(hResInner));
  const hBody = JSON.parse(Buffer.from(hResInner.body, 'base64'));
  if (hBody.app !== 'holai-core') throw new Error('e2e payload mismatch');
  console.log('9a. encrypted hReq/hRes over a PLAIN ws:// hub — readable only with the QR ek ✓');
  eT.ws.close();

  // encrypted pushes to a listening client
  const lT = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:8091/tunnel?home=${encodeURIComponent(st.homeId)}&key=${encodeURIComponent(rev.key)}&listen=1`);
    ws.on('open', () => resolve({ ok: true, ws }));
    ws.on('unexpected-response', (req, res) => resolve({ ok: false, code: res.statusCode }));
    ws.on('error', (e) => resolve({ ok: false, reason: e.message }));
    setTimeout(() => resolve({ ok: false, reason: 'timeout' }), 5000);
  });
  if (!lT.ok) throw new Error('e2e listen tunnel rejected');
  let evOk = null;
  lT.ws.on('message', (m) => {
    const f = JSON.parse(String(m));
    if (f.c === 'enc') {
      const inner = decOf(f);
      if (inner.c === 'push') evOk = inner.event;
    }
  });
  await core('/notify', 'POST', { title: 'GUARD', body: 'encrypted push' }, H);
  await sleep(700);
  if (!evOk || evOk.type !== 'notify' || evOk.title !== 'GUARD') {
    throw new Error('e2e push broken: ' + JSON.stringify(evOk));
  }
  console.log('9b. push events arrive AES-256-GCM encrypted, client decrypts with the QR ek ✓');
  lT.ws.close();

  // ---- 10. public mode: self-service registration (no admin token) ----
  const gson = async (path, opts = {}) => {
    const res = await fetch(`http://localhost:8091${path}`, opts);
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  };
  const info0 = await gson('/public/info');
  if (info0.public !== true || info0.used !== 0 || info0.quota !== 3) throw new Error('public/info wrong: ' + JSON.stringify(info0));
  console.log('10a. /public/info: public mode on, used=0/3 ✓');
  const regOf = (key) => gson('/public/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ keyHash: crypto.createHash('sha256').update(key).digest('hex') }),
  });
  const r1 = await regOf('pubtest-key-1');
  if (!r1.ok || !String(r1.homeId).startsWith('p-') || r1.publicKey !== loaded.publicKey) throw new Error('public register broken: ' + JSON.stringify(r1));
  console.log(`10b. public register: ${r1.homeId} (key stays client-side — only the sha256 was sent) ✓`);
  await regOf('pubtest-key-2');
  const r2 = await regOf('pubtest-key-3-nothing-wrong');
  if (!r2.ok) throw new Error('third public register failed: ' + JSON.stringify(r2));
  const full = await regOf('pubtest-key-4');
  if (full.status !== 429 || !/quota/.test(full.error || '')) throw new Error('quota not enforced: ' + JSON.stringify(full));
  console.log('10c. quota reached → 429 "public quota reached" ✓');
  const bad = await gson('/public/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keyHash: 'nope' }) });
  if (bad.status !== 400 && bad.status !== 429) throw new Error('bad keyHash not rejected: ' + JSON.stringify(bad));
  // admin revoke frees a slot: the home request cycle (bucket has room, cap 10/hr)
  const del = await fetch(`http://localhost:8091/admin/homes/${r2.homeId}`, {
    method: 'DELETE',
    headers: { authorization: `HolaiAdmin ${loaded.adminToken}` },
  }).then(async (res) => ({ status: res.status, ...(await res.json().catch(() => ({}))) }));
  if (del.status !== 200) throw new Error('admin revoke of a public home failed: ' + JSON.stringify(del));
  const freed = await regOf('pubtest-key-4');
  if (!freed.ok) throw new Error('slot not freed after revoke: ' + JSON.stringify(freed));
  const info1 = await gson('/public/info');
  if (info1.used !== 3) throw new Error('used count wrong after revoke+re-register: ' + JSON.stringify(info1));
  console.log(`10d. admin revoke frees the slot → re-register ok (used=${info1.used}/3) ✓`);

  console.log('\nALL HUB PERSISTENCE + SECURITY + PUSH + E2E TESTS PASSED');
  hub.kill('SIGTERM');
  process.exit(0);
})().catch((e) => {
  console.error('FAIL:', e.stack || e.message);
  if (hub) hub.kill('SIGTERM');
  process.exit(1);
});
