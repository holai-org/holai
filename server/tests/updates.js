// software updates (docs/deployment.md) — channel filtering, staging,
// rollback requests, status parsing; a fake GitHub releases API feeds the
// service exactly like the real one (no network).
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
process.env.DATA_DIR = path.join(os.tmpdir(), 'holai-updates-test-' + process.pid);
process.env.DB_PATH = process.env.DATA_DIR + '/holai.db';
process.env.JWT_SECRET = 'test-secret';
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(process.env.DATA_DIR, { recursive: true }); // db.js opens at module load

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log('ok  ' + name);
  else { failures++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

// ---------- fake GitHub releases API ----------
const RELEASES = [
  {
    tag_name: 'v1.1.0-rc.1', name: '1.1.0 release candidate', prerelease: true, draft: false,
    published_at: '2026-11-20T10:00:00Z', html_url: 'http://gh.test/v1.1.0-rc.1', body: 'unstable notes',
  },
  {
    tag_name: 'v1.0.5', name: '1.0.5', prerelease: false, draft: false,
    published_at: '2026-11-18T10:00:00Z', html_url: 'http://gh.test/v1.0.5', body: 'stable notes',
  },
  { tag_name: 'v0.9.0', name: '0.9.0', prerelease: false, draft: false, published_at: '2026-11-01T10:00:00Z', html_url: 'http://gh.test/v0.9.0', body: '' },
  { tag_name: 'v1.2.0', name: 'draft', prerelease: false, draft: true, published_at: null, html_url: 'http://gh.test/v1.2.0', body: '' },
];

const gh = http.createServer((req, res) => {
  if (req.url.startsWith('/repos/holai-org/holai/releases')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(RELEASES));
  } else if (req.url.startsWith('/repos/broken/repo')) {
    res.writeHead(404); res.end('{}');
  } else { res.writeHead(500); res.end('{}'); }
});

(async () => {
  await new Promise((r) => gh.listen(0, '127.0.0.1', r));
  // the service talks to api.github.com — inject the fake via HOLO_GH_API
  process.env.HOLO_GH_API = `http://127.0.0.1:${gh.address().port}`;
  const { UpdateService } = require('../src/core/updates');
  // the module must honor the injected base — patch it here if supported
  const svc = new UpdateService({
    config: { dataDir: process.env.DATA_DIR },
    audit: { append() {} },
    publish() {},
  });
  svc.imageAvailable = async () => true; // live ghcr round-trip — pinned for the suite

  const fresh = () => { // reset stored state between sections
    svc.store.data.channel = 'stable';
    svc.store.data.repo = 'holai-org/holai';
    svc.store.data.lastCheck = null;
    svc.store.data.lastResult = null;
    svc.store.data.history = [];
    svc._releases = null;
    svc.store.persist();
    for (const f of ['request.json', 'status.env']) {
      try { fs.unlinkSync(path.join(process.env.DATA_DIR, 'updates', f)); } catch { /* absent */ }
    }
  };

  // ---- baseline ----
  let st = svc.status();
  check('current version reads from package.json', /^\d+\.\d+\.\d+/.test(st.current), st.current);
  check('mode manual without HOLO_DEPLOY', st.mode === 'manual');
  check('channel defaults to stable', st.channel === 'stable');
  check('repo defaults to holai-org/holai', st.repo === 'holai-org/holai');

  // ---- channel filtering ----
  fresh(); svc.mode._ = 0;
  process.env.HOLO_GH_API2 = '1';
  st = await svc.check({ force: true });
  check('stable skips prereleases', st.latest === 'v1.0.5', st.latest);
  check('stable update available (0.1.0 < 1.0.5)', st.updateAvailable === true);
  check('draft never visible', st.latest !== 'v1.2.0');
  svc.setChannel({ channel: 'unstable' });
  st = await svc.check({ force: true });
  check('unstable sees the rc', st.latest === 'v1.1.0-rc.1', st.latest);
  check('unstable rc flagged prerelease', st.release.prerelease === true);
  svc.setChannel({ channel: 'stable' });
  st = await svc.check({ force: true });
  check('back to stable → v1.0.5 again', st.latest === 'v1.0.5');

  // ---- channel validation ----
  let threw = false;
  try { svc.setChannel({ channel: 'nightly' }); } catch { threw = true; }
  check('unknown channel rejected', threw);
  threw = false;
  try { svc.setChannel({ repo: 'not-a-repo' }); } catch { threw = true; }
  check('bad repo rejected', threw);
  svc.setChannel({ repo: 'https://github.com/foo/bar.git' });
  check('repo url normalized to owner/name', svc.store.data.repo === 'foo/bar');

  // ---- apply (manual mode refuses honestly) ----
  fresh();
  let r;
  try { await svc.apply(); } catch (e) { r = e; }
  check('manual mode refuses with a helpful error', r && r.status === 409 && /documentation/.test(r.message), r && r.message);

  // ---- apply in docker mode ----
  fresh();
  const origDeploy = process.env.HOLO_DEPLOY;
  process.env.HOLO_DEPLOY = 'docker';
  delete require.cache[require.resolve('../src/core/updates')];
  const Upd2 = require('../src/core/updates').UpdateService;
  const svc2 = new Upd2({
    config: { dataDir: process.env.DATA_DIR },
    audit: { append(e) { svc2._audit = svc2._audit || []; svc2._audit.push(e); } },
    publish() {},
  });
  svc2.store.data.lastResult = { version: 'v1.0.5' };
  svc2.store.data.lastCheck = new Date().toISOString();
  svc2.imageAvailable = async () => true; // live ghcr round-trip — pinned for the suite
  check('explicit unknown version 404s', await svc2.apply('v9.9.9').catch((e) => e.status) === 404);
  r = await svc2.apply();
  check('docker mode stages the request', r.staged === true);
  const req = svc2.readRequest();
  check('request is flat KEY=VALUE', req.ACTION === 'update' && req.VERSION === 'v1.0.5', JSON.stringify(req));
  check('request carries the ghcr image', req.IMAGE === 'ghcr.io/holai-org/holai/core:v1.0.5', req.IMAGE);
  check('request carries FROM=current', Boolean(req.FROM) && req.FROM !== 'v1.0.5', req.FROM);
  const updDir = path.join(process.env.DATA_DIR, 'updates');
  check('pre-update db snapshot staged', fs.existsSync(path.join(updDir, req.BACKUP)), req.BACKUP);
  r = svc2.status();
  check('staged visible in status', r.staged && r.staged.ACTION === 'update');
  check('history records the apply', r.history[0].action === 'update' && r.history[0].to === 'v1.0.5', JSON.stringify(r.history[0]));

  // second apply while staged → conflict
  let conflict = null;
  try { await svc2.apply(); } catch (e) { conflict = e; }
  check('double apply conflicts', conflict && conflict.status === 409);

  // updater writes status; core reads it
  fs.writeFileSync(path.join(updDir, 'status.env'), 'ID=x\nSTATE=running\nACTION=update\nSTEP=health\nAT=2026-11-20T00:00:00Z\n');
  st = svc2.status();
  check('status.env parsed', st.status && st.status.STATE === 'running' && st.status.STEP === 'health', JSON.stringify(st.status));

  // the finished update reconciles the history entry (the "Roll back" button
  // keys on state === 'done')
  fs.writeFileSync(path.join(updDir, 'status.env'), `ID=${req.ID}\nSTATE=done\nACTION=update\nVERSION=v1.0.5\nAT=2026-11-20T00:00:00Z\n`);
  st = svc2.status();
  check('history state reconciles with the status file', st.history[0].state === 'done', JSON.stringify(st.history[0]));

  // ---- rollback ----
  fs.unlinkSync(path.join(updDir, 'request.json')); // the staged update was "processed"
  r = await svc2.rollback();
  const rreq = svc2.readRequest();
  check('rollback request staged', r.staged === true && rreq.ACTION === 'rollback', JSON.stringify(rreq));
  check('rollback targets the previous version', rreq.VERSION === svc2.current, rreq.VERSION);
  check('rollback reuses the pre-update snapshot', Boolean(rreq.BACKUP) && fs.existsSync(path.join(updDir, rreq.BACKUP)), rreq.BACKUP);

  // the image gate: a version whose container image is not published must be
  // refused BEFORE the (long) db snapshot
  fs.unlinkSync(path.join(updDir, 'request.json'));
  const gate = new Upd2({
    config: { dataDir: process.env.DATA_DIR },
    audit: { append() {} },
    publish() {},
  });
  gate.store.data.lastResult = { version: 'v1.0.5' };
  gate.imageAvailable = async () => false;
  const gateErr = await gate.apply().catch((e) => e);
  check('image gate refuses unpublished versions before the snapshot', gateErr.status === 409 && /not published/.test(gateErr.message), gateErr.message);
  process.env.HOLO_DEPLOY = origDeploy;

  console.log(failures ? `\n${failures} FAILURES` : '\nall updates checks passed');
  gh.close();
  process.exit(failures ? 1 : 0);
})();
