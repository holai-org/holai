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
    return { success: false, error: `tool "${tool}" not found` };
  },
  publish: (type, payload) => pushed.push({ type, payload }),
  audit: { append: (e) => pushed.push({ type: 'audit', payload: e }) },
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

console.log(failures ? `\n${failures} FAILURES` : '\nall scenarios tests passed');
process.exit(failures ? 1 : 0);
})();
