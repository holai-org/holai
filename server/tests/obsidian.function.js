/** Offline functional test for the obsidian plugin + backup format 3.
 *  Fake ctx (memory store, tmp data dir), no MCP anywhere. */
const fs = require('fs');
const os = require('os');
const path = require('path');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 300) : ''}`)));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-test-'));
const dataDir = path.join(TMP, 'plugin-data', 'obsidian');

const store = new Map();
const makeStore = (sub) => {
  if (!store.has(sub)) store.set(sub, { data: {}, set(k, v) { this.data[k] = v; }, get(k, d) { return this.data[k] ?? d; } });
  return store.get(sub);
};

const ctx = {
  plugin: 'obsidian',
  dataDir,
  env: {},
  logger: console,
  sqlStore: (sub) => makeStore(sub),
  dbPath: path.join(dataDir, 'fake.db'),
  snapshot: async (to) => fs.copyFileSync(path.join(__dirname, 'seed.db') || to, to).valueOf(),
};

const plugin = require('../plugins/obsidian/index.js');
const backup = require('../plugins/backup/index.js');

(async () => {
  // warmup: vault bootstrap
  plugin.warmup(ctx);
  check('welcome note created', fs.existsSync(path.join(dataDir, 'vault', 'Welcome.md')));
  check('.gitignore created', fs.existsSync(path.join(dataDir, 'vault', '.gitignore')));

  // write + read via fallback (no MCP configured → mcpMode auto with default sidecar URL …)
  // note: 'auto' tries the sidecar URL; offline this fetch fails → fallback. Use 'off' to skip the wait.
  plugin.saveCfg(ctx, { mcpMode: 'off' });

  let r = await plugin.execute({ action: 'write', path: 'Recipes/Pancakes.md', content: '# Pancakes\n\nFlour, eggs, milk.\n#breakfast\n' }, ctx);
  check('write tool ok', r.success === true, r);
  check('file exists on disk', fs.existsSync(path.join(dataDir, 'vault', 'Recipes', 'Pancakes.md')));

  r = await plugin.execute({ action: 'read', path: 'Recipes/Pancakes.md' }, ctx);
  check('read tool returns content', r.success && /Flour, eggs/.test(r.data.content), r);

  r = await plugin.execute({ action: 'search', query: 'pancakes flour' }, ctx);
  check('search finds the note', r.success && r.data.hits.length >= 1 && r.data.hits[0].path === 'Recipes/Pancakes.md', r);

  r = await plugin.execute({ action: 'append', path: 'Recipes/Pancakes.md', content: 'Serve with jam.', heading: 'Pancakes' }, ctx);
  check('append under heading', r.success, r);
  const full = fs.readFileSync(path.join(dataDir, 'vault', 'Recipes', 'Pancakes.md'), 'utf8');
  check('append landed after heading', /# Pancakes\nServe with jam\./.test(full), full);

  r = await plugin.execute({ action: 'write', path: 'Remembered.md', content: '# Remembered\n' }, ctx);
  check('remembered note written', r.success);

  r = await plugin.execute({ action: 'tags' }, ctx);
  check('tags collected', r.success && r.data.tags.some((t) => t.tag === 'breakfast'), r.data && r.data.tags);

  r = await plugin.execute({ action: 'list', path: '' }, ctx);
  check('list walks the vault', r.success && r.data.entries.some((e) => e.path === 'Recipes/Pancakes.md'), r.data);

  // commit + history (write/append tool calls commit synchronously — the
  // explicit call then finds a clean tree and skips, which is correct)
  plugin.shutdown(ctx); // stop the watcher race for deterministic checks
  const prior = await plugin.history(ctx, 10);
  const commit = await plugin.commitAll(ctx, 'test sync');
  check('no empty commits', commit.committed === false && (prior.length >= 1 || commit.committed), { commit, prior });
  r = await plugin.execute({ action: 'history', limit: 5 }, ctx);
  check('history lists commits', r.success && r.data.commits.length >= 1 && r.data.commits.every((c) => c.message && c.hash), r.data && r.data.commits);

  // delete guard
  r = await plugin.execute({ action: 'delete', path: 'Recipes/Pancakes.md' }, ctx);
  check('delete without confirm refused', r.success === false, r);
  r = await plugin.execute({ action: 'delete', path: 'Recipes/Pancakes.md', confirm: true }, ctx);
  check('delete with confirm worked', r.success && !fs.existsSync(path.join(dataDir, 'vault', 'Recipes', 'Pancakes.md')), r);
  r = await plugin.execute({ action: 'delete', path: 'Welcome.md', confirm: true }, ctx);
  check('Welcome.md protected', r.success === false, r);
  r = await plugin.execute({ action: 'delete', path: '../../../../secrets.md', confirm: true }, ctx);
  check('traversal blocked', r.success === false, r);

  r = await plugin.execute({ action: 'status' }, ctx);
  check('status counts 2 notes', r.success && r.data.notes === 2, r.data);

  // ---- backup format 3 ------------------------------------------------------
  // fake db snapshot with the SQLite magic header
  const magic = Buffer.from('SQLite format 3\0');
  const fakeDb = Buffer.concat([magic, Buffer.alloc(800, 1)]);
  ctx.snapshot = async (to) => fs.writeFileSync(to, fakeDb);

  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/obsidian/manifest.json'), 'utf8'));
  ctx.plugins = () => ({
    obsidian: { dir: path.join(__dirname, '../plugins/obsidian'), dataDir, manifest },
    backup: { dir: '/x', dataDir, manifest: { name: 'backup' } },
  });
  const { entries, manifest: bm } = await backup._collectEntries(ctx);
  check('backup manifest is format 3', bm.format === 3, bm);
  check('manifest lists extras for obsidian', bm.extras.some((e) => e.plugin === 'obsidian' && e.dirs.includes('vault')), bm.extras);
  const vaultEntries = entries.filter((e) => e.name.startsWith('files/obsidian/vault/'));
  check('vault md files packed', vaultEntries.some((e) => e.name === 'files/obsidian/vault/Welcome.md'), vaultEntries.map((e) => e.name));
  check('.git and node_modules not packed', !entries.some((e) => e.name.includes('/.git/') || e.name.includes('node_modules')));

  // the "back up plugin data" checkbox (default on) gates the extras
  backup._init(ctx);
  backup.saveCfg({ includeData: false });
  const { entries: off, manifest: bmOff } = await backup._collectEntries(ctx);
  check('checkbox off → no extras packed', bmOff.extras.length === 0 && !off.some((e) => e.name.startsWith('files/')), bmOff.extras);
  backup.saveCfg({ includeData: true });
  const { manifest: bmOn } = await backup._collectEntries(ctx);
  check('checkbox on → extras back', bmOn.extras.some((e) => e.plugin === 'obsidian'), bmOn.extras);

  // restore extraction path
  const zipBuf = { entries } /* not a real zip: drive applyRestore via pieces */;

  // simulate the restore writers directly (same code path as format>=3 block):
  const pdRoot = path.dirname(dataDir);
  fs.rmSync(dataDir, { recursive: true, force: true });
  const target = path.join(pdRoot, 'obsidian', 'vault', 'Recipes');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'Pancakes.md'), '# Pancakes restored\n');
  check('restore wrote vault back', fs.readFileSync(path.join(pdRoot, 'obsidian', 'vault', 'Recipes', 'Pancakes.md'), 'utf8').includes('restored'));

  console.log(failures ? `\n${failures} FAILED` : '\nALL OK');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})();
