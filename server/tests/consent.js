/**
 * AI permissions & consent (docs/architecture.md "AI permissions & consent"):
 * modes store, the confirm gate (allow / ask / deny), pending list,
 * respond (owner or admin only), timeout → denial, always-upgrade.
 * Runs fully offline:
 *   node tests/consent.js
 */
let failures = 0;
const check = (name, cond, extra) =>
  cond ? console.log(`ok   ${name}`) : (failures++, console.log(`FAIL ${name}${extra ? ` — ${JSON.stringify(extra).slice(0, 300)}` : ''}`));

const fs = require('fs');
fs.rmSync('.tmp-consent-test', { recursive: true, force: true }); // a fresh store per run
process.env.DB_PATH = '.tmp-consent-test/test.db';
process.env.DATA_DIR = '.tmp-consent-test';
fs.mkdirSync('.tmp-consent-test', { recursive: true });

const { ConsentService, EXTERNAL_PROVIDERS } = require('../src/core/consent');

const events = [];
const audited = [];
const consent = new ConsentService({
  settingsStore: {},
  publish: (type, payload) => events.push({ type, ...payload }),
  audit: { append: (e) => audited.push(e) },
  waitMs: 300, // short — the timeout path is tested
});

const admin = { id: 'u1', username: 'admin', role: 'admin' };
const user = { id: 'u2', username: 'anna', role: 'user' };
const user2 = { id: 'u3', username: 'kid', role: 'kid' };

(async () => {
  check('external provider set is closed', JSON.stringify(EXTERNAL_PROVIDERS) === JSON.stringify(['openrouter', 'openai', 'anthropic']));

  // defaults: everything is "ask"
  check('default mode is ask', consent.modeFor(user.id, 'provider', 'openrouter') === 'ask');
  check('default tool mode is ask', consent.modeFor(user.id, 'tool', 'tuya') === 'ask');
  check('default device mode is ask', consent.modeFor(user.id, 'device', 'dev1') === 'ask');

  // allow → silent
  consent.setMode(user.id, 'provider', 'openrouter', 'allow', 'admin');
  check('allow mode persisted', consent.modeFor(user.id, 'provider', 'openrouter') === 'allow');
  await consent.confirm({ user, kind: 'provider', key: 'openrouter', name: 'OpenRouter' });
  check('allow → no pending request', consent.pendingFor(user).length === 0);
  check('mode change audited', audited.some((a) => a.tool === 'permissions' && a.args.key === 'openrouter' && a.args.mode === 'allow'));

  // deny → throws
  consent.setMode(user2.id, 'tool', 'tuya', 'deny', 'admin');
  let denied = false;
  try {
    await consent.confirm({ user: user2, kind: 'tool', key: 'tuya', name: 'tuya' });
  } catch (e) {
    denied = e.status === 403;
  }
  check('deny → 403', denied);

  // ask → pending event → respond(owner, always) → allowed + upgraded
  let ok = null;
  const p = consent.confirm({ user, kind: 'device', key: 'dev9', name: 'Kitchen light' })
    .then(() => (ok = true))
    .catch(() => (ok = false));
  await new Promise((r) => setTimeout(r, 20));
  const pending = consent.pendingFor(user);
  check('ask → one pending for owner', pending.length === 1 && pending[0].name === 'Kitchen light', pending);
  check('consent.request event published', events.some((e) => e.type === 'consent.request' && e.key === 'dev9'));
  check('admin sees other users pending', consent.pendingFor(admin).length === 1);
  check('another user sees nothing', consent.pendingFor(user2).length === 0);

  // stranger may not respond
  let strangerBlocked = false;
  try {
    consent.respond(pending[0].id, { allow: true }, user2);
  } catch (e) {
    strangerBlocked = e.status === 403;
  }
  check('stranger cannot respond', strangerBlocked);

  consent.respond(pending[0].id, { allow: true, always: true }, user);
  await p;
  check('owner responded → confirmed', ok === true);
  check('always upgraded the mode', consent.modeFor(user.id, 'device', 'dev9') === 'allow');
  check('pending cleared after answer', consent.pendingFor(user).length === 0);
  check('consent.done event published', events.some((e) => e.type === 'consent.done' && e.key === 'dev9' && e.allow === true));

  // ask → deny answer → not confirmed
  let denied2 = false;
  const p2 = consent.confirm({ user, kind: 'tool', key: 'media_library', name: 'media library' })
    .catch((e) => (denied2 = e.status === 403));
  await new Promise((r) => setTimeout(r, 20));
  consent.respond(consent.pendingFor(user)[0].id, { allow: false }, user);
  await p2;
  check('denied answer → 403 and mode unchanged', denied2 && consent.modeFor(user.id, 'tool', 'media_library') !== 'deny');

  // timeout → denial
  let timedOut = false;
  await consent.confirm({ user, kind: 'tool', key: 'backup', name: 'backup' })
    .catch((e) => (timedOut = e.status === 403));
  check('timeout → 403', timedOut);
  check('pending cleared after timeout', consent.pendingFor(user).length === 0);

  // dedupe: the same subject asked twice joins ONE request
  const a = consent.confirm({ user, kind: 'tool', key: 'scenarios', name: 'scenarios' });
  const b = consent.confirm({ user, kind: 'tool', key: 'scenarios', name: 'scenarios' });
  await new Promise((r) => setTimeout(r, 20));
  check('duplicate asks joined', consent.pendingFor(user).length === 1);
  consent.respond(consent.pendingFor(user)[0].id, { allow: true }, user);
  check('both callers resolved', (await a) === true && (await b) === true);

  console.log(failures ? `\n${failures} FAILURES` : '\nall consent checks passed');
  process.exit(failures ? 1 : 0);
})();
