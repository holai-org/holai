/**
 * scenarios plugin: the automation engine against a fake provider tool.
 * Runs fully offline — fake tuya (devices + control), fake clock, fake
 * store:
 *   node tests/scenarios.js
 */
let failures = 0;
const check = (name, cond, extra) =>
  cond ? console.log(`ok   ${name}`) : (failures++, console.log(`FAIL ${name}${extra ? ` — ${JSON.stringify(extra).slice(0, 300)}` : ''}`));

const plugin = require('../plugins/scenarios/index.js');

/* ---------------- fakes ---------------- */

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9\s]/gi, ' ').replace(/\s+/g, ' ').trim();

let NOW = new Date('2026-11-18T10:00:00').getTime();
const store = new Map();
const calls = [];
const pushed = [];
const state = { temp: 25.0, heater: true, light: true, ctlFail: false };

const fakeCtx = {
  plugin: 'scenarios',
  dataDir: '/tmp/scenarios-test',
  logger: { log: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  env: {},
  sqlStore: (sub) => {
    const key = `plugin-scenarios-${sub}`;
    if (!store.has(key)) store.set(key, { _data: null });
    return {
      get: (k) => (k === 'data' ? (store.get(key)._data ?? null) : null),
      set: (k, v) => { store.get(key)._data = v; },
      persist: () => {},
    };
  },
  callTool: async (tool, args) => {
    calls.push({ tool, args });
    if (tool === 'tuya') {
      if (args.action === 'devices') {
        return {
          success: true,
          message: 'devices',
          data: { devices: [
            { id: 'd1', name: 'Hallway sensor', online: true, status: { va_temperature: Math.round(state.temp * 10), humidity_value: 40 }, scales: { va_temperature: 1, humidity_value: 0 } },
            { id: 'd2', name: 'Heater outlet', online: true, status: { switch_led: state.heater } },
            { id: 'd3', name: 'Living light', online: true, status: { switch_led: state.light } },
            { id: 'd4', name: 'Blind curtain', online: false, status: { control: 'close' } },
          ] },
        };
      }
      if (args.action === 'control') {
        if (state.ctlFail) return { success: false, error: 'device offline right now' };
        const n = norm(args.device);
        if (n.includes('heater')) { state.heater = args.command === 'on'; return { success: true, message: 'done', data: {} }; }
        if (n.includes('light')) { state.light = args.command === 'on'; return { success: true, message: 'done', data: {} }; }
        return { success: false, error: `no device matching "${args.device}"` };
      }
    }
    if (tool === 'orbit') return { success: true, message: 'reminder set', data: {} };
    if (tool === 'zigbee' && args.action === 'devices') {
      return { success: true, message: 'devices', data: { devices: [{ id: 'z1', name: 'Zigbee bulb', online: true, status: { brightness: 100 }, commands: ['on', 'off'] }] } };
    }
    return { success: false, error: `tool "${tool}" not found` };
  },
  publish: (type, payload) => {
    pushed.push({ type, payload });
    // the real bus loops every publish back to the listeners — mirror that
    // so event→scenario→event chains behave like production
    if (typeof type === 'string' && !type.startsWith('audit')) {
      plugin.onEvent(fakeCtx, {
        type, ts: new Date().toISOString(), plugin: 'scenarios', ...(payload && typeof payload === 'object' ? payload : {}),
      });
    }
  },
  audit: { append: (e) => pushed.push({ type: 'audit', payload: e }) },
  // what ctx.plugins() offers on the real core: manifests of every LOADED
  // plugin — the auto provider discovery reads the action enums from these
  plugins: () => ({
    tuya: { manifest: { name: 'tuya', parameters: { properties: { action: { enum: ['devices', 'value', 'control'] } } } } },
    zigbee: { manifest: { name: 'zigbee', parameters: { properties: { action: { enum: ['devices', 'permit'] } } } } },
    orbit: { manifest: { name: 'orbit', parameters: { properties: { action: { enum: ['list', 'set'] } } } } },
    scenarios: { manifest: { name: 'scenarios', parameters: { properties: { action: { enum: ['list', 'devices', 'create'] } } } } },
  }),
};

plugin._now = () => NOW;
plugin._sleep = async () => {};
const advanceMs = (ms) => { NOW += ms; };

(async () => {

async function tick() {
  await plugin.tick(fakeCtx);
  await plugin.settle();
}

/** change device state → drop the registry snapshot so the next tick
 *  re-reads it (the engine caches snapshots for a minute by design) */
const setDevice = (fn) => { fn(); plugin.snapshot.at = 0; };

async function create(body) {
  const res = await plugin.execute({ language: 'en', ...body, action: 'create' }, fakeCtx);
  await plugin.settle();
  return res;
}

/* ---------------- validation ---------------- */

let r = await create({ name: '', trigger: { type: 'manual' }, actions: [{ type: 'notify', text: 'x' }] });
check('create: empty name rejected', r.success === false && /name/.test(r.error), r.error);

r = await create({ name: 'Manual test', trigger: { type: 'manual' }, actions: [] });
check('create: empty cascade rejected', r.success === false && /action/.test(r.error), r.error);

r = await create({ name: 'Manual test', trigger: { type: 'nonsense' }, actions: [{ type: 'notify', text: 'x' }] });
check('create: unknown trigger rejected', r.success === false, r.error);

r = await create({ name: 'Manual test', trigger: { type: 'condition', device: 'sensor', attribute: 'temperature', op: '~~', value: 5 }, actions: [{ type: 'notify', text: 'x' }] });
check('create: bad op rejected', r.success === false && /op/.test(r.error), r.error);

r = await create({ name: 'Manual test', trigger: { type: 'schedule', kind: 'daily', time: '25:00' }, actions: [{ type: 'notify', text: 'x' }] });
check('create: bad daily time rejected', r.success === false, r.error);

r = await create({ name: 'Manual test', trigger: { type: 'schedule', kind: 'interval', minutes: 0 }, actions: [{ type: 'notify', text: 'x' }] });
check('create: bad interval rejected', r.success === false, r.error);

r = await create({ name: 'Hot hallway', trigger: { type: 'condition', provider: 'tuya', device: 'hall sensor', attribute: 'temperature', op: '>', value: 30 }, actions: [{ type: 'notify', text: 'x' }] });
check('create: unknown device gets closest suggestions', r.success === false && /Hallway sensor/.test(r.error), r.error);

r = await create({ name: 'Hot hallway', trigger: { type: 'condition', provider: 'tuya', device: 'Hallway sensor', attribute: 'pressure', op: '>', value: 1000 }, actions: [{ type: 'notify', text: 'x' }] });
check('create: unknown attribute rejected with the codes', r.success === false && /va_temperature/.test(r.error), r.error);

r = await create({ name: 'Hot hallway', trigger: { type: 'condition', provider: 'tuya', device: 'Hallway sensor', attribute: 'temperature', op: '>', value: 30 }, actions: [{ type: 'device', provider: 'tuya', device: 'Heater outlet', command: 'off' }, { type: 'notify', text: 'hot' }] });
check('create: valid condition saved', r.success === true && r.data.scenario.id, r);
const hot = r.data.scenario;

r = await create({ name: 'hot HALLWAY', trigger: { type: 'manual' }, actions: [{ type: 'notify', text: 'x' }] });
check('create: duplicate name rejected', r.success === false && /already|exists|уже/.test(r.error), r.error);

/* ---------------- condition engine: transition + cooldown ---------------- */

setDevice(() => { state.temp = 25; });
await tick();
check('below threshold: no fire', state.heater === true && plugin.load(fakeCtx)[0].firedCount === 0, plugin.load(fakeCtx)[0]);

setDevice(() => { state.temp = 31; });
await tick();
check('crossing fires the cascade', state.heater === false, state);
check('…the outlet was switched via the provider control', calls.some((c) => c.args.action === 'control' && norm(c.args.device).includes('heater') && c.args.command === 'off'), calls.slice(-3));
check('…fired bookkeeping persisted', plugin.load(fakeCtx)[0].firedCount === 1 && plugin.load(fakeCtx)[0].lastFiredAt, plugin.load(fakeCtx)[0]);
check('…a fired event was pushed', pushed.some((p) => p.type === 'scenarios.fired' && p.payload.name === 'Hot hallway'), pushed);

// condition triggers carry the reading as vars: {{device}}/{{value}} fill
r = await create({
  name: 'Var router',
  trigger: { type: 'condition', provider: 'tuya', device: 'Hallway sensor', attribute: 'va_temperature', op: '>=', value: 30 },
  actions: [{ type: 'notify', text: '{{device}} at {{value}}' }],
  cooldownSeconds: 0,
});
check('var router saved', r.success === true, r.error);
setDevice(() => { state.temp = 33; });
await tick();
check('condition vars: notify templated from the reading', pushed.some((p) => p.type === 'notify' && p.payload.message === 'Hallway sensor at 33'), pushed.filter((p) => p.type === 'notify').slice(-2));

await tick();
check('still in the zone: cooldown blocks the second fire', plugin.load(fakeCtx)[0].firedCount === 1, plugin.load(fakeCtx)[0]);

setDevice(() => { state.temp = 20; });
await tick();
advanceMs(10 * 60 * 1000); // past the default 300 s cooldown
check('leaving the zone does not fire', plugin.load(fakeCtx)[0].firedCount === 1, plugin.load(fakeCtx)[0]);
setDevice(() => { state.temp = 32; });
await tick();
check('re-entering fires again', plugin.load(fakeCtx)[0].firedCount === 2, plugin.load(fakeCtx)[0]);

/* ---------------- forSeconds (stabilization) ---------------- */

r = await create({
  name: 'Sustained heat',
  trigger: { type: 'condition', provider: 'tuya', device: 'Hallway sensor', attribute: 'temperature', op: '>', value: 30, forSeconds: 120 },
  actions: [{ type: 'notify', text: 'still hot' }],
  cooldownSeconds: 0,
});
check('forSeconds scenario created', r.success === true, r.error);

setDevice(() => { state.temp = 35; });
await tick();
check('forSeconds: first tick only arms', plugin.load(fakeCtx).find((s) => s.name === 'Sustained heat').firedCount === 0);
advanceMs(60 * 1000);
await tick();
check('forSeconds: not yet reached → no fire', plugin.load(fakeCtx).find((s) => s.name === 'Sustained heat').firedCount === 0);
advanceMs(90 * 1000); // 150 s since arming
await tick();
check('forSeconds: reached → fires', plugin.load(fakeCtx).find((s) => s.name === 'Sustained heat').firedCount === 1);
setDevice(() => { state.temp = 29; });
await tick();
setDevice(() => { state.temp = 35; });
await tick();
check('forSeconds: re-armed — the hold starts over, no instant fire', plugin.load(fakeCtx).find((s) => s.name === 'Sustained heat').firedCount === 1);
advanceMs(150 * 1000);
setDevice(() => {});
await tick();
check('forSeconds: fresh hold reached → fires again', plugin.load(fakeCtx).find((s) => s.name === 'Sustained heat').firedCount === 2);

/* ---------------- guards ---------------- */

r = await create({
  name: 'Night only',
  trigger: { type: 'condition', provider: 'tuya', device: 'Hallway sensor', attribute: 'temperature', op: '>', value: 28 },
  conditions: [{ window: { start: '22:00', end: '06:00' } }],
  actions: [{ type: 'notify', text: 'night heat' }],
  cooldownSeconds: 0,
});
check('window guard scenario created', r.success === true, r.error);

setDevice(() => { state.temp = 30; });
await tick();
check('window guard blocks outside the window (10:00)', plugin.load(fakeCtx).find((s) => s.name === 'Night only').firedCount === 0);

NOW = new Date('2026-11-18T23:30:00').getTime();
await tick();
check('window guard lets it fire at 23:30', plugin.load(fakeCtx).find((s) => s.name === 'Night only').firedCount === 1);
NOW = new Date('2026-11-19T01:30:00').getTime();
advanceMs(0);
await tick();
check('overnight window wraps midnight', plugin.load(fakeCtx).find((s) => s.name === 'Night only').firedCount === 2);

r = await create({
  name: 'Guarded by device',
  trigger: { type: 'condition', provider: 'tuya', device: 'Hallway sensor', attribute: 'humidity_value', op: '>', value: 30 },
  conditions: [{ provider: 'tuya', device: 'Living light', attribute: 'switch_led', op: '==', value: true }],
  actions: [{ type: 'notify', text: 'humid and lit' }],
  cooldownSeconds: 0,
});
check('device guard scenario created', r.success === true, r.error);

NOW = new Date('2026-11-19T12:00:00').getTime();
state.light = false;
setDevice(() => { state.temp = 25; });
await tick();
check('device guard false → no fire', plugin.load(fakeCtx).find((s) => s.name === 'Guarded by device').firedCount === 0);
setDevice(() => { state.light = true; });
await tick();
check('device guard true → fires', plugin.load(fakeCtx).find((s) => s.name === 'Guarded by device').firedCount === 1);

/* ---------------- ordered cascade with waits + honest failures ---------------- */

r = await create({
  name: 'Cascade test',
  trigger: { type: 'manual' },
  actions: [
    { type: 'device', provider: 'tuya', device: 'Living light', command: 'off' },
    { type: 'wait', seconds: 5 },
    { type: 'device', provider: 'nope_plugin', device: 'x', command: 'off' },
    { type: 'notify', text: 'mid cascade' },
    { type: 'tool', plugin: 'orbit', args: { action: 'whatever' } },
  ],
});
check('cascade scenario created', r.success === true, r.error);
state.light = true;
calls.length = 0;
pushed.length = 0;
const cascade = plugin.load(fakeCtx).find((s) => s.name === 'Cascade test');
const results = await plugin.fire(fakeCtx, cascade, 'test run');
check('cascade: device step ran', calls.some((c) => c.args.action === 'control' && norm(c.args.device).includes('light') && c.args.command === 'off') && state.light === false);
check('cascade: notify pushed', pushed.some((p) => p.type === 'notify' && p.payload.message === 'mid cascade'));
check('cascade: generic tool step ran', calls.some((c) => c.tool === 'orbit'));
check('cascade: failed step recorded, cascade continued', results.filter((x) => x.error).length === 1 && results.length === 5, results);
const persisted = plugin.load(fakeCtx).find((s) => s.name === 'Cascade test');
check('cascade: lastError persisted', /offline|not found/.test(persisted.lastError), persisted.lastError);
check('cascade: firedCount + lastReason persisted', persisted.firedCount === 1 && persisted.lastReason === 'test run', persisted);

/* ---------------- voice run: fuzzy name + phrases ---------------- */

r = await create({
  name: 'I go out',
  phrases: ['leaving home', 'goodnight'],
  trigger: { type: 'manual' },
  actions: [{ type: 'device', provider: 'tuya', device: 'Living light', command: 'off' }, { type: 'device', provider: 'tuya', device: 'Living light', command: 'on' }],
  cooldownSeconds: 0,
});
check('phrase scenario created', r.success === true, r.error);

r = await plugin.execute({ action: 'run', query: 'I go out' }, fakeCtx);
await plugin.settle();
check('run: exact name works', r.success === true && r.data.name === 'I go out', r);

r = await plugin.execute({ action: 'run', query: 'good night' }, fakeCtx);
await plugin.settle();
check('run: phrase matches with normalized spacing', r.success === true, r.error);

r = await plugin.execute({ action: 'run', query: 'please I GO OUT now' }, fakeCtx);
await plugin.settle();
check('run: token overlap matches', r.success === true, r.error);

r = await plugin.execute({ action: 'run', query: 'water the garden' }, fakeCtx);
check('run: no match lists the scenarios', r.success === false && /I go out/.test(r.error), r.error);

/* ---------------- schedules ---------------- */

r = await create({
  name: 'Daily off',
  trigger: { type: 'schedule', kind: 'daily', time: '22:00', weekdays: [1, 2, 3, 4, 5, 6, 7] },
  actions: [{ type: 'device', provider: 'tuya', device: 'Living light', command: 'off' }],
});
check('daily scenario created', r.success === true, r.error);

NOW = new Date('2026-11-20T22:00:30').getTime(); // Friday 22:00
await tick();
check('daily fires at the exact minute', state.light === false && plugin.load(fakeCtx).find((s) => s.name === 'Daily off').lastFiredDay === '2026-11-20');

await tick();
check('daily: same minute does not double-fire', plugin.load(fakeCtx).find((s) => s.name === 'Daily off').firedCount === 1);

NOW = new Date('2026-11-20T22:01:30').getTime();
await tick();
check('daily: after the minute, no fire', plugin.load(fakeCtx).find((s) => s.name === 'Daily off').firedCount === 1);

NOW = new Date('2026-11-21T22:00:10').getTime(); // Saturday — weekday mask includes 6
await tick();
check('daily: next day fires again', plugin.load(fakeCtx).find((s) => s.name === 'Daily off').firedCount === 2);

r = await create({
  name: 'Every 30',
  trigger: { type: 'schedule', kind: 'interval', minutes: 30 },
  actions: [{ type: 'notify', text: 'tick' }],
});
NOW = new Date('2026-11-20T10:00:00').getTime();
await tick();
check('interval: first tick fires (never fired before)', plugin.load(fakeCtx).find((s) => s.name === 'Every 30').firedCount === 1);
advanceMs(10 * 60 * 1000);
await tick();
check('interval: too soon → no fire', plugin.load(fakeCtx).find((s) => s.name === 'Every 30').firedCount === 1);
advanceMs(25 * 60 * 1000);
await tick();
check('interval: 35 min later → fires', plugin.load(fakeCtx).find((s) => s.name === 'Every 30').firedCount === 2);

/* ---------------- list / enable / disable / delete / persistence ---------------- */

r = await plugin.execute({ action: 'list' }, fakeCtx);
check('list: names + count', r.success === true && r.data.scenarios.length >= 8 && /I go out/.test(r.message), r.message);

r = await plugin.execute({ action: 'disable', name: 'Daily off' }, fakeCtx);
check('disable works', r.success === true, r.error);
state.light = true;
NOW = new Date('2026-11-22T22:00:10').getTime();
await tick();
check('disabled scenario does not fire', plugin.load(fakeCtx).find((s) => s.name === 'Daily off').firedCount === 2);

r = await plugin.execute({ action: 'enable', name: 'Daily off' }, fakeCtx);
check('enable works', r.success === true, r.error);

r = await plugin.execute({ action: 'delete', name: 'Every 30' }, fakeCtx);
check('delete works', r.success === true && !plugin.load(fakeCtx).some((s) => s.name === 'Every 30'), r.error);

r = await plugin.execute({ action: 'enable', name: 'no such' }, fakeCtx);
check('enable: unknown scenario lists names', r.success === false, r.error);

// a fresh engine instance over the same store sees the same state
const plugin2 = require.cache[require.resolve('../plugins/scenarios/index.js')];
delete require.cache[require.resolve('../plugins/scenarios/index.js')];
const fresh = require('../plugins/scenarios/index.js');
fresh._now = plugin._now;
fresh._sleep = plugin._sleep;
const persisted2 = fresh.load(fakeCtx);
check('persistence: a restarted engine reads the scenarios', persisted2.length === plugin.load(fakeCtx).length && persisted2.some((s) => s.name === 'Daily off'), persisted2.length);
check('persistence: fired bookkeeping survives', persisted2.find((s) => s.name === 'Daily off').firedCount === 2, persisted2.find((s) => s.name === 'Daily off'));

/* ---------------- registry + settings ---------------- */

// the legacy fixtures below assume tuya only — pin it explicitly (the
// auto-discovery block further down resets to the [] default afterwards)
plugin.saveSettings(fakeCtx, { providers: ['tuya'] });

r = await plugin.execute({ action: 'devices' }, fakeCtx);
check('registry: rows with attributes', r.success === true && r.data.devices.length === 4 && r.data.devices[0].status.va_temperature !== undefined, r.data?.devices?.length);

const freshEmpty = require('../plugins/scenarios/index.js');
freshEmpty._now = plugin._now;
const emptyStore = new Map();
const downCtx = { ...fakeCtx, sqlStore: (sub) => {
  const key = `plugin-scenarios-${sub}`;
  if (!emptyStore.has(key)) emptyStore.set(key, { _data: null });
  return { get: (k) => (k === 'data' ? emptyStore.get(key)._data : null), set: (k, v) => { emptyStore.get(key)._data = v; }, persist: () => {} };
}, callTool: async () => { throw new Error('down'); } };
r = await freshEmpty.execute({ action: 'devices' }, downCtx);
check('registry: provider down → honest error', r.success === false && /provider/i.test(r.error), r.error);

const set1 = plugin.saveSettings(fakeCtx, { providers: ['tuya', 'orbit'], checkSeconds: 15 });
check('settings saved', set1.providers.length === 2 && set1.checkSeconds === 15, set1);
const set2 = plugin.settings(fakeCtx);
check('settings read back', set2.providers.join(',') === 'tuya,orbit' && set2.checkSeconds === 15, set2);
plugin.saveSettings(fakeCtx, { providers: ['tuya'], checkSeconds: 20 });

// ---- auto provider discovery: an EMPTY saved list asks every installed
// device plugin (ctx.plugins), not just the settings default
plugin.saveSettings(fakeCtx, { providers: [] });
check('settings: empty list = auto', plugin.settings(fakeCtx).providers.length === 0, plugin.settings(fakeCtx));
const bust = () => { plugin.snapshot = { at: 0, rows: [], providers: [], empty: true }; };
bust();
calls.length = 0;
r = await plugin.execute({ action: 'devices' }, fakeCtx);
check('registry auto: tuya + zigbee asked, orbit/scenarios skipped', r.success === true
  && calls.some((c) => c.tool === 'tuya' && c.args.action === 'devices')
  && calls.some((c) => c.tool === 'zigbee' && c.args.action === 'devices')
  && !calls.some((c) => c.tool === 'orbit' && c.args.action === 'devices')
  && !calls.some((c) => c.tool === 'scenarios'), calls);
check('registry auto: zigbee rows present', r.data.devices.some((d) => d.provider === 'zigbee' && d.name === 'Zigbee bulb'), r.data.devices.map((d) => d.provider));
// an explicitly saved list pins the providers again
bust();
calls.length = 0;
plugin.saveSettings(fakeCtx, { providers: ['tuya'], checkSeconds: 20 });
r = await plugin.execute({ action: 'devices' }, fakeCtx);
check('registry: explicit list pins providers (no zigbee)', r.success === true && !calls.some((c) => c.tool === 'zigbee'), calls);
// back to auto for the rest of the suite (the device fixtures are tuya)
plugin.saveSettings(fakeCtx, { providers: [] });
bust();

/* ---------------- boolean/attr resolution corner cases ---------------- */

r = await create({
  name: 'Blind closed check',
  trigger: { type: 'condition', provider: 'tuya', device: 'Blind curtain', attribute: 'control', op: '==', value: 'close' },
  actions: [{ type: 'notify', text: 'blind closed' }],
});
check('offline device scenario saved', r.success === true, r.error);
await tick();
check('offline device never fires', plugin.load(fakeCtx).find((s) => s.name === 'Blind closed check').firedCount === 0);

/* ---------------- dry-run debug + scenario chains ---------------- */

const fired0 = pushed.filter((p) => p.type === 'audit').length;
let calls0 = calls.length;
let rep = await plugin.dryReport(fakeCtx, plugin.load(fakeCtx).find((s) => s.name === 'Blind closed check'));
check('dry: report has trigger + actions', rep.dry === true && rep.trigger.text && Array.isArray(rep.actions), rep);
check('dry: offline trigger reports error', rep.trigger.ok === false && /offline/.test(rep.trigger.error || ''), rep.trigger);
check('dry: actions marked dry', rep.actions.every((a) => a.dry === true), rep.actions);
check('dry: nothing executed', calls.length === calls0 && pushed.filter((p) => p.type === 'audit').length === fired0);

r = await create({
  name: 'Chain target',
  trigger: { type: 'manual' },
  actions: [{ type: 'device', provider: 'tuya', device: 'Living light', command: 'off' }],
});
check('chain target saved', r.success === true, r.error);
r = await create({
  name: 'Chain user',
  trigger: { type: 'manual' },
  actions: [{ type: 'scenario', name: 'Chain target' }],
});
check('scenario action accepted', r.success === true, r.error);
r = await create({
  name: 'Chain unknown',
  trigger: { type: 'manual' },
  actions: [{ type: 'scenario', name: 'No such chain' }],
});
check('unknown scenario reference rejected', r.success === false && /no scenario/i.test(r.error), r.error);

r = await plugin.execute({ action: 'run', name: 'Chain user' }, fakeCtx);
await plugin.settle();
check('chain: scenario action ran target', state.light === false, state);
check('chain: target recorded fire', plugin.load(fakeCtx).find((s) => s.name === 'Chain target').firedCount === 1);

// self-run: at create time the scenario does not exist yet → rejected;
// on edit it is excluded from the reference list → rejected as well
r = await create({
  name: 'Self runner',
  trigger: { type: 'manual' },
  actions: [{ type: 'scenario', name: 'Self runner' }],
});
check('self-run rejected at create', r.success === false && /no scenario/i.test(r.error), r.error);

// A→B→A loop must terminate: chain depth caps at MAX_CHAIN_DEPTH
r = await create({
  name: 'Loop B',
  trigger: { type: 'manual' },
  actions: [{ type: 'notify', text: 'loop-b-step' }],
});
check('loop B saved', r.success === true, r.error);
r = await create({
  name: 'Loop A',
  trigger: { type: 'manual' },
  actions: [{ type: 'scenario', name: 'Loop B' }],
});
check('loop A saved', r.success === true, r.error);
const bId = plugin.load(fakeCtx).find((s) => s.name === 'Loop B').id;
const postRoute = plugin.routes(fakeCtx).find((x) => x.method === 'POST' && x.path === '/scenarios');
let routeRes = null;
await postRoute.handler({ body: { id: bId, name: 'Loop B', language: 'en', trigger: { type: 'manual' }, actions: [{ type: 'scenario', name: 'Loop A' }, { type: 'notify', text: 'loop-b-step' }] } }, {
  status() { return this; },
  json(j) { routeRes = j; },
});
check('loop B chained back to A', routeRes && routeRes.scenario, routeRes);
const notif0 = pushed.filter((p) => p.type === 'notify').length;
await plugin.fire(fakeCtx, plugin.load(fakeCtx).find((s) => s.name === 'Loop A'), 'test loop', 0);
await plugin.settle();
const notifN = pushed.filter((p) => p.type === 'notify').length - notif0;
check('A→B→A loop terminates (fold + depth cap)', notifN === 1, notifN);

// dry run of the chain shows the nested target and executes nothing
state.light = true;
calls0 = calls.length;
rep = await plugin.dryReport(fakeCtx, plugin.load(fakeCtx).find((s) => s.name === 'Chain user'));
check('dry chain: nested scenario resolved', rep.actions.some((a) => a.type === 'scenario' && a.name === 'Chain target' && a.dry), rep.actions);
check('dry chain: nothing ran', calls.length === calls0 && state.light === true, state);

// live debug semantics: dry=false really runs the cascade
await plugin.fire(fakeCtx, plugin.load(fakeCtx).find((s) => s.name === 'Chain user'), 'test live', 0, { dry: false });
await plugin.settle();
check('live fire: chain executed', state.light === false, state);

/* ---------------- event triggers (the bus consumer side) ---------------- */

r = await plugin.execute({ action: 'events' }, fakeCtx);
check('events action: answered', r.success === true && Array.isArray(r.data.events), r);

r = await create({
  name: 'Porch on person',
  trigger: { type: 'event', event: 'cameras.detect', matches: [
    { path: 'camera', op: '==', value: 'Front door' },
    { path: 'labels', op: '==', value: 'person' },
  ] },
  conditions: [{ device: 'Hallway sensor', attribute: 'temperature', op: '>', value: 0 }],
  actions: [
    { type: 'device', provider: 'tuya', device: 'Living light', command: 'on' },
    { type: 'notify', text: 'Person at {{camera}} ({{labels}})' },
    { type: 'tool', plugin: 'orbit', args: { note: 'saw {{camera}}' } },
    { type: 'event', event: 'home.porch_alert', payload: { camera: '{{camera}}', level: 1 } },
  ],
  cooldownSeconds: 0,
});
check('event scenario saved', r.success === true, r.error);
const porch = plugin.load(fakeCtx).find((s) => s.name === 'Porch on person');

r = await create({
  name: 'Bad event trig',
  trigger: { type: 'event', event: '' },
  actions: [{ type: 'notify', text: 'x' }],
});
check('create: empty event type rejected', r.success === false && /event/.test(r.error), r.error);

r = await create({
  name: 'Bad match',
  trigger: { type: 'event', event: 'cameras.detect', matches: [{ path: 'camera', op: '~~', value: 1 }] },
  actions: [{ type: 'notify', text: 'x' }],
});
check('create: bad payload match rejected', r.success === false && /match|op/.test(r.error), r.error);

r = await create({
  name: 'Bad event action',
  trigger: { type: 'manual' },
  actions: [{ type: 'event' }],
});
check('create: event action without event rejected', r.success === false, r.error);

// dispatch: the matching event fires the whole cascade with templating
state.light = false;
const notifyBefore = pushed.filter((p) => p.type === 'notify').length;
const callsBefore = calls.length;
await plugin.onEvent(fakeCtx, {
  type: 'cameras.detect', plugin: 'cameras', ts: '2026-12-20T10:00:00Z',
  camera: 'Front door', labels: 'person', objects: [{ label: 'person', score: 0.9 }],
});
await plugin.settle();
check('event trigger: device ran', state.light === true, state);
check('event trigger: notify templated', pushed.filter((p) => p.type === 'notify')
  .some((p) => p.payload.message === 'Person at Front door (person)'), pushed.slice(-4));
check('event trigger: tool args templated', calls.slice(callsBefore)
  .some((c) => c.tool === 'orbit' && c.args.note === 'saw Front door'), calls.slice(-3));
check('event trigger: event action published', pushed
  .some((p) => p.type === 'home.porch_alert' && p.payload.camera === 'Front door' && p.payload.level === 1), pushed.slice(-4));
check('event trigger: fire recorded with reason', porch.lastReason === 'event cameras.detect', porch.lastReason);

// the recent ring: the dispatched event (and the published one) are listed
r = await plugin.execute({ action: 'events' }, fakeCtx);
check('events action: lists cameras.detect', r.data.events.some((e) => e.type === 'cameras.detect' && e.sample.camera === 'Front door'), r.data.events.slice(0, 3));
check('events action: lists the published event', r.data.events.some((e) => e.type === 'home.porch_alert'), r.data.events.map((e) => e.type));

// payload filters: wrong camera / wrong label / missing path never fire
state.light = false;
await plugin.onEvent(fakeCtx, { type: 'cameras.detect', camera: 'Back yard', labels: 'person' });
await plugin.settle();
check('event trigger: wrong camera does not fire', state.light === false, state);

state.light = false;
await plugin.onEvent(fakeCtx, { type: 'cameras.detect', camera: 'Front door', labels: 'car' });
await plugin.settle();
check('event trigger: wrong label does not fire', state.light === false, state);

state.light = false;
await plugin.onEvent(fakeCtx, { type: 'cameras.detect', camera: 'Front door' });
await plugin.settle();
check('event trigger: missing path does not fire', state.light === false, state);

// wildcard pattern matches any cameras.* event
r = await create({
  name: 'Any camera event',
  trigger: { type: 'event', event: 'cameras.*' },
  actions: [{ type: 'notify', text: 'camera bus spoke' }],
  cooldownSeconds: 0,
});
check('wildcard event scenario saved', r.success === true, r.error);
const notifyBeforeW = pushed.filter((p) => p.type === 'notify').length;
await plugin.onEvent(fakeCtx, { type: 'cameras.status', camera: 'Front door', online: false });
await plugin.settle();
check('wildcard event trigger fires on prefix', pushed.filter((p) => p.type === 'notify').length === notifyBeforeW + 1,
  pushed.filter((p) => p.type === 'notify').length - notifyBeforeW);

// cooldown still guards event triggers (default 300 s)
r = await create({
  name: 'Cooled event',
  trigger: { type: 'event', event: 'ping.test' },
  actions: [{ type: 'notify', text: 'pinged' }],
});
check('cooled event scenario saved', r.success === true, r.error);
await plugin.onEvent(fakeCtx, { type: 'ping.test', n: 1 });
await plugin.settle();
const notifyC1 = pushed.filter((p) => p.type === 'notify').length;
await plugin.onEvent(fakeCtx, { type: 'ping.test', n: 2 });
await plugin.settle();
check('event cooldown: second dispatch folded', pushed.filter((p) => p.type === 'notify').length === notifyC1,
  pushed.filter((p) => p.type === 'notify').length - notifyC1);

/* ---------------- loop protection ---------------- */

// save-time: A triggers a1 → publishes a2; B triggers a2 → publishes a1
r = await create({
  name: 'Ev loop A',
  trigger: { type: 'event', event: 'a1' },
  actions: [{ type: 'event', event: 'a2' }],
});
check('loop leg A saved (graph still open)', r.success === true, r.error);
r = await create({
  name: 'Ev loop B',
  trigger: { type: 'event', event: 'a2' },
  actions: [{ type: 'event', event: 'a1' }],
});
check('save-time cycle rejected', r.success === false && /loop/i.test(r.error), r.error);

// self-loop: trigger == publish
r = await create({
  name: 'Ev self loop',
  trigger: { type: 'event', event: 'b1' },
  actions: [{ type: 'event', event: 'b1' }],
});
check('save-time self-loop rejected', r.success === false && /loop/i.test(r.error), r.error);

// a legal chain that dead-ends is accepted
r = await create({
  name: 'Ev dead end',
  trigger: { type: 'event', event: 'a1' },
  actions: [{ type: 'event', event: 'a3' }],
});
check('legal event fan-out accepted', r.success === true, r.error);

// runtime guard: an event action whose type is already in the chain refuses
r = await create({
  name: 'Runtime loop',
  trigger: { type: 'manual' },
  actions: [{ type: 'event', event: 'a1' }],
});
check('runtime loop scenario saved (manual trigger)', r.success === true, r.error);
const runtimeS = plugin.load(fakeCtx).find((s) => s.name === 'Runtime loop');
const loopRes = await plugin.fire(fakeCtx, runtimeS, 'test chain guard', 0, { evChain: ['a1', 'a2'] });
check('runtime chain guard: event action refused', loopRes.some((x) => x.type === 'event' && /loop/i.test(x.error || '')), loopRes);

// dry report of the porch scenario: the recorded event feeds the matches
rep = await plugin.dryReport(fakeCtx, plugin.load(fakeCtx).find((s) => s.name === 'Porch on person'));
check('dry event: trigger text', rep.trigger.text.startsWith('event cameras.detect'), rep.trigger);
check('dry event: matches hold against the sample', rep.trigger.ok === true, rep.trigger);
check('dry event: notify templated in the report', rep.actions.some((a) => a.type === 'notify' && a.text === 'Person at Front door (person)'), rep.actions);

/* ---------------- notify-loop guard (the lineage stamp) ---------------- */

// a scenario that triggers on `notify` and pushes a notify must terminate:
// its own publish carries its lineage (_scen) and the trigger refuses it
r = await create({
  name: 'Notify looper',
  trigger: { type: 'event', event: 'notify' },
  actions: [{ type: 'notify', text: 'echo: {{message}}' }],
  cooldownSeconds: 0,
});
check('notify-loop scenario saved', r.success === true, r.error);
const notifyLoopBefore = pushed.filter((p) => p.type === 'notify').length;
await plugin.onEvent(fakeCtx, { type: 'notify', message: 'hi' });
await plugin.settle();
const notifyLoopAfter = pushed.filter((p) => p.type === 'notify').length;
check('notify loop terminates (lineage stamp)', notifyLoopAfter - notifyLoopBefore === 1, notifyLoopAfter - notifyLoopBefore);

// two scenarios bouncing a notify at each other also terminate
r = await plugin.execute({ action: 'delete', name: 'Notify looper' }, fakeCtx);
check('bystander removed', r.success === true, r.error);
r = await create({
  name: 'Bounce A',
  trigger: { type: 'event', event: 'notify', matches: [{ path: 'message', op: '==', value: 'bounce-a' }] },
  actions: [{ type: 'notify', text: 'bounce-b' }],
  cooldownSeconds: 0,
});
check('bounce A saved', r.success === true, r.error);
r = await create({
  name: 'Bounce B',
  trigger: { type: 'event', event: 'notify', matches: [{ path: 'message', op: '==', value: 'bounce-b' }] },
  actions: [{ type: 'notify', text: 'bounce-a' }],
  cooldownSeconds: 0,
});
check('bounce B saved', r.success === true, r.error);
const bounceBefore = pushed.filter((p) => p.type === 'notify').length;
await plugin.onEvent(fakeCtx, { type: 'notify', message: 'bounce-a' });
await plugin.settle();
const bounceCount = pushed.filter((p) => p.type === 'notify').length - bounceBefore;
check('A↔B notify bounce terminates', bounceCount === 2, bounceCount);

// cross-hop budget: a lineage longer than the hop budget is dropped outright
const deepLin = Array.from({ length: 10 }, (_, i) => `sc-${i}`);
await plugin.onEvent(fakeCtx, { type: 'ping.test', _scen: deepLin });
await plugin.settle();
const pingCount = pushed.filter((p) => p.type === 'notify' && p.payload.message === 'pinged').length;
check('deep lineage dropped (hop budget)', pingCount === 1, pingCount);

console.log(failures ? `\n${failures} FAILURES` : '\nall scenarios tests passed');
process.exit(failures ? 1 : 0);
})();
