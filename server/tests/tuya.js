// Tests for the tuya plugin — fully offline against a fake Tuya OpenAPI.
// The fake verifies every request signature the way the cloud does
// (HMAC-SHA256 of client_id [+token]+t[+md5(body)]) and asserts DP mapping.
'use strict';

const http = require('http');
const crypto = require('crypto');

const ACCESS_ID = 'testid123';
const ACCESS_SECRET = 'secretopensecret';
const UID = 'uid123';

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
const fs = require('fs');
const path = require('path');

// the manifest must declare exactly the bus events index.js publishes —
// the scenarios editor builds its Event type/field/value autocompletes
// from these declarations
{
  const { validateManifest } = require('../src/core/manifest');
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/tuya/manifest.json'), 'utf8'));
  const v = validateManifest(manifest);
  check('tuya manifest validates (with events)', v.errors.length === 0, v.errors && v.errors.join('; '));
  const declared = (manifest.events || []).map((e) => e.type).sort();
  check('tuya manifest declares tuya.device/scene/value', JSON.stringify(declared) === JSON.stringify(["tuya.device","tuya.scene","tuya.value"]), declared);
  const dev = (manifest.events || []).find((e) => e.type === 'tuya.device');
  const nf = (dev?.fields || []).find((f) => f.path === 'name');
  const vf = nf?.valuesFrom || null;
  check('tuya device-name values come from its own devices list', vf
    && vf.tool === 'tuya' && vf.list === 'data.devices' && vf.pick === 'name', vf);
}

function hmac(secret, s) {
  return crypto.createHmac('sha256', secret).update(s).digest('hex').toUpperCase();
}
function md5Upper(s) {
  return crypto.createHash('md5').update(s).digest('hex').toUpperCase();
}
function signOf({ clientId, token, t, method, body }) {
  let plain = clientId + token + t;
  if (body && (method === 'POST' || method === 'PUT')) plain += md5Upper(body);
  return hmac(ACCESS_SECRET, plain);
}

// ---------- fake Tuya OpenAPI ----------

const devices = [
  {
    id: 'dev-light', name: 'Living room light', category: 'dj', online: true, product_name: 'Dimmer',
    status: [{ code: 'switch_led', value: true }, { code: 'brightness_value_v3', value: 500 }, { code: 'colour_data_v2', value: '' }],
    functions: [
      { code: 'switch_led', type: 'Boolean', values: '{}' },
      { code: 'brightness_value_v3', type: 'INTEGER', values: '{"min":10,"max":1000,"scale":0}' },
      { code: 'colour_temp_value_v3', type: 'INTEGER', values: '{"min":0,"max":1000,"scale":0}' },
      { code: 'colour_data_v2', type: 'STRING', values: '{"len":"12"}' },
    ],
  },
  {
    id: 'dev-strip', name: 'Kitchen sockets', category: 'kg_2', online: true,
    status: [{ code: 'switch_1', value: true }, { code: 'switch_2', value: false }],
    functions: [
      { code: 'switch_1', type: 'Boolean', values: '{}' },
      { code: 'switch_2', type: 'Boolean', values: '{}' },
    ],
  },
  {
    id: 'dev-curtain', name: 'Living room curtain', category: 'cl', online: true,
    status: [{ code: 'control', value: 'stop' }, { code: 'position', value: 0 }],
    functions: [
      { code: 'control', type: 'ENUM', values: '{"range":["open","stop","close"]}' },
      { code: 'position', type: 'INTEGER', values: '{"min":0,"max":100}' },
    ],
  },
  {
    id: 'dev-fan', name: 'Ceiling fan', category: 'fs', online: true,
    status: [{ code: 'switch', value: false }, { code: 'fan_speed', value: '1' }],
    functions: [
      { code: 'switch', type: 'Boolean', values: '{}' },
      { code: 'fan_speed', type: 'ENUM', values: '{"range":["1","2","3"]}' },
    ],
  },
  {
    id: 'dev-ac', name: 'Bedroom AC', category: 'kj', online: true,
    status: [{ code: 'power', value: true }, { code: 'temp_set', value: 22 }, { code: 'temp_current', value: 247 }, { code: 'cur_power', value: 2019 }, { code: 'mode', value: 'cool' }],
    functions: [
      { code: 'power', type: 'Boolean', values: '{}' },
      { code: 'temp_set', type: 'INTEGER', values: '{"min":16,"max":32}' },
      { code: 'cur_power', type: 'INTEGER', values: '{"min":0,"max":3276800,"scale":1}' },
      { code: 'mode', type: 'ENUM', values: '{"range":["cool","heat","auto"]}' },
    ],
  },
  {
    id: 'dev-lock', name: 'Front door', category: 'mk', online: true,
    status: [{ code: 'lock', value: true }],
    functions: [{ code: 'lock', type: 'Boolean', values: '{}' }],
  },
  {
    id: 'dev-offline', name: 'Guest plug', category: 'kg', online: false,
    status: [{ code: 'switch_1', value: false }],
    functions: [{ code: 'switch_1', type: 'Boolean', values: '{}' }],
  },
  {
    id: 'dev-other', name: 'Random gadget', category: 'xyz', online: true,
    status: [{ code: 'humidity', value: 42 }],
    functions: [{ code: 'dry_power', type: 'INTEGER', values: '{"min":0,"max":1}' }],
  },
  {
    id: 'dev-ru-plug', name: 'бытовая розетка', category: 'kg', online: true,
    status: [{ code: 'switch_1', value: true }],
    functions: [{ code: 'switch_1', type: 'Boolean', values: '{}' }],
  },
];

const state = {
  tokenReq: [], grant3Refresh: [], commands: [], scenesTriggered: [],
  failWith401Once: false,
};
const auth = [];

let expiredTokenReply = null;
let currentToken = 'tokA';

function fakeTuya() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const raw = [];
    req.on('data', (c) => raw.push(c));
    req.on('end', () => {
      const body = raw.join('');
      const url = new URL(req.url, 'http://tuya');
      calls.push({ path: url.pathname, query: url.search, method: req.method, body, headers: req.headers });
      let payload = null;
      if (url.pathname === '/v1.0/token') {
        const grant = url.searchParams.get('grant_type');
        state.tokenReq.push(grant);
        if (grant === '3') state.grant3Refresh.push(url.searchParams.get('refresh_token'));
        if (expiredTokenReply) {
          payload = expiredTokenReply;
          expiredTokenReply = null;
        } else if (grant === '1') {
          payload = { access_token: currentToken, refresh_token: 'ref1', expire_time: 3600 };
        } else {
          payload = { access_token: 'tokB', refresh_token: 'ref2', expire_time: 3600 };
        }
      } else if (url.pathname === `/v1.0/users/${UID}/devices`) {
        payload = devices;
      } else if (url.pathname === `/v1.0/users/${UID}/homes`) {
        payload = [{ home_id: 'h1', name: 'Home' }];
      } else if (url.pathname === '/v1.0/homes/h1/scenes') {
        payload = [
          { id: 'sc-movie', name: 'Movie night', enabled: true, actions: [{}, {}] },
          { id: 'sc-away', name: 'All off', enabled: true, actions: [{}] },
        ];
      } else if (/^\/v1.0\/homes\/h1\/scenes\/.+\/trigger$/.test(url.pathname)) {
        state.scenesTriggered.push(url.pathname.split('/')[5]);
        payload = true;
      } else if (/^\/v1.0\/devices\/[^/]+\/commands$/.test(url.pathname)) {
        if (state.failWith401Once) {
          state.failWith401Once = false;
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: false, code: 1010, msg: 'token expired' }));
          return;
        }
        state.commands.push(JSON.parse(body));
        payload = true;
      } else if (/^\/v1.0\/devices\/[^/]+\/status$/.test(url.pathname)) {
        const id = url.pathname.split('/')[3];
        const d = devices.find((x) => x.id === id);
        payload = d ? d.status : [];
      } else if (/^\/v1.0\/devices\/[^/]+$/.test(url.pathname)) {
        const id = url.pathname.split('/')[3];
        const d = devices.find((x) => x.id === id);
        payload = d || null;
        if (!d) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: false, code: 1100, msg: 'device not exist' }));
          return;
        }
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, code: 9999, msg: `no fake route ${url.pathname}` }));
        return;
      }
      // signature verification per OpenAPI spec
      const isToken = url.pathname === '/v1.0/token';
      const got = req.headers.sign;
      const want = isToken
        ? signOf({ clientId: req.headers.client_id, token: '', t: req.headers.t, method: req.method, body: '' })
        : signOf({ clientId: req.headers.client_id, token: req.headers.access_token, t: req.headers.t, method: req.method, body });
      auth.push(`sign ${url.pathname}: ${got === want ? 'ok' : `MISMATCH (want ${want})`}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, t: Date.now(), result: payload }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}`, calls })));
}

// ---------- fake ctx ----------

function makeCtx(baseUrl, envExtra = {}, emptyConfig = false) {
  const stores = {};
  const storesData = emptyConfig
    ? {}
    : { config: { 'data': { accessId: ACCESS_ID, accessSecret: ACCESS_SECRET, uid: UID, baseUrl } } };
  const ctx = {
    plugin: 'tuya',
    dataDir: '/tmp/tuya-unused',
    env: envExtra,
    logger: { log() {}, info() {}, warn() {}, error() {} },
    publish(type, payload) { ctx.published.push({ type, payload }); },
    published: [],
    sqlStore: (sub) => {
      if (!stores[sub]) stores[sub] = { data: storesData[sub] || {}, get(k, f) { return this.data[k] ?? f; }, set(k, v) { this.data[k] = v; } };
      return stores[sub];
    },
    stores,
  };
  return ctx;
}

function fakeRes() {
  const res = {
    _status: 200,
    body: undefined,
    status(c) { this._status = c; return this; },
    json(b) { this.body = b; return this; },
  };
  return res;
}

function user(role = 'user') {
  return { id: 1, username: role, role, scopes: [] };
}

(async () => {
  const { server, url, calls } = await fakeTuya();
  const plugin = require('../plugins/tuya');
  const ctx = makeCtx(url);

  // ---- config + signed basic call ----
  const testRes = fakeRes();
  const testRoute = plugin.routes(ctx).find((r) => r.path === '/test');
  await testRoute.handler({ user: user('admin'), params: {}, body: {}, query: {} }, testRes);
  check('config route /test ok', testRes.body.ok === true, JSON.stringify(testRes.body));
  check('/test counts devices', testRes.body.devices === devices.length, String(testRes.body?.devices));
  check('sign accepted by fake backend', !auth.some((a) => a.includes('MISMATCH')), auth.filter((a) => a.includes('MISMATCH')).join(', '));
  check('token request empty access_token header', calls[0].headers.access_token === '');
  check('token sign is client_id+t', crypto.timingSafeEqual(Buffer.from(calls[0].headers.sign), Buffer.from(signOf({ clientId: ACCESS_ID, token: '', t: calls[0].headers.t, method: 'GET', body: '' }))));

  // ---- tool: devices ----
  let r = await plugin.execute({ action: 'devices' }, { ...ctx, user: user() });
  check('devices lists fixture', r.success && r.data.devices.some((d) => d.name === 'Living room light'), JSON.stringify(r).slice(0, 200));
  check('type mapping light', r.data.devices.find((d) => d.id === 'dev-light')?.type === 'light');
  check('type mapping strip for switch_2', r.data.devices.find((d) => d.id === 'dev-strip')?.type === 'strip');
  check('type mapping cover', r.data.devices.find((d) => d.id === 'dev-curtain')?.type === 'cover');
  check('type mapping fan', r.data.devices.find((d) => d.id === 'dev-fan')?.type === 'fan');
  check('type mapping climate', r.data.devices.find((d) => d.id === 'dev-ac')?.type === 'climate');
  check('type mapping lock', r.data.devices.find((d) => d.id === 'dev-lock')?.type === 'lock');
  check('type other for unrecognized', r.data.devices.find((d) => d.id === 'dev-other')?.type === 'other');
  check('offline flag exposed', r.data.devices.find((d) => d.id === 'dev-offline')?.online === false);
  r = await plugin.execute({ action: 'devices', query: 'curtain' }, { ...ctx, user: user() });
  check('query filters', r.success && r.data.devices.length === 1 && r.data.devices[0].id === 'dev-curtain');

  // ---- tool: control mappings ----
  state.commands = [];
  r = await plugin.execute({ action: 'control', device: 'living room light', command: 'off' }, { ...ctx, user: user() });
  check('light off → switch_led false', r.success && state.commands.at(-1).commands[0].code === 'switch_led' && state.commands.at(-1).commands[0].value === false, JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'light', command: 'brightness', value: 50 }, { ...ctx, user: user() });
  const bc = state.commands.at(-1)?.commands?.[0];
  check('brightness scales to function range (min 10 max 1000)', bc && bc.code === 'brightness_value_v3' && bc.value === 505, JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'living room light', command: 'color_temp', value: 100 }, { ...ctx, user: user() });
  const tc = state.commands.at(-1)?.commands?.[0];
  check('color_temp scales to max', tc && tc.code === 'colour_temp_value_v3' && tc.value === 1000, JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'light', command: 'color', value: '180,50,80' }, { ...ctx, user: user() });
  const cc = state.commands.at(-1)?.commands?.[0];
  check('color encodes HHHHSSSSVVVV', cc && cc.code === 'colour_data_v2' && cc.value === '050005000800', JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'sockets', command: 'on', outlet: 2 }, { ...ctx, user: user() });
  check('strip outlet 2 → switch_2 on', state.commands.at(-1)?.commands?.[0]?.code === 'switch_2' && state.commands.at(-1).commands[0].value === true, JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'sockets', command: 'on' }, { ...ctx, user: user() });
  check('strip default outlet → switch_1', state.commands.at(-1)?.commands?.[0]?.code === 'switch_1', JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'curtain', command: 'open' }, { ...ctx, user: user() });
  check('curtain open → control open', state.commands.at(-1)?.commands?.[0]?.code === 'control' && state.commands.at(-1).commands[0].value === 'open', JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'curtain', command: 'position', value: 40 }, { ...ctx, user: user() });
  check('curtain position 40', state.commands.at(-1)?.commands?.[0]?.code === 'position' && state.commands.at(-1).commands[0].value === 40, JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'fan', command: 'speed', value: 'high' }, { ...ctx, user: user() });
  check('fan speed high → 3', state.commands.at(-1)?.commands?.[0]?.code === 'fan_speed' && state.commands.at(-1).commands[0].value === '3', JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'ac', command: 'temp', value: 24 }, { ...ctx, user: user() });
  check('ac temp 24 → temp_set 24', state.commands.at(-1)?.commands?.[0]?.code === 'temp_set' && state.commands.at(-1).commands[0].value === 24, JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'front door', command: 'unlock' }, { ...ctx, user: user() });
  check('unlock → lock false', state.commands.at(-1)?.commands?.[0]?.code === 'lock' && state.commands.at(-1).commands[0].value === false, JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  r = await plugin.execute({ action: 'control', device: 'whirlpool', command: 'on' }, { ...ctx, user: user() });
  check('fuzzy miss returns suggestions', !r.success && r.error.includes('no Tuya device matching') && r.error.includes('closest:'), JSON.stringify(r));
  r = await plugin.execute({ action: 'control', device: 'guest plug', command: 'on' }, { ...ctx, user: user() });
  check('offline device refuses', !r.success && r.error.includes('offline'), JSON.stringify(r));
  r = await plugin.execute({ action: 'control', device: 'living room light', command: 'levitate' }, { ...ctx, user: user() });
  check('unknown command refused', !r.success && r.error.includes('not available'), JSON.stringify(r));

  // custom (Cyrillic) naming: names in any script must match, latin-only
  // normalization used to erase them entirely
  state.commands = [];
  r = await plugin.execute({ action: 'control', device: 'бытовая розетка', command: 'off' }, { ...ctx, user: user() });
  check('cyrillic device name matches exactly', r.success && state.commands.at(-1)?.commands?.[0]?.code === 'switch_1', JSON.stringify(r));
  r = await plugin.execute({ action: 'control', device: 'розетка', command: 'on' }, { ...ctx, user: user() });
  check('cyrillic device name matches by token', r.success, JSON.stringify(r));
  ctx.sqlStore('aliases').set('data', { 'dev-ru-plug': 'обогрев в бытовке' });
  state.commands = [];
  r = await plugin.execute({ action: 'control', device: 'обогрев в бытовке', command: 'off' }, { ...ctx, user: user() });
  check('cyrillic alias matches', r.success && state.commands.at(-1)?.commands?.[0]?.code === 'switch_1', JSON.stringify(r));
  r = await plugin.execute({ action: 'value', device: 'random gadget', reading: 'влажность' }, { ...ctx, user: user() });
  check('russian reading word resolves to the humidity family', r.success && r.data.readings.length === 1 && r.data.readings[0].code === 'humidity', JSON.stringify(r));
  r = await plugin.execute({ action: 'value', device: 'random gadget', reading: 'вес' }, { ...ctx, user: user() });
  check('unknown reading word answers nothing', !r.success && r.error.includes('no sensor reading'), JSON.stringify(r));

  // publish on successful control
  check('published tuya.device', ctx.published.some((p) => p.type === 'tuya.device'), JSON.stringify(ctx.published));

  // ---- status ----
  r = await plugin.execute({ action: 'status', device: 'living room light' }, { ...ctx, user: user() });
  check('status detail incl dpCodes', r.success && Array.isArray(r.data.device.dpCodes) && r.data.device.dpCodes.some((c) => c.code === 'brightness_value_v3'), JSON.stringify(r).slice(0, 200));

  // ---- scenes ----
  r = await plugin.execute({ action: 'scenes' }, { ...ctx, user: user() });
  check('scenes listed', r.success && r.data.scenes.some((s) => s.name === 'Movie night'), JSON.stringify(r));
  r = await plugin.execute({ action: 'trigger', sceneId: 'movie night' }, { ...ctx, user: user() });
  check('scene trigger by name', r.success && state.scenesTriggered.includes('sc-movie'), JSON.stringify(r));
  r = await plugin.execute({ action: 'trigger', sceneId: 'nope' }, { ...ctx, user: user() });
  check('unknown scene refused', !r.success && r.error.includes('no Tuya scene matching'), JSON.stringify(r));

  // ---- dp raw ----
  state.commands = [];
  r = await plugin.execute({ action: 'dp', device: 'random gadget', dpCode: 'dry_power', dpValue: 1 }, { ...ctx, user: user('kid') });
  check('dp non-admin refused', !r.success && r.error.includes('admin-only'), JSON.stringify(r));
  r = await plugin.execute({ action: 'dp', device: 'random gadget', dpCode: 'dry_power', dpValue: 1 }, { ...ctx, user: user('admin') });
  check('dp admin works', r.success && state.commands.at(-1) && state.commands.at(-1).commands[0].code === 'dry_power', JSON.stringify(state.commands.at(-1)));
  state.commands = [];
  r = await plugin.execute({ action: 'dp', device: 'front door', dpCode: 'test_flag', dpValue: 'true' }, { ...ctx, user: user('admin') });
  check('dp coerces string boolean', r.success && state.commands.at(-1).commands[0].value === true, JSON.stringify(state.commands.at(-1)));

  // ---- token refresh path ----
  plugin._token = { token: currentToken, refresh: 'ref1', expire: Date.now() - 1 };
  state.commands = [];
  await plugin.execute({ action: 'control', device: 'front door', command: 'lock' }, { ...ctx, user: user() });
  check('expired token refreshes via grant_type 3', state.grant3Refresh.includes('ref1'), JSON.stringify(state.grant3Refresh));
  check('refreshed call proceeds', state.commands.length === 1, JSON.stringify(state.commands));

  // ---- 401 retry ----
  plugin._token = null;
  plugin._cache = null;
  currentToken = 'tokC';
  state.tokenReq = [];
  state.failWith401Once = true;
  r = await plugin.execute({ action: 'control', device: 'front door', command: 'lock' }, { ...ctx, user: user() });
  check('401 retries once and succeeds', r.success, JSON.stringify(r));

  // ---- config routes ----
  const cfgRoutes = plugin.routes(ctx);
  const cfgGet = cfgRoutes.find((x) => x.method === 'GET' && x.path === '/config');
  const cfgPut = cfgRoutes.find((x) => x.method === 'PUT' && x.path === '/config');
  const cfgDel = cfgRoutes.find((x) => x.method === 'DELETE' && x.path === '/config');
  let res = fakeRes();
  await cfgGet.handler({ user: user('admin'), params: {}, body: '', query: {} }, res);
  check('config GET masks secret', res.body.config.accessSecret.includes('…') && !res.body.config.accessSecret.includes(ACCESS_SECRET), JSON.stringify(res.body?.config));
  res = fakeRes();
  await cfgPut.handler({ user: user('admin'), params: {}, body: { accessId: 'newid', accessSecret: '', uid: 'uid124', region: 'eu', baseUrl: '' }, query: {} }, res);
  check('empty accessSecret keeps the stored one', res.body.config.accessId === 'newid' && res.body.ready === true, JSON.stringify(res.body));
  check('secret still the old one after empty PUT', ctx.stores.config.data['data'].accessSecret === ACCESS_SECRET);
  res = fakeRes();
  await cfgDel.handler({ user: user('admin'), params: {}, body: '', query: {} }, res);
  check('delete resets ready (env fallback absent here)', res.body.ready === false, JSON.stringify(res.body));
  // env fallback: fresh env-only ctx — the store is empty, env must win
  plugin._token = null;
  plugin._cache = null;
  const envCtx = makeCtx('', {
    TUYA_ACCESS_ID: ACCESS_ID,
    TUYA_ACCESS_SECRET: ACCESS_SECRET,
    TUYA_USER_ID: UID,
    TUYA_BASE_URL: url,
  }, true);
  r = await plugin.execute({ action: 'devices' }, { ...envCtx, user: user() });
  check('env-fallback credentials work', r.success && r.data.devices.some((d) => d.name === 'Front door'), JSON.stringify(r).slice(0, 160));
  // restore config for cache tests
  ctx.stores.config.data['data'] = { accessId: ACCESS_ID, accessSecret: ACCESS_SECRET, uid: UID, baseUrl: url };
  plugin._token = null;
  plugin._cache = null;

  // ---- control route from the UI path ----
  state.commands = [];
  const ctlRoute = cfgRoutes.find((x) => x.method === 'POST' && x.path === '/control');
  res = fakeRes();
  await ctlRoute.handler({ user: user(), params: {}, body: { device: 'ceiling fan', command: 'speed', value: 'medium' }, query: {} }, res);
  check('route /control maps commands', res._status === 200 && res.body.ok && state.commands.at(-1).commands[0].value === '2', JSON.stringify(res.body));
  res = fakeRes();
  await ctlRoute.handler({ user: user(), params: {}, body: { device: 'whirlpool', command: 'on' }, query: {} }, res);
  check('route /control reports unknown device 400', res._status === 400 && res.body.error.includes('no Tuya device'), JSON.stringify(res.body));

  // ---- device aliases (inline rename) ----
  const putName = cfgRoutes.find((x) => x.method === 'PUT' && x.path === '/device/:id/name');
  res = fakeRes();
  await putName.handler({ user: user(), params: { id: 'dev-light' }, body: { name: 'Toaster' }, query: {} }, res);
  check('rename route stores the alias', res.body.ok === true && ctx.stores.aliases.data['data']['dev-light'] === 'Toaster', JSON.stringify(res.body));
  plugin._cache = null;
  r = await plugin.execute({ action: 'devices' }, { ...ctx, user: user() });
  const aliased = r.data.devices.find((d) => d.id === 'dev-light');
  check('device list shows the alias + keeps orig', aliased.name === 'Toaster' && aliased.orig === 'Living room light', JSON.stringify(aliased));
  state.commands = [];
  r = await plugin.execute({ action: 'control', device: 'toaster', command: 'off' }, { ...ctx, user: user() });
  check('control by alias reaches the device', r.success && state.commands.at(-1).commands[0].code === 'switch_led', JSON.stringify(r));
  r = await plugin.execute({ action: 'devices', query: 'toaster' }, { ...ctx, user: user() });
  check('query filter matches alias too', r.success && r.data.devices.length === 1, JSON.stringify(r));
  res = fakeRes();
  await putName.handler({ user: user(), params: { id: 'dev-light' }, body: { name: '   ' }, query: {} }, res);
  check('empty rename resets to the app name', res.body.ok === true && res.body.name === null && !ctx.stores.aliases.data['data']['dev-light'], JSON.stringify(res.body));

  // ---- history sampling + chart aggregation ----
  const base = Math.floor(Date.now() / 300000) * 300000;
  plugin.recordSamples(ctx, [
    { id: 'dev-light', t: base - 300000, status: { power: 900, voltage_coe: 15939 } },
    { id: 'dev-light', t: base, status: { power: 1000, voltage_coe: 15939 } },
  ]);
  check('samples stored per device-day', (ctx.stores[`hist-dev-light-${plugin.dayOf(base)}`]?.data.data || []).length === 2, JSON.stringify(Object.keys(ctx.stores)));
  await plugin.sampleAll(ctx);
  check('sampleAll wrote fresh samples', (ctx.stores[`hist-dev-light-${plugin.dayOf(base)}`]?.data.data || []).length >= 3, String((ctx.stores[`hist-dev-light-${plugin.dayOf(base)}`]?.data.data || []).length));
  const histRoute = cfgRoutes.find((x) => x.method === 'GET' && x.path === '/device/:id/history');
  res = fakeRes();
  await histRoute.handler({ user: user(), params: { id: 'dev-light' }, query: { from: String(base - 600000 - 1000), to: String(base + 600000), bucket: '300000', code: 'power' } }, res);
  check('history aggregates buckets', res._status === 200 && res.body.code === 'power' && res.body.series.length === 2, JSON.stringify(res.body).slice(0, 200));
  check('power kind integrates kWh', Math.abs(res.body.total - (900 + 1000) * 0.0833333 / 1000) < 0.001, String(res.body.total));
  check('counts cumulative', res.body.cumulative.length === 2 && res.body.cumulative[1][1] > res.body.cumulative[0][1], JSON.stringify(res.body.cumulative));
  res = fakeRes();
  await histRoute.handler({ user: user(), params: { id: 'dev-light' }, query: { from: String(base - 600000 - 1000), to: String(base + 600000), bucket: '300000' } }, res);
  check('default code picked (power present)', res.body.code === 'power', JSON.stringify(res.body.code));
  check('codes list includes the coe values', res.body.codes.includes('voltage_coe'), JSON.stringify(res.body.codes));
  res = fakeRes();
  await histRoute.handler({ user: user(), params: { id: 'dev-nonsense' }, query: { from: String(base - 600000), to: String(base + 600000) } }, res);
  check('history empty for unknown device', res.body.empty === true, JSON.stringify(res.body));
  // counter kind: meter deltas clamped at resets
  plugin.recordSamples(ctx, [
    { id: 'dev-ac', t: base - 300000, status: { add_ele: 1200 } },
    { id: 'dev-ac', t: base, status: { add_ele: 1200.8 } },
    { id: 'dev-ac', t: base + 300000, status: { add_ele: 20 } }, // meter reset
  ]);
  res = fakeRes();
  await histRoute.handler({ user: user(), params: { id: 'dev-ac' }, query: { from: String(base - 600000 - 1000), to: String(base + 600000), bucket: '300000', code: 'add_ele' } }, res);
  check('counter deltas clamp on meter reset', Math.abs(res.body.total - 0.8) < 1e-9, String(res.body.total));
  // wrap at 100 raw units: the drop 98→2 IS a wrap — the consumed
  // 98→100→2 counts as 4, then +2 more
  plugin.recordSamples(ctx, [
    { id: 'dev-wrap', t: base - 300000, status: { add_ele: 98 } },
    { id: 'dev-wrap', t: base, status: { add_ele: 2 } },
    { id: 'dev-wrap', t: base + 300000, status: { add_ele: 4 } },
  ]);
  res = fakeRes();
  await histRoute.handler({ user: user(), params: { id: 'dev-wrap' }, query: { from: String(base - 600000 - 1000), to: String(base + 600000), bucket: '300000', code: 'add_ele' } }, res);
  check('counter wrap at 100 counts across the roll-over', Math.abs(res.body.total - 6) < 1e-9, String(res.body.total));
  // noise drift down adds nothing, the recovery after it is honest
  plugin.recordSamples(ctx, [
    { id: 'dev-noise', t: base - 300000, status: { add_ele: 40 } },
    { id: 'dev-noise', t: base, status: { add_ele: 38 } },
    { id: 'dev-noise', t: base + 300000, status: { add_ele: 41 } },
  ]);
  res = fakeRes();
  await histRoute.handler({ user: user(), params: { id: 'dev-noise' }, query: { from: String(base - 600000 - 1000), to: String(base + 600000), bucket: '300000', code: 'add_ele' } }, res);
  check('counter noise drift down adds nothing', Math.abs(res.body.total - 3) < 1e-9, String(res.body.total));
  // scaled temperature/humidity ints (247 → 24.7°, 1250 → 12.5%)
  plugin.recordSamples(ctx, [
    { id: 'dev-lock', t: base - 300000, status: { va_temperature: 247, va_humidity: 1250 } },
  ]);
  res = fakeRes();
  await histRoute.handler({ user: user(), params: { id: 'dev-lock' }, query: { from: String(base - 600000 - 1000), to: String(base + 600000), bucket: '300000', code: 'va_temperature' } }, res);
  check('va_temperature scales to °C', res.body.series[0][1] === 24.7, JSON.stringify(res.body.series));
  res = fakeRes();
  await histRoute.handler({ user: user(), params: { id: 'dev-lock' }, query: { from: String(base - 600000 - 1000), to: String(base + 600000), bucket: '300000', code: 'va_humidity' } }, res);
  check('va_humidity scales to %RH', res.body.series[0][1] === 12.5, JSON.stringify(res.body.series));

  // ---- value action (spoken sensor readings) ----
  state.commands = [];
  r = await plugin.execute({ action: 'value', device: 'bedroom ac' }, { ...ctx, user: user() });
  check('value reports temperature (scaled)', r.success && r.message.startsWith('Bedroom AC: temperature 24.7'), JSON.stringify(r));
  r = await plugin.execute({ action: 'value', device: 'ac', reading: 'temperature' }, { ...ctx, user: user() });
  check('value respects the reading filter', r.success && r.data.readings.length === 1 && r.data.readings[0].code === 'temp_current', JSON.stringify(r.data));
  r = await plugin.execute({ action: 'value', device: 'bedroom ac', reading: 'humidity' }, { ...ctx, user: user() });
  check('value without such reading explains', !r.success && r.error.includes('no sensor reading'), JSON.stringify(r));
  r = await plugin.execute({ device: 'bedroom ac' }, { ...ctx, user: user() });
  check('missing action infers value (mock matcher)', r.success && r.message.includes('temperature 24.7'), JSON.stringify(r));
  r = await plugin.execute({ action: 'value', device: 'living room light' }, { ...ctx, user: user() });
  check('value on non-sensor device explains', !r.success && r.error.includes('no sensor reading'), JSON.stringify(r));

  r = await plugin.execute({ action: 'value', device: 'ac', reading: 'power' }, { ...ctx, user: user() });
  check('current power scaled by the spec', r.success && r.message.includes('current power 201.9 W'), JSON.stringify(r));
  r = await plugin.execute({ action: 'value', device: 'ac', reading: 'consumption' }, { ...ctx, user: user() });
  check('consumption-now on a no-meter device answers power', r.success && r.message.includes('current power'), JSON.stringify(r));
  r = await plugin.execute({ action: 'value', device: 'light', reading: 'power' }, { ...ctx, user: user() });
  check('power-ask on a no-power device explains honestly', !r.success, JSON.stringify(r));

  // ---- QR app linking + sharing mode ----
  process.env.TUYA_QR_BASE = '';
  const { fakeQrLogin, fakeSharingApi } = require('./tuya-qr-lib');
  const sharing = fakeSharingApi(auth);
  await sharing.listen();
  const qrl = fakeQrLogin(`http://127.0.0.1:${sharing.server.address().port}`);
  await qrl.listen();
  const qrlBase = `http://127.0.0.1:${qrl.server.address().port}`;
  const qrCtx = makeCtx(url, { TUYA_QR_BASE: qrlBase });
  const qrRoutes = plugin.routes(qrCtx);
  plugin._cache = null;
  plugin._token = null;

  const qrLinkPut = qrRoutes.find((x) => x.method === 'POST' && x.path === '/qr-link');
  const qrSvgGet = qrRoutes.find((x) => x.method === 'GET' && x.path === '/qr-svg');
  const qrStatusGet = qrRoutes.find((x) => x.method === 'GET' && x.path === '/qr-status');
  const qrLinkDel = qrRoutes.find((x) => x.method === 'DELETE' && x.path === '/qr-link');

  res = fakeRes();
  await qrLinkPut.handler({ user: user('admin'), params: {}, body: { userCode: '  ' }, query: {} }, res);
  check('qr-link refuses an empty user code', res._status === 400 && /user code/i.test(res.body.error), JSON.stringify(res.body));

  res = fakeRes();
  await qrLinkPut.handler({ user: user('admin'), params: {}, body: { userCode: 'u99' }, query: {} }, res);
  check('qr-link returns a pending qrcode', res._status === 200 && res.body.qrcode === 'Q1', JSON.stringify(res.body));

  res = fakeRes();
  await qrSvgGet.handler({ user: user('admin'), params: {}, query: {} }, res);
  check('qr-svg renders an SVG', res._status === 200 && typeof res.body.svg === 'string' && res.body.svg.startsWith('<svg'), `${res._status}`);
  let qrText = '';
  await qrStatusGet.handler({ user: user('admin'), params: {}, query: {} }, res);
  qrText = JSON.stringify(res.body);
  check('qr-status pending + not bound yet', res.body.pending === true && res.body.bound === false && qrText.length > 5, qrText);

  qrl.state.bound = true;
  await qrStatusGet.handler({ user: user('admin'), params: {}, query: {} }, res);
  check('qr-status reports the scan', res.body.bound === true && res.body.username === 'Alice' && res.body.endpoint.startsWith('http://127.0.0.1'), JSON.stringify(res.body));
  check('sharing state stored', qrCtx.stores.sharing.data.state.access_token === 'stok' && qrCtx.stores.sharing.data.state.refresh_token === 'sref', JSON.stringify(qrCtx.stores.sharing.data.state));

  // tool calls flow through the encrypted sharing transport now
  qrl._pending = plugin._pendingQr;
  plugin._cache = null;
  r = await plugin.execute({ action: 'devices' }, { ...qrCtx, user: user() });
  check('qr devices listed', r.success && r.data.devices.some((d) => d.name === 'Chamber light'), JSON.stringify(r).slice(0, 200));
  check('qr mode online flag via string', r.data.devices.find((d) => d.id === 'dev-light')?.online === true);
  check('qr mode type light', r.data.devices.find((d) => d.id === 'dev-light')?.type === 'light', JSON.stringify(r.data?.devices?.[0]));

  r = await plugin.execute({ action: 'control', device: 'chamber light', command: 'brightness', value: 50 }, { ...qrCtx, user: user() });
  check('qr control brightness scales via specifications', r.success && JSON.stringify(sharing.state.commands.at(-1)) === JSON.stringify([{ device_id: 'dev-light', code: 'brightness_value', value: 505 }]), JSON.stringify(sharing.state.commands.at(-1)));
  const specCalls = sharing.state.commands.length;
  await plugin.execute({ action: 'control', device: 'chamber light', command: 'brightness', value: 20 }, { ...qrCtx, user: user() });
  check('specifications cached per device', JSON.stringify(sharing.state.commands.at(-1)) === JSON.stringify([{ device_id: 'dev-light', code: 'brightness_value', value: 208 }]), JSON.stringify(sharing.state.commands.at(-1)));
  check('spec fetched once (cache)', sharing.state.commands.length === specCalls + 1);

  r = await plugin.execute({ action: 'control', device: 'side door', command: 'unlock' }, { ...qrCtx, user: user() });
  check('qr unlock maps to lock false', r.success && sharing.state.commands.at(-1)[0].value === false, JSON.stringify(sharing.state.commands.at(-1)));

  r = await plugin.execute({ action: 'scenes' }, { ...qrCtx, user: user() });
  check('qr scenes listed', r.success && r.data.scenes.some((s) => s.name === 'Night'), JSON.stringify(r));
  r = await plugin.execute({ action: 'trigger', sceneId: 'night' }, { ...qrCtx, user: user() });
  check('qr scene trigger posted', r.success && JSON.stringify(sharing.state.scenesTriggered.at(-1)) === JSON.stringify({ homeId: 'h1', sceneId: 'sc-night' }), JSON.stringify(sharing.state.scenesTriggered.at(-1)));

  // expired sharing token -> transport refresh path
  const stNow = qrCtx.stores.sharing.data.state;
  stNow.expireTime = Date.now() - 1;
  qrCtx.stores.sharing.data.state = stNow;
  r = await plugin.execute({ action: 'control', device: 'side door', command: 'lock' }, { ...qrCtx, user: user() });
  check('sharing token refreshed on expiry', r.success && qrCtx.stores.sharing.data.state.refresh_token === 'sref2' && sharing.state.tokenRefreshes === 1, JSON.stringify(qrCtx.stores.sharing.data.state));
  r = await plugin.execute({ action: 'control', device: 'chamber light', command: 'on' }, { ...qrCtx, user: user() });
  check('calls continue with the refreshed token', r.success && sharing.state.refreshRef === 'sref2', JSON.stringify(r).slice(0, 120));

  // reset token for the sref2 -> refresh chain consistency
  qrCtx.stores.sharing.data.state.expireTime = Date.now() + 3 * 3600 * 1000;

  res = fakeRes();
  await qrLinkDel.handler({ user: user('admin'), params: {}, body: '', query: {} }, res);
  check('qr unlink expires the terminal and clears the state', res.body.ok === true && qrCtx.stores.sharing.data.state === null && sharing.state.refreshRef === 'sref2', JSON.stringify(res.body));
  r = await plugin.execute({ action: 'devices' }, { ...qrCtx, user: user() });
  check('back to project mode after unlink', r.success && r.data.devices.some((d) => d.name === 'Front door'), JSON.stringify(r).slice(0, 160));

  qrl.server.close();
  sharing.server.close();

  // a long real-world token (format of the live channel) must not overflow the fixed matrix
  plugin._pendingQr = { qrcode: 'x'.repeat(280), userCode: 'u1', at: Date.now() };
  res = fakeRes();
  await qrSvgGet.handler({ user: user('admin'), params: {}, query: {} }, res);
  check('qr-svg auto-sizes for long tokens', res._status === 200 && res.body.svg.length > 10000, `${res._status} ${JSON.stringify(res.body).slice(0, 120)}`);
  plugin._pendingQr = null;

  server.close();
  const mismatches = auth.filter((a) => a.includes('MISMATCH'));
  check('no signature mismatches anywhere', mismatches.length === 0, mismatches.join(', '));
  console.log(`\n${checks.failed ? 'FAILURES' : 'ALL PASS'}: ${checks.total} checks, ${checks.failed} failed`);
  process.exit(checks.failed ? 1 : 0);
})();
