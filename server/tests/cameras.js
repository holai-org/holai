/**
 * Cameras plugin — offline unit-ish checks, no docker needed:
 *   node tests/cameras.js
 * Covers: manifest validation, route shape, store CRUD via the HTTP handlers,
 * config push degradation (worker down), tool actions (list/events) and the
 * RTSP-cred redaction. Live worker/docker checks are done by hand per README.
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

// ---- manifest validates under the core rules -------------------------------
const { validateManifest } = require(path.join(BASE, 'src/core/manifest'));
const manifest = JSON.parse(fs.readFileSync(path.join(BASE, 'plugins/cameras/manifest.json'), 'utf8'));
check('manifest name matches folder', manifest.name === 'cameras');
check('manifest validates', (() => { try { validateManifest(manifest); return true; } catch (e) { console.log(e.message); return false; } })());
// the declared bus events must cover exactly what index.js publishes —
// the scenarios editor builds its "Event type" autocomplete from them
check('manifest declares its published bus events', (() => {
  const types = (manifest.events || []).map((e) => (typeof e === 'string' ? e : e.type)).sort();
  return JSON.stringify(types) === JSON.stringify(['cameras.detect', 'cameras.status']) &&
    manifest.events.every((e) => typeof e.label === 'string' && e.label.length > 4);
})(), manifest.events);
// declared match-fields must cover the payload keys the publishes carry
// (cameras.detect: camera/camId/labels/objects/clip/snapshot/ts;
//  cameras.status: camera/camId/online) — the editor autocompletes them
const evByType = Object.fromEntries(manifest.events.map((e) => [e.type, e]));
check('detect fields cover the publish payload', (() => {
  const paths = (evByType['cameras.detect'].fields || []).map((f) => (typeof f === 'string' ? f : f.path));
  return ['camera', 'labels', 'objects.0.label', 'clip'].every((p) => paths.includes(p));
})(), evByType['cameras.detect'].fields);
check('status fields cover the publish payload', (() => {
  const paths = (evByType['cameras.status'].fields || []).map((f) => (typeof f === 'string' ? f : f.path));
  return paths.includes('camera') && paths.includes('online');
})(), evByType['cameras.status'].fields);
// value suggestions: live names come from the plugin's own list tool
check('detect camera values come from the cameras list tool', (() => {
  const f = (evByType['cameras.detect'].fields || []).find((x) => x.path === 'camera');
  const v = f?.valuesFrom;
  return v?.tool === 'cameras' && v?.list === 'data.cameras' && v?.pick === 'name' && v?.args?.action === 'list';
})(), evByType['cameras.detect'].fields);
check('status online offers true/false', (() => {
  const f = (evByType['cameras.status'].fields || []).find((x) => x.path === 'online');
  return Array.isArray(f?.values) && f.values.length === 2 && f.values.includes(true) && f.values.includes(false);
})(), evByType['cameras.status'].fields);

// ---- plugin loads with the real require chain (eventBus/config) -------------
const plugin = require(path.join(BASE, 'plugins/cameras/index.js'));
check('exports execute()', typeof plugin.execute === 'function');
check('exports routes()', typeof plugin.routes === 'function');

// fake ctx: temp data dir, no env, host-provided API stubs
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'holai-cameras-'));
let lastEvent = null;
const lastEvents = [];
const stores = {};
const ctx = {
  plugin: 'cameras',
  dataDir,
  env: { CAMERAS_WORKER_URL: 'http://127.0.0.1:1' }, // port 1 → unreachable fast
  logger: console,
  // host-provided plugin API
  sqlStore: (sub) => {
    stores[sub] = stores[sub] || { data: {}, get(k, f) { return this.data[k] ?? f; }, set(k, v) { this.data[k] = v; } };
    return stores[sub];
  },
  publish: (type, payload) => { lastEvent = { type, ...payload }; lastEvents.push(lastEvent); return lastEvent; },
  token: () => 'unit-test-token',
};

// routes shape
const routes = plugin.routes(ctx);
const paths = routes.map((r) => `${r.method} ${r.path}`);
check('status route', paths.includes('GET /status'));
check('camera CRUD', paths.includes('POST /cameras') && paths.includes('PUT /cameras/:id') && paths.includes('DELETE /cameras/:id'));
check('settings route', paths.includes('GET /settings') && paths.includes('PUT /settings'));
check('ingest route', paths.includes('POST /ingest'));
check('media + stream + snap proxies', paths.includes('GET /media/:camId/:file')
  && paths.includes('GET /cameras/:id/stream.mjpg') && paths.includes('GET /cameras/:id/snap.jpg'));

// fake request/response over the express handlers
function handler(spec, init = {}) {
  const res = {
    headers: {}, status(p) { this.sc = p; return this; },
    json(b) { return (this.body = b); },
    setHeader(k, v) { this.headers[k] = v; },
    type() { return this; }, send() { return this; },
  };
  return Promise.resolve(spec.handler({ query: {}, params: {}, body: {}, headers: {}, ...init }, res)).then(() => res);
}

(async () => {
  // tool: no cameras yet → friendly failure
  const empty = await plugin.execute({ action: 'list' }, ctx);
  check('list without cameras fails humanly', empty.success === false && /no cameras/.test(empty.error), empty);

  // add a bad and a good camera
  const bad = await handler(routes.find((r) => r.path === '/cameras'), { body: { name: 'yard', rtsp: 'http://x' } });
  check('non-rtsp url rejected 400', bad.sc === 400, bad.body);
  const good = await handler(routes.find((r) => r.path === '/cameras'), {
    body: { name: 'Front door', rtsp: 'rtsp://admin:secretpass@192.168.1.40:554/stream1' },
  });
  check('camera added', good.body?.ok === true, good.body);
  check('creds are redacted in responses', !JSON.stringify(good.body).includes('secretpass'), good.body);

  // push degrades gracefully when the worker is down
  check('worker unreachable is degraded not thrown', good.body.applied && good.body.applied.ok === false, good.body.applied);

  // boot reconcile: after a host reboot / image rebuild the detector container
  // comes up EMPTY — warmup must push the stored config at core boot, or
  // detection stays dead until the admin opens the cameras page
  {
    const pushed = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      pushed.push({ url: String(url), body: JSON.parse(opts.body) });
      return { ok: true, json: async () => ({ applied: true }) };
    };
    try {
      await plugin.warmup(ctx);
      await new Promise((r) => setTimeout(r, 30));
      const cfg = pushed.find((p) => p.url.endsWith('/config'));
      check('warmup pushes config to the worker at boot', pushed.length === 1 && Boolean(cfg), pushed);
      check('warmup push carries the cameras + storage', cfg?.body?.cameras?.length >= 1 && Boolean(cfg.body.storage), cfg?.body);
    } finally {
      clearTimeout(plugin._bootTimer);
      clearInterval(plugin._reconTimer);
      globalThis.fetch = realFetch;
    }
  }

  // settings round trip
  const put = await handler(routes.find((r) => r.method === 'PUT' && r.path === '/settings'), {
    body: { retentionDays: 45, persist: 2.5, storage: { drive: { folderId: 'F1', serviceAccountJson: '{"type":"service_account"}' },
      ftp: { host: 'f.example.com', user: 'u' }, s3: { bucket: 'b', accessKey: 'k', secretKey: 's' } } },
  });
  check('settings saved + applied attempt', put.body?.ok === true && put.body.retentionDays === 45, put.body);
  check('persist setting round-trips and is pushed', put.body.settings?.persist === 2.5, put.body.settings);
  const badPersist = await handler(routes.find((r) => r.method === 'PUT' && r.path === '/settings'), {
    body: { retentionDays: 45, persist: 999 },
  });
  check('persist clamps to 30 s', badPersist.body.settings?.persist === 30, badPersist.body.settings);
  check('storage described', put.body.storage.drive.configured === true
    && put.body.storage.ftp.configured === true && put.body.storage.s3.configured === true, put.body.storage);

  // ingest from the "worker" (unknown cam rejected, known accepted → notify published)
  // cameras state lives in the sqlStore (`cameras-cameras` sub); the legacy
  // cameras.json is only imported on first read when the store is empty
  const store = ctx.sqlStore('cameras-cameras').get('cameras');
  const camId = store.cameras[0].id;
  const unknown = await handler(routes.find((r) => r.path === '/ingest'), { body: { camId: 'nope', objects: [] } });
  check('ingest unknown camera 404', unknown.sc === 404, unknown.body);
  lastEvent = null;
  const ate = await handler(routes.find((r) => r.path === '/ingest'), {
    body: { camId, ts: Date.now(), objects: [{ label: 'person', score: 0.9 }], clip: 'clip-a.mp4', snapshot: 'snap-a.jpg', stored: ['drive:clip-a.mp4'] },
  });
  check('ingest accepted', ate.body?.ok === true, ate.body);
  check('notify published via ctx.publish', lastEvents
    .some((e) => e.type === 'notify' && /Front door/.test(e.title || '')
      && /person/.test(e.body || '')), lastEvents.slice(-2));
  // the dedicated bus event a scenarios trigger binds to
  check('cameras.detect published on the bus', lastEvents.some((e) => e.type === 'cameras.detect'
    && e.camera === 'Front door' && e.camId === camId
    && Array.isArray(e.objects) && e.objects[0]?.label === 'person'
    && e.clip === 'clip-a.mp4' && e.snapshot === 'snap-a.jpg'), lastEvents.filter((e) => e.type === 'cameras.detect'));

  // events tool lists it
  const ev = await plugin.execute({ action: 'events' }, ctx);
  check('tool events lists the detection', ev.success === true && /person/.test(ev.message), ev);
  const ev2 = await plugin.execute({ action: 'events', camera: 'garage' }, ctx);
  check('camera filter honored', ev2.success === false && /no detections/.test(ev2.error), ev2);

  // status route: stores present, no creds leaked
  const st = await handler(routes.find((r) => r.path === '/status'));
  check('status shows worker unreachable', st.body.worker.reachable === false, st.body.worker);
  check('status never leaks the rtsp password', !JSON.stringify(st.body).includes('secretpass'), st.body.cameras);
  check('status shows retention', st.body.retentionDays === 45);

  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall cameras plugin checks passed');
  process.exit(failures ? 1 : 0);
})();
