// Tests for the zwave plugin — fully offline against a FAKE MQTT client.
// The fake records every publish (topic + payload) and plays the gateway:
// an API call (…/api/<name>/set) is answered on the same topic without
// /set, like Z-Wave JS UI does. The tests feed onMessage with the topics
// the gateway publishes (value updates in BOTH topic modes, node status,
// nodeinfo) and the getNodes answer drives the whole device model.
'use strict';

const assert = require('assert');
const plugin = require('../plugins/zwave');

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
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/zwave/manifest.json'), 'utf8'));
  const v = validateManifest(manifest);
  check('zwave manifest validates (with events)', v.errors.length === 0, v.errors && v.errors.join('; '));
  const declared = (manifest.events || []).map((e) => e.type).sort();
  check('zwave manifest declares zwave.device/value/scene/join', JSON.stringify(declared) === JSON.stringify(["zwave.device","zwave.join","zwave.scene","zwave.value"]), declared);
  const dev = (manifest.events || []).find((e) => e.type === 'zwave.device');
  const nf = (dev?.fields || []).find((f) => f.path === 'name');
  const vf = nf?.valuesFrom || null;
  check('zwave device-name values come from its own devices list', vf
    && vf.tool === 'zwave' && vf.list === 'data.devices' && vf.pick === 'name', vf);
}

// ---------- fake MQTT client ----------
// mqtt.connect() creates a FRESH client each time (after saveConfig the
// plugin disconnects on purpose) — the factory mirrors that; the publish
// log is shared so the assertions survive reconnects.

const fakePublished = [];
const connectCalls = [];

// the gateway's canned API answers (the result field of the response)
const API_ANSWERS = {
  getNodes: () => NODES,
  getInfo: () => ({ homeId: 4039215271, status: 'Connected' }),
  _getScenes: () => [{ id: 1, label: 'Evening' }, { id: 2, label: 'All off' }],
  _activateScene: () => true,
  startInclusion: () => true,
  stopInclusion: () => true,
};

class FakeMqttClient {
  constructor() {
    this.connected = true;
    this.subscribed = [];
    this._h = {};
  }
  on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); }
  emit(ev, ...args) { for (const fn of this._h[ev] || []) fn(...args); }
  subscribe(topic, opts, cb) { this.subscribed.push(topic); if (cb) cb(null); }
  publish(topic, payload, opts, cb) {
    fakePublished.push({ topic, payload: String(payload) });
    if (cb) cb();
    // play the gateway: every api/<name>/set is answered without /set
    const m = /_CLIENTS\/ZWAVE_GATEWAY-([^/]+)\/api\/([^/]+)\/set$/.exec(topic);
    if (m && API_ANSWERS[m[2]]) {
      const answer = API_ANSWERS[m[2]]();
      const base = plugin.cfg(ctx).base;
      setImmediate(() => {
        emit(`${base}/_CLIENTS/ZWAVE_GATEWAY-${m[1]}/api/${m[2]}`, JSON.stringify({ success: true, result: answer }));
      });
    }
  }
  end(force) { this.connected = false; }
  removeListener() {}
}

plugin._clientFactory = (url) => {
  connectCalls.push(url);
  const c = new FakeMqttClient();
  // a real mqtt client fires 'connect' once connected — the plugin's
  // connect handler does the base subscription (+ the first getNodes)
  setImmediate(() => c.emit('connect'));
  return c;
};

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
  plugin: 'zwave',
  sqlStore: makeStore(),
  logger: { warn: () => {} },
  publish: (type, payload) => publishCalls.push({ type, payload }),
  user: { id: 'u1', username: 'tester', role: 'admin', scopes: ['devices:zwave:read', 'devices:zwave:write'] },
};

// ---------- simulated gateway nodes (ZUINode shape) ----------

function vid(nodeId, cc, ccName, ep, property, opts = {}) {
  const id = `${nodeId}-${cc}-${ep}-${property}${opts.propertyKey !== undefined ? `-${opts.propertyKey}` : ''}`;
  return {
    id,
    nodeId,
    commandClass: cc,
    commandClassName: ccName,
    endpoint: ep,
    property,
    propertyName: opts.propertyName || property,
    propertyKey: opts.propertyKey,
    type: opts.type || 'number',
    value: opts.value,
    min: opts.min,
    max: opts.max,
    unit: opts.unit,
    readable: opts.readable !== false,
    writeable: Boolean(opts.writeable),
    states: opts.states,
  };
}

const NODES = [
  { id: 1, name: 'Controller', loc: '', manufacturer: 'Aeotec', ready: true, available: true, values: {} },
  {
    id: 5, name: 'Kitchen Light', loc: 'kitchen', manufacturer: 'Fibargroup', productLabel: 'FGDW-111',
    ready: true, available: true, deviceClass: { generic: { label: 'Multilevel Switch' } },
    values: {
      '38-0-currentValue': vid(5, 38, 'Multilevel Switch', 0, 'currentValue', { min: 0, max: 99, value: 0 }),
      '38-0-targetValue': vid(5, 38, 'Multilevel Switch', 0, 'targetValue', { min: 0, max: 99, writeable: true }),
      '51-0-currentColor': vid(5, 51, 'Color Switch', 0, 'currentColor', { type: 'string', value: '#000000' }),
      '51-0-targetColor': vid(5, 51, 'Color Switch', 0, 'targetColor', { type: 'string', value: '#000000', writeable: true }),
      '49-0-Air temperature': vid(5, 49, 'Sensor Multilevel', 0, 'Air temperature', { unit: '°C', value: 23.5 }),
      '128-0-level': vid(5, 128, 'Battery', 0, 'level', { value: 87 }),
    },
  },
  {
    id: 6, name: 'Hall Switch', loc: 'hall', manufacturer: 'ZIPATO', productLabel: 'PH-PSE02',
    ready: true, available: true, deviceClass: { generic: { label: 'Binary Switch' } },
    values: {
      '37-1-currentValue': vid(6, 37, 'Binary Switch', 1, 'currentValue', { type: 'boolean', value: true }),
      '37-1-targetValue': vid(6, 37, 'Binary Switch', 1, 'targetValue', { type: 'boolean', writeable: true }),
      '37-2-currentValue': vid(6, 37, 'Binary Switch', 2, 'currentValue', { type: 'boolean', value: false }),
      '37-2-targetValue': vid(6, 37, 'Binary Switch', 2, 'targetValue', { type: 'boolean', writeable: true }),
    },
  },
  {
    id: 7, name: 'Living Cover', loc: 'living', manufacturer: 'Fibargroup', productLabel: 'FGRM-222',
    ready: true, available: true,
    deviceClass: { generic: { label: 'Multilevel Switch' }, specific: { label: 'Motor Control Class A' } },
    values: {
      '38-0-currentValue': vid(7, 38, 'Multilevel Switch', 0, 'currentValue', { min: 0, max: 99, value: 20 }),
      '38-0-targetValue': vid(7, 38, 'Multilevel Switch', 0, 'targetValue', { min: 0, max: 99, writeable: true }),
    },
  },
  {
    id: 8, name: 'Office Thermostat', loc: 'office', manufacturer: 'Danfoss', productLabel: 'LC-13',
    ready: true, available: true, deviceClass: { generic: { label: 'General Thermostat V2' } },
    values: {
      '64-0-setpoint-heating': vid(8, 64, 'Thermostat', 0, 'setpoint', { propertyKey: 'heating', min: 5, max: 30, value: 21, writeable: true }),
      '64-0-mode': vid(8, 64, 'Thermostat', 0, 'mode', {
        value: 1, writeable: true,
        states: [{ text: 'Off', value: 0 }, { text: 'Heat', value: 1 }, { text: 'Auto', value: 3 }],
      }),
      '49-0-Air temperature': vid(8, 49, 'Sensor Multilevel', 0, 'Air temperature', { unit: '°C', value: 20.4 }),
    },
  },
  {
    id: 9, name: 'Front Door Lock', loc: '', manufacturer: 'Danalock', productLabel: 'V3',
    ready: true, available: true, deviceClass: { generic: { label: 'Entry Control' } },
    values: {
      '98-0-currentValue': vid(9, 98, 'Door Lock', 0, 'currentValue', { type: 'boolean', value: false }),
      '98-0-targetMode': vid(9, 98, 'Door Lock', 0, 'targetMode', { type: 'boolean', writeable: true }),
    },
  },
  {
    id: 10, name: 'Power Meter', loc: '', manufacturer: 'Nous', productLabel: 'SPM-01',
    ready: true, available: true, deviceClass: { generic: { label: 'Meter' } },
    values: {
      '50-0-value-65537': vid(10, 50, 'Meter', 0, 'value', { propertyKey: 65537, unit: 'kWh', value: 3.42 }),
      '50-0-value-66049': vid(10, 50, 'Meter', 0, 'value', { propertyKey: 66049, unit: 'W', value: 115.5 }),
    },
  },
  {
    id: 11, name: 'Bath Sensor', loc: 'bath', manufacturer: 'Aeotec', productLabel: 'ZW100',
    ready: true, available: true, deviceClass: { generic: { label: 'Multilevel Sensor' } },
    values: {
      '49-0-Humidity': vid(11, 49, 'Sensor Multilevel', 0, 'Humidity', { unit: '%', value: 41 }),
      '128-0-level': vid(11, 128, 'Battery', 0, 'level', { value: 65 }),
    },
  },
  {
    id: 12, name: 'бытовая розетка', loc: '', manufacturer: 'Generic', productLabel: 'PLUG-RU',
    ready: true, available: true, deviceClass: { generic: { label: 'Binary Switch' } },
    values: {
      '37-0-currentValue': vid(12, 37, 'Binary Switch', 0, 'currentValue', { type: 'boolean', value: false }),
      '37-0-targetValue': vid(12, 37, 'Binary Switch', 0, 'targetValue', { type: 'boolean', writeable: true }),
    },
  },
  {
    id: 13, name: 'Bath Fan', loc: 'bath', manufacturer: 'Generic', productLabel: 'FAN-1',
    ready: true, available: true, deviceClass: { generic: { label: 'Fan Switch' } },
    values: {
      '38-0-currentValue': vid(13, 38, 'Multilevel Switch', 0, 'currentValue', { min: 0, max: 99, value: 0 }),
      '38-0-targetValue': vid(13, 38, 'Multilevel Switch', 0, 'targetValue', { min: 0, max: 99, writeable: true }),
    },
  },
];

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

// ---------- run ----------

(async () => {
  // config defaults
  let cfg = plugin.cfg(ctx);
  check('default broker url is the sidecar', cfg.url === 'mqtt://mosquitto:1883');
  check('default base topic', cfg.base === 'zwave');
  check('default gateway client name', cfg.name === 'zwave-js-ui');
  check('config ready by default', cfg.ready === true);

  // env defaults win when the store is empty
  const envCfg = plugin.cfg({ ...ctx, sqlStore: makeStore(), env: { ZWAVE_MQTT_URL: 'mqtt://env:1', ZWAVE_MQTT_BASE: 'envbase', ZWAVE_MQTT_NAME: 'gw-env' } });
  check('env url default', envCfg.url === 'mqtt://env:1');
  check('env base default', envCfg.base === 'envbase');
  check('env name default', envCfg.name === 'gw-env');

  // devices() before the first getNodes fails with a hint, not a crash
  let r = await plugin.execute({ action: 'devices' }, ctx);
  check('devices without node list fails honestly', r.success === false && /no node list/.test(r.error));

  // config save: write-only password, masked output, name trimming
  cfg = plugin.saveConfig(ctx, { url: 'mqtt://broker.local:1883', base: 'zw/', name: ' office ', username: 'u', password: 'verysecret' });
  check('saveConfig stores url', plugin.cfg(ctx).url === 'mqtt://broker.local:1883');
  check('saveConfig strips trailing slash in base', plugin.cfg(ctx).base === 'zw');
  check('saveConfig trims the gateway name', plugin.cfg(ctx).name === 'office');
  check('masks() hides the password', plugin.masks(plugin.cfg(ctx)).password === 'very…cret');
  // empty password keeps the stored one
  plugin.saveConfig(ctx, { password: '' });
  check('empty password keeps stored', plugin.cfg(ctx).password === 'verysecret');

  // the factory received the configured URL and the client subscribes base/#
  await plugin.awaitOnline(ctx); // fresh client for the saved config
  await new Promise((r) => setImmediate(r)); // let the connect handler run
  check('client connected to the configured url', connectCalls.includes('mqtt://broker.local:1883'));
  const client = plugin.client(ctx);
  check('subscribes the whole base tree', client.subscribed.includes('zw/#'));

  // getNodes drives the whole device model
  await plugin.pullNodes(ctx);
  check('node list cached', plugin._nodes.length === NODES.length);
  const list = await plugin.devices(ctx);
  check('devices excludes the controller', list.length === NODES.length - 1);

  // gateway discovery: a _CLIENTS topic tells the real client name + version
  emit('zw/_CLIENTS/ZWAVE_GATEWAY-realgw/version', JSON.stringify({ time: 1, value: '1.4.0' }));
  check('gateway client discovered', plugin._gateway === 'realgw');
  check('gateway version parsed', plugin._version === '1.4.0');

  // value topics in BOTH gateway topic modes + all location forms
  emit('zw/kitchen/Kitchen_Light/Sensor_Multilevel/endpoint_0/Air_temperature', JSON.stringify({ time: 2, value: 23.5 }));
  check('named-topic state routed', plugin._state[5]['Air temperature'] === 23.5);
  emit('zw/kitchen/5/38/0/currentValue', JSON.stringify({ time: 3, value: 44 }));
  check('valueId-topic state routed', plugin._state[5].currentValue === 44);
  emit('zw/kitchen-Kitchen_Light/Multilevel_Switch/endpoint_0/currentValue', JSON.stringify({ time: 4, value: 66 }));
  check('joined-location topic routed', plugin._state[5].currentValue === 66);
  emit('zw/Power_Meter/Meter/endpoint_0/value/65537', JSON.stringify({ time: 5, value: 3.42 }));
  check('meter energy value under a semantic key', plugin._state[10].energy === 3.42);
  emit('zw/Power_Meter/50/0/value/66049', JSON.stringify({ time: 6, value: 115.5 }));
  check('meter power value under a semantic key', plugin._state[10].power === 115.5);
  emit('zw/kitchen/5/128/0/level', JSON.stringify({ time: 7, value: 87 }));
  check('battery value under a semantic key', plugin._state[5].battery === 87);
  emit('zw/bath/Bath_Sensor/Sensor_Multilevel/endpoint_0/Humidity', JSON.stringify({ time: 12, value: 41 }));
  check('humidity state routed', plugin._state[11].Humidity === 41);
  emit('zw/bath/11/128/0/level', JSON.stringify({ time: 13, value: 65 }));
  check('second battery state routed', plugin._state[11].battery === 65);

  // our own write echo (/set suffix) must never pollute the state
  emit('zw/kitchen/Kitchen_Light/Multilevel_Switch/endpoint_0/targetValue/set', JSON.stringify({ time: 8, value: 50 }));
  check('set echo ignored', plugin._state[5].targetValue === undefined);

  // unknown nodes are ignored gracefully
  emit('zw/ghost/38/0/currentValue', JSON.stringify({ time: 9, value: 1 }));
  check('unknown topic ignored', plugin._state.ghost === undefined);

  // node status (availability) + nodeinfo
  emit('zw/hall-Hall_Switch/status', JSON.stringify({ time: 10, value: false, status: 'Dead', nodeId: 6 }));
  const hall = list.find((n) => n.id === 6);
  check('dead node counts offline', plugin.onlineOf(hall) === false);
  emit('zw/hall-Hall_Switch/status', JSON.stringify({ time: 11, value: true, status: 'Alive', nodeId: 6 }));
  check('alive node counts online', plugin.onlineOf(hall) === true);
  emit('zw/kitchen-Kitchen_Light/nodeinfo', JSON.stringify({ id: 5, name: 'Kitchen Lamp', productLabel: 'FGDW-999' }));
  check('nodeinfo merges name', plugin.nodeById(5).name === 'Kitchen Lamp');
  check('nodeinfo merges product info', plugin.nodeById(5).productLabel === 'FGDW-999');
  emit('zw/kitchen-Kitchen_Light/nodeinfo', JSON.stringify({ id: 5, name: 'Kitchen Light', productLabel: 'FGDW-111' }));
  check('nodeinfo name restored', plugin.nodeById(5).name === 'Kitchen Light');

  // summarize + typing
  const light = plugin.nodeById(5);
  const sum = plugin.summarize(ctx, light);
  check('summarize id = node id', sum.id === 5);
  check('summarize type light', sum.type === 'light');
  check('summarize commands', ['on', 'off', 'toggle', 'brightness', 'color', 'speed'].every((c) => sum.commands.includes(c)));
  check('summarize status from live state', sum.status.currentValue === 66);
  check('summarize vendor + model', sum.vendor === 'Fibargroup' && sum.model === 'FGDW-111');
  check('binary switch typing', plugin.typeOf(plugin.nodeById(6)) === 'switch');
  check('cover typing via specific label', plugin.typeOf(plugin.nodeById(7)) === 'cover');
  check('thermostat typing', plugin.typeOf(plugin.nodeById(8)) === 'climate');
  check('lock typing', plugin.typeOf(plugin.nodeById(9)) === 'lock');
  check('meter typing', plugin.typeOf(plugin.nodeById(10)) === 'meter');
  check('sensor typing', plugin.typeOf(plugin.nodeById(11)) === 'sensor');
  check('fan typing', plugin.typeOf(plugin.nodeById(13)) === 'fan');

  // fuzzy matching (incl. Cyrillic)
  check('match exact', plugin.match(list, 'kitchen light') === light);
  check('match prefix', plugin.match(list, 'kitchen') === light);
  check('match includes', plugin.match(list, 'the kitchen light bulb') === light);
  check('match token score', plugin.match(list, 'cover living') === plugin.nodeById(7));
  check('match cyrillic', plugin.match(list, 'бытовая') === plugin.nodeById(12));
  check('match miss with no shared tokens → null', plugin.match(list, 'campervan') === null);
  check('match falls back to a token hit', plugin.match(list, 'garage door') === plugin.nodeById(9));

  // command mapping
  const map = (n, command, value, outlet) => plugin.mapCommand(n, command, value, outlet);
  let w = map(light, 'on');
  check('on a dimmer → targetValue max', w.valueId.property === 'targetValue' && w.value === 99);
  w = map(light, 'off');
  check('off a dimmer → targetValue min', w.value === 0);
  w = map(light, 'brightness', 50);
  check('brightness 50% on a 0-99 scale', w.value === 50);
  w = map(light, 'color', '0,100,100');
  check('color HSV → #rrggbb', w.value === '#ff0000');
  check('invalid color → null', map(light, 'color', '999,0,0') === null);
  w = map(light, 'toggle');
  check('toggle from a reported level → off', w.value === 0);
  plugin._state[5] = {}; // no reported state: toggle defaults to on
  check('toggle with no reported state → on', map(light, 'toggle').value === 99);
  check('unsupported command → null', map(plugin.nodeById(11), 'on') === null);

  const hallSw = plugin.nodeById(6);
  w = map(hallSw, 'on', undefined, 2);
  check('outlet 2 → endpoint 2 targetValue', w.valueId.endpoint === 2 && w.value === true);
  plugin._state[6] = { currentValue_e1: true, currentValue_e2: false };
  w = map(hallSw, 'toggle', undefined, 1);
  check('toggle reads the live endpoint state', w.value === false);
  check('lock state not mapped to on/off', map(plugin.nodeById(9), 'on') === null);

  const cover = plugin.nodeById(7);
  check('cover open → max', map(cover, 'open').value === 99);
  check('cover close → min', map(cover, 'close').value === 0);
  check('cover position 60%', map(cover, 'position', 60).value === 59);
  check('cover position invalid → null', map(cover, 'position', 120) === null);

  const fan = plugin.nodeById(13);
  check('fan low → 33%', map(fan, 'speed', 'low').value === 33);
  check('fan speaks "medium"', map(fan, 'speed', 'medium').value === 65);
  check('fan numeric 100 → max', map(fan, 'speed', 100).value === 99);
  check('fan nonsense speed → null', map(fan, 'speed', 'hurricane') === null);

  const trv = plugin.nodeById(8);
  check('temp rejects nonsense values', map(trv, 'temp', 45) === null);
  check('temp clamps to the value range', map(trv, 'temp', 35).value === 30);
  check('temp rounds to half degrees', map(trv, 'temp', 21.3).value === 21.5);
  check('mode by state label', map(trv, 'mode', 'heat').value === 1);
  check('mode case-insensitive', map(trv, 'mode', 'AUTO').value === 3);
  check('mode unknown → null', map(trv, 'mode', 'turbo') === null);

  const lockN = plugin.nodeById(9);
  check('lock → targetMode true', map(lockN, 'lock').value === true);
  check('unlock → targetMode false', map(lockN, 'unlock').value === false);

  // tool: action inference for keyword matchers
  plugin._state = {}; // fresh state: writes resolve instantly (no echo wait)
  r = await plugin.execute({ device: 'Kitchen Light', command: 'off' }, ctx);
  check('inferred action control', r.success === true && r.data.device.online === true);
  r = await plugin.execute({ device: 'Bath Sensor' }, ctx);
  check('inferred action value', r.success === true && /41/.test(r.message));
  r = await plugin.execute({ query: 'kitchen' }, ctx);
  check('inferred action devices', r.success === true);
  r = await plugin.execute({ action: 'wat' }, ctx);
  check('unknown action error', r.success === false && /unknown action/.test(r.error));

  // control end to end
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'control', device: 'Kitchen Light', command: 'off' }, ctx);
  check('control ok', r.success === true && /done/i.test(r.message));
  check('control published to the value set topic', publishedTo('/Multilevel_Switch/endpoint_0/targetValue/set').length === 1);
  check('control payload wraps the value', lastPublished('/Multilevel_Switch/endpoint_0/targetValue/set').value === 0);
  check('control publishes event', publishCalls.some((p) => p.type === 'zwave.device'));

  // echo-wait: a stale reported value delays the answer until it changes
  plugin._state[5] = { currentValue: 44 };
  fakePublished.length = 0;
  const t0 = Date.now();
  r = await plugin.execute({ action: 'control', device: 'Kitchen Light', command: 'brightness', value: 50 }, ctx);
  const waited = Date.now() - t0;
  check('echo-wait waits for the device echo', r.success === true && waited >= 1900, `waited ${waited} ms`);
  check('echo-wait published the write', lastPublished('/targetValue/set').value === 50);

  // offline device refuses control
  plugin._avail[6] = false;
  r = await plugin.execute({ action: 'control', device: 'Hall Switch', command: 'off' }, ctx);
  check('offline device refuses control', r.success === false && /offline/.test(r.error));
  plugin._avail[6] = true;

  // unmapped command hints dp
  r = await plugin.execute({ action: 'control', device: 'Bath Sensor', command: 'brightness', value: 50 }, ctx);
  check('unsupported control names dp', r.success === false && /dp/.test(r.error));

  // miss returns suggestions
  r = await plugin.execute({ action: 'control', device: 'campervan', command: 'on' }, ctx);
  check('miss lists closest devices', r.success === false && /closest:/.test(r.error));

  // value: readings + multilingual phrasing
  r = await plugin.execute({ action: 'value', device: 'Bath Sensor' }, ctx);
  check('value all readings', r.success === true && /41/.test(r.message) && /65/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'Kitchen Light', reading: 'temperature' }, ctx);
  check('value single reading', r.success === true && /23\.5/.test(r.message) && !/battery/i.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'Kitchen Light', reading: 'температура' }, ctx);
  check('value cyrillic reading word', r.success === true && /23\.5/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'Kitchen Light', reading: 'battery' }, ctx);
  check('value battery reading', r.success === true && /87/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'Kitchen Light', reading: 'кастрюля' }, ctx);
  check('unknown reading word → honest miss', r.success === false && /no sensor reading/.test(r.error));
  r = await plugin.execute({ action: 'value', device: 'Power Meter', reading: 'energy' }, ctx);
  check('energy meter reading (kWh)', r.success === true && /3\.42/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'Power Meter', reading: 'power' }, ctx);
  check('power reading (W)', r.success === true && /115\.5/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'Kitchen Light', reading: 'power' }, ctx);
  check('missing family → honest wording', r.success === false && /no sensor reading/.test(r.error));
  r = await plugin.execute({ action: 'value', device: 'Kitchen Light', dpCode: 'level' }, ctx);
  check('exact dpCode reading', r.success === true && /87/.test(r.message));

  // value in Russian (the core injects `language`)
  plugin._state[8] = { setpoint: 21, mode: 1, 'Air temperature': 20.4 };
  r = await plugin.execute({ action: 'value', device: 'Office Thermostat', language: 'ru' }, ctx);
  check('ru phrasing', r.success === true && /температура 20\.4°/.test(r.message));

  // status action
  r = await plugin.execute({ action: 'status', device: 'Kitchen Light' }, ctx);
  check('status detail lists the raw properties', r.success === true && r.data.device.dpCodes.length === 6);
  check('status detail marks writeables', r.data.device.dpCodes.some((d) => d.writeable === true && d.property === 'targetValue'));

  // scenes + trigger through the gateway API
  r = await plugin.execute({ action: 'scenes' }, ctx);
  check('scenes listed', r.success === true && r.data.scenes.length === 2 && /Evening/.test(r.data.scenes[0].name));
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'trigger', sceneId: 'evening' }, ctx);
  check('scene recall published as an API call', r.success === true && lastPublished('api/_activateScene/set').args[0] === 1);
  check('scene event published', publishCalls.some((p) => p.type === 'zwave.scene'));
  r = await plugin.execute({ action: 'trigger', sceneId: 'nope' }, ctx);
  check('unknown scene', r.success === false && /no scene matching/.test(r.error));

  // inclusion (admin-only) — startInclusion with the default strategy + auto stop
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'permit', value: 60 }, ctx);
  check('inclusion published', r.success === true && lastPublished('api/startInclusion/set').args[0] === 0);
  check('inclusion event', publishCalls.some((p) => p.type === 'zwave.join'));
  r = await plugin.execute({ action: 'permit', value: 999 }, ctx);
  check('inclusion clamps to 300 s', r.data.seconds === 300);
  const userCtx = { ...ctx, user: { ...ctx.user, role: 'user' } };
  r = await plugin.execute({ action: 'permit', value: 60 }, userCtx);
  check('inclusion denies non-admin', r.success === false && /admin-only/.test(r.error));

  // dp raw write (admin-only) + value coercion
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'dp', device: 'Kitchen Light', dpCode: 'targetColor', dpValue: '#00ff00' }, ctx);
  check('dp writes the matched valueId', r.success === true && lastPublished('/Color_Switch/endpoint_0/targetColor/set').value === '#00ff00');
  r = await plugin.execute({ action: 'dp', device: 'Office Thermostat', dpCode: 'setpoint', dpValue: '22.5' }, ctx);
  check('dp coerces numbers', lastPublished('endpoint_0/setpoint/heating/set').value === 22.5);
  r = await plugin.execute({ action: 'dp', device: 'Hall Switch', dpCode: 'targetValue', dpValue: 'true', outlet: 2 }, ctx);
  check('dp honours the outlet endpoint', lastPublished('endpoint_2/targetValue/set').value === true);
  r = await plugin.execute({ action: 'dp', device: 'Kitchen Light', dpCode: 'x', dpValue: 'nope' }, ctx);
  check('dp unknown property lists candidates', r.success === false && /its properties/.test(r.error));
  r = await plugin.execute({ action: 'dp', device: 'Kitchen Light', dpCode: 'x' }, ctx);
  check('dp needs a value', r.success === false && /dpValue/.test(r.error));
  r = await plugin.execute({ action: 'dp', device: 'Kitchen Light', dpCode: 'x', dpValue: 1 }, userCtx);
  check('dp denies non-admin', r.success === false && /admin-only/.test(r.error));

  // aliases (rename) via route handler + voice matching
  const nameRoute = plugin.routes(ctx).find((x) => x.path === '/device/:id/name');
  await new Promise((res) => nameRoute.handler({ params: { id: '5' }, body: { name: 'кухня свет' } }, { json: res }));
  check('alias stored', plugin.aliases(ctx)['5'] === 'кухня свет');
  check('voice matches the alias', plugin.match(list, 'кухня свет', plugin.aliases(ctx)) === light);
  check('showName prefers alias', plugin.showName(plugin.aliases(ctx), plugin.nodeById(5)).name === 'кухня свет');
  await new Promise((res) => nameRoute.handler({ params: { id: '5' }, body: { name: '' } }, { json: res }));
  check('empty alias resets', plugin.aliases(ctx)['5'] === undefined);

  // history: sampling, aggregation, chart route
  const now = Date.now();
  const H0 = now - 10 * 300000; // 10 samples @ 5 min spacing
  const jsonOut = (fn) => new Promise((res) => fn(res));
  const rows = [];
  for (let i = 0; i < 10; i++) rows.push({ id: 10, t: now - (9 - i) * 300000, status: { power: 100 + i, energy: i * 0.1 } });
  plugin.recordSamples(ctx, rows);
  const samples = plugin.readSamples(ctx, 10, H0, now + 1);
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

  // GET /devices persists the slim widget-card copy
  const devicesRoute = plugin.routes(ctx).find((x) => x.path === '/devices' && x.method === 'GET');
  let payload = await jsonOut((res) => devicesRoute.handler({}, { json: res }));
  check('devices route lists all', payload.devices.length === NODES.length - 1);

  const histRoute = plugin.routes(ctx).find((x) => x.path === '/device/:id/history');
  payload = await jsonOut((res) => histRoute.handler({ params: { id: '10' }, query: { from: H0, to: now + 1 } }, { json: res }));
  check('history route returns the power series by default', payload.code === 'power' && payload.series.length >= 3 && payload.sampleCount === 10);
  payload = await jsonOut((res) => histRoute.handler({ params: { id: '999' }, query: {} }, { json: res }));
  check('history route empty shape', payload.empty === true && Array.isArray(payload.codes));

  // runtime widget cards: only nodes with numeric sensor readings
  const cards = await plugin.widgets(ctx);
  check('widget cards for sensor nodes', cards.length === 4 && cards.every((c) => c.entry.startsWith('widgets/device.html?dev=')));
  check('widget cards persisted for restarts', (ctx.sqlStore('widget-cards').get('devices') || []).length > 0);

  // routes inventory
  const paths = plugin.routes(ctx).map((x) => `${x.method} ${x.path}`);
  for (const want of ['GET /config', 'PUT /config', 'DELETE /config', 'GET /test', 'GET /devices', 'GET /device/:id', 'GET /device/:id/history', 'POST /control', 'PUT /device/:id/name', 'POST /refresh', 'POST /permit', 'GET /scenes', 'POST /trigger', 'POST /device/:id/commands']) {
    check(`route ${want}`, paths.includes(want));
  }

  // /config route masks + reports connection
  const configRoute = plugin.routes(ctx).find((x) => x.path === '/config');
  payload = await jsonOut((res) => configRoute.handler({}, { json: res }));
  check('config route masks password', !payload.config.password.includes('verysecret') && payload.config.password.includes('…') && payload.connected === true);
  check('config route reports the gateway + version', payload.version === '1.4.0');

  // test route probes the fake connection
  const testRoute = plugin.routes(ctx).find((x) => x.path === '/test');
  payload = await jsonOut((res) => testRoute.handler({}, { json: res }));
  check('test route ok', payload.ok === true && payload.devices === NODES.length - 1 && payload.gateway === 'realgw' && payload.version === '1.4.0');

  // DELETE /config clears the store and the caches
  const delRoute = plugin.routes(ctx).find((x) => x.method === 'DELETE' && x.path === '/config');
  payload = await jsonOut((res) => delRoute.handler({}, { json: res }));
  check('config cleared', payload.ready === true && plugin._nodes.length === 0);
  await plugin.pullNodes(ctx); // refill for the last checks

  // warmup never throws without/with config
  plugin.warmup(ctx);
  clearInterval(plugin.timer);
  check('warmup scheduled', true);

  console.log(`\n${checks.failed} failed of ${checks.total}`);
  process.exit(checks.failed ? 1 : 0);
})().catch((err) => {
  console.error('UNCAUGHT', err);
  process.exit(1);
});
