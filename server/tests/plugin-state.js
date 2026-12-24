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
  events: [{ type: 'example.pinged', label: 'the fixture pinged' }],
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

// ---- manifest "events" (bus event declarations) -----------------------------

check('listInstalled exposes declared bus events', (() => {
  const row = pm2.listInstalled().find((p) => p.name === 'example_plugin');
  return Array.isArray(row.events) && row.events[0].type === 'example.pinged' && row.events[0].label === 'the fixture pinged';
})(), pm2.listInstalled().find((p) => p.name === 'example_plugin'));

const { validateManifest } = require('../src/core/manifest');
const base = { name: 'x', version: '1.0.0', description: 'd', parameters: { type: 'object', properties: {} }, permissions: { scopes: [] } };
check('events: absent is fine', validateManifest({ ...base }).errors.length === 0);
check('events: string array is fine', validateManifest({ ...base, events: ['a.e', 'b.f'] }).errors.length === 0);
check('events: {type,label} objects are fine', validateManifest({ ...base, events: [{ type: 'a.e', label: 'hint' }, { type: 'b.f' }] }).errors.length === 0);
check('events: not an array is rejected', validateManifest({ ...base, events: 'a.e' }).errors.length > 0);
check('events: object without type is rejected', validateManifest({ ...base, events: [{ label: 'no type' }] }).errors.length > 0);
check('events: non-string label is rejected', validateManifest({ ...base, events: [{ type: 'a.e', label: 3 }] }).errors.length > 0);
check('events: string fields are fine', validateManifest({ ...base, events: [{ type: 'a.e', fields: ['camera', 'labels'] }] }).errors.length === 0);
check('events: {path,label} fields are fine', validateManifest({ ...base, events: [{ type: 'a.e', fields: [{ path: 'camera', label: 'cam' }] }] }).errors.length === 0);
check('events: field without path is rejected', validateManifest({ ...base, events: [{ type: 'a.e', fields: [{ label: 'no path' }] }] }).errors.length > 0);
check('events: non-string field label is rejected', validateManifest({ ...base, events: [{ type: 'a.e', fields: [{ path: 'camera', label: 7 }] }] }).errors.length > 0);
check('values: static primitives are fine', validateManifest({ ...base, events: [{ type: 'a.e', fields: [{ path: 'online', values: [true, 'done', 42] }] }] }).errors.length === 0);
check('values: objects in values are rejected', validateManifest({ ...base, events: [{ type: 'a.e', fields: [{ path: 'online', values: [{ x: 1 }] }] }] }).errors.length > 0);
check('valuesFrom: full pointer is fine', validateManifest({ ...base, events: [{ type: 'a.e', fields: [{ path: 'camera', valuesFrom: { tool: 'cameras', args: { action: 'list' }, list: 'data.cameras', pick: 'name' } }] }] }).errors.length === 0);
check('valuesFrom: minimal pointer is fine', validateManifest({ ...base, events: [{ type: 'a.e', fields: [{ path: 'model', valuesFrom: { tool: 'ollama' } }] }] }).errors.length === 0);
check('valuesFrom: missing tool is rejected', validateManifest({ ...base, events: [{ type: 'a.e', fields: [{ path: 'camera', valuesFrom: { list: 'x' } }] }] }).errors.length > 0);
check('valuesFrom: args array is rejected', validateManifest({ ...base, events: [{ type: 'a.e', fields: [{ path: 'camera', valuesFrom: { tool: 'cameras', args: [1] } }] }] }).errors.length > 0);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall plugin-state checks passed');
process.exit(failures ? 1 : 0);
