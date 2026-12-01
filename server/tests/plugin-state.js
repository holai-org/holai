/**
 * Plugin selection persists: enable/disable survives
 * a fresh PluginManager instance — the basis for the installer repair mode.
 * Store: the SQLite database is the only persistent layer.
 *   node tests/plugin-state.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
// isolated db + data dir BEFORE any core require (config reads them then)
process.env.DB_PATH = path.join(require('os').tmpdir(), `holai-state-${process.pid}.db`);
const { PluginManager } = require('../src/core/PluginManager');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 300)}` : ''}`)));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'holai-state-'));
const pluginsRoot = path.join(tmp, 'plugins');
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(pluginsRoot, { recursive: true });
fs.mkdirSync(path.join(pluginsRoot, 'example_plugin'), { recursive: true });
fs.writeFileSync(path.join(pluginsRoot, 'example_plugin', 'manifest.json'), JSON.stringify({
  name: 'example_plugin', version: '1.0.0',
  description: 'test fixture plugin (an example tool)',
  parameters: { type: 'object', properties: {}, required: [] },
  permissions: { scopes: [], minRole: 'user' },
}));
fs.writeFileSync(path.join(pluginsRoot, 'example_plugin', 'index.js'), 'module.exports = { execute() { return { success: true } } }');

const mk = () => new PluginManager({
  config: {
    pluginsRoot,
    pluginDataRoot: path.join(dataDir, 'plugin-data'),
    healthCheckTimeoutMs: 100,
  },
  audit: { append() {} },
  publish: () => {},
});

const pm = mk();
pm.load('example_plugin');
check('fresh plugin loads enabled by default', pm.enabled.example_plugin === undefined || pm.enabled.example_plugin === true);

pm.setEnabled('example_plugin', false);
check('toggle disabled persists the store (db row)', pm.state.data.example_plugin === false, pm.state.data);
check('no JSON state file is written (db is the only store)', !fs.existsSync(path.join(dataDir, 'plugin-state.json')));

// a new manager instance (restart / repaired core) reads the same store
const pm2 = mk();
pm2.load('example_plugin');
check('disable survives restart/load', pm2.enabled.example_plugin === false, pm2.enabled);

pm2.setEnabled('example_plugin', true);
check('re-enable clears the record again', pm2.enabled.example_plugin === undefined, pm2.enabled);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall plugin-state checks passed');
process.exit(failures ? 1 : 0);
