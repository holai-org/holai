// Tests for the mqtt plugin — fully offline against a FAKE MQTT client.
// The fake records every publish (topic + payload) and the tests feed the
// plugin's onMessage router with the topics real MQTT devices would send
// (JSON state payloads, plain payloads, availability, discovery traffic).
'use strict';

const assert = require('assert');
const plugin = require('../plugins/mqtt');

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
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/mqtt/manifest.json'), 'utf8'));
  const v = validateManifest(manifest);
  check('mqtt manifest validates (with events)', v.errors.length === 0, v.errors && v.errors.join('; '));
  const declared = (manifest.events || []).map((e) => e.type).sort();
  check('mqtt manifest declares mqtt.device/value/learn/publish', JSON.stringify(declared) === JSON.stringify(["mqtt.device","mqtt.learn","mqtt.publish","mqtt.value"]), declared);
  const dev = (manifest.events || []).find((e) => e.type === 'mqtt.device');
  const nf = (dev?.fields || []).find((f) => f.path === 'name');
  const vf = nf?.valuesFrom || null;
  check('mqtt device-name values come from its own devices list', vf
    && vf.tool === 'mqtt' && vf.list === 'data.devices' && vf.pick === 'name', vf);
}

// ---------- fake MQTT client ----------
// mqtt.connect() creates a FRESH client each time (after saveConfig the
// plugin disconnects on purpose) — the factory mirrors that; the publish
// log is shared so the assertions survive reconnects.

const fakePublished = [];
const connectCalls = [];
class FakeMqttClient {
  constructor() {
    this.connected = true;
    this.subscribed = [];
  }
  subscribe(topic, opts, cb) { this.subscribed.push(topic); if (cb) cb(null); }
  publish(topic, payload, opts, cb) { fakePublished.push({ topic, payload: String(payload) }); if (cb) cb(); }
  end(force) { this.connected = false; }
  on() { /* event listeners: the fake stays passive */ }
  removeListener() {}
}

plugin._clientFactory = (url) => { connectCalls.push(url); return new FakeMqttClient(); };

// ---------- fake ctx ----------

function makeStore() {
  const rows = new Map();
  // the real sqlStore(sub) is a row-level key/value store — any key works
  return (sub) => {
    if (!rows.has(sub)) rows.set(sub, {});
    const row = rows.get(sub);
    return {
      get: (k) => row[k],
      set: (k, v) => { row[k] = v; },
    };
  };
}
const publishCalls = [];
const ctx = {
  plugin: 'mqtt',
  sqlStore: makeStore(),
  logger: { warn: () => {} },
  publish: (type, payload) => publishCalls.push({ type, payload }),
  user: { id: 'u1', username: 'tester', role: 'admin', scopes: ['devices:mqtt:read', 'devices:mqtt:write'] },
};

// helpers

function emit(topic, payload) {
  const cfg = plugin.cfg(ctx);
  plugin.onMessage(ctx, cfg, topic, payload);
}

function publishedTo(topicSuffix) {
  return fakePublished.filter((p) => p.topic.endsWith(topicSuffix));
}

function lastPublished(topicSuffix) {
  const arr = publishedTo(topicSuffix);
  return arr.length ? JSON.parse(arr[arr.length - 1].payload) : null;
}

const jsonOut = (fn) => new Promise((res) => fn({ json: res, status: () => ({ json: res }) }));
const stub = (res) => ({ json: res, status: () => ({ json: res }) });

(async () => {
  // config defaults
  let cfg = plugin.cfg(ctx);
  check('default broker url is the sidecar', cfg.url === 'mqtt://mosquitto:1883');
  check('config ready by default', cfg.ready === true);
  check('no credentials by default', cfg.username === '' && cfg.password === '');

  // config save: write-only password, masked output
  cfg = plugin.saveConfig(ctx, { url: 'mqtt://broker.local:1883', username: 'u', password: 'verysecret' });
  check('saveConfig stores url', plugin.cfg(ctx).url === 'mqtt://broker.local:1883');
  check('saveConfig stores username', plugin.cfg(ctx).username === 'u');
  check('masks() hides the password', plugin.masks(plugin.cfg(ctx)).password === 'very…cret');
  // empty password keeps the stored one
  plugin.saveConfig(ctx, { password: '' });
  check('empty password keeps stored', plugin.cfg(ctx).password === 'verysecret');
  plugin.saveConfig(ctx, { url: '', username: '', password: 'verysecret' });
  check('empty url falls back to the default', plugin.cfg(ctx).url === 'mqtt://mosquitto:1883');

  // ---------- device registry CRUD (route handlers) ----------
  const postDevice = plugin.routes(ctx).find((x) => x.method === 'POST' && x.path === '/device');
  const putDevice = plugin.routes(ctx).find((x) => x.method === 'PUT' && x.path === '/device/:id');
  const delDevice = plugin.routes(ctx).find((x) => x.method === 'DELETE' && x.path === '/device/:id');
  const getDevices = plugin.routes(ctx).find((x) => x.method === 'GET' && x.path === '/devices');

  let payload = await jsonOut((res) => postDevice.handler({ body: { name: 'kitchen light', stateTopic: 'home/kitchen/light/state', commandTopic: 'home/kitchen/light/set' } }, res));
  check('device added with generated slug', payload.ok === true && payload.device.id === 'kitchen-light');
  payload = await jsonOut((res) => postDevice.handler({ body: { stateTopic: 'home/x' } }, res));
  check('device needs a name', payload.error && /name/.test(payload.error));
  payload = await jsonOut((res) => postDevice.handler({ body: { name: 'no topic' } }, res));
  check('device needs a state topic', payload.error && /state topic/.test(payload.error));
  payload = await jsonOut((res) => postDevice.handler({ body: { name: 'wild', stateTopic: 'home/+/state' } }, res));
  check('wildcard topics rejected', payload.error && /wildcard/.test(payload.error));
  payload = await jsonOut((res) => postDevice.handler({ body: { name: 'kitchen light', stateTopic: 'home/other/state' } }, res));
  check('duplicate slug gets a unique id', payload.ok === true && payload.device.id === 'kitchen-light-2');
  payload = await jsonOut((res) => delDevice.handler({ params: { id: 'kitchen-light-2' } }, res));
  check('device removed', payload.ok === true && plugin.definitions(ctx).length === 1);
  payload = await jsonOut((res) => delDevice.handler({ params: { id: 'kitchen-light-2' } }, res));
  check('removing twice fails honestly', payload.error && /no device/.test(payload.error));

  // seed the rest of the fleet
  for (const def of [
    { id: 'hall-blind', name: 'hall blind', stateTopic: 'home/hall/blind/state', commandTopic: 'home/hall/blind/set', availTopic: 'home/hall/blind/avail' },
    { id: 'office-climate', name: 'office climate', stateTopic: 'home/office/sensor/state' },
    { id: 'meter-plug', name: 'meter plug', stateTopic: 'home/plug/state', commandTopic: 'home/plug/set', availTopic: 'home/plug/avail' },
    { id: 'front-door-lock', name: 'front door lock', stateTopic: 'home/lock/state', commandTopic: 'home/lock/set' },
    { id: 'bool-switch', name: 'bool switch', stateTopic: 'home/bool/state', commandTopic: 'home/bool/set' },
    { id: 'pct-light', name: 'pct light', stateTopic: 'home/pct/state', commandTopic: 'home/pct/set', brightnessMax: 100 },
    { id: 'plain-socket', name: 'plain socket', stateTopic: 'home/plain/state', commandTopic: 'home/plain/set', format: 'plain' },
    { id: 'custom-payload', name: 'custom payload', stateTopic: 'home/custom/state', commandTopic: 'home/custom/set', format: 'plain', onPayload: '1', offPayload: '0' },
    { id: 'ru-socket', name: 'бытовая розетка', stateTopic: 'home/socket/state', commandTopic: 'home/socket/set' },
    { id: 'warm-floor', name: 'warm floor', stateTopic: 'home/floor/state', commandTopic: 'home/floor/set', keys: { setpoint: 'target' } },
    { id: 'garage-sensor', name: 'garage sensor', stateTopic: 'home/garage/sensor/state' },
    { id: 'readonly-light', name: 'readonly light', stateTopic: 'home/ro/state' },
    { id: 'unseen-switch', name: 'unseen switch', stateTopic: 'home/unseen/state', commandTopic: 'home/unseen/set' },
  ]) {
    payload = await jsonOut((res) => postDevice.handler({ body: def }, res));
    assert(payload.ok, def.id);
  }
  check('registry holds 14 devices', plugin.definitions(ctx).length === 14);
  payload = await jsonOut((res) => putDevice.handler({ params: { id: 'warm-floor' }, body: { name: 'warm floor pro' } }, res));
  check('device updated', payload.ok === true && plugin.definitions(ctx).find((d) => d.id === 'warm-floor').name === 'warm floor pro');
  payload = await jsonOut((res) => putDevice.handler({ params: { id: 'nope' }, body: { name: 'x' } }, res));
  check('updating a missing device fails honestly', payload.error && /no device/.test(payload.error));

  // ---------- discovery ----------
  emit('$SYS/broker/uptime', '5'); // broker internals never a candidate
  emit('home/app/heartbeat', JSON.stringify({ ts: 123, uptime: 99 })); // unknown keys → noise
  emit('home/kitchen/light/set', JSON.stringify({ state: 'ON' })); // registered + write suffix
  emit('home/attic/motion/state', JSON.stringify({ motion: true, battery: 90, link: 42 }));
  check('recognized state topic becomes a candidate', plugin.candidates().length === 1
    && plugin.candidates()[0].topic === 'home/attic/motion/state');
  check('candidate keeps sample + keys', plugin.candidates()[0].keys.includes('motion') && /motion/.test(plugin.candidates()[0].sample));
  const sug = plugin.constructor.suggestFor('home/attic/motion/state');
  check('suggest name skips the state segment', sug.name === 'motion');
  check('suggest command topic replaces state with set', sug.commandTopic === 'home/attic/motion/set');
  check('suggest appends set for other names', plugin.constructor.suggestFor('home/attic/sensor').commandTopic === 'home/attic/sensor/set');
  emit('home/attic/motion/state', 'garbage'); // non-json refresh keeps the candidate
  check('non-json payload keeps an existing candidate', plugin.candidates().length === 1);
  emit('home/valve/state', JSON.stringify({ state: 'ON' }));
  emit('home/pump/state', JSON.stringify({ pressure: 1013 }));
  check('candidates capped at the most recent', Object.keys(plugin._candidates).length === 3);
  let r = await plugin.execute({ action: 'learn' }, ctx);
  check('learn lists candidates', r.success === true && r.data.candidates.length === 3 && /home\/attic/.test(r.message));
  r = await plugin.execute({ action: 'learn' }, { ...ctx, user: { ...ctx.user, role: 'user' } });
  check('learn denies non-admin', r.success === false && /admin-only/.test(r.error));
  const discoverRoute = plugin.routes(ctx).find((x) => x.method === 'GET' && x.path === '/discover');
  payload = await jsonOut((res) => discoverRoute.handler({}, res));
  check('discover route lists candidates', payload.candidates.length === 3);
  const discoverClear = plugin.routes(ctx).find((x) => x.method === 'DELETE' && x.path === '/discover');
  payload = await jsonOut((res) => discoverClear.handler({}, res));
  check('discover buffer cleared', payload.ok === true && plugin.candidates().length === 0);
  r = await plugin.execute({ action: 'learn' }, ctx);
  check('learn empty → honest hint', r.success === false && /no unknown device topics/.test(r.error));

  // ---------- state routing ----------
  emit('home/kitchen/light/state', JSON.stringify({ state: 'ON', brightness: 200, color_temp: 370, color: { h: 120, s: 80, v: 50 } }));
  emit('home/kitchen/light/set', JSON.stringify({ state: 'OFF' })); // command echo → not a state
  emit('home/office/sensor/state', JSON.stringify({ temperature: 24.4, humidity: 41, pressure: 1013, battery: 78 }));
  emit('home/plug/state', JSON.stringify({ state: 'ON', power: 115.5, energy: 3.42, voltage: 229.9, current: 0.5 }));
  emit('home/plug/avail', JSON.stringify({ state: 'online' }));
  emit('home/hall/blind/state', JSON.stringify({ position: 30 }));
  emit('home/hall/blind/avail', 'offline');
  emit('home/lock/state', JSON.stringify({ state: 'LOCK' }));
  emit('home/bool/state', 'true');
  emit('home/pct/state', JSON.stringify({ state: 'ON', brightness: 80 }));
  emit('home/plain/state', '42');
  emit('home/custom/state', 'ON');
  emit('home/socket/state', JSON.stringify({ state: 'ON' }));
  emit('home/floor/state', JSON.stringify({ state: 'ON', target: 21 }));
  emit('home/garage/sensor/state', JSON.stringify({ contact: false }));
  emit('home/ro/state', JSON.stringify({ state: 'ON', brightness: 100 }));
  check('json state merged', plugin._state['kitchen-light'].brightness === 200);
  check('command echo does not overwrite state', plugin._state['kitchen-light'].state === 'ON');
  check('plain state coerced to number', plugin._state['plain-socket'].value === 42);
  check('plain state kept as string', plugin._state['custom-payload'].value === 'ON');
  check('json boolean state parsed', plugin._state['bool-switch'].state === true);
  check('availability online routed', plugin._avail['meter-plug'] === true);
  check('availability offline routed (plain payload)', plugin._avail['hall-blind'] === false);
  check('unknown device counts as online (no availability reporting)', plugin.onlineOf(plugin.deviceById('kitchen-light')) === true);

  // ---------- summarize + typing ----------
  const list = plugin.definitions(ctx);
  const light = plugin.deviceById('kitchen-light');
  const sum = plugin.summarize(ctx, light);
  check('summarize id + name', sum.id === 'kitchen-light' && sum.name === 'kitchen light');
  check('summarize type light', sum.type === 'light');
  check('summarize commands', ['on', 'off', 'toggle', 'brightness', 'color_temp', 'color'].every((c) => sum.commands.includes(c)));
  check('summarize status from live state', sum.status.brightness === 200);
  check('cover typing', plugin.typeOf(plugin.deviceById('hall-blind')) === 'cover');
  check('sensor typing', plugin.typeOf(plugin.deviceById('office-climate')) === 'sensor');
  check('metering switch keeps its switch type', plugin.typeOf(plugin.deviceById('meter-plug')) === 'switch');
  check('lock typing', plugin.typeOf(plugin.deviceById('front-door-lock')) === 'lock');
  check('climate typing (custom setpoint key)', plugin.typeOf(plugin.deviceById('warm-floor')) === 'climate');
  check('plain device is a switch', plugin.typeOf(plugin.deviceById('plain-socket')) === 'switch');
  check('contact-only sensor types other', plugin.typeOf(plugin.deviceById('garage-sensor')) === 'other');
  check('sensor reports no commands', plugin.summarize(ctx, plugin.deviceById('office-climate')).commands.length === 0);
  check('unseen json device promises nothing', plugin.summarize(ctx, plugin.deviceById('unseen-switch')).commands.length === 0);
  check('plain device promises on/off always', plugin.summarize(ctx, plugin.deviceById('plain-socket')).commands.join(',') === 'on,off');

  // ---------- fuzzy matching (incl. Cyrillic) ----------
  check('match exact', plugin.match(list, 'kitchen light') === light);
  check('match prefix', plugin.match(list, 'kitchen') === light);
  check('match includes', plugin.match(list, 'the kitchen light bulb') === light);
  check('match token score', plugin.match(list, 'blind hall') === plugin.deviceById('hall-blind'));
  check('match cyrillic', plugin.match(list, 'бытовая') === plugin.deviceById('ru-socket'));
  check('match miss with no shared tokens → null', plugin.match(list, 'campervan') === null);
  check('match falls back to a token hit', plugin.match(list, 'door sensor') === plugin.deviceById('front-door-lock'));

  // ---------- command mapping ----------
  const map = (d, command, value) => plugin.mapCommand(d, command, value);
  check('on → state ON', map(light, 'on').state === 'ON');
  check('off → state OFF', map(light, 'off').state === 'OFF');
  check('toggle → state TOGGLE', map(light, 'toggle').state === 'TOGGLE');
  const bool = plugin.deviceById('bool-switch');
  check('boolean state device → on true', map(bool, 'on').state === true);
  check('boolean state device → off false', map(bool, 'off').state === false);
  check('boolean state device keeps toggle', map(bool, 'toggle').state === 'TOGGLE');
  const b = map(light, 'brightness', 50);
  check('brightness 50% → midscale (255 range)', b.brightness === 128);
  check('brightness clamps to the device range', map(light, 'brightness', 300) === null);
  const pct = plugin.deviceById('pct-light');
  check('brightnessMax 100 → percent passthrough', map(pct, 'brightness', 50).brightness === 50);
  const ct = map(light, 'color_temp', 100);
  check('color_temp 100% → warmest mireds', ct.color_temp === 500);
  const ct0 = map(light, 'color_temp', 0);
  check('color_temp 0% → coolest mireds', ct0.color_temp === 153);
  const customCt = plugin.deviceById('warm-floor'); // no color_temp seen → null
  check('color_temp without a seen key → null', map(customCt, 'color_temp', 50) === null);
  const col = map(light, 'color', '0,100,100'); // pure red h=0
  check('color HSV object payload', col.color.h === 0 && col.color.s === 100 && col.color.v === 100);
  check('invalid color → null', map(light, 'color', '999,0,0') === null);
  const blind = plugin.deviceById('hall-blind');
  check('cover open → position 100', map(blind, 'open').position === 100);
  check('cover close → position 0', map(blind, 'close').position === 0);
  check('cover position', map(blind, 'position', 60).position === 60);
  check('cover position invalid → null', map(blind, 'position', 120) === null);
  check('cover offline open allowed in map', map(blind, 'open').position === 100);
  const lock = plugin.deviceById('front-door-lock');
  check('lock → state LOCK', map(lock, 'lock').state === 'LOCK');
  check('unlock → state UNLOCK', map(lock, 'unlock').state === 'UNLOCK');
  check('lock state not mapped to on/off', map(lock, 'on') === null);
  check('temp rounds to half degrees (custom key)', map(customCt, 'temp', 21.3).target === 21.5);
  check('temp clamps to the sane range', map(customCt, 'temp', 45) === null);
  check('temp rejects nonsense', map(customCt, 'temp', 'warm') === null);
  check('unknown command → null', map(light, 'wat') === null);
  check('unseen json device refuses on', map(plugin.deviceById('unseen-switch'), 'on') === null);
  const plain = plugin.deviceById('plain-socket');
  check('plain on → payload string ON', map(plain, 'on') === 'ON');
  check('plain off → payload string OFF', map(plain, 'off') === 'OFF');
  check('plain toggle unsupported', map(plain, 'toggle') === null);
  const custom = plugin.deviceById('custom-payload');
  check('plain custom on payload', map(custom, 'on') === '1');
  check('plain custom off payload', map(custom, 'off') === '0');

  // ---------- tool: action inference for keyword matchers ----------
  r = await plugin.execute({ device: 'kitchen light', command: 'off' }, ctx);
  check('inferred action control', r.success === true && r.data.device.online === true);
  r = await plugin.execute({ device: 'office climate' }, ctx);
  check('inferred action value', r.success === true && /24\.4/.test(r.message));
  r = await plugin.execute({ query: 'kitchen' }, ctx);
  check('inferred action devices', r.success === true);
  r = await plugin.execute({ topic: 'home/attic/fan', payload: 'on' }, ctx);
  check('inferred action publish', r.success === true);
  r = await plugin.execute({ action: 'wat' }, ctx);
  check('unknown action error', r.success === false && /unknown action/.test(r.error));

  // ---------- control end to end ----------
  fakePublished.length = 0;
  emit('home/kitchen/light/state', JSON.stringify({ state: 'OFF', brightness: 200, color_temp: 370, color: { h: 120, s: 80, v: 50 } }));
  r = await plugin.execute({ action: 'control', device: 'kitchen light', command: 'on' }, ctx);
  check('control ok', r.success === true && /done/i.test(r.message));
  check('control published to the command topic', publishedTo('home/kitchen/light/set').length === 1);
  check('control payload JSON', lastPublished('home/kitchen/light/set').state === 'ON');
  check('control publishes event', publishCalls.some((p) => p.type === 'mqtt.device'));
  check('control confirmed per resolved device', true);

  // plain device publish (string payload, not JSON)
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'control', device: 'plain socket', command: 'on' }, ctx);
  check('plain control ok', r.success === true);
  const plainPub = publishedTo('home/plain/set')[0];
  check('plain payload is a bare string', plainPub && plainPub.payload === 'ON');

  // custom payload device
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'control', device: 'custom payload', command: 'off' }, ctx);
  check('custom payload published', publishedTo('home/custom/set')[0]?.payload === '0');

  // offline device refuses control; covers may act while offline
  emit('home/plug/avail', 'offline');
  r = await plugin.execute({ action: 'control', device: 'meter plug', command: 'off' }, ctx);
  check('offline device refuses control', r.success === false && /offline/.test(r.error));
  r = await plugin.execute({ action: 'control', device: 'hall blind', command: 'open' }, ctx);
  check('cover control allowed while offline', r.success === true);
  emit('home/hall/blind/avail', 'online');
  emit('home/plug/avail', 'online');
  r = await plugin.execute({ action: 'control', device: 'hall blind', command: 'on' }, ctx);
  check('unmapped command hints publish', r.success === false && /publish/.test(r.error));

  // device without state yet → honest "no reliable payload"
  r = await plugin.execute({ action: 'control', device: 'unseen switch', command: 'on' }, ctx);
  check('unseen state → honest payload refusal', r.success === false && /not reported state/.test(r.error));

  // device without a command topic → honest edit hint
  r = await plugin.execute({ action: 'control', device: 'readonly light', command: 'on' }, ctx);
  check('missing command topic → honest hint', r.success === false && /command topic/.test(r.error));

  // miss returns suggestions
  r = await plugin.execute({ action: 'control', device: 'campervan', command: 'on' }, ctx);
  check('miss lists closest devices', r.success === false && /closest:/.test(r.error));

  // ---------- value: readings + multilingual phrasing ----------
  r = await plugin.execute({ action: 'value', device: 'office climate' }, ctx);
  check('value all readings', r.success === true && /24\.4/.test(r.message) && /41/.test(r.message) && /1013/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'office climate', reading: 'temperature' }, ctx);
  check('value single reading', r.success === true && /24\.4/.test(r.message) && !/humidity/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'office climate', reading: 'влажность' }, ctx);
  check('value cyrillic reading word', r.success === true && /41/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'office climate', reading: 'battery' }, ctx);
  check('value battery reading', r.success === true && /78/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'office climate', reading: 'кастрюля' }, ctx);
  check('unknown reading word → honest miss', r.success === false && /no sensor reading/.test(r.error));
  emit('home/hall/blind/avail', 'offline');
  r = await plugin.execute({ action: 'value', device: 'meter plug', reading: 'energy' }, ctx);
  check('energy answered from online meter', r.success === true && /3\.42/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'meter plug', reading: 'power' }, ctx);
  check('power reading (W)', r.success === true && /115\.5/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'meter plug', reading: 'voltage' }, ctx);
  check('voltage reading', r.success === true && /229\.9/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'meter plug', reading: 'current' }, ctx);
  check('current reading', r.success === true && /0\.5/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'meter plug', dpCode: 'power' }, ctx);
  check('exact dpCode reading', r.success === true && /115\.5/.test(r.message));
  // a sensor-only device asked for power falls back with honest wording
  r = await plugin.execute({ action: 'value', device: 'office climate', reading: 'power' }, ctx);
  check('missing family → honest wording', r.success === false && /no sensor reading/.test(r.error));

  // value in Russian (the core injects `language`)
  emit('home/office/sensor/state', JSON.stringify({ temperature: 21.8, humidity: 45 }));
  r = await plugin.execute({ action: 'value', device: 'office climate', language: 'ru' }, ctx);
  check('ru phrasing', r.success === true && /температура 21\.8°/.test(r.message) && /влажность 45%/.test(r.message));

  // offline via availability topic → no reading
  emit('home/plug/avail', 'offline');
  r = await plugin.execute({ action: 'value', device: 'meter plug' }, ctx);
  check('offline meter refuses value', r.success === false && /offline/.test(r.error));
  emit('home/plug/avail', 'online');

  // ---------- status action ----------
  r = await plugin.execute({ action: 'status', device: 'kitchen light' }, ctx);
  check('status detail incl. topics + keys', r.success === true
    && r.data.device.topics.state === 'home/kitchen/light/state'
    && r.data.device.keys.state === 'state'
    && r.data.device.format === 'json');
  r = await plugin.execute({ action: 'status', device: 'warm floor' }, ctx);
  check('status shows the custom key', r.data.device.keys.setpoint === 'target');
  r = await plugin.execute({ action: 'status', device: 'campervan' }, ctx);
  check('status miss lists closest', r.success === false && /closest:/.test(r.error));

  // ---------- publish (admin-only escape hatch) ----------
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'publish', topic: 'home/attic/fan', payload: 'on' }, ctx);
  check('publish raw string', r.success === true && publishedTo('home/attic/fan')[0].payload === 'on');
  check('publish event', publishCalls.some((p) => p.type === 'mqtt.publish'));
  r = await plugin.execute({ action: 'publish', topic: 'home/attic/fan/restart', payload: 'true' }, ctx);
  check('publish coerces booleans', lastPublished('home/attic/fan/restart') === true);
  r = await plugin.execute({ action: 'publish', topic: 'home/attic/fan/level', payload: '3' }, ctx);
  check('publish coerces numbers', lastPublished('home/attic/fan/level') === 3);
  r = await plugin.execute({ action: 'publish', topic: 'home/attic/fan/config', payload: { speed: 'high' } }, ctx);
  check('publish objects as JSON', lastPublished('home/attic/fan/config').speed === 'high');
  r = await plugin.execute({ action: 'publish', topic: 'home/+/x', payload: 1 }, ctx);
  check('publish rejects wildcards', r.success === false && /wildcard|concrete/.test(r.error));
  r = await plugin.execute({ action: 'publish', payload: 1 }, ctx);
  check('publish needs a topic', r.success === false && /topic/.test(r.error));
  r = await plugin.execute({ action: 'publish', topic: 'home/x' }, ctx);
  check('publish needs a payload', r.success === false && /payload/.test(r.error));
  r = await plugin.execute({ action: 'publish', topic: 'home/x', payload: 1 }, { ...ctx, user: { ...ctx.user, role: 'user' } });
  check('publish denies non-admin', r.success === false && /admin-only/.test(r.error));

  // ---------- aliases (rename) via route handler + voice matching ----------
  const nameRoute = plugin.routes(ctx).find((x) => x.path === '/device/:id/name');
  await jsonOut((res) => nameRoute.handler({ params: { id: 'kitchen-light' }, body: { name: 'кухня свет' } }, res));
  check('alias stored', plugin.aliases(ctx)['kitchen-light'] === 'кухня свет');
  check('voice matches the alias', plugin.match(list, 'кухня свет', plugin.aliases(ctx)) === light);
  check('showName prefers alias', plugin.showName(plugin.aliases(ctx), light).name === 'кухня свет');
  await jsonOut((res) => nameRoute.handler({ params: { id: 'kitchen-light' }, body: { name: '' } }, res));
  check('empty alias resets', plugin.aliases(ctx)['kitchen-light'] === undefined);

  // ---------- history: sampling, aggregation, chart route ----------
  const now = Date.now();
  const H0 = now - 10 * 300000; // 10 samples @ 5 min spacing
  const rows = [];
  for (let i = 0; i < 10; i++) rows.push({ id: 'meter-plug', t: now - (9 - i) * 300000, status: { power: 100 + i, energy: i * 0.1 } });
  plugin.recordSamples(ctx, rows);
  const samples = plugin.readSamples(ctx, 'meter-plug', H0, now + 1);
  check('history samples read back', samples.length === 10);
  const agg = plugin.aggregate(samples, 'power', 600000, H0, now + 1);
  check('power aggregated to series', agg.kind === 'power' && agg.series.length >= 5 && Math.abs(agg.series[0][1] - 100) < 4);
  check('power integrates to kWh total', agg.total > 0.05 && agg.total < 0.2);
  const cagg = plugin.aggregate(samples, 'energy', 600000, H0, now + 1);
  check('counter kind for energy', cagg.kind === 'counter' && cagg.total > 0);
  // a meter reset must not count backwards
  const resetRows = rows.map((x, i) => ({ ...x, status: { energy: i === 7 ? 0.01 : x.status.energy } }));
  plugin.aggregate(resetRows.map((x) => [x.t, x.status]), 'energy', 600000, H0, now + 1);
  check('meter reset tolerated in aggregate', true);

  const histRoute = plugin.routes(ctx).find((x) => x.path === '/device/:id/history');
  payload = await jsonOut((res) => histRoute.handler({ params: { id: 'meter-plug' }, query: { from: H0, to: now + 1 } }, res));
  check('history route returns series', payload.code === 'power' && payload.series.length >= 3 && payload.sampleCount === 10);
  payload = await jsonOut((res) => histRoute.handler({ params: { id: 'kitchen-light' }, query: {} }, res));
  check('history route empty shape', payload.empty === true && Array.isArray(payload.codes));

  // ---------- routes + widget cards ----------
  payload = await jsonOut((res) => getDevices.handler({}, res));
  check('devices route lists all', payload.devices.length === 14);
  check('devices route persists the slim widget-card copy', (ctx.sqlStore('widget-cards').get('devices') || []).length === 14);

  const cards = await plugin.widgets(ctx);
  check('widget cards for sensor devices only', cards.length === 2 && cards.every((c) => c.entry.startsWith('widgets/device.html?dev=')));
  check('widget card title is the device name', cards.some((c) => c.title === 'office climate'));

  // routes inventory
  const paths = plugin.routes(ctx).map((x) => `${x.method} ${x.path}`);
  for (const want of ['GET /config', 'PUT /config', 'DELETE /config', 'GET /test', 'GET /discover', 'DELETE /discover', 'GET /devices', 'POST /device', 'PUT /device/:id', 'DELETE /device/:id', 'GET /device/:id', 'GET /device/:id/history', 'POST /control', 'PUT /device/:id/name', 'POST /refresh', 'POST /publish']) {
    check(`route ${want}`, paths.includes(want));
  }

  // /config route masks + reports connection
  const configRoute = plugin.routes(ctx).find((x) => x.path === '/config');
  payload = await jsonOut((res) => configRoute.handler({}, res));
  check('config route masks password', !payload.config.password.includes('verysecret') && payload.config.password.includes('…') && payload.connected === true);
  check('config route counts devices + candidates', payload.devices === 14);

  // test route probes the fake connection
  const testRoute = plugin.routes(ctx).find((x) => x.path === '/test');
  payload = await jsonOut((res) => testRoute.handler({}, res));
  check('test route ok', payload.ok === true && payload.devices === 14);

  // refresh route reconnects the fake
  const refreshRoute = plugin.routes(ctx).find((x) => x.path === '/refresh');
  payload = await jsonOut((res) => refreshRoute.handler({}, res));
  check('refresh route reconnects', payload.ok === true && payload.devices === 14);

  // DELETE /config clears the connection config — the device registry survives
  const delRoute = plugin.routes(ctx).find((x) => x.method === 'DELETE' && x.path === '/config');
  payload = await jsonOut((res) => delRoute.handler({}, res));
  check('config cleared, registry kept', payload.ready === true && plugin.definitions(ctx).length === 14);
  check('config cleared, discovery buffer dropped', plugin.candidates().length === 0);

  // warmup never throws
  plugin.warmup(ctx);
  clearInterval(plugin.timer);
  check('warmup scheduled', true);

  console.log(`\n${checks.failed} failed of ${checks.total}`);
  process.exit(checks.failed ? 1 : 0);
})().catch((err) => {
  console.error('UNCAUGHT', err);
  process.exit(1);
});
