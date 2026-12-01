/** Full sandbox roundtrip: runBackup -> zip -> applyRestore -> files back. */
const fs = require('fs');
const os = require('os');
const path = require('path');

const failures = { n: 0 };
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures.n++, console.log(`FAIL ${n}${x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 200) : ''}`)));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-zip-'));
const data = path.join(TMP, 'data');
const store = new Map();
const makeStore = (sub) => {
  if (!store.has(sub)) store.set(sub, { data: {}, set(k, v) { this.data[k] = v; }, get(k, d) { return this.data[k] ?? d; } });
  return store.get(sub);
};
const logger = { info: () => {}, warn: () => {}, error: () => {}, publish: () => {} };

const plugin = require('../plugins/obsidian/index.js');
const backup = require('../plugins/backup/index.js');

(async () => {
  const dataDir = path.join(data, 'plugin-data', 'obsidian');
  const ctx = {
    plugin: 'obsidian', dataDir, env: {}, publish: () => {}, logger: { info() {}, warn() {}, error() {} },
    sqlStore: (s) => makeStore(s),
    dbPath: path.join(data, 'holai.db'),
    snapshot: async (to) => fs.writeFileSync(to, Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(500, 7)])),
  };
  plugin.warmup(ctx);
  plugin.saveCfg(ctx, { mcpMode: 'off' });
  await plugin.execute({ action: 'write', path: 'Notes/Warranty.md', content: '# Blender warranty\nExpires 2027.' }, ctx);
  plugin.shutdown(ctx);

  // backup ctx: the backup plugin sees every plugin manifest
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/obsidian/manifest.json'), 'utf8'));
  ctx.plugins = () => ({ obsidian: { dir: path.join(__dirname, '../plugins/obsidian'), dataDir, manifest } });

  backup._init(ctx);
  const out = await backup.runBackup(ctx, 'manual');
  check('backup zip written', out.name && out.size > 400, out);

  // keep the zip, wipe everything else as if the instance died
  const zipBytes = fs.readFileSync(path.join(dataDir, 'backups', out.name));
  fs.rmSync(dataDir, { recursive: true, force: true });
  const uploadePath = path.join(TMP, out.name); // ...as if it came back from Drive
  fs.writeFileSync(uploadePath, zipBytes);
  check('vault gone pre-restore', !fs.existsSync(path.join(dataDir, 'vault', 'Notes')));

  await backup.applyRestore(ctx, uploadePath, { safety: false });
  check('welcome restored', fs.existsSync(path.join(dataDir, 'vault', 'Welcome.md')));
  check('user note restored', fs.readFileSync(path.join(dataDir, 'vault', 'Notes', 'Warranty.md'), 'utf8').includes('Blender warranty'));
  check('pending db staged', fs.existsSync(`${ctx.dbPath}.pending`) && fs.readFileSync(`${ctx.dbPath}.pending`).slice(0, 16).toString('utf8') === 'SQLite format 3\0');

  console.log(failures.n ? `\n${failures.n} FAILED` : '\nALL OK');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failures.n ? 1 : 0);
})();
