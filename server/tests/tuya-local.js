// Tests for the tuya plugin's local LAN mode — fully offline against mock
// Tuya devices that speak the real wire protocol (3.3 / 3.4 / 3.5, plus the
// device22 "data unvalid" override) and a fake Tuya OpenAPI for the cloud
// fallback path.
'use strict';

const net = require('net');
const crypto = require('crypto');
const path = require('path');

const local = require('../plugins/tuya/local');
const { LocalDevice, frame55, frame55Reply, frame66, frame66Reply, ecbEnc, ecbDec, gcmDec, dpsOf, BCAST_KEY, CMD } = local;

let checks = { total: 0, failed: 0 };
function check(name, cond, extra) {
  checks.total += 1;
  if (!cond) {
    checks.failed += 1;
    console.error(`FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    console.log(`ok ${name}`);
  }
}

const KEY = 'testkey123456789'; // Tuya local keys are exactly 16 chars
const TIMEOUT = 900;

// ---------- mock device server ----------

/**
 * Speaks the Tuya local protocol like a real device.
 * opts: { version (3.3|3.4|3.5), key, dps (initial state), device22 (bool),
 *         id (devId used in echo validation, default ignored) }
 */
function mockDevice(opts) {
  const version = opts.version;
  const key = Buffer.from(opts.key || KEY, 'utf8');
  const state = { dps: { ...(opts.dps || { 1: true, 2: 500 }) }, applied: [] };
  let sessionKey = null;
  let seq = 100;
  const headerFor = (v) => Buffer.concat([Buffer.from(`3.${v}`, 'ascii'), Buffer.alloc(12)]);

  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 4) return;
        const is66 = buf.subarray(0, 4).compare(Buffer.from([0x00, 0x00, 0x66, 0x99])) === 0;
        const is55 = buf.subarray(0, 4).compare(Buffer.from([0x00, 0x00, 0x55, 0xaa])) === 0;
        if (!is55 && !is66) { buf = buf.subarray(1); continue; }
        const headLen = is66 ? 18 : 16;
        if (buf.length < headLen) return;
        const len = buf.readUInt32BE(is66 ? 14 : 12);
        const total = headLen + len + (is66 ? 4 : 0);
        if (buf.length < total) return;
        const cmd = buf.readUInt32BE(is66 ? 10 : 8);
        const frameSeq = buf.readUInt32BE(is66 ? 6 : 4);
        const frame = buf.subarray(0, total);
        buf = buf.subarray(total);

        let json = null;
        let wantStatus = false;
        if (is66) {
          // 3.5: frame decrypt with session key (handshake frames use the real key)
          const icKey = cmd === CMD.SESS_START || cmd === CMD.SESS_FINISH ? key : (sessionKey || key);
          const region = frame.subarray(headLen, headLen + len);
          try {
            const plain = gcmDec(icKey, region.subarray(0, 12), region.subarray(12, region.length - 16), region.subarray(region.length - 16), frame.subarray(4, 18));
            if (cmd === CMD.SESS_START) {
              const clientNonce = plain;
              const deviceNonce = crypto.randomBytes(16);
              const mac = crypto.createHmac('sha256', key).update(clientNonce).digest();
              socket.write(frame66Reply(frameSeq, CMD.SESS_RESP, Buffer.concat([deviceNonce, mac]), key));
              const c = crypto.createCipheriv('aes-128-gcm', key, clientNonce.subarray(0, 12));
              const ct = Buffer.concat([c.update(local.xorBuf(deviceNonce, clientNonce)), c.final()]);
              sessionKey = Buffer.concat([clientNonce.subarray(0, 12), ct, c.getAuthTag()]).subarray(12, 28);
              continue;
            }
            if (cmd === CMD.SESS_FINISH) continue;
            let body = plain;
            if (body[0] === 0x33 && body[1] === 0x2e) body = body.subarray(15); // version header
            json = JSON.parse(body.toString('utf8'));
            wantStatus = true;
          } catch (err) {
            socket.destroy();
            return;
          }
        } else {
          // 55AA
          const region = frame.subarray(headLen, headLen + len);
          const icLen = version === 3.4 ? 32 : 4;
          const payload = region.subarray(0, region.length - icLen - 4);
          let icKey = null;
          if (version === 3.4) icKey = cmd === CMD.SESS_START || cmd === CMD.SESS_FINISH ? key : (sessionKey || key);
          // verify integrity (be strict — mirrors the real device)
          const covered = frame.subarray(0, headLen + len - icLen - 4);
          const got = region.subarray(region.length - icLen - 4, region.length - 4);
          if (version === 3.4) {
            const want = crypto.createHmac('sha256', icKey).update(covered).digest();
            if (!got.equals(want)) { if (process.env.TL_DEBUG) console.error('mock: hmac mismatch on cmd', cmd); socket.destroy(); return; }
          } else {
            const want = Buffer.alloc(4);
            want.writeUInt32BE(local.crc32(covered) >>> 0);
            if (!got.equals(want)) { if (process.env.TL_DEBUG) console.error('mock: crc mismatch on cmd', cmd); socket.destroy(); return; }
          }
          // decrypt payload
          let plain = payload;
          if (version === 3.4) plain = ecbDec(icKey, payload);
          else if (version === 3.3) plain = ecbDec(key, payload);
          if (plain[0] === 0x33 && plain[1] === 0x2e) plain = plain.subarray(15); // version header
          if (cmd === CMD.SESS_START) {
            if (version !== 3.4) { socket.end(); return; }
            const clientNonce = plain;
            const deviceNonce = crypto.randomBytes(16);
            const mac = crypto.createHmac('sha256', key).update(clientNonce).digest();
            socket.write(frame55Reply(frameSeq, CMD.SESS_RESP, 0, ecbEnc(key, Buffer.concat([deviceNonce, mac])), key, true));
            const c = crypto.createCipheriv('aes-128-ecb', key, null);
            c.setAutoPadding(false);
            const x = Buffer.alloc(16);
            for (let i = 0; i < 16; i++) x[i] = deviceNonce[i] ^ clientNonce[i];
            sessionKey = c.update(x);
            continue;
          }
          if (cmd === CMD.SESS_FINISH) continue; // handshake complete, not a data frame
          try {
            json = JSON.parse(plain.toString('utf8'));
          } catch (err) {
            // "data unvalid"-style plain string payloads are sent as plain text json-less
            json = plain.toString('utf8');
          }
          wantStatus = true;
        }
        if (!wantStatus) continue;
        handle(cmd, json, frameSeq, socket);
      }
    });
  });

  function reply(socket, cmd, obj) {
    const s = ++seq;
    if (version === 3.5) {
      socket.write(frame66Reply(s, cmd, Buffer.concat([headerFor(5), Buffer.from(JSON.stringify(obj), 'utf8')]), sessionKey));
    } else if (version === 3.4) {
      socket.write(frame55Reply(s, cmd, 0, ecbEnc(sessionKey, Buffer.concat([headerFor(4), Buffer.from(JSON.stringify(obj), 'utf8')])), sessionKey, true));
    } else {
      socket.write(frame55Reply(s, cmd, 0, Buffer.concat([headerFor(3), ecbEnc(key, Buffer.from(JSON.stringify(obj), 'utf8'))]), key, false));
    }
  }

  function apply(dps) {
    const list = [];
    for (const [k, v] of Object.entries(dps || {})) {
      if (v !== null) { state.dps[k] = v; list.push([k, v]); }
    }
    if (list.length) state.applied.push(list);
  }

  function handle(cmd, json, frameSeq, socket) {
    if (version === 3.3 && device22Behavior(cmd, json, frameSeq, socket)) return;
    if (cmd === CMD.DP_QUERY || cmd === CMD.DP_QUERY_NEW) {
      reply(socket, cmd, { dps: state.dps });
    } else if (cmd === CMD.CONTROL) {
      apply(json.dps);
      reply(socket, cmd, { dps: state.dps });
    } else if (cmd === CMD.CONTROL_NEW) {
      if (json.data?.dps) apply(json.data.dps);
      else if (json.dps) {
        // device22-style: null-valued dps list = query; real values = control
        const vals = Object.values(json.dps);
        if (!vals.every((v) => v === null)) apply(json.dps);
      }
      reply(socket, cmd, { dps: state.dps });
    } else {
      socket.end(); // unknown command — real devices just hang up
    }
  }

  function device22Behavior(cmd, json, frameSeq, socket) {
    if (!opts.device22) return false;
    if (cmd === CMD.DP_QUERY) {
      socket.write(frame55Reply(++seq, cmd, 0, ecbEnc(key, Buffer.from('data unvalid', 'utf8')), key, false));
      return true;
    }
    if (cmd === CMD.CONTROL) {
      socket.write(frame55Reply(++seq, cmd, 0, ecbEnc(key, Buffer.from('data unvalid', 'utf8')), key, false));
      return true;
    }
    return false; // 0x0d goes through the normal path
  }

  return new Promise((resolve) => {
    server.listen(6668, '127.0.0.1', () => resolve({
      server,
      state,
      close: () => new Promise((r) => server.close(r)),
    }));
  });
}

// (no helpers needed — xorBuf is exported from local.js)

// ---------- codec checks ----------

function testCodecs() {
  check('crc32 known vector', local.crc32(Buffer.from('123456789')) === 0xcbf43926);
  const k = Buffer.from(KEY, 'utf8');
  const round = Buffer.from('{"dps":{"1":true}}');
  check('ecb roundtrip', ecbDec(k, ecbEnc(k, round)).equals(round));
  const hdr = Buffer.from('3.3', 'ascii');
  const padded = Buffer.concat([hdr, Buffer.alloc(12), round]);
  check('stripHeader 3.3', local.stripHeader(padded).equals(round));
  check('stripHeader passthrough', local.stripHeader(round).equals(round));
  const flat = local.dpsOf({ data: { dps: { 1: true } } });
  check('dpsOf data.dps unwrap', flat && flat['1'] === true);
  check('dpsOf direct', local.dpsOf({ dps: { 2: 5 } })['2'] === 5);
  // 55AA frame roundtrip through the client parser
  const c = new local.Conn('127.0.0.1', { timeoutMs: 50 });
  c.socket = { on() {}, off() {} };
  c.buf = frame55Reply(7, CMD.DP_QUERY, 0, round, k, false);
  const f = c.readFrame({ hmac: false });
  check('frame55Reply parses', f && f.cmd === CMD.DP_QUERY && f.retcode === 0 && f.payload.equals(round));
  // 3.4 reply parse (HMAC)
  const session = Buffer.from('sessionkey123456', 'utf8');
  c.buf = frame55Reply(8, CMD.DP_QUERY, 0, ecbEnc(session, Buffer.concat([Buffer.from('3.4', 'ascii'), Buffer.alloc(12), round])), session, true);
  const f34 = c.readFrame({ hmac: true, icKey: session });
  check('frame55Reply hmac parses', f34 && f34.retcode === 0 && f34.payload.equals(ecbEnc(session, Buffer.concat([Buffer.from('3.4', 'ascii'), Buffer.alloc(12), round]))));
  // 6699 reply parse (GCM)
  c.buf = frame66Reply(9, CMD.DP_QUERY, Buffer.concat([Buffer.from('3.5', 'ascii'), Buffer.alloc(12), round]), session);
  const f35 = c.readFrame({ gcm: true, icKey: session });
  check('frame66Reply parses + strips retcode', f35 && f35.retcode === 0 && f35.payload.equals(Buffer.concat([Buffer.from('3.5', 'ascii'), Buffer.alloc(12), round])));
  // discovery broadcast formats
  const bcastJson = Buffer.from(JSON.stringify({ ip: '192.168.1.50', gwId: 'dev-1' }), 'utf8');
  const b66 = frame66Reply(1, 0x25, bcastJson, BCAST_KEY);
  check('bcast 6699 GCM decrypt', JSON.stringify(local.decryptBcast(b66)) === JSON.stringify({ ip: '192.168.1.50', gwId: 'dev-1' }));
  check('bcast raw ECB decrypt', JSON.stringify(local.decryptBcast(ecbEnc(BCAST_KEY, bcastJson))) === JSON.stringify({ ip: '192.168.1.50', gwId: 'dev-1' }));
  check('bcast garbage → null', local.decryptBcast(Buffer.from('not a broadcast at all......')) === null);
}

// ---------- mapping checks ----------

function testMapping() {
  const spec = {
    functions: [
      { code: 'switch_led', dp_id: 1 },
      { code: 'brightness_value_v3', dp_id: 2 },
    ],
    status: [{ code: 'va_temperature', dp_id: 5 }],
  };
  const map = local.buildDpMapFromSpec(spec);
  check('dpMap from spec', map.switch_led === '1' && map.brightness_value_v3 === '2' && map.va_temperature === '5');
  const mapFiltered = local.buildDpMapFromSpec(spec, ['switch_led']);
  check('dpMap filtered', mapFiltered.switch_led === '1' && mapFiltered.brightness_value_v3 === undefined);
  const byValues = local.buildDpMapByValues({ switch_led: true, brightness_value_v3: 500 }, { 1: true, 2: 500 });
  check('dpMap by values (unique matches)', byValues.switch_led === '1' && byValues.brightness_value_v3 === '2');
  const amb = local.buildDpMapByValues({ switch_1: true, switch_2: true }, { 1: true, 2: true });
  check('dpMap ambiguous skipped', amb.switch_1 === undefined && amb.switch_2 === undefined);
  check('dpMap type mismatch skipped', local.buildDpMapByValues({ counter: 5 }, { 1: true, 2: true }).counter === undefined);
}

// ---------- live-protocol checks against the mocks ----------

async function testDevice(version, opts = {}) {
  const mock = await mockDevice({ version, key: KEY, ...opts });
  try {
    const d = new LocalDevice({ id: 'dev-x', ip: '127.0.0.1', key: KEY, version, timeoutMs: TIMEOUT });
    let dps = await d.statusOnce();
    check(`v${version} status`, dps && dps['1'] === true && dps['2'] === 500, JSON.stringify(dps));
    await d.setOnce({ 1: false });
    check(`v${version} control applied`, mock.state.dps['1'] === false, JSON.stringify(mock.state));
    dps = await d.statusOnce();
    check(`v${version} status reflects control`, dps['1'] === false);
    return mock;
  } finally {
    await mock.close();
  }
}

async function testDevice22() {
  const mock = await mockDevice({ version: 3.3, key: KEY, device22: true });
  try {
    const d = new LocalDevice({ id: 'dev-x', ip: '127.0.0.1', key: KEY, version: 3.3, timeoutMs: TIMEOUT });
    const dps = await d.statusOnce();
    check('device22 status via 0x0d', dps && dps['1'] === true, JSON.stringify(dps));
    await d.setOnce({ 1: false });
    check('device22 control via 0x0d', mock.state.dps['1'] === false, JSON.stringify(mock.state));
  } finally {
    await mock.close();
  }
}

async function testProbe() {
  for (const version of [3.3, 3.4, 3.5]) {
    const mock = await mockDevice({ version, key: KEY });
    try {
      const r = await local.probeVersion('127.0.0.1', KEY, { timeoutMs: TIMEOUT });
      check(`probeVersion detects 3.${String(version).slice(-1)}`, r.version === version, `got ${r.version}`);
    } finally {
      await mock.close();
    }
  }
  // wrong key → no version matches
  const mock = await mockDevice({ version: 3.4, key: KEY });
  try {
    let threw = false;
    try { await local.probeVersion('127.0.0.1', 'wrongkey123456789', { timeoutMs: TIMEOUT }); } catch { threw = true; }
    check('probeVersion rejects wrong key', threw);
  } finally {
    await mock.close();
  }
}

// ---------- fake Tuya OpenAPI (cloud fallback) ----------

const cloudDevices = [
  {
    id: 'dev-lan', name: 'Hall plug', category: 'cz', online: true, local_key: KEY,
    status: [{ code: 'switch', value: true }],
    functions: [{ code: 'switch', type: 'Boolean', values: '{}' }],
  },
];

function fakeCloud() {
  const state = { commands: [] };
  const server = require('http').createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const ok = (payload) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: true, t: Date.now(), result: payload })); };
      if (url.pathname === '/v1.0/token') return ok({ access_token: 'tk', expire_time: 3600, refresh_token: 'rf' });
      if (url.pathname === '/v1.0/users/uid123/devices') return ok(cloudDevices);
      if (url.pathname === '/v1.0/users/uid123/homes') return ok([{ home_id: 'h1' }]);
      if (/^\/v1\.0\/devices\/[^/]+\/commands$/.test(url.pathname)) {
        state.commands.push(JSON.parse(body));
        return ok(true);
      }
      if (/^\/v1\.0\/devices\/[^/]+\/status$/.test(url.pathname)) return ok(cloudDevices[0].status);
      if (/^\/v1\.1\/devices\/[^/]+\/specifications$/.test(url.pathname)) {
        return ok({
          functions: [{ code: 'switch', dp_id: 1, type: 'Boolean', values: '{}' }],
          status: [{ code: 'switch', dp_id: 1 }],
        });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, code: 9999, msg: `no fake route ${url.pathname}` }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }));
  });
}

// ---------- plugin-level checks (local-first control + toggle routes) ----------

async function testPlugin() {
  const plugin = require('../plugins/tuya');
  const cloud = await fakeCloud();
  const stores = {};
  const ctx = {
    plugin: 'tuya',
    dataDir: '/tmp/tuya-local-unused',
    env: {},
    logger: { log() {}, info() {}, warn() {}, error() {} },
    publish() {},
    sqlStore: (sub) => {
      if (!stores[sub]) stores[sub] = { data: {}, get(k, f) { return this.data[k] ?? f; }, set(k, v) { this.data[k] = v; } };
      return stores[sub];
    },
  };
  ctx.sqlStore('config').set('data', { accessId: 'id', accessSecret: 'sec', uid: 'uid123', baseUrl: cloud.url });
  const res = () => {
    const r = { _s: 200, body: undefined, status(c) { this._s = c; return this; }, json(b) { this.body = b; return this; } };
    return r;
  };
  const admin = { user: { id: 1, username: 'admin', role: 'admin', scopes: [] }, params: {}, body: {}, query: {} };
  const routes = () => plugin.routes({ ...ctx, user: admin.user });
  const route = (name) => routes().find((r) => r.path === name && r.method === 'POST') || routes().find((r) => r.path === name);

  const mock = await mockDevice({ version: 3.4, key: KEY });

  // warm the cache so the device list exists
  await plugin.cache(ctx, { refresh: true });

  // 1) dry-run test (ip given → no discovery needed)
  const rtest = res();
  await route('/local/test').handler({ ...admin, body: { id: 'dev-lan', ip: '127.0.0.1' } }, rtest);
  check('local/test ok', rtest.body.ok === true, JSON.stringify(rtest.body));
  check('local/test version', rtest.body.version === 3.4, JSON.stringify(rtest.body?.version));
  check('local/test spec mapping', rtest.body.mapping === 'spec' && rtest.body.dpMap.switch === '1', JSON.stringify(rtest.body?.dpMap));

  // 2) enable
  const rput = res();
  await routes().find((r) => r.path === '/local/:id' && r.method === 'PUT').handler({ ...admin, params: { id: 'dev-lan' }, body: { enabled: true } }, rput);
  check('local enable', rput.body.ok === true && rput.body.local.enabled === true, JSON.stringify(rput.body));

  // 3) summarize carries the local field
  const list = await plugin.cache(ctx);
  const sum = plugin.summarize(ctx, list[0]);
  check('summarize local field', sum.local && sum.local.enabled === true && sum.local.version === 3.4, JSON.stringify(sum.local));

  // 4) control goes over the LAN (no cloud command issued)
  const before = cloud.state.commands.length;
  const appliedBefore = mock.state.applied.length;
  const rc = await plugin.execute({ action: 'control', device: 'hall plug', command: 'off' }, { ...ctx, user: admin.user });
  check('control via LAN ok', rc.success === true, JSON.stringify(rc).slice(0, 200));
  check('control via LAN applied on device', mock.state.dps['1'] === false && mock.state.applied.length === appliedBefore + 1, JSON.stringify(mock.state));
  check('control via LAN did not touch the cloud', cloud.state.commands.length === before);

  // 5) local status read works (offline reading path)
  const rs = await plugin.execute({ action: 'status', device: 'hall plug' }, { ...ctx, user: admin.user });
  check('status action reads locally', rs.success === true, JSON.stringify(rs).slice(0, 200));

  // 6) cloud fallback when the device is unreachable
  await mock.close();
  const rf = await plugin.execute({ action: 'control', device: 'hall plug', command: 'on' }, { ...ctx, user: admin.user });
  check('unreachable device → cloud fallback ok', rf.success === true, JSON.stringify(rf).slice(0, 200));
  check('cloud fallback actually sent a cloud command', cloud.state.commands.length === before + 1, JSON.stringify(cloud.state.commands));

  // 7) disable (device gone — must fail honestly and stay local-disabled? it stays as-is)
  const mock2 = await mockDevice({ version: 3.4, key: KEY });
  const rdis = res();
  await routes().find((r) => r.path === '/local/:id' && r.method === 'PUT').handler({ ...admin, params: { id: 'dev-lan' }, body: { enabled: false } }, rdis);
  check('local disable ok (no probe needed)', rdis.body.ok === true && rdis.body.local.enabled === false, JSON.stringify(rdis.body));

  // 8) forget
  const rdel = res();
  await routes().find((r) => r.path === '/local/:id' && r.method === 'DELETE').handler({ ...admin, params: { id: 'dev-lan' } }, rdel);
  check('local forget ok', rdel.body.ok === true && rdel.body.local === null);
  check('local cfg removed', plugin.localCfg(ctx, 'dev-lan') === null);

  // 9) enable without a prior test → 400
  const ren = res();
  await routes().find((r) => r.path === '/local/:id' && r.method === 'PUT').handler({ ...admin, params: { id: 'dev-lan' }, body: { enabled: true } }, ren);
  check('enable without test → 400', ren._s === 400, JSON.stringify(ren.body));

  await mock2.close();
  await cloud.close();
}

(async () => {
  testCodecs();
  testMapping();
  await testDevice(3.3);
  await testDevice(3.4);
  await testDevice(3.5);
  await testDevice22();
  await testProbe();
  await testPlugin();
  console.log(`\n${checks.total - checks.failed}/${checks.total} checks passed`);
  process.exit(checks.failed ? 1 : 0);
})().catch((err) => {
  console.error('FATAL', err);
  process.exit(1);
});
