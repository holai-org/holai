/**
 * Event priorities: rule matching, priority tagging, audit on
 * moderate/alarm, the alarm feed. Runs fully offline:
 *   node tests/event-priority.js
 */
let failures = 0;
const check = (name, cond, extra) =>
  cond ? console.log(`ok   ${name}`) : (failures++, console.log(`FAIL ${name}${extra ? ` — ${JSON.stringify(extra).slice(0, 300)}` : ''}`));

const fs = require('fs');
process.env.DB_PATH = '.tmp-event-priority-test/test.db'; // eventPriority uses the shared db module
process.env.DATA_DIR = '.tmp-event-priority-test';
fs.mkdirSync('.tmp-event-priority-test', { recursive: true });

const { EventPriorities } = require('../src/core/eventPriority');

const audited = [];
let fakeTs = Date.parse('2026-11-18T10:00:00Z');
const ep = new EventPriorities({ audit: { append: (e) => audited.push(e) } });
const publish = ep.wrapPublish((type, payload) => ({
  type,
  ts: new Date(++fakeTs).toISOString(), // strictly increasing (real events never share an ms)
  ...payload,
}));

(async () => {
  check('no rules → normal, payload untouched', JSON.stringify(publish('notify', { body: 'hi' })).includes('priority') === false);

  ep.saveRules([
    { id: 'r1', priority: 'moderate', type: 'notify', text: 'person' },
    { id: 'r2', priority: 'alarm', text: 'fire', enabled: true },
  ]);
  check('rules saved/read back', ep.rules().length === 2);

  let e = publish('notify', { source: 'cameras', body: 'Person detected at the door' });
  check('moderate: tagged', e.priority === 'moderate', e);
  check('moderate: audited', audited.some((a) => a.tool === 'events' && a.args.priority === 'moderate'));

  audited.length = 0;
  e = publish('notify', { body: 'smoke sensor: FIRE in the kitchen' });
  check('alarm: tagged', e.priority === 'alarm', e);
  check('alarm: audited', audited.some((a) => a.tool === 'events' && a.args.priority === 'alarm'));

  e = publish('notify', { body: 'weather is fine' });
  check('non-matching → normal, no priority field', e.priority === undefined, e);

  e = publish('notify', { body: 'FIRE drill at school' });
  check('first matching rule wins is not required — text beats type', e.priority === 'alarm', e);

  // disabled rule stops matching
  ep.saveRules([{ id: 'r1', priority: 'moderate', type: 'notify', text: 'person', enabled: false }]);
  e = publish('notify', { body: 'person again' });
  check('disabled rule → normal', e.priority === undefined, e);
  ep.saveRules([
    { id: 'r1', priority: 'moderate', type: 'notify', text: 'person' },
    { id: 'r2', priority: 'alarm', text: 'fire' },
  ]);

  // empty rule matches nothing
  e = publish('chat', {});
  check('empty rule never matches', e.priority === undefined);

  // recent ring + alarm feed
  const recent = ep.recent;
  check('recent ring filled', recent.length >= 5 && recent[0].id > recent[recent.length - 1].id);
  const since = recent.find((r) => r.priority === 'moderate')?.ts ?? '';
  const alarms = ep.alarmsSince(since);
  check('alarm feed: only moderate/alarm, ts-sorted',
    alarms.length >= 1 && alarms.every((r) => r.priority !== 'normal') &&
    alarms.every((r, i, a) => i === 0 || a[i - 1].ts <= r.ts), alarms);

  // every string priority outside the enum is rejected by the route layer;
  // here an unknown priority simply never matches
  ep.saveRules([{ id: 'x', priority: 'loud', text: 'boom' }]);
  e = publish('notify', { body: 'boom' });
  check('unknown priority ignored', e.priority === undefined);

  // the ring carries source + params so the rules editor can show WHICH tool
  // ran, and a source rule also matches tool.call events (plugin = source)
  ep.saveRules([{ id: 'src', priority: 'moderate', source: 'tuya' }]);
  e = publish('tool.call', { plugin: 'tuya', username: 'admin', success: true, durationMs: 5 });
  check('source rule matches plugin (tool.call)', e.priority === 'moderate', e);
  const tc = ep.recent.find((r) => r.type === 'tool.call');
  check('ring keeps source from plugin', tc?.source === 'tuya', tc);
  check('ring keeps params json', typeof tc?.params === 'string' && tc.params.includes('"username":"admin"'), tc);
  const plain = ep.recent.find((r) => r.type === 'chat');
  check('ring: no params for empty payload', plain && plain.params === undefined, plain);
  ep.saveRules([{ id: 'src2', priority: 'moderate', source: 'cameras' }]);
  e = publish('notify', { source: 'cameras', body: 'someone at the gate' });
  const sc = ep.recent.find((r) => r.type === 'notify' && r.params?.includes('gate'));
  check('ring keeps real source field', sc?.source === 'cameras', sc);

  // deep catch-up: the persistent audit answers for events the ring has
  // already churned away (a phone offline for days) — merged, deduped,
  // ts-sorted; the 7-day floor keeps a fresh install from replaying a month
  // (rows are RELATIVE to now: the 7-day floor must never rot the fixture)
  const daysAgoIso = (d) => new Date(Date.now() - d * 86400000).toISOString();
  const auditRows = [
    { ts: daysAgoIso(3), tool: 'events', args: { priority: 'moderate', type: 'notify', message: 'car detected' } },
    { ts: daysAgoIso(2), tool: 'events', args: { priority: 'moderate', type: 'notify', message: 'person detected' } },
    { ts: daysAgoIso(2.5), tool: 'events', args: { priority: 'normal', type: 'notify', message: 'normal noise' } },
    { ts: '2020-01-01T00:00:00.000Z', tool: 'events', args: { priority: 'alarm', type: 'notify', message: 'ancient alarm (below the 7-day floor)' } },
  ];
  // mimics AuditLog.query: tool + ts >= from
  const oldAudit = { query: ({ tool, from }) => auditRows.filter((r) => r.tool === tool && r.ts >= String(from || '')) };
  const epDeep = new EventPriorities({ audit: oldAudit });
  const deep = epDeep.alarmsSince(daysAgoIso(4), { deep: true });
  check('deep: audit rows merged + sorted',
    deep.length === 2 && deep[0].text === 'car detected' && deep[1].text === 'person detected', deep);
  check('deep: normal rows dropped', deep.every((r) => r.priority !== 'normal'), deep);
  const deepAll = epDeep.alarmsSince('', { deep: true });
  check('deep: 7-day floor clamps an empty since (no ancient replay)',
    deepAll.length === 2 && deepAll.every((r) => r.ts > '2020-01-02'), deepAll);
  const shallowOnly = epDeep.alarmsSince('2026-12-04T00:00:00Z');
  check('shallow (speaker view) ignores the audit', shallowOnly.length === 0, shallowOnly);

  console.log(failures ? `\n${failures} FAILURES` : '\nall event-priority tests passed');
  process.exit(failures ? 1 : 0);
})();
