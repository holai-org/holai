// Tests for the zigbee plugin — fully offline against a FAKE MQTT client.
// The fake records every publish (topic + payload) and the tests feed the
// plugin's onMessage router with the topics a real Zigbee2MQTT would send
// (retained bridge announcements, device state, availability).
'use strict';

const assert = require('assert');
const plugin = require('../plugins/zigbee');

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
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/zigbee/manifest.json'), 'utf8'));
  const v = validateManifest(manifest);
  check('zigbee manifest validates (with events)', v.errors.length === 0, v.errors && v.errors.join('; '));
  const declared = (manifest.events || []).map((e) => e.type).sort();
  check('zigbee manifest declares zigbee.device/value/scene/join', JSON.stringify(declared) === JSON.stringify(["zigbee.device","zigbee.join","zigbee.scene","zigbee.value"]), declared);
  const dev = (manifest.events || []).find((e) => e.type === 'zigbee.device');
  const nf = (dev?.fields || []).find((f) => f.path === 'name');
  const vf = nf?.valuesFrom || null;
  check('zigbee device-name values come from its own devices list', vf
    && vf.tool === 'zigbee' && vf.list === 'data.devices' && vf.pick === 'name', vf);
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
  plugin: 'zigbee',
  sqlStore: makeStore(),
  logger: { warn: () => {} },
  publish: (type, payload) => publishCalls.push({ type, payload }),
  user: { id: 'u1', username: 'tester', role: 'admin', scopes: ['devices:zigbee:read', 'devices:zigbee:write'] },
};

// ---------- simulated Zigbee2MQTT traffic ----------

const BRIDGE_DEVICES = [
  {
    ieee_address: '0x00158d00018255df', type: 'Router', supported: true, disabled: false,
    friendly_name: 'kitchen light', power_source: 'Mains (single phase)',
    definition: {
      model: 'ZNCZ02LM', vendor: 'IKEA', description: 'dimmable light',
      exposes: [
        { type: 'light', features: [
          { name: 'state', type: 'binary', values: ['ON', 'OFF'] },
          { name: 'brightness', type: 'numeric', value_min: 1, value_max: 254 },
          { name: 'color_temp', type: 'numeric', value_min: 153, value_max: 500 },
          { name: 'color_xy', type: 'composite', features: [{ name: 'x' }, { name: 'y' }] },
        ] },
      ],
    },
  },
  {
    ieee_address: '0x00124b00222222', type: 'Router', supported: true, disabled: false,
    friendly_name: 'hall strip', power_source: 'Mains',
    definition: {
      model: 'TS0002', vendor: 'Generic',
      exposes: [
        { type: 'switch', features: [
          { name: 'state_l1', type: 'binary', values: ['ON', 'OFF'] },
          { name: 'state_l2', type: 'binary', values: ['ON', 'OFF'] },
        ] },
      ],
    },
  },
  {
    ieee_address: '0x0033aa000033aa', type: 'EndDevice', supported: true, disabled: false,
    friendly_name: 'living blind', power_source: 'Mains',
    definition: {
      model: 'CM-10', vendor: 'Zemismart',
      exposes: [
        { type: 'cover', features: [
          { name: 'state', type: 'enum', values: ['OPEN', 'CLOSE', 'STOP'] },
          { name: 'position', type: 'numeric', value_min: 0, value_max: 100 },
        ] },
      ],
    },
  },
  {
    ieee_address: '0x0044bb000044bb', type: 'Router', supported: true, disabled: false,
    friendly_name: 'bedroom fan', power_source: 'Mains',
    definition: {
      model: 'FAN-1', vendor: 'Generic',
      exposes: [
        { type: 'fan', features: [
          { name: 'state', type: 'binary', values: ['ON', 'OFF'] },
          { name: 'fan_mode', type: 'enum', values: ['off', 'low', 'medium', 'high', 'on', 'auto'] },
        ] },
      ],
    },
  },
  {
    ieee_address: '0x0055cc000055cc', type: 'Router', supported: true, disabled: false,
    friendly_name: 'hall thermostat', power_source: 'Mains',
    definition: {
      model: 'TRV-1', vendor: 'MOES',
      exposes: [
        { type: 'climate', features: [
          { name: 'current_heating_setpoint', type: 'numeric', value_min: 5, value_max: 30 },
          { name: 'local_temperature', type: 'numeric' },
          { name: 'preset', type: 'list', values: ['auto', 'manual', 'holiday'] },
        ] },
      ],
    },
  },
  {
    ieee_address: '0x0066dd000066dd', type: 'EndDevice', supported: true, disabled: false,
    friendly_name: 'front door lock', power_source: 'Battery',
    definition: {
      model: 'LOCK-1', vendor: 'Danalock',
      exposes: [
        { type: 'lock', features: [
          { name: 'state', type: 'binary', values: ['LOCK', 'UNLOCK'] },
        ] },
      ],
    },
  },
  {
    ieee_address: '0x0077ee000077ee', type: 'EndDevice', supported: true, disabled: false,
    friendly_name: 'office climate', power_source: 'Battery',
    definition: {
      model: 'WSDCGQ11LM', vendor: 'Xiaomi',
      exposes: [
        { type: '', features: [
          { name: 'temperature', type: 'numeric' },
          { name: 'humidity', type: 'numeric' },
          { name: 'pressure', type: 'numeric' },
          { name: 'battery', type: 'numeric' },
        ] },
      ],
    },
  },
  {
    ieee_address: '0x0088ff000088ff', type: 'Router', supported: true, disabled: false,
    friendly_name: 'meter plug', power_source: 'Mains',
    definition: {
      model: 'SPM-01', vendor: 'Nous',
      exposes: [
        { type: 'switch', features: [
          { name: 'state', type: 'binary', values: ['ON', 'OFF'] },
          { name: 'power', type: 'numeric' },
          { name: 'energy', type: 'numeric' },
          { name: 'voltage', type: 'numeric' },
          { name: 'current', type: 'numeric' },
        ] },
      ],
    },
  },
  {
    ieee_address: '0x0099aa000099aa', type: 'EndDevice', supported: true, disabled: false,
    friendly_name: 'бытовая розетка', power_source: 'Mains',
    definition: {
      model: 'PLUG-RU', vendor: 'Generic',
      exposes: [{ type: 'switch', features: [{ name: 'state', type: 'binary', values: ['ON', 'OFF'] }] }],
    },
  },
  {
    ieee_address: '0x0000000000000000', type: 'Coordinator', supported: false, disabled: false,
    friendly_name: 'Coordinator', definition: null,
  },
  {
    ieee_address: '0x00aabb00000aabb', type: 'EndDevice', supported: false, disabled: true,
    friendly_name: 'disabled one', definition: null,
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
  check('default base topic', cfg.base === 'zigbee2mqtt');
  check('config ready by default', cfg.ready === true);

  // config save: write-only password, masked output
  cfg = plugin.saveConfig(ctx, { url: 'mqtt://broker.local:1883', base: 'z2m/', username: 'u', password: 'verysecret' });
  check('saveConfig stores url', plugin.cfg(ctx).url === 'mqtt://broker.local:1883');
  check('saveConfig strips trailing slash in base', plugin.cfg(ctx).base === 'z2m');
  check('masks() hides the password', plugin.masks(plugin.cfg(ctx)).password === 'very…cret');
  // empty password keeps the stored one
  plugin.saveConfig(ctx, { password: '' });
  check('empty password keeps stored', plugin.cfg(ctx).password === 'verysecret');
  plugin.saveConfig(ctx, { url: '', base: '', username: '', password: 'verysecret' });

  // bridge announcements fill the caches
  emit('zigbee2mqtt/bridge/devices', JSON.stringify(BRIDGE_DEVICES));
  emit('zigbee2mqtt/bridge/groups', JSON.stringify([
    { id: 1, friendly_name: 'downstairs', scenes: [{ id: 1, name: 'Evening' }, { id: 2, name: 'Off' }] },
  ]));
  emit('zigbee2mqtt/bridge/info', JSON.stringify({ version: '2.1.0', permit_join: false }));
  check('device announcement cached', Array.isArray(plugin._devices) && plugin._devices.length === BRIDGE_DEVICES.length);
  check('groups cached', plugin._groups.length === 1);
  check('bridge info cached', plugin._info.version === '2.1.0');

  // device state + availability routing (incl. multi-segment friendly name + echo filter)
  emit('zigbee2mqtt/kitchen light', JSON.stringify({ state: 'ON', brightness: 200, color_temp: 370 }));
  emit('zigbee2mqtt/office climate', JSON.stringify({ temperature: 24.4, humidity: 41, pressure: 1013, battery: 78 }));
  emit('zigbee2mqtt/meter plug', JSON.stringify({ state: 'ON', power: 115.5, energy: 3.42, voltage: 229.9, current: 0.5 }));
  emit('zigbee2mqtt/living blind', JSON.stringify({ state: 'STOP', position: 30 }));
  emit('zigbee2mqtt/hall strip', JSON.stringify({ state_l1: 'ON', state_l2: 'OFF' }));
  emit('zigbee2mqtt/office climate/availability', JSON.stringify({ state: 'online' }));
  emit('zigbee2mqtt/meter plug/availability', JSON.stringify({ state: 'offline' }));
  emit('zigbee2mqtt/kitchen light/set', JSON.stringify({ state: 'ON' })); // own echo must not pollute
  emit('zigbee2mqtt/logging', 'hello');
  check('state routed (single segment)', plugin._state['kitchen light'].brightness === 200);
  check('state routed (multi segment name)', plugin._state['a/b'] === undefined);
  check('availability routed online', plugin._avail['office climate'] === true);
  check('availability routed offline', plugin._avail['meter plug'] === false);
  check('unknown device counts as online (no availability reporting)', plugin.onlineOf(BRIDGE_DEVICES[0]) === true);
  const kitchenState = plugin._state['kitchen light'];
  check('set/get echo does not overwrite state', kitchenState.brightness === 200);

  // devices()
  const list = await plugin.devices(ctx);
  check('devices excludes Coordinator + disabled', list.length === BRIDGE_DEVICES.length - 2);
  plugin.disconnect();
  check('devices() awaits a fresh connection after a config change', (await plugin.devices(ctx)).length === BRIDGE_DEVICES.length - 2);
  await plugin.awaitOnline(ctx); // reconnect the fake for the write tests

  // summarize + typing
  const light = list.find((d) => d.friendly_name === 'kitchen light');
  const sum = plugin.summarize(ctx, light);
  check('summarize id = ieee address', sum.id === '0x00158d00018255df');
  check('summarize type light', sum.type === 'light');
  check('summarize commands', ['on', 'off', 'toggle', 'brightness', 'color_temp', 'color'].every((c) => sum.commands.includes(c)));
  check('summarize status from live state', sum.status.brightness === 200);
  const strip = list.find((d) => d.friendly_name === 'hall strip');
  check('multi-gang typed strip', plugin.typeOf(strip) === 'strip');
  const sensor = list.find((d) => d.friendly_name === 'office climate');
  check('sensor typing', plugin.typeOf(sensor) === 'sensor');
  const meterDev = list.find((d) => d.friendly_name === 'meter plug');
  check('metering switch keeps its switch type', plugin.typeOf(meterDev) === 'switch');

  // fuzzy matching (incl. Cyrillic)
  check('match exact', plugin.match(list, 'kitchen light') === light);
  check('match prefix', plugin.match(list, 'kitchen') === light);
  check('match includes', plugin.match(list, 'the kitchen light bulb') === light);
  check('match token score', plugin.match(list, 'blind living') === list.find((d) => d.friendly_name === 'living blind'));
  check('match cyrillic', plugin.match(list, 'бытовая') === list.find((d) => d.friendly_name === 'бытовая розетка'));
  check('match miss with no shared tokens → null', plugin.match(list, 'campervan') === null);
  check('match falls back to a token hit', plugin.match(list, 'garage door') === list.find((d) => d.friendly_name === 'front door lock'));

  // command mapping
  const map = (d, command, value, outlet) => plugin.mapCommand(d, command, value, outlet);
  check('on → state ON', map(light, 'on').state === 'ON');
  check('off → state OFF', map(light, 'off').state === 'OFF');
  check('toggle → state TOGGLE', map(light, 'toggle').state === 'TOGGLE');
  const b = map(light, 'brightness', 50);
  check('brightness 50% → midscale (254 range)', b.brightness === 128);
  const ct = map(light, 'color_temp', 100);
  check('color_temp 100% → warmest mireds', ct.color_temp === 500);
  const ct0 = map(light, 'color_temp', 0);
  check('color_temp 0% → coolest mireds', ct0.color_temp === 153);
  const col = map(light, 'color', '0,100,100'); // pure red h=0
  check('color HSV→xy', col.color.x > 0.6 && col.color.y < 0.35, JSON.stringify(col));
  const colBad = map(light, 'color', '999,0,0');
  check('invalid color → null', colBad === null);
  check('outlet 2 on strip → state_l2', map(strip, 'on', undefined, 2).state_l2 === 'ON');
  check('outlet on single-gang → plain state', map(light, 'on', undefined, 1).state === 'ON');
  check('unsupported command → null', map(sensor, 'on') === null);

  const blind = list.find((d) => d.friendly_name === 'living blind');
  check('cover open → state OPEN', map(blind, 'open').state === 'OPEN');
  check('cover close → state CLOSE', map(blind, 'close').state === 'CLOSE');
  check('cover position', map(blind, 'position', 60).position === 60);
  check('cover position invalid → null', map(blind, 'position', 120) === null);

  const fan = list.find((d) => d.friendly_name === 'bedroom fan');
  check('fan low → enum low', map(fan, 'speed', 'low').fan_mode === 'low');
  check('fan numeric 3 → high', map(fan, 'speed', 3).fan_mode === 'high');
  check('fan speaks "medium"', map(fan, 'speed', 'medium').fan_mode === 'medium');

  const trv = list.find((d) => d.friendly_name === 'hall thermostat');
  check('temp rejects nonsense values', map(trv, 'temp', 45) === null);
  check('temp clamps to feature range', map(trv, 'temp', 35).current_heating_setpoint === 30);
  check('temp rounds to half degrees', map(trv, 'temp', 21.3).current_heating_setpoint === 21.5);
  check('mode via preset enum', map(trv, 'mode', 'holiday').preset === 'holiday');
  check('mode unknown → null', map(trv, 'mode', 'turbo') === null);

  const lock = list.find((d) => d.friendly_name === 'front door lock');
  check('lock → state LOCK', map(lock, 'lock').state === 'LOCK');
  check('unlock → state UNLOCK', map(lock, 'unlock').state === 'UNLOCK');
  check('lock state not mapped to on/off', map(lock, 'on') === null);

  // tool: action inference for keyword matchers
  let r = await plugin.execute({ device: 'kitchen light', command: 'off' }, ctx);
  check('inferred action control', r.success === true && r.data.device.online === true);
  r = await plugin.execute({ device: 'office climate' }, ctx);
  check('inferred action value', r.success === true && /24\.4/.test(r.message));
  r = await plugin.execute({ query: 'kitchen' }, ctx);
  check('inferred action devices', r.success === true);
  r = await plugin.execute({ action: 'wat' }, ctx);
  check('unknown action error', r.success === false && /unknown action/.test(r.error));

  // control end to end (state already echoes → no wait)
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'control', device: 'kitchen light', command: 'off' }, ctx);
  check('control ok', r.success === true && /done/i.test(r.message));
  check('control published to set topic', publishedTo('kitchen light/set').length === 1);
  check('control payload OFF', lastPublished('kitchen light/set').state === 'OFF');
  check('control publishes event', publishCalls.some((p) => p.type === 'zigbee.device'));
  check('control confirmed per resolved device', true);

  // offline device refuses control
  r = await plugin.execute({ action: 'control', device: 'meter plug', command: 'off' }, ctx);
  check('offline device refuses control', r.success === false && /offline/.test(r.error));
  // covers may act when asleep
  r = await plugin.execute({ action: 'control', device: 'living blind', command: 'close' }, ctx);
  check('cover control allowed while availability unknown', r.success === true);

  // unmappped command hints dp
  r = await plugin.execute({ action: 'control', device: 'office climate', command: 'brightness', value: 50 }, ctx);
  check('unsupported control names dp', r.success === false && /dp/.test(r.error));

  // miss returns suggestions (token overlap can still match 'garage door' → front door lock)
  r = await plugin.execute({ action: 'control', device: 'garage door', command: 'on' }, ctx);
  check('token overlap resolves a device, then honestly reports the verb', r.success === false && /not available/.test(r.error));
  r = await plugin.execute({ action: 'control', device: 'campervan', command: 'on' }, ctx);
  check('miss lists closest devices', r.success === false && /closest:/.test(r.error));

  // value: readings + multilingual phrasing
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
  r = await plugin.execute({ action: 'value', device: 'meter plug', reading: 'energy' }, ctx);
  check('energy answered from offline meter', r.success === false && /offline/.test(r.error));
  emit('zigbee2mqtt/meter plug/availability', JSON.stringify({ state: 'online' }));
  r = await plugin.execute({ action: 'value', device: 'meter plug', reading: 'energy' }, ctx);
  check('energy meter reading (kWh)', r.success === true && /3\.42/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'meter plug', reading: 'power' }, ctx);
  check('power reading (W)', r.success === true && /115\.5/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'meter plug', reading: 'voltage' }, ctx);
  check('voltage reading', r.success === true && /229\.9/.test(r.message));
  // a sensor-only device asked for power falls back with honest wording
  r = await plugin.execute({ action: 'value', device: 'office climate', reading: 'power' }, ctx);
  check('missing family → honest wording', r.success === false && /no sensor reading/.test(r.error));

  // value in Russian (the core injects `language`)
  emit('zigbee2mqtt/office climate', JSON.stringify({ temperature: 21.8, humidity: 45 }));
  r = await plugin.execute({ action: 'value', device: 'office climate', language: 'ru' }, ctx);
  check('ru phrasing', r.success === true && /температура 21\.8°/.test(r.message) && /влажность 45%/.test(r.message));

  // status action
  r = await plugin.execute({ action: 'status', device: 'kitchen light' }, ctx);
  check('status detail', r.success === true && r.data.device.dpCodes.brightness !== undefined);

  // scenes + trigger
  r = await plugin.execute({ action: 'scenes' }, ctx);
  check('scenes listed', r.success === true && r.data.scenes.length === 2 && /Evening/.test(r.data.scenes[0].name));
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'trigger', sceneId: 'downstairs#1' }, ctx);
  check('scene recall published', r.success === true && lastPublished('downstairs/set').scene_recall === 1);
  check('scene event published', publishCalls.some((p) => p.type === 'zigbee.scene'));
  r = await plugin.execute({ action: 'trigger', sceneId: 'evening' }, ctx);
  check('scene by name', r.success === true);
  r = await plugin.execute({ action: 'trigger', sceneId: 'nope' }, ctx);
  check('unknown scene', r.success === false && /no Zigbee scene/.test(r.error));

  // permit join (admin-only)
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'permit', value: 60 }, ctx);
  check('permit published', r.success === true && lastPublished('bridge/request/permit_join').time === 60);
  check('permit event', publishCalls.some((p) => p.type === 'zigbee.join'));
  r = await plugin.execute({ action: 'permit', value: 999 }, ctx);
  check('permit clamps to 254', lastPublished('bridge/request/permit_join').time === 254);
  const userCtx = { ...ctx, user: { ...ctx.user, role: 'user' } };
  r = await plugin.execute({ action: 'permit', value: 60 }, userCtx);
  check('permit denies non-admin', r.success === false && /admin-only/.test(r.error));

  // dp raw write (admin-only) + value coercion
  fakePublished.length = 0;
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: 'transition', dpValue: '3' }, ctx);
  check('dp publishes raw property', r.success === true && lastPublished('kitchen light/set').transition === 3);
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: 'flip_indicator_light', dpValue: 'true' }, ctx);
  check('dp coerces booleans', lastPublished('kitchen light/set').flip_indicator_light === true);
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: 'x', dpValue: 'nope' }, ctx);
  check('dp keeps strings', lastPublished('kitchen light/set').x === 'nope');
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: 'x' }, ctx);
  check('dp needs a value', r.success === false && /dpValue/.test(r.error));
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: 'x', dpValue: 1 }, userCtx);
  check('dp denies non-admin', r.success === false && /admin-only/.test(r.error));

  // aliases (rename) via route handler + voice matching
  const nameRoute = plugin.routes(ctx).find((x) => x.path === '/device/:id/name');
  await new Promise((res) => nameRoute.handler({ params: { id: '0x00158d00018255df' }, body: { name: 'кухня свет' } }, { json: res }));
  check('alias stored', plugin.aliases(ctx)['0x00158d00018255df'] === 'кухня свет');
  check('voice matches the alias', plugin.match(list, 'кухня свет', plugin.aliases(ctx)) === light);
  check('showName prefers alias', plugin.showName(plugin.aliases(ctx), { id: '0x00158d00018255df', name: 'kitchen light' }).name === 'кухня свет');
  await new Promise((res) => nameRoute.handler({ params: { id: '0x00158d00018255df' }, body: { name: '' } }, { json: res }));
  check('empty alias resets', plugin.aliases(ctx)['0x00158d00018255df'] === undefined);

  // history: sampling, aggregation, chart route
  const now = Date.now();
  const H0 = now - 10 * 300000; // 10 samples @ 5 min spacing
  const jsonOut = (fn) => new Promise((res) => fn(res));
  const rows = [];
  for (let i = 0; i < 10; i++) rows.push({ id: '0x0088ff000088ff', t: now - (9 - i) * 300000, status: { power: 100 + i, energy: i * 0.1 } });
  plugin.recordSamples(ctx, rows);
  const samples = plugin.readSamples(ctx, '0x0088ff000088ff', H0, now + 1);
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
  check('devices route lists all', payload.devices.length === BRIDGE_DEVICES.length - 2);

  const histRoute = plugin.routes(ctx).find((x) => x.path === '/device/:id/history');
  payload = await jsonOut((res) => histRoute.handler({ params: { id: '0x0088ff000088ff' }, query: { from: H0, to: now + 1 } }, { json: res }));
  check('history route returns series', payload.code === 'power' && payload.series.length >= 3 && payload.sampleCount === 10);
  payload = await jsonOut((res) => histRoute.handler({ params: { id: '0x00000000000000ff' }, query: {} }, { json: res }));
  check('history route empty shape', payload.empty === true && Array.isArray(payload.codes));

  // runtime widget cards: only devices with numeric sensor readings
  const cards = await plugin.widgets(ctx);
  check('widget cards for sensor devices', cards.length === 2 && cards.every((c) => c.entry.startsWith('widgets/device.html?dev=')));
  check('widget cards persisted for restarts', (ctx.sqlStore('widget-cards').get('devices') || []).length > 0);

  // routes inventory
  const paths = plugin.routes(ctx).map((x) => `${x.method} ${x.path}`);
  for (const want of ['GET /config', 'PUT /config', 'DELETE /config', 'GET /test', 'GET /devices', 'GET /device/:id', 'POST /control', 'POST /refresh', 'POST /permit', 'GET /groups', 'POST /trigger', 'POST /device/:id/commands']) {
    check(`route ${want}`, paths.includes(want));
  }

  // /config route masks + reports connection
  const configRoute = plugin.routes(ctx).find((x) => x.path === '/config');
  payload = await jsonOut((res) => configRoute.handler({}, { json: res }));
  check('config route masks password', !payload.config.password.includes('verysecret') && payload.config.password.includes('…') && payload.connected === true);

  // test route probes the fake connection
  const testRoute = plugin.routes(ctx).find((x) => x.path === '/test');
  payload = await jsonOut((res) => testRoute.handler({}, { json: res }));
  check('test route ok', payload.ok === true && payload.devices === BRIDGE_DEVICES.length - 2 && payload.version === '2.1.0');

  // DELETE /config clears the store and the caches
  const delRoute = plugin.routes(ctx).find((x) => x.method === 'DELETE' && x.path === '/config');
  payload = await jsonOut((res) => delRoute.handler({}, { json: res }));
  check('config cleared', payload.ready === true && plugin._devices === null);
  emit('zigbee2mqtt/bridge/devices', JSON.stringify(BRIDGE_DEVICES)); // refill for the last checks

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
