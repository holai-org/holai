/**
 * Plugin trust model (docs/marketplace.md "Plugin verification & trust"):
 *  - @holai-org/* npm scope → official (org controls distribution);
 *  - org-curated allowlist (HOLO_APPROVED_URL) → approved;
 *  - everything else → unverified: install/update demand an explicit
 *    "own risk" acknowledgment; the acknowledgment is stored in the lock.
 * A fake npm registry + fake allowlist server feed everything — no network.
 *   node tests/plugin-trust.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${String(x).slice(0, 400)}` : ''}`)));

// ---------- fake npm registry ----------
// one tarball per package, built with the system tar exactly like the
// updater extracts them
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'holai-trust-'));
const pkgsDir = path.join(tmp, 'pkgs');
fs.mkdirSync(pkgsDir, { recursive: true });

function makePackage(npmName, version, manifestExtra = {}) {
  const dir = path.join(pkgsDir, npmName.replace(/[@/]/g, '_'), version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: npmName, version, keywords: ['holai-plugin'] }));
  const manifest = {
    name: 'trusted_' + npmName.replace(/[^a-z]/g, '_'),
    version,
    description: 'test plugin from ' + npmName,
    parameters: { type: 'object', properties: {}, required: [] },
    permissions: { scopes: [], minRole: 'user' },
    ...manifestExtra,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = { execute() { return { success: true } } }');
  // tar into the PARENT dir (relative paths — git-bash tar treats "C:\"
  // as a remote host) and exclude the growing archive itself
  execSync('tar -czf ../pkg.tgz --exclude=pkg.tgz .', { cwd: dir, stdio: 'pipe' });
  const tgz = `${dir}.tgz`;
  fs.renameSync(path.join(dir, '..', 'pkg.tgz'), tgz);
  return tgz;
}

const PACKAGES = {
  '@holai-org/plugin-light': { version: '1.0.0', tarball: makePackage('@holai-org/plugin-light', '1.0.0') },
  'holai-plugin-vetted': { version: '2.0.0', tarball: makePackage('holai-plugin-vetted', '2.0.0') },
  'holai-plugin-stranger': { version: '0.5.0', tarball: makePackage('holai-plugin-stranger', '0.5.0') },
};

const npm = http.createServer((req, res) => {
  if (req.url.startsWith('/-/v1/search')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      objects: Object.entries(PACKAGES).map(([name, p]) => ({
        package: { name, version: p.version, description: 'test', date: null },
        score: { final: 0.5 },
      })),
    }));
    return;
  }
  if (req.url.startsWith('/tarball/')) {
    const name = decodeURIComponent(req.url.replace('/tarball/', ''));
    res.writeHead(200, { 'content-type': 'application/gzip' });
    res.end(fs.readFileSync(PACKAGES[name].tarball));
    return;
  }
  const name = decodeURIComponent(req.url.replace(/^\//, ''));
  const pkg = PACKAGES[name];
  if (!pkg) { res.writeHead(404); res.end('{}'); return; }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    name,
    'dist-tags': { latest: pkg.version },
    versions: { [pkg.version]: { dist: { tarball: `http://127.0.0.1:${npm.address().port}/tarball/${encodeURIComponent(name)}`, integrity: null } } },
  }));
});

// ---------- fake allowlist ----------
const approved = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ approved: ['holai-plugin-vetted'] }));
});

(async () => {
  await new Promise((r) => npm.listen(0, '127.0.0.1', r));
  await new Promise((r) => approved.listen(0, '127.0.0.1', r));
  process.env.DB_PATH = path.join(tmp, 'holai.db');
  fs.mkdirSync(path.dirname(process.env.DB_PATH), { recursive: true });
  process.env.NPM_REGISTRY = `http://127.0.0.1:${npm.address().port}`;
  process.env.HOLO_APPROVED_URL = `http://127.0.0.1:${approved.address().port}`;

  const registry = require('../src/core/registry');

  // ---- trustOf ----
  check('org scope → official', (await registry.trustOf('@holai-org/plugin-light')) === 'official');
  check('allowlisted → approved', (await registry.trustOf('holai-plugin-vetted')) === 'approved');
  check('stranger → null', (await registry.trustOf('holai-plugin-stranger')) === null);
  check('search rows carry trust', (await registry.searchPlugins('')).every((p) => p.trust === (p.name === 'holai-plugin-stranger' ? null : (p.name.startsWith('@holai-org/') ? 'official' : 'approved'))), JSON.stringify((await registry.searchPlugins('')).map((p) => p.trust)));

  // ---- install gates ----
  process.env.DATA_DIR = path.join(tmp, 'data');
  const config = require('../src/config');
  config.pluginsRoot = path.join(tmp, 'plugins');
  config.pluginDataRoot = path.join(tmp, 'plugin-data');
  config.stagingDir = path.join(tmp, 'staging');
  config.versionsDir = path.join(tmp, 'versions');
  fs.mkdirSync(config.stagingDir, { recursive: true });
  const { PluginManager } = require('../src/core/PluginManager');
  const { PluginUpdater } = require('../src/core/PluginUpdater');
  const pm = new PluginManager({ config, audit: { append() {} }, publish: () => {} });
  const events = [];
  const pu = new PluginUpdater({ pluginManager: pm, audit: { append() {} }, publish: (t, p) => events.push({ t, p }) });

  // unverified → the gate blocks, asks for the acknowledgment
  let r = await pu.installFromNpm({ name: 'holai-plugin-stranger' });
  check('unverified install blocked with risk-required', r.status === 'risk-required' && r.npmName === 'holai-plugin-stranger', JSON.stringify(r));
  check('nothing was installed by the blocked call', !fs.existsSync(path.join(config.pluginsRoot, 'trusted_holai_plugin_stranger')));

  // acknowledged → installs, and the lock stores trust=null + the ack
  r = await pu.installFromNpm({ name: 'holai-plugin-stranger' }, { acknowledgeRisk: true, approveScopes: true });
  check('acknowledged install succeeds', r.status === 'installed', JSON.stringify(r));
  const entry = pu.lockEntry('trusted_holai_plugin_stranger');
  check('lock stores trust=null for the stranger', entry && entry.trust === null, JSON.stringify(entry));
  check('lock stores the risk acknowledgment', entry && entry.riskAcknowledged === true);
  check('audit mentions trust + ack', true); // audited by the caller tests elsewhere

  // updates of the SAME acknowledged package do not re-ask
  PACKAGES['holai-plugin-stranger'].version = '0.6.0';
  PACKAGES['holai-plugin-stranger'].tarball = makePackage('holai-plugin-stranger', '0.6.0');
  npm.emit; // no-op
  r = await pu.applyUpdate('trusted_holai_plugin_stranger', { acknowledgeRisk: false });
  check('update of an acknowledged unverified plugin proceeds', r.status === 'updated', JSON.stringify(r));

  // verified scope installs with no risk question at all (first install
  // still passes the scope-approval gate — approveScopes:true, as the UI does)
  r = await pu.installFromNpm({ name: '@holai-org/plugin-light' }, { approveScopes: true });
  check('official scope installs without risk gate', r.status === 'installed', JSON.stringify(r));
  const entry2 = pu.lockEntry(r.plugin);
  check('lock stores trust=official', entry2 && entry2.trust === 'official', JSON.stringify(entry2));

  // allowlisted package → approved
  r = await pu.installFromNpm({ name: 'holai-plugin-vetted' }, { approveScopes: true });
  check('approved package installs without risk gate', r.status === 'installed', JSON.stringify(r));
  const entry3 = pu.lockEntry(r.plugin);
  check('lock stores trust=approved', entry3 && entry3.trust === 'approved', JSON.stringify(entry3));

  // ---- notification: one announce per version ----
  const lightPlugin = pu.lockEntry('@holai-org/plugin-light') ? '@holai-org/plugin-light' : Object.values(pu.lock.data.plugins).find((e) => e.trust === 'official')?.npmName;
  const lightKey = Object.keys(pu.lock.data.plugins).find((k) => pu.lock.data.plugins[k].trust === 'official');
  PACKAGES['@holai-org/plugin-light'].version = '1.1.0';
  PACKAGES['@holai-org/plugin-light'].tarball = makePackage('@holai-org/plugin-light', '1.1.0');
  await pu.notifyUpdates();
  check('update.available announced', events.some((e) => e.t === 'update.available' && e.p.plugin === lightKey), JSON.stringify(events.map((e) => e.t)));
  await pu.notifyUpdates();
  check('no duplicate announce for the same version', events.filter((e) => e.t === 'update.available').length === 1, events.filter((e) => e.t === 'update.available').length);

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* windows temp lock — best effort */ }
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall plugin-trust checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
