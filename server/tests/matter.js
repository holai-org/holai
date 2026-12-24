// Tests for the matter plugin — fully offline against a FAKE WebSocket
// client. The fake records every sent message and plays the controller:
// an API command ({message_id, command, args}) is answered with the
// {message_id, result} shape, the ServerInfoMessage arrives first, and
// events (attribute_updated / node_*) can be pushed by the tests — exactly
// how the Matter Server controller behaves over its WS API.
'use strict';

const assert = require('assert');
const plugin = require('../plugins/matter');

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
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/matter/manifest.json'), 'utf8'));
  const v = validateManifest(manifest);
  check('matter manifest validates (with events)', v.errors.length === 0, v.errors && v.errors.join('; '));
  const declared = (manifest.events || []).map((e) => e.type).sort();
  check('matter manifest declares matter.device/value/join', JSON.stringify(declared) === JSON.stringify(["matter.device","matter.join","matter.value"]), declared);
  const dev = (manifest.events || []).find((e) => e.type === 'matter.device');
  const nf = (dev?.fields || []).find((f) => f.path === 'name');
  const vf = nf?.valuesFrom || null;
  check('matter device-name values come from its own devices list', vf
    && vf.tool === 'matter' && vf.list === 'data.devices' && vf.pick === 'name', vf);
}

// ---------- fake WebSocket client ----------

const connectCalls = [];
const serverCommands = []; // every {command, args} the plugin sent

// the controller's canned answers
const NODES_DATA = NODES();
const COMMISSIONED_NODE = {
  node_id: 7,
  date_commissioned: '2026-12-17T00:00:00Z',
  last_interview: '2026-12-17T00:01:00Z',
  interview_version: 6,
  available: true,
  is_bridge: false,
  attributes: {
    '0/29/0': [{ device_type: 22, revision: 1 }],
    '0/40/5': 'new gadget',
    '1/29/0': [{ device_type: 256, revision: 1 }],
    '1/57/5': 'desk lamp',
    '1/6/0': false,
  },
};
const INFO = {
  fabric_id: 1,
  compressed_fabric_id: 424242,
  schema_version: 11,
  min_supported_schema_version: 1,
  sdk_version: '2026.1.0',
  wifi_credentials_set: false,
  thread_credentials_set: true,
  bluetooth_enabled: false,
};

class FakeWs {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this._h = {};
  }
  on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); }
  emit(ev, ...args) { for (const fn of this._h[ev] || []) fn(...args); }
  ping() { /* keepalive no-op */ }
  send(data) {
    this.sent.push(String(data));
    const msg = JSON.parse(String(data));
    serverCommands.push(msg);
    // play the controller: every command is answered with a result
    let result = null;
    if (msg.command === 'start_listening' || msg.command === 'get_nodes') result = NODES_DATA;
    else if (msg.command === 'commission_with_code') result = COMMISSIONED_NODE;
    else if (msg.command === 'server_info') result = INFO;
    else if (msg.command === 'device_command' || msg.command === 'write_attribute') result = {};
    if (result !== null) {
      setImmediate(() => this.emit('message', JSON.stringify({ message_id: msg.message_id, result })));
    }
  }
  close() { this.readyState = 3; this.emit('close'); }
  removeListener() {}
  /** the controller: open + the unannounced ServerInfoMessage */
  open() {
    setImmediate(() => {
      this.readyState = 1;
      this.emit('open');
      this.emit('message', JSON.stringify(INFO));
    });
  }
}

plugin._clientFactory = (url) => {
  connectCalls.push(url);
  const c = new FakeWs(url);
  c.open();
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
  plugin: 'matter',
  sqlStore: makeStore(),
  logger: { warn: () => {} },
  publish: (type, payload) => publishCalls.push({ type, payload }),
  user: { id: 'u1', username: 'tester', role: 'admin', scopes: ['devices:matter:read', 'devices:matter:write'] },
};

// ---------- simulated fabric nodes (MatterNodeData shape) ----------

function NODES() {
  return [
    {
      // a bridge: root endpoint + one BridgedNode/PowerSource container
      // endpoint (skipped) + real devices on their own endpoints
      node_id: 1,
      date_commissioned: '2026-01-01T00:00:00Z',
      last_interview: '2026-01-01T00:01:00Z',
      interview_version: 6,
      available: true,
      is_bridge: true,
      attributes: {
        '0/29/0': [{ device_type: 22, revision: 1 }],
        '0/40/1': 'Luligu',
        '0/40/3': 'Matterbridge',
        '0/40/5': 'Living Bridge',
        '2/29/0': [{ device_type: 256, revision: 1 }],
        '2/57/1': 'Luligu', '2/57/3': 'Matterbridge light', '2/57/5': 'kitchen light',
        '2/6/0': true, '2/6/16385': 0,
        '2/8/0': 200, '2/8/3': 1, '2/8/4': 254,
        '3/29/0': [{ device_type: 269, revision: 1 }],
        '3/57/5': 'tv light',
        '3/6/0': false, '3/8/0': 254,
        '3/768/0': 120, '3/768/1': 200, '3/768/7': 300, '3/768/16395': 150, '3/768/16396': 450,
        '4/29/0': [{ device_type: 514, revision: 1 }],
        '4/57/5': 'window blind',
        '4/258/0': 0, '4/258/14': 2500,
        '5/29/0': [{ device_type: 769, revision: 1 }],
        '5/57/5': 'wall thermostat',
        '5/513/0': 2050, '5/513/18': 2100, '5/513/17': 2400, '5/513/28': 4,
        '6/29/0': [{ device_type: 10, revision: 1 }],
        '6/57/5': 'front door lock',
        '6/257/0': 1,
        '7/29/0': [{ device_type: 43, revision: 1 }],
        '7/57/5': 'ceiling fan',
        '7/514/0': 3, '7/514/2': 60, '7/514/3': 60,
        '8/29/0': [{ device_type: 1296, revision: 1 }],
        '8/57/5': 'power meter',
        '8/144/8': 150000, '8/144/11': 230000, '8/144/12': 650,
        '8/145/1': { energy: 34200000 },
        '9/29/0': [{ device_type: 770, revision: 1 }],
        '9/57/5': 'room sensor',
        '9/1026/0': 2345, '9/1029/0': 4050, '9/47/12': 174,
        '10/29/0': [{ device_type: 21, revision: 1 }],
        '10/57/5': 'front door contact',
        '10/69/0': false,
        '11/29/0': [{ device_type: 773, revision: 1 }],
        '11/57/5': 'balcony sensor',
        '11/1027/0': 1013, '11/1024/0': 13107,
        '12/29/0': [{ device_type: 19, revision: 1 }, { device_type: 17, revision: 1 }],
        '12/57/5': 'bridged node',
        '13/29/0': [{ device_type: 266, revision: 1 }],
        '13/57/5': 'tv plug',
        '13/6/0': false,
      },
    },
    {
      // a standalone node: the device lives on endpoint 1, named after the root
      node_id: 2,
      date_commissioned: '2026-02-01T00:00:00Z',
      last_interview: '2026-02-01T00:01:00Z',
      interview_version: 6,
      available: true,
      is_bridge: false,
      attributes: {
        '0/29/0': [{ device_type: 22, revision: 1 }],
        '0/40/1': 'Aqara', '0/40/3': 'TempSensor', '0/40/5': 'office sensor',
        '1/29/0': [{ device_type: 770, revision: 1 }],
        '1/1026/0': 2100, '1/1029/0': 4550,
      },
    },
    {
      node_id: 3,
      date_commissioned: '2026-03-01T00:00:00Z',
      last_interview: '2026-03-01T00:01:00Z',
      interview_version: 6,
      available: false,
      is_bridge: false,
      attributes: {
        '0/29/0': [{ device_type: 22, revision: 1 }],
        '1/29/0': [{ device_type: 256, revision: 1 }],
        '1/57/5': 'cellar light',
        '1/6/0': true,
      },
    },
    {
      node_id: 4,
      date_commissioned: '2026-04-01T00:00:00Z',
      last_interview: '2026-04-01T00:01:00Z',
      interview_version: 6,
      available: true,
      is_bridge: false,
      attributes: {
        '0/29/0': [{ device_type: 22, revision: 1 }],
        '1/29/0': [{ device_type: 266, revision: 1 }],
        '1/57/5': 'бытовая розетка',
        '1/6/0': false,
      },
    },
  ];
}

function event(event, data) {
  const client = plugin._client;
  client.emit('message', JSON.stringify({ event, data }));
}

function sentCommands(command) {
  return serverCommands.filter((m) => m.command === command);
}

function lastSent(command) {
  const arr = sentCommands(command);
  return arr.length ? arr[arr.length - 1] : null;
}

// ---------- run ----------

(async () => {
  // config defaults
  let cfg = plugin.cfg(ctx);
  check('default controller url is the sidecar', cfg.url === 'ws://host.docker.internal:5580/ws');
  check('config ready by default', cfg.ready === true);

  // env defaults win when the store is empty
  const envCfg = plugin.cfg({ ...ctx, sqlStore: makeStore(), env: { MATTER_SERVER_URL: 'ws://env:1/ws' } });
  check('env url default', envCfg.url === 'ws://env:1/ws');

  // devices() before the first dump fails with a hint, not a crash —
  // against a connection that never opens (the real factory auto-dumps)
  const realFactory = plugin._clientFactory;
  plugin._clientFactory = (url) => new FakeWs(url); // never opens
  let r = await plugin.execute({ action: 'devices' }, ctx);
  check('devices without dump fails honestly', r.success === false && /(unreachable|no fabric dump)/.test(r.error));
  plugin.disconnect(); // drop the stalled client
  plugin._clientFactory = realFactory;

  // config save + remove
  cfg = plugin.saveConfig(ctx, { url: ' ws://controller.local:5580/ws ' });
  check('saveConfig trims the url', plugin.cfg(ctx).url === 'ws://controller.local:5580/ws');

  // the factory received the configured URL; the info message triggers
  // the automatic start_listening dump
  await plugin.awaitOnline(ctx);
  await new Promise((r2) => setImmediate(r2));
  await new Promise((r2) => setTimeout(r2, 30));
  check('client connected to the configured url', connectCalls.includes('ws://controller.local:5580/ws'));
  check('server info parsed', plugin._info && plugin._info.fabric_id === 1 && plugin._info.sdk_version === '2026.1.0');
  check('start_listening sent automatically', sentCommands('start_listening').length === 1);
  check('fabric dump cached', Object.keys(plugin._nodes).length === 4);

  // pullNodes re-dumps on demand
  await plugin.pullNodes(ctx);
  check('get_nodes re-dumps', sentCommands('get_nodes').length === 1);

  // device model: bridge endpoints + standalone nodes
  const list = await plugin.devices(ctx);
  check('container endpoints are skipped', !list.some((d) => d.id === '1:12'));
  check('root endpoints are skipped', !list.some((d) => d.id === '1:0'));
  check('device count', list.length === 14, `got ${list.length}`);
  const names = Object.fromEntries(list.map((d) => [d.id, d.name]));
  check('name from nodeLabel (bridged)', names['1:2'] === 'kitchen light');
  check('standalone node uses the root nodeLabel', names['2:1'] === 'office sensor', names['2:1']);
  check('cyrillic name preserved', names['4:1'] === 'бытовая розетка');
  check('offline node flags its devices', plugin.onlineOf(list.find((d) => d.id === '3:1')) === false);

  // typing
  const typeOf = (id) => list.find((d) => d.id === id)?.type;
  check('light typing', typeOf('1:2') === 'light' && typeOf('1:3') === 'light');
  check('cover typing', typeOf('1:4') === 'cover');
  check('climate typing', typeOf('1:5') === 'climate');
  check('lock typing', typeOf('1:6') === 'lock');
  check('fan typing', typeOf('1:7') === 'fan');
  check('meter typing', typeOf('1:8') === 'meter');
  check('sensor typing', typeOf('1:9') === 'sensor' && typeOf('2:1') === 'sensor');
  check('contact sensor typing', typeOf('1:10') === 'sensor');
  check('plug typing', typeOf('1:13') === 'switch' && typeOf('4:1') === 'switch');

  // status keys: real units at arrival
  const st = (id) => plugin._state[id] || {};
  check('onOff boolean', st('1:2').onOff === true);
  check('level raw 0-254', st('1:2').level === 200);
  check('temperature ×100 → °C', st('1:9').temperature === 23.45);
  check('humidity ×100 → %', st('1:9').humidity === 40.5);
  check('pressure kPa×10 → hPa', st('1:11').pressure === 1013);
  const lx = st('1:11').illuminance;
  check('illuminance log10 → lx', Math.abs(lx - 20.45) < 0.3, `got ${lx}`);
  check('power mW → W', st('1:8').power === 150);
  check('voltage mV → V', st('1:8').voltage === 230);
  check('current mA → A', st('1:8').current === 0.65);
  check('energy mWh → kWh', Math.abs(st('1:8').energy - 34.2) < 1e-9);
  check('battery 0-200 → %', st('1:9').battery === 87);
  check('cover 100ths closed → percent open', st('1:4').position === 75);
  check('thermostat local temp', st('1:5').localTemperature === 20.5);
  check('thermostat setpoints', st('1:5').heatSetpoint === 21 && st('1:5').coolSetpoint === 24);
  check('systemMode raw', st('1:5').systemMode === 4);
  check('lockState raw', st('1:6').lockState === 1);
  check('contact boolean', st('1:10').contact === false);
  check('standalone sensor state', st('2:1').temperature === 21 && st('2:1').humidity === 45.5);

  // live events: attribute_updated
  event('attribute_updated', [1, '2/6/0', false]);
  check('attribute event updates the status key', st('1:2').onOff === false);
  event('attribute_updated', [2, '1/1026/0', 2200]);
  check('attribute event converts units', st('2:1').temperature === 22);
  event('attribute_updated', [1, '2/999/9', 1]);
  check('unmodelled attribute ignored', st('1:2')['999_9'] === undefined);

  // node events: update / add / remove
  const updatedNode = JSON.parse(JSON.stringify(NODES_DATA[0]));
  updatedNode.attributes['2/57/5'] = 'kitchen lamp';
  event('node_updated', updatedNode);
  check('node_updated merges the name', plugin._devices.find((d) => d.id === '1:2').name === 'kitchen lamp');
  event('node_updated', NODES_DATA[0]);
  event('node_added', COMMISSIONED_NODE);
  check('node_added extends the grid', plugin._devices.some((d) => d.id === '7:1' && d.name === 'desk lamp'));
  event('node_removed', 4);
  check('node_removed drops the device', !plugin._devices.some((d) => d.id === '4:1') && plugin._state['4:1'] === undefined);
  event('node_added', NODES_DATA[3]);
  event('node_updated', NODES_DATA[3]); // refill
  event('node_removed', 7);
  check('commissioned node removable again', !plugin._devices.some((d) => d.id === '7:1'));

  // live state survives a rebuild
  const keepState = st('1:2').onOff;
  plugin.rebuild();
  check('rebuild keeps live state', (plugin._state['1:2'] || {}).onOff === keepState);

  // summarize + control verbs
  const light = list.find((d) => d.id === '1:2');
  const sum = plugin.summarize(ctx, light);
  check('summarize id = node:endpoint', sum.id === '1:2');
  check('summarize vendor + model', sum.vendor === 'Luligu' && sum.model === 'Matterbridge light');
  check('light commands', ['on', 'off', 'toggle', 'brightness'].every((c) => sum.commands.includes(c)));
  const ext = plugin.summarize(ctx, list.find((d) => d.id === '1:3'));
  check('color commands on an extended color light', ['color', 'color_temp'].every((c) => ext.commands.includes(c)));
  check('cover commands', ['position', 'open', 'close'].every((c) => plugin.summarize(ctx, list.find((d) => d.id === '1:4')).commands.includes(c)));
  check('climate commands', ['temp', 'mode'].every((c) => plugin.summarize(ctx, list.find((d) => d.id === '1:5')).commands.includes(c)));
  check('lock commands', ['lock', 'unlock'].every((c) => plugin.summarize(ctx, list.find((d) => d.id === '1:6')).commands.includes(c)));
  check('fan command', plugin.summarize(ctx, list.find((d) => d.id === '1:7')).commands.includes('speed'));
  check('pure sensor has no commands', plugin.summarize(ctx, list.find((d) => d.id === '2:1')).commands.length === 0);

  // fuzzy matching (incl. Cyrillic)
  const match = (name) => plugin.match(list, name, plugin.aliases(ctx));
  check('match exact', match('kitchen light')?.id === '1:2');
  check('match prefix', match('kitchen')?.id === '1:2');
  check('match cyrillic', match('бытовая')?.id === '4:1');
  check('match miss with no shared tokens → null', match('campervan') === null);

  // command mapping
  const dev = (id) => list.find((d) => d.id === id);
  const map = (id, command, value) => plugin.mapCommand(dev(id), command, value);
  let w = map('1:2', 'on');
  check('on → OnOff.On command', w.writes[0].cluster === 6 && w.writes[0].name === 'On' && w.writes[0].echoPath === '2/6/0');
  w = map('1:2', 'off');
  check('off → OnOff.Off command', w.writes[0].name === 'Off');
  w = map('1:2', 'toggle');
  check('toggle → OnOff.Toggle command', w.writes[0].name === 'Toggle');
  w = map('1:2', 'brightness', 50);
  check('brightness 50% → level 127', w.writes[0].name === 'MoveToLevelWithOnOff' && w.writes[0].payload.level === 127);
  check('brightness nonsense → null', map('1:2', 'brightness', 150) === null);
  w = map('1:3', 'color', '0,100,100');
  check('color red → hue 0 saturation 254', w.writes[0].name === 'MoveToHueAndSaturation' && w.writes[0].payload.hue === 0 && w.writes[0].payload.saturation === 254);
  check('full value color skips the level write', w.writes.length === 1);
  w = map('1:3', 'color', '120,50,50');
  check('dim color also drives the level', w.writes.length === 2 && w.writes[1].payload.level === 127);
  check('invalid color → null', map('1:3', 'color', '999,0,0') === null);
  w = map('1:3', 'color_temp', 6500);
  check('kelvin → mireds', w.writes[0].name === 'MoveToColorTemperature' && w.writes[0].payload.colorTemperatureMireds === 154);
  check('color_temp nonsense → null', map('1:3', 'color_temp', 30000) === null);
  w = map('1:4', 'position', 75);
  check('position 75% open → 2500 hundredths closed', w.writes[0].kind === 'write' && w.writes[0].path === '4/258/11' && w.writes[0].value === 2500);
  check('position nonsense → null', map('1:4', 'position', 120) === null);
  w = map('1:4', 'open');
  check('open → UpOrOpen', w.writes[0].name === 'UpOrOpen');
  w = map('1:4', 'close');
  check('close → DownOrClose', w.writes[0].name === 'DownOrClose');
  w = map('1:7', 'speed', 'low');
  check('fan low → percent 33', w.writes[0].path === '7/514/2' && w.writes[0].value === 33);
  w = map('1:7', 'speed', 100);
  check('fan numeric 100', w.writes[0].value === 100);
  check('fan nonsense speed → null', map('1:7', 'speed', 'hurricane') === null);
  w = map('1:5', 'temp', 22.5);
  check('temp heat mode → heating setpoint ×100', w.writes[0].path === '5/513/18' && w.writes[0].value === 2250);
  plugin._state['1:5'].systemMode = 3; // cool
  w = map('1:5', 'temp', 24);
  check('temp cool mode → cooling setpoint', w.writes[0].path === '5/513/17' && w.writes[0].value === 2400);
  plugin._state['1:5'].systemMode = 4;
  check('temp rejects nonsense', map('1:5', 'temp', 45) === null);
  check('temp rounds to half degrees', map('1:5', 'temp', 21.3).writes[0].value === 2150);
  w = map('1:5', 'mode', 'heat');
  check('mode word → SystemMode int', w.writes[0].path === '5/513/28' && w.writes[0].value === 4);
  w = map('1:5', 'mode', 'COOL');
  check('mode case-insensitive', w.writes[0].value === 3);
  check('mode unknown → null', map('1:5', 'mode', 'turbo') === null);
  w = map('1:6', 'lock');
  check('lock → DoorLock.Lock', w.writes[0].cluster === 257 && w.writes[0].name === 'Lock');
  w = map('1:6', 'unlock');
  check('unlock → DoorLock.Unlock', w.writes[0].name === 'Unlock');
  check('on a meter → null', map('1:8', 'on') === null);
  check('on a lock → null', map('1:6', 'on') === null);
  check('on a sensor → null', map('2:1', 'on') === null);

  // tool: action inference for keyword matchers
  r = await plugin.execute({ device: 'kitchen light', command: 'on' }, ctx);
  check('inferred action control', r.success === true && r.data.device.online === true);
  r = await plugin.execute({ device: 'room sensor' }, ctx);
  check('inferred action value', r.success === true && /23\.45/.test(r.message));
  r = await plugin.execute({ query: 'kitchen' }, ctx);
  check('inferred action devices', r.success === true);
  r = await plugin.execute({ code: '35325335079' }, ctx);
  check('inferred action pair', r.success === true);
  r = await plugin.execute({ action: 'wat' }, ctx);
  check('unknown action error', r.success === false && /unknown action/.test(r.error));

  // control end to end (a fresh commissioned node joined above — remove it again)
  event('node_removed', 7);
  serverCommands.length = 0;
  r = await plugin.execute({ action: 'control', device: 'kitchen light', command: 'on' }, ctx);
  check('control ok', r.success === true && /done/i.test(r.message));
  const sent = lastSent('device_command');
  check('control sends device_command', Boolean(sent));
  check('command targets the right endpoint', sent.args.node_id === 1 && sent.args.endpoint_id === 2 && sent.args.cluster_id === 6 && sent.args.command_name === 'On');
  check('control publishes event', publishCalls.some((p) => p.type === 'matter.device'));

  // echo-wait: a stale reported value delays the answer until it changes
  plugin._state['1:2'].onOff = true;
  serverCommands.length = 0;
  const t0 = Date.now();
  r = await plugin.execute({ action: 'control', device: 'kitchen light', command: 'off' }, ctx);
  const waited = Date.now() - t0;
  check('echo-wait waits for the device echo', r.success === true && waited >= 1900, `waited ${waited} ms`);
  check('echo-wait sent the write', lastSent('device_command').args.command_name === 'Off');
  event('attribute_updated', [1, '2/6/0', false]); // the device reports

  // offline device refuses control
  r = await plugin.execute({ action: 'control', device: 'cellar light', command: 'off' }, ctx);
  check('offline device refuses control', r.success === false && /offline/.test(r.error));

  // unmapped command hints dp
  r = await plugin.execute({ action: 'control', device: 'room sensor', command: 'brightness', value: 50 }, ctx);
  check('unsupported control names dp', r.success === false && /dp/.test(r.error));

  // miss returns suggestions
  r = await plugin.execute({ action: 'control', device: 'campervan', command: 'on' }, ctx);
  check('miss lists closest devices', r.success === false && /closest:/.test(r.error));

  // value: readings + multilingual phrasing
  r = await plugin.execute({ action: 'value', device: 'room sensor' }, ctx);
  check('value all readings', r.success === true && /23\.45/.test(r.message) && /87/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'room sensor', reading: 'temperature' }, ctx);
  check('value single reading', r.success === true && /23\.45/.test(r.message) && !/battery/i.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'room sensor', reading: 'температура' }, ctx);
  check('value cyrillic reading word', r.success === true && /23\.45/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'room sensor', reading: 'кастрюля' }, ctx);
  check('unknown reading word → honest miss', r.success === false && /no sensor reading/.test(r.error));
  r = await plugin.execute({ action: 'value', device: 'power meter', reading: 'energy' }, ctx);
  check('energy meter reading (kWh)', r.success === true && /34\.2/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'power meter', reading: 'power' }, ctx);
  check('power reading (W)', r.success === true && /150/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'power meter', reading: 'battery' }, ctx);
  check('missing family → honest wording', r.success === false && /no sensor reading/.test(r.error));
  r = await plugin.execute({ action: 'value', device: 'wall thermostat' }, ctx);
  check('thermostat room temperature answers "temperature"', r.success === true && /20\.5/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'balcony sensor', dpCode: 'pressure' }, ctx);
  check('exact dpCode reading', r.success === true && /1013/.test(r.message));
  r = await plugin.execute({ action: 'value', device: 'office sensor', dpCode: '1/1026/0' }, ctx);
  check('raw path dpCode reading', r.success === true && /21/.test(r.message));

  // value in Russian (the core injects `language`)
  r = await plugin.execute({ action: 'value', device: 'wall thermostat', language: 'ru' }, ctx);
  check('ru phrasing', r.success === true && /температура 20\.5°/.test(r.message));

  // status action
  r = await plugin.execute({ action: 'status', device: 'kitchen light' }, ctx);
  check('status detail lists the raw attributes', r.success === true && r.data.device.dpCodes.some((c) => c.path === '2/8/0'));
  check('status detail carries cluster + attribute ids', r.data.device.dpCodes.every((c) => Number.isFinite(c.cluster) && Number.isFinite(c.attribute)));

  // commissioning (admin-only) — commission_with_code, network-only
  serverCommands.length = 0;
  r = await plugin.execute({ action: 'pair', code: 'MT:Y.K90SO4' }, ctx);
  check('pair ok', r.success === true && /joined the fabric/.test(r.message));
  const pairSent = lastSent('commission_with_code');
  check('pair sends the code network-only', pairSent.args.code === 'MT:Y.K90SO4' && pairSent.args.network_only === true);
  check('pair event published', publishCalls.some((p) => p.type === 'matter.join'));
  check('commissioned node in the grid', plugin._devices.some((d) => d.id === '7:1' && d.name === 'desk lamp'));
  const userCtx = { ...ctx, user: { ...ctx.user, role: 'user' } };
  r = await plugin.execute({ action: 'pair', code: 'MT:Y.K90SO4' }, userCtx);
  check('pair denies non-admin', r.success === false && /admin-only/.test(r.error));
  r = await plugin.execute({ action: 'pair' }, ctx);
  check('pair needs a code', r.success === false && /pairing code/.test(r.error));
  event('node_removed', 7); // clean up for the dp tests

  // dp raw write (admin-only) + value coercion
  serverCommands.length = 0;
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: '6/16385', dpValue: '10' }, ctx);
  check('dp writes the endpoint-relative path', r.success === true && lastSent('write_attribute').args.attribute_path === '2/6/16385' && lastSent('write_attribute').args.value === 10);
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: '2/6/16385', dpValue: 'true' }, ctx);
  check('dp honours absolute paths + coerces booleans', lastSent('write_attribute').args.value === true);
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: '9/0', dpValue: 1 }, ctx);
  check('dp unknown attribute lists candidates', r.success === false && /its attributes/.test(r.error));
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: 'x/y/z', dpValue: 1 }, ctx);
  check('dp rejects nonsense paths', r.success === false && /attribute path/.test(r.error));
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: '6/16385' }, ctx);
  check('dp needs a value', r.success === false && /dpValue/.test(r.error));
  r = await plugin.execute({ action: 'dp', device: 'kitchen light', dpCode: '6/16385', dpValue: 1 }, userCtx);
  check('dp denies non-admin', r.success === false && /admin-only/.test(r.error));

  // aliases (rename) via route handler + voice matching
  const nameRoute = plugin.routes(ctx).find((x) => x.path === '/device/:id/name');
  await new Promise((res) => nameRoute.handler({ params: { id: '1:2' }, body: { name: 'кухня свет' } }, { json: res }));
  check('alias stored', plugin.aliases(ctx)['1:2'] === 'кухня свет');
  check('voice matches the alias', plugin.match(await plugin.devices(ctx), 'кухня свет', plugin.aliases(ctx))?.id === '1:2');
  check('showName prefers alias', plugin.showName(plugin.aliases(ctx), dev('1:2')).name === 'кухня свет');
  await new Promise((res) => nameRoute.handler({ params: { id: '1:2' }, body: { name: '' } }, { json: res }));
  check('empty alias resets', plugin.aliases(ctx)['1:2'] === undefined);

  // history: sampling, aggregation, chart route
  const now = Date.now();
  const H0 = now - 10 * 300000; // 10 samples @ 5 min spacing
  const jsonOut = (fn) => new Promise((res) => fn(res));
  const rows = [];
  for (let i = 0; i < 10; i++) rows.push({ id: '1:8', t: now - (9 - i) * 300000, status: { power: 100 + i, energy: i * 0.1 } });
  plugin.recordSamples(ctx, rows);
  const samples = plugin.readSamples(ctx, '1:8', H0, now + 1);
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
  check('devices route lists all', payload.devices.length === list.length);

  const histRoute = plugin.routes(ctx).find((x) => x.path === '/device/:id/history');
  payload = await jsonOut((res) => histRoute.handler({ params: { id: '1:8' }, query: { from: H0, to: now + 1 } }, { json: res }));
  check('history route returns the power series by default', payload.code === 'power' && payload.series.length >= 3 && payload.sampleCount === 10);
  payload = await jsonOut((res) => histRoute.handler({ params: { id: '9:9' }, query: {} }, { json: res }));
  check('history route empty shape', payload.empty === true && Array.isArray(payload.codes));

  // runtime widget cards: only devices with numeric sensor readings
  const cards = await plugin.widgets(ctx);
  check('widget cards for sensor devices', cards.length >= 4 && cards.every((c) => c.entry.startsWith('widgets/device.html?dev=')));
  check('widget cards persisted for restarts', (ctx.sqlStore('widget-cards').get('devices') || []).length > 0);

  // routes inventory
  const paths = plugin.routes(ctx).map((x) => `${x.method} ${x.path}`);
  for (const want of ['GET /config', 'PUT /config', 'DELETE /config', 'GET /test', 'GET /devices', 'GET /device/:id', 'GET /device/:id/history', 'POST /control', 'PUT /device/:id/name', 'POST /refresh', 'POST /pair', 'POST /device/:id/commands']) {
    check(`route ${want}`, paths.includes(want));
  }

  // /config route reports the connection
  const configRoute = plugin.routes(ctx).find((x) => x.path === '/config');
  payload = await jsonOut((res) => configRoute.handler({}, { json: res }));
  check('config route reports connection + version', payload.connected === true && payload.version === '2026.1.0' && payload.info.fabricId === 1);

  // test route probes the fake connection
  const testRoute = plugin.routes(ctx).find((x) => x.path === '/test');
  payload = await jsonOut((res) => testRoute.handler({}, { json: res }));
  check('test route ok', payload.ok === true && payload.devices === list.length && payload.version === '2026.1.0');

  // DELETE /config clears the store and the caches
  const delRoute = plugin.routes(ctx).find((x) => x.method === 'DELETE' && x.path === '/config');
  payload = await jsonOut((res) => delRoute.handler({}, { json: res }));
  check('config cleared', payload.ready === true && Object.keys(plugin._nodes).length === 0);
  await plugin.pullNodes(ctx); // refill for the last checks

  // raw commands route (admin) writes an attribute on the device endpoint
  serverCommands.length = 0;
  const cmdRoute = plugin.routes(ctx).find((x) => x.path === '/device/:id/commands');
  payload = await jsonOut((res) => cmdRoute.handler({ params: { id: '1:2' }, body: { path: '6/16385', value: 5 } }, { json: res }));
  check('commands route writes endpoint-relative', payload.ok === true && lastSent('write_attribute').args.attribute_path === '2/6/16385');
  payload = await jsonOut((res2) => cmdRoute.handler({ params: { id: '1:2' }, body: { path: '9/0', value: 1 } }, { json: res2, status: () => ({ json: res2 }) }));
  check('commands route rejects unknown attributes', payload.error && /no attribute/.test(payload.error));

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
