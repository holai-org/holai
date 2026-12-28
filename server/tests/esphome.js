/**
 * esphome plugin — offline checks, no docker needed:  node tests/esphome.js
 * Covers: manifest validation, telemetry ingest (token auth, sanitizing,
 * history cap, fleet cap, rotation), the agent tool 'readings' action and
 * the presets (HTTP push present, no HA claims, C3 variant detection).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = path.join(__dirname, '..');
let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log(`ok   ${name}`);
  else { failures += 1; console.log(`FAIL ${name}${extra ? ` — ${JSON.stringify(extra).slice(0, 300)}` : ''}`); }
}

// ---- manifest --------------------------------------------------------------
const { validateManifest } = require(path.join(BASE, 'src/core/manifest'));
const manifest = JSON.parse(fs.readFileSync(path.join(BASE, 'plugins/esphome/manifest.json'), 'utf8'));
check('manifest name matches folder', manifest.name === 'esphome');
check('manifest validates', (() => { try { validateManifest(manifest); return true; } catch (e) { console.log(e.message); return false; } })());
check('tool exposes the readings action', manifest.parameters.properties.action.enum.includes('readings')
  && /readings/.test(manifest.description), manifest.parameters);

// ---- plugin loads ----------------------------------------------------------
const plugin = require(path.join(BASE, 'plugins/esphome/index.js'));
check('exports routes() and execute()', typeof plugin.routes === 'function' && typeof plugin.execute === 'function');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'holai-esphome-'));
const stores = {};
const ctx = {
  plugin: 'esphome',
  dataDir,
  env: {},
  logger: console,
  sqlStore: (sub) => {
    stores[sub] = stores[sub] || { data: {}, get(k, f) { return this.data[k] ?? f; }, set(k, v) { this.data[k] = v; } };
    return stores[sub];
  },
};

const routes = plugin.routes(ctx);
const paths = routes.map((r) => `${r.method} ${r.path}`);
check('telemetry ingest + read routes', paths.includes('POST /telemetry') && paths.includes('GET /telemetry'));
check('token routes + clear', paths.includes('GET /telemetry/token') && paths.includes('POST /telemetry/token') && paths.includes('DELETE /telemetry'));
check('ingest is public (devices cannot log in)', routes.find((r) => r.path === '/telemetry' && r.method === 'POST').public === true);
check('reads are role-gated', routes.find((r) => r.path === '/telemetry' && r.method === 'GET').role === 'user'
  && routes.find((r) => r.path === '/telemetry/token' && r.method === 'GET').role === 'admin');

// fake request/response over the express handlers
function handler(spec, init = {}) {
  const headers = init.headers || {};
  const res = {
    headers: {}, status(p) { this.sc = p; return this; },
    json(b) { return (this.body = b); },
    setHeader(k, v) { this.headers[k] = v; },
    type() { return this; }, send() { return this; },
  };
  const req = {
    query: {}, params: {}, body: {}, headers,
    get: (k) => headers[String(k).toLowerCase()],
    ...init,
  };
  return Promise.resolve(spec.handler(req, res)).then(() => res);
}
const ingest = (init) => handler(routes.find((r) => r.method === 'POST' && r.path === '/telemetry'), init);

(async () => {
  // ---- ingest auth ---------------------------------------------------------
  check('ingest before any token exists → 401', (await ingest({ body: { device: 'x' } })).sc === 401);
  const tok1 = (await handler(routes.find((r) => r.path === '/telemetry/token' && r.method === 'GET'))).body.token;
  check('lazy token generation', /^[0-9a-f]{48}$/.test(tok1), tok1);
  check('wrong token → 401', (await ingest({ body: { device: 'x' }, headers: { 'x-ingest-token': 'nope' } })).sc === 401);
  check('correct token → ok', (await ingest({ body: { device: 'holai-climate', temperatureC: 21.5, humidityPercent: 44.209, junk: NaN, bad: { a: 1 } }, headers: { 'x-ingest-token': tok1 } })).body.ok === true);
  check('query token works too', (await ingest({ body: { device: 'd2', v: 1 }, query: { token: tok1 } })).body.ok === true);

  // ---- reading storage + sanitizing ----------------------------------------
  const list1 = (await handler(routes.find((r) => r.method === 'GET' && r.path === '/telemetry'))).body;
  const dev = list1.devices['holai-climate'];
  check('readings stored under the device name', dev && dev.readings.temperatureC === 21.5, list1);
  check('values sanitized (round, junk dropped)', dev.readings.humidityPercent === 44.209 && dev.readings.junk === undefined && dev.readings.bad === undefined, dev.readings);
  check('history kept', Array.isArray(dev.history) && dev.history.length === 1, dev.history);

  check('missing device → 400', (await ingest({ body: { temperatureC: 1 }, headers: { 'x-ingest-token': tok1 } })).sc === 400);
  check('no readings → 400', (await ingest({ body: { device: 'x' }, headers: { 'x-ingest-token': tok1 } })).sc === 400);
  check('oversized device name → 400', (await ingest({ body: { device: 'x'.repeat(70), v: 1 }, headers: { 'x-ingest-token': tok1 } })).sc === 400);
  const str = await ingest({ body: { device: 'strdev', note: 'x'.repeat(80), ok: 'short' }, headers: { 'x-ingest-token': tok1 } });
  check('long strings dropped, short kept', str.body.ok === true && str.body.ok
    && (await handler(routes.find((r) => r.method === 'GET' && r.path === '/telemetry'))).body.devices.strdev.readings.note === undefined
    && (await handler(routes.find((r) => r.method === 'GET' && r.path === '/telemetry'))).body.devices.strdev.readings.ok === 'short');

  // history cap: push 60 samples, expect the ring to stay at 48
  for (let i = 0; i < 60; i++) await ingest({ body: { device: 'ring', n: i }, headers: { 'x-ingest-token': tok1 } });
  const ring = (await handler(routes.find((r) => r.method === 'GET' && r.path === '/telemetry'))).body.devices.ring;
  check('history caps at 48', ring.history.length === 48 && ring.readings.n === 59, ring.history.length);

  // fleet cap: 32 devices max — a 33rd evicts the device silent the longest
  for (let i = 0; i < 33; i++) {
    const name = i < 32 ? `fleet-${String(i).padStart(2, '0')}` : 'ring'; // re-touch 'ring' so a fleet device must go
    await ingest({ body: { device: name, n: 1 }, headers: { 'x-ingest-token': tok1 } });
  }
  const fleet = (await handler(routes.find((r) => r.method === 'GET' && r.path === '/telemetry'))).body.devices;
  check('fleet capped at 32 devices', Object.keys(fleet).length <= 32, Object.keys(fleet).length);

  // ---- auto-prune: devices silent for a week drop out on read --------------
  const st2 = stores.telemetry.data.data;
  st2.devices['ghost'] = { readings: { v: 1 }, ts: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(), history: [] };
  const afterPrune = (await handler(routes.find((r) => r.method === 'GET' && r.path === '/telemetry'))).body;
  check('week-old devices pruned on read', !afterPrune.devices.ghost && Object.keys(afterPrune.devices).length >= 1, Object.keys(afterPrune.devices));

  // ---- rotation -------------------------------------------------------------
  const tok2 = (await handler(routes.find((r) => r.path === '/telemetry/token' && r.method === 'POST'))).body.token;
  check('rotation changes the token', tok2 !== tok1 && /^[0-9a-f]{48}$/.test(tok2));
  check('old token rejected after rotation', (await ingest({ body: { device: 'x', v: 1 }, headers: { 'x-ingest-token': tok1 } })).sc === 401);
  check('new token accepted', (await ingest({ body: { device: 'x', v: 1 }, headers: { 'x-ingest-token': tok2 } })).body.ok === true);
  const cleared = await handler(routes.find((r) => r.method === 'DELETE' && r.path === '/telemetry'));
  check('clear keeps the token, drops devices', cleared.body.ok === true
    && Object.keys((await handler(routes.find((r) => r.method === 'GET' && r.path === '/telemetry'))).body.devices).length === 0
    && stores.telemetry.data.data.token === tok2);

  // ---- agent tool -----------------------------------------------------------
  const empty = await plugin.execute({ action: 'readings' }, ctx);
  check('readings on empty store stays friendly', empty.success === true && /No device/.test(empty.message), empty);
  await ingest({ body: { device: 'holai-climate', temperatureC: 22.5, humidityPercent: 40 }, headers: { 'x-ingest-token': tok2 } });
  await ingest({ body: { device: 'holai-light', lightOn: true }, headers: { 'x-ingest-token': tok2 } });
  const all = await plugin.execute({ action: 'readings' }, ctx);
  check('readings lists devices with values + age', all.success === true && /holai-climate: temperatureC 22.5/.test(all.message) && /last seen/.test(all.message), all.message);
  const one = await plugin.execute({ action: 'readings', device: 'light' }, ctx);
  check('readings filters by device', one.success === true && /holai-light/.test(one.message) && !/holai-climate/.test(one.message), one.message);
  const none = await plugin.execute({ action: 'readings', device: 'absent' }, ctx);
  check('unknown device fails humanly', none.success === false && /no readings/.test(none.error), none);
  // small models mangle the device filter — placeholders, spaces, case
  const mangled = await plugin.execute({ action: 'readings', device: 'holai-climate-…' }, ctx);
  check('readings filter tolerates a pasted placeholder', mangled.success === true && /holai-climate/.test(mangled.message) && !/holai-light/.test(mangled.message), mangled);
  const spaced = await plugin.execute({ action: 'readings', device: 'Holai Climate' }, ctx);
  check('readings filter tolerates spaces + case', spaced.success === true && /holai-climate/.test(spaced.message), spaced);
  check('readings data carries no history blobs', JSON.stringify(all.data.devices['holai-climate']).length < 400, all.data.devices['holai-climate']);
  const list = await plugin.execute({ action: 'list' }, ctx);
  check('list action hints at readings', /readings/.test(list.message), list.message);

  // ---- runtime dashboard widgets (client home tiles) ------------------------
  check('exports the runtime widgets() hook', typeof plugin.widgets === 'function');
  check('widget page exists', fs.existsSync(path.join(BASE, 'plugins/esphome/ui/widgets/device.html')));
  const cards = await plugin.widgets(ctx);
  check('widget card per reporting device', cards.length === 2
    && cards.every((c) => c.entry.startsWith('widgets/device.html?dev=')), cards.map((c) => c.id));
  check('widget card title/id is the device name', cards.some((c) => c.title === 'holai-climate' && c.id === 'device-holai-climate')
    && cards.some((c) => c.title === 'holai-light'), cards);
  check('widget card offers settings at 2×2', cards.every((c) => c.settings === true && c.size[0] === 2 && c.size[1] === 2), cards);
  // a week-silent device gets no card (matches the 7-day telemetry prune)
  stores.telemetry.data.data.devices.ghost = { readings: { v: 1 }, ts: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(), history: [] };
  const cardsGhost = await plugin.widgets(ctx);
  check('week-silent device gets no card', cardsGhost.length === 2 && cardsGhost.every((c) => c.id !== 'device-ghost'), cardsGhost.map((c) => c.id));
  delete stores.telemetry.data.data.devices.ghost;
  const keepDevices = stores.telemetry.data.data.devices;
  stores.telemetry.data.data.devices = {};
  check('empty store → no cards', (await plugin.widgets(ctx)).length === 0);
  stores.telemetry.data.data.devices = keepDevices;
  const enTable = JSON.parse(fs.readFileSync(path.join(BASE, 'plugins/esphome/ui/i18n/en.json'), 'utf8'));
  const ruTable = JSON.parse(fs.readFileSync(path.join(BASE, 'plugins/esphome/ui/i18n/ru.json'), 'utf8'));
  check('widget i18n keys in en + ru', ['W_LOADING', 'W_NO_DATA', 'W_CHARTS', 'LBL_TEMPERATURE', 'LBL_BATTERY_V']
    .every((k) => enTable[k] && ruTable[k]), { en: enTable.W_CHARTS, ru: ruTable.W_CHARTS });

  // ---- config name validation (display label, id is slugged) ---------------
  const badName = await handler(routes.find((r) => r.method === 'POST' && r.path === '/configs'), {
    body: { name: 'x'.repeat(70), yaml: 'esphome:\n  name: y\n' },
  });
  check('oversized name rejected', badName.sc === 400, badName.body);
  const fancy = await handler(routes.find((r) => r.method === 'POST' && r.path === '/configs'), {
    body: { name: 'Temp/humidity + (battery)', yaml: 'esphome:\n  name: y\n' },
  });
  check('name allows / + ( ) . ,', fancy.sc === 201, fancy.body);

  // ---- per-config device secrets + compile hand-off -------------------------
  const made = await handler(routes.find((r) => r.method === 'POST' && r.path === '/configs'), {
    body: { name: 'Secret test', yaml: 'esphome:\n  name: secret-test\n' },
  });
  check('custom config created for secrets test', made.sc === 201, made.body);
  const sid = made.body.id;
  check('secrets start empty', Object.keys((await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'GET'), { params: { id: sid } })).body).length === 0);
  check('secrets on unknown config → 404', (await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'GET'), { params: { id: 'nope' } })).sc === 404);
  const secPut = await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'PUT'), {
    params: { id: sid },
    headers: { host: '192.168.55.7:8080' },
    body: { wifi_ssid: 'net', wifi_password: 'pass1', ingest_token: 'tok', api_key: '' },
  });
  check('secrets saved', secPut.body.ok === true, secPut.body);
  const secGet = (await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'GET'), { params: { id: sid } })).body;
  check('secrets round trip', secGet.wifi_ssid === 'net' && secGet.wifi_password === 'pass1' && secGet.ingest_token === 'tok' && secGet.api_key === '', secGet);
  check('ingest URL derived from the dashboard host', secGet.holai_core_url === 'http://192.168.55.7:8080/api/v1/plugins/esphome/telemetry', secGet.holai_core_url);
  // installer-detected LAN address fills the gap when the save comes from localhost
  ctx.env.HOLAI_LAN_URL = 'http://10.40.0.5:8080';
  await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'PUT'), {
    params: { id: sid }, headers: { host: 'localhost:8080' }, body: { wifi_ssid: 'net2' },
  });
  ctx.env.HOLAI_LAN_URL = '';
  const secEnv = (await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'GET'), { params: { id: sid } })).body;
  check('HOLAI_LAN_URL env fills a localhost save', secEnv.holai_core_url === 'http://10.40.0.5:8080/api/v1/plugins/esphome/telemetry', secEnv.holai_core_url);
  await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'PUT'), {
    params: { id: sid }, headers: { host: 'localhost:8080' }, body: { wifi_ssid: 'net2' },
  });
  const secKeep = (await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'GET'), { params: { id: sid } })).body;
  check('a localhost save keeps the previous url', secKeep.holai_core_url === 'http://10.40.0.5:8080/api/v1/plugins/esphome/telemetry' && secKeep.wifi_ssid === 'net2', secKeep);

  // ---- deep sleep (battery power saving) ------------------------------------
  const presetYaml = fs.readFileSync(path.join(BASE, 'plugins/esphome/presets/holai-climate-sensor-dht22-esp32-c3.yaml'), 'utf8');
  const sleepYaml = plugin.applyDeepSleep(presetYaml, 5);
  check('deep sleep: block + duration added', /deep_sleep:\n  id: deep_sleep_ctrl\n  sleep_duration: 5min\n/.test(sleepYaml), sleepYaml.slice(-260));
  check('deep sleep: wake window replaces the push interval', /- interval: 30s/.test(sleepYaml) && !/- interval: 60s/.test(sleepYaml));
  check('deep sleep: waits for Wi-Fi before pushing, sleeps after', /wait_until:[\s\S]*?wifi\.connected:[\s\S]*?timeout: 120s/.test(sleepYaml)
    && sleepYaml.indexOf('wifi.connected:') < sleepYaml.indexOf('http_request.post')
    && sleepYaml.indexOf('http_request.post') < sleepYaml.indexOf('deep_sleep.enter'), sleepYaml.slice(sleepYaml.indexOf('wait_until'), sleepYaml.indexOf('deep_sleep.enter')));
  check('deep sleep: push flushes, disconnects cleanly, sleeps', (() => {
    const L = sleepYaml.split('\n');
    const d = L.findIndex((l) => l.includes('- delay: 2s'));
    const w = L.findIndex((l) => l.includes('- wifi.disable:'));
    const s = L.findIndex((l) => l.includes('deep_sleep.enter:'));
    return d !== -1 && d < w && w < s;
  })());
  check('deep sleep: wifi hardened for the wake cycle', /power_save_mode: none/.test(sleepYaml) && /storage: rtc/.test(sleepYaml), sleepYaml.slice(0, 500));
  check('deep sleep: hardened keys live under wifi:', (() => {
    const L = sleepYaml.split('\n');
    const w = L.findIndex((l) => /^wifi:\s*$/.test(l));
    return L.slice(w, w + 10).some((l) => l.trim() === 'power_save_mode: none') && L.slice(w, w + 10).some((l) => l.trim() === 'storage: rtc');
  })());
  check('deep sleep: slow sensors capped to 15s', /update_interval: 15s/.test(sleepYaml) && !/update_interval: 60s/.test(sleepYaml));
  const again = plugin.applyDeepSleep(sleepYaml, 7);
  check('deep sleep: re-patch is idempotent', (again.match(/deep_sleep:/g) || []).length === 1
    && (again.match(/deep_sleep\.enter/g) || []).length === 1 && /sleep_duration: 7min/.test(again) && /fast_connect/.test(again)
    && (again.match(/power_save_mode/g) || []).length === 1, again.slice(-300));
  check('deep sleep: two-minute variant', /sleep_duration: 2min/.test(plugin.applyDeepSleep(presetYaml, 2)));
  // the user-config shape (15 s sensors + a 60 s battery ADC, 1min push interval)
  const mixed = 'sensor:\n  - platform: x\n    update_interval: 60s\n  - platform: y\n    update_interval: 15s\ninterval:\n  - interval: 1min\n    then:\n      - http_request.post:\n          url: x\n';
  const mixedOut = plugin.applyDeepSleep(mixed, 5);
  check('deep sleep: user-config shape patched too', /update_interval: 15s/.test(mixedOut) && !/update_interval: 60s/.test(mixedOut)
    && /- interval: 30s/.test(mixedOut), mixedOut);
  // the boiler-room shape: the push lambda's last args line is the LAST line of
  // the config — an insert computed from a stale block end once landed inside
  // the str_sprintf call and folded the remaining args line into the
  // deep_sleep.enter id (space in an id → esphome refuses to compile)
  const tailLambda = 'sensor:\n  - platform: x\n    id: s1\ninterval:\n  - interval: 60s\n    then:\n      - if:\n          condition:\n            lambda: \'return id(s1).has_state();\'\n          then:\n            - http_request.post:\n                url: !secret holai_core_url\n                request_headers:\n                  Content-Type: "application/json"\n                body: !lambda |-\n                  return str_sprintf(\n                    "{\\"device\\":\\"d\\",\\"temperatureC\\":%.2f}",\n                    id(s1).state);\n';
  const tailOut = plugin.applyDeepSleep(tailLambda, 5);
  const tailLines = tailOut.split('\n');
  const iFmt = tailLines.findIndex((l) => l.includes('str_sprintf('));
  const iArg = tailLines.findIndex((l) => l.includes('id(s1).state);'));
  const iSleepLine = tailLines.findIndex((l) => l.includes('deep_sleep.enter:'));
  check('deep sleep: splice never lands inside the push lambda', iArg - iFmt === 2 && iFmt > 0
    && tailLines[iFmt + 1].includes('%.2f}') && iSleepLine > iArg, tailLines.slice(iFmt, iSleepLine + 1).join('\n'));
  check('deep sleep: sleep goes after the whole lambda (lambda ends the config)', tailLines[iArg + 1].includes('# let the HTTP push flush'), tailLines.slice(iArg, iSleepLine + 1).join('\n'));
  // guards: live streamers and switched devices must not sleep
  const throws400 = (y) => { try { plugin.applyDeepSleep(y, 5); return false; } catch (e) { return e.status === 400; } };
  check('deep sleep: voice satellite refused (api:)', throws400('api:\n  encryption:\n    key: x\nsensor:\n  - platform: x\ninterval:\n  - interval: 60s\n    then:\n      - http_request.post:\n          url: x\n'));
  check('deep sleep: relay light refused (no sensor block)', throws400('light:\n  - platform: binary\ninterval:\n  - interval: 60s\n    then:\n      - http_request.post:\n          url: x\n'));
  check('deep sleep: no push block refused', throws400('sensor:\n  - platform: x\n'));
  check('deep sleep: interval without then: refused', throws400('sensor:\n  - platform: x\ninterval:\n  - interval: 60s\n    http_request.post:\n      url: x\n'));
  // storage: rtc exists on every ESP32 except the C2/C61 — those take the boolean form
  const boolYaml = 'esp8266:\n  board: nodemcuv2\nsensor:\n  - platform: x\n    id: s1\nwifi:\n  ssid: x\ninterval:\n  - interval: 60s\n    then:\n      - http_request.post:\n          url: x\n';
  check('deep sleep: boolean fast_connect off ESP32', /fast_connect: on/.test(plugin.applyDeepSleep(boolYaml, 5)) && !/storage: rtc/.test(plugin.applyDeepSleep(boolYaml, 5)));
  const c2Yaml = 'esp32:\n  board: esp32-c2-devkitm-1\n  framework:\n    type: esp-idf\nsensor:\n  - platform: x\n    id: s1\nwifi:\n  ssid: x\ninterval:\n  - interval: 60s\n    then:\n      - http_request.post:\n          url: x\n';
  check('deep sleep: C2 boards fall back to boolean fast_connect', /fast_connect: on/.test(plugin.applyDeepSleep(c2Yaml, 5)) && !/storage: rtc/.test(plugin.applyDeepSleep(c2Yaml, 5)));
  const c3Yaml = 'esp32:\n  board: esp32-c3-devkitm-1\n  framework:\n    type: esp-idf\nsensor:\n  - platform: x\n    id: s1\nwifi:\n  ssid: x\ninterval:\n  - interval: 60s\n    then:\n      - http_request.post:\n          url: x\n';
  check('deep sleep: C3 boards keep connection details in RTC', /storage: rtc/.test(plugin.applyDeepSleep(c3Yaml, 5)));
  // the settings ride the same secrets store (but never into secrets.yaml)
  await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'PUT'), {
    params: { id: sid }, headers: { host: 'localhost:8080' }, body: { wifi_ssid: 'net2', deep_sleep: true, deep_sleep_minutes: 5 },
  });
  const secSleep = (await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'GET'), { params: { id: sid } })).body;
  check('deep sleep settings stored with the config', secSleep.deep_sleep === true && secSleep.deep_sleep_minutes === 5, secSleep);
  check('deep sleep settings are build-only (not esphome secrets)', !/deep_sleep/.test((() => {
    const sec = plugin.secretsFor(sid);
    return ['wifi_ssid', 'wifi_password', 'holai_core_url', 'ingest_token', 'api_key'].map((k) => sec[k]).join('|');
  })()));
  check('deep sleep minutes validated', (await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'PUT'), { params: { id: sid }, body: { deep_sleep_minutes: 999 } })).sc === 400);
  await handler(routes.find((r) => r.path === '/configs/:id/secrets' && r.method === 'PUT'), {
    params: { id: sid }, headers: { host: 'localhost:8080' }, body: { deep_sleep: false },
  });
  // readings tool: the deep-sleep cadence is called out, not read as a dead device
  const nowTs = Date.now();
  stores.telemetry.data.data.devices.sleeper = {
    readings: { temperatureC: 20 },
    ts: new Date(nowTs).toISOString(),
    history: [
      { ts: new Date(nowTs - 5.5 * 60000).toISOString(), temperatureC: 20 },
      { ts: new Date(nowTs).toISOString(), temperatureC: 20.1 },
    ],
  };
  const sleepMsg = await plugin.execute({ action: 'readings' }, ctx);
  check('readings flags the deep-sleep cadence', /sleeper:.*deep-sleeps between pushes/.test(sleepMsg.message), sleepMsg.message);
  delete stores.telemetry.data.data.devices.sleeper;

  // ---- per-device aliases (assistant matching in any language) -------------
  check('aliases on a non-reporting device → 404', (await handler(routes.find((r) => r.path === '/telemetry/:device/aliases' && r.method === 'PUT'), { params: { device: 'ghost' }, body: { aliases: 'x' } })).sc === 404);
  const aliasPut = await handler(routes.find((r) => r.path === '/telemetry/:device/aliases' && r.method === 'PUT'), {
    params: { device: 'holai-climate' }, body: { aliases: 'котельная, котельной,  Kesselraum ' },
  });
  check('aliases saved', aliasPut.body.ok === true && JSON.stringify(aliasPut.body.aliases) === JSON.stringify(['котельная', 'котельной', 'Kesselraum']), aliasPut.body);
  check('aliases survive a fresh push', (() => {
    ingest({ body: { device: 'holai-climate', temperatureC: 23 }, headers: { 'x-ingest-token': tok2 } });
    const st = stores.telemetry.data.data.devices['holai-climate'];
    return st.aliases && st.aliases.length === 3;
  })());
  const aliasRead = await plugin.execute({ action: 'readings', device: 'котельной' }, ctx);
  check('readings matches an inflected RU alias', aliasRead.success === true && /holai-climate/.test(aliasRead.message) && !/holai-light/.test(aliasRead.message), aliasRead);
  const aliasDe = await plugin.execute({ action: 'readings', device: 'Kesselraum' }, ctx);
  check('readings matches an alias in any language', aliasDe.success === true && /holai-climate/.test(aliasDe.message), aliasDe);
  const cardsAlias = await plugin.widgets(ctx);
  check('widget card title prefers the alias', cardsAlias.some((c) => c.id === 'device-holai-climate' && c.title === 'котельная'), cardsAlias.map((c) => `${c.id}=${c.title}`));

  // ---- long history (charts) — per-day sample rows + aggregation route ------
  const histRoute = routes.find((r) => r.path === '/telemetry/:device/history' && r.method === 'GET');
  check('history route exists, user-gated', Boolean(histRoute) && histRoute.role === 'user');
  check('pushes record per-day sample rows', (() => {
    ingest({ body: { device: 'holai-climate', temperatureC: 21.0 }, headers: { 'x-ingest-token': tok2 } });
    const keys = stores['hist-index'].data.keys || [];
    return keys.some((k) => k.startsWith('hist-holai-climate-'));
  })());
  // backfill a spread of samples so the buckets have something to aggregate
  const day = (msAgo) => new Date(Date.now() - msAgo).toISOString().slice(0, 10);
  const key = `hist-holai-climate-${day(0)}`;
  stores[key] = stores[key] || { data: {}, get(k, f) { return this.data[k] ?? f; }, set(k, v) { this.data[k] = v; } };
  const backfill = [];
  for (let i = 0; i < 24; i++) backfill.push([Date.now() - (24 - i) * 3600 * 1000, { temperatureC: 20 + (i % 5) }]);
  stores[key].data.data = backfill;
  const histEmpty = await handler(histRoute, { params: { device: 'nope' } });
  check('history of an unknown device → empty shape', histEmpty.body.empty === true && histEmpty.body.samples === 0, histEmpty.body);
  const histTemp = await handler(histRoute, { params: { device: 'holai-climate' }, query: { code: 'temperatureC' } });
  check('history aggregates with avg/min/max', histTemp.body.code === 'temperatureC' && histTemp.body.kind === 'sensor'
    && histTemp.body.series.length >= 10 && Number.isFinite(histTemp.body.avg) && Number.isFinite(histTemp.body.min) && Number.isFinite(histTemp.body.max), histTemp.body);
  check('history auto-buckets by span (7 d → 30 min)', histTemp.body.bucketMs === 1800000, histTemp.body.bucketMs);
  const histDay = await handler(histRoute, { params: { device: 'holai-climate' }, query: { code: 'temperatureC', from: Date.now() - 12 * 3600000, to: Date.now() } });
  check('history honors from/to', histDay.body.from === Date.now() - 12 * 36000000 + 0 || histDay.body.series.every(([t]) => t >= histDay.body.from), histDay.body.series.length);
  // a multi-day history read must not materialize empty day rows (db bloat)
  const histDays = () => Object.keys(stores).filter((k) => /^hist-holai-climate-\d{4}/.test(k));
  check('history read does not materialize empty day rows', histDays().length === 1, histDays().join(', '));
  check('booleans/strings never enter the history rows', (() => {
    ingest({ body: { device: 'holai-light', lightOn: true, note: 'x' }, headers: { 'x-ingest-token': tok2 } });
    const keys = (stores['hist-index'].data.keys || []).filter((k) => k.startsWith('hist-holai-light-'));
    return keys.length === 0;
  })());
  // retention: a 400-day-old day row is pruned on the next history read
  const oldKey = `hist-holai-climate-${day(400 * 24 * 3600 * 1000)}`;
  stores[oldKey] = stores[oldKey] || { data: {}, get(k, f) { return this.data[k] ?? f; }, set(k, v) { this.data[k] = v; } };
  stores[oldKey].data.data = [[Date.now() - 400 * 24 * 3600 * 1000, { temperatureC: 5 }]];
  stores['hist-index'].data.keys = [...(stores['hist-index'].data.keys || []), oldKey];
  await handler(histRoute, { params: { device: 'holai-climate' }, query: { code: 'temperatureC' } });
  check('history prunes year-old day rows', stores[oldKey].data.data.length === 0, stores[oldKey].data.data.length);
  // the flash-wizard manifest prefers the device name from the build record
  const mfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-'));
  fs.writeFileSync(path.join(mfDir, 'firmware.factory.bin'), Buffer.alloc(4));
  const mf = plugin.manifestFor({ config: 'cfg-id', dir: mfDir, family: 'ESP32-C3', device: 'boiler-room-temprature' }, '/x', '?token=t');
  check('manifest name is the device name, not the config id', mf.name === 'holai boiler-room-temprature', mf.name);
  const mf2 = plugin.manifestFor({ config: 'cfg-id', dir: mfDir, family: 'ESP32-C3' }, '/x', '');
  check('manifest falls back to the config id without a device', mf2.name === 'holai cfg-id', mf2.name);

  // the compile call must carry the stored secrets to the builder
  {
    let captured = null;
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      captured = { url: String(url), body: JSON.parse(opts.body) };
      return { ok: true, json: async () => ({ files: {} }) };
    };
    try {
      await plugin.buildRemote(sid, ctx, 'http://127.0.0.1:1');
    } finally {
      globalThis.fetch = realFetch;
    }
    check('build POSTs to the builder compile endpoint', captured?.url.endsWith(`/compile/${sid}`), captured?.url);
    check('build carries yaml + secrets', captured?.body?.yaml.includes('secret-test')
      && captured?.body?.secrets?.wifi_password === 'pass1' && captured?.body?.secrets?.holai_core_url?.includes('/telemetry'), captured?.body?.secrets);
  }

  // the flash wizard cannot send our bearer header — the token rides in the
  // manifest URL and on every part path
  const bdir2 = path.join(dataDir, `build-${sid}`);
  fs.mkdirSync(bdir2, { recursive: true });
  fs.writeFileSync(path.join(bdir2, 'firmware.factory.bin'), Buffer.alloc(8));
  const manTok = (await handler(routes.find((r) => r.method === 'GET' && r.path === '/build/:id/manifest'), {
    params: { id: sid }, headers: { authorization: 'Bearer jwt123' },
  })).body;
  check('manifest route rides the query token to the parts', manTok.builds[0].parts[0].path.includes('?token=jwt123'), manTok.builds[0].parts);

  // ---- presets: holai-only (no HA claims), HTTP push present ----------------
  const presets = fs.readdirSync(path.join(BASE, 'plugins/esphome/presets')).filter((f) => f.endsWith('.yaml'));
  check('climate presets exist for ESP32 + ESP32-C3', presets.includes('holai-climate-sensor-dht22-esp32.yaml') && presets.includes('holai-climate-sensor-dht22-esp32-c3.yaml'), presets);
  const allPresetText = presets.map((f) => fs.readFileSync(path.join(BASE, 'plugins/esphome/presets', f), 'utf8')).join('\n');
  check('presets never mention Home Assistant', !/home.assistant/i.test(allPresetText));
  for (const f of presets) {
    const yaml = fs.readFileSync(path.join(BASE, 'plugins/esphome/presets', f), 'utf8');
    const isSatellite = f.includes('satellite');
    if (isSatellite) continue; // the voice satellite keeps its api: (voice transport)
    check(`${f}: pushes telemetry over HTTP`, yaml.includes('http_request.post') && yaml.includes('ingest_token') && yaml.includes('holai_core_url'));
    check(`${f}: request_headers key (headers: fails validation)`, /request_headers:/.test(yaml) && !/^\s+headers:/m.test(yaml));
    check(`${f}: no api: block, no api_key secret`, !/^api:/m.test(yaml) && !yaml.includes('api_key'));
  }
  const c3 = fs.readFileSync(path.join(BASE, 'plugins/esphome/presets/holai-climate-sensor-dht22-esp32-c3.yaml'), 'utf8');
  check('C3 preset pins the C3 board', c3.includes('board: esp32-c3-devkitm-1'));
  check('C3 family detected from the YAML', plugin.chipFromYaml(c3) === 'ESP32-C3', plugin.chipFromYaml(c3));
  const esp32 = fs.readFileSync(path.join(BASE, 'plugins/esphome/presets/holai-climate-sensor-dht22-esp32.yaml'), 'utf8');
  check('classic preset detected as ESP32', plugin.chipFromYaml(esp32) === 'ESP32', plugin.chipFromYaml(esp32));

  // ---- manifest: modern esphome factory image → single part at offset 0 ----
  {
    const bdir = path.join(dataDir, 'build-x');
    fs.mkdirSync(bdir, { recursive: true });
    fs.writeFileSync(path.join(bdir, 'firmware.factory.bin'), Buffer.alloc(16));
    const man = plugin.manifestFor({ config: 'x', dir: bdir, family: 'ESP32-C3' }, '/p');
    check('factory image manifest: one part at 0', man.builds[0].parts.length === 1
      && man.builds[0].parts[0].offset === 0 && man.builds[0].parts[0].path === '/p/firmware.factory.bin', man.builds);
    check('factory image manifest keeps the chip family', man.builds[0].chipFamily === 'ESP32-C3');
    fs.rmSync(bdir, { recursive: true, force: true });
  }

  // ---- vendored ESP Web Tools still local (no CDN at page open) -------------
  const ui = fs.readFileSync(path.join(BASE, 'plugins/esphome/ui/index.html'), 'utf8');
  check('page imports the vendored install button', ui.includes('/plugins-ui/esphome/vendor/install-button.js') && !ui.includes('unpkg.com'));
  check('web.esphome.io removed from the page', !ui.includes('web.esphome.io') && !ui.includes('webBtn'));

  // ---- i18n ×7 --------------------------------------------------------------
  const langs = ['en', 'ru', 'de', 'es', 'fr', 'nl', 'pl'];
  for (const l of langs) {
    const table = JSON.parse(fs.readFileSync(path.join(BASE, `plugins/esphome/ui/i18n/${l}.json`), 'utf8'));
    check(`${l}: telemetry strings translated`, ['TELE_TITLE', 'TELE_NONE', 'SEC_TITLE', 'ROT_CONFIRM', 'SEC_REGEN', 'SEC_URL_AUTO', 'SEC_APIKEY_HINT', 'SEC_REQ', 'SEC_EYE', 'ST_COMPILING', 'BUILD_LOG'].every((k) => typeof table[k] === 'string' && table[k].length > 3));
    check(`${l}: removed keys stay removed`, !table.TELE_TOKEN && !table.TOK_TITLE && !table.SEC_URL && !table.ST_FLASHING);
    check(`${l}: removed panel buttons are gone`, !table.TELE_TOKEN && !table.TELE_ROTATE && !table.TELE_CLEAR && !table.TOK_TITLE);
  }

  fs.rmSync(dataDir, { recursive: true, force: true });
  if (failures) { console.log(`\n${failures} check(s) FAILED`); process.exit(1); }
  console.log('\nall esphome plugin checks passed');
})();
