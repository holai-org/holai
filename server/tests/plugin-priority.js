/**
 * Plugin patch priority: a locally modified plugin folder in
 * plugins/ has higher priority than an npm package — marketplace updates must
 * refuse to overwrite it (force=true explicitly overrides). Pure-logic test,
 * no server started:
 *   node tests/plugin-priority.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
// isolated db before core requires (state lives in SQLite now —)
process.env.DB_PATH = path.join(os.tmpdir(), `holai-priority-${process.pid}.db`);
const { PluginUpdater } = require('../src/core/PluginUpdater');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 300)}` : ''}`)));

// assemble an updater without touching dev data dirs: inject fake store/manager
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'holai-plugins-'));
const dir = path.join(tmp, 'cool_plugin');
fs.mkdirSync(dir);
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: 'cool_plugin', version: '1.0.0' }));
fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = { execute() { return { success: true } } }');

const entries = { cool_plugin: { npmName: '@holai/plugin-cool', version: '1.0.0', checksums: null } };
const up = Object.create(PluginUpdater.prototype);
up.pluginManager = { pluginPath: () => dir };
up.lock = { data: { plugins: entries }, persist() {} };
const published = [];
up.publish = (type, payload) => published.push({ type, payload });

// baseline: the npm package's own checksums, recorded by updateLock-like logic
const base = up.filesChecksums(dir);
entries.cool_plugin.checksums = base;
check('checksums cover manifest+index', Object.keys(base).includes('index.js') && Object.keys(base).includes('manifest.json'), base);

(async () => {
  // unmodified → update allowed
  await up.assertNotPatched('cool_plugin');
  console.log('ok   unmodified folder passes the patch check');

  // user edits the plugin → folder wins, npm update refuses
  fs.appendFileSync(path.join(dir, 'index.js'), '\n// user patch');
  let err = null;
  try { await up.assertNotPatched('cool_plugin'); } catch (e) { err = e; }
  check('patched folder REFUSES npm update (409)', err && err.status === 409 && /local changes/.test(err.message), err);
  check('refusal names the patched file', err && /index\.js/.test(err.message), err);

  // force=true explicitly discards the patch → allowed + audited event
  published.length = 0;
  await up.assertNotPatched('cool_plugin', { force: true });
  check('force=true overrides with an audit event', published.some((p) => p.type === 'patch.discard'), published);

  // pure user plugin (no npm lock entry) → never blocked
  entries.cool_plugin.checksums = null;
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = { execute() { return {} } }');
  await up.assertNotPatched('cool_plugin');
  console.log('ok   user-only folder (no npm record) is never blocked');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall patch-priority checks passed');
  process.exit(failures ? 1 : 0);
})();
