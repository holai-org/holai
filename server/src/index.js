const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');

const config = require('./config');
const { SqlStore } = require('./core/sqlStore');
const { AuditLog } = require('./core/audit');
const { bus, publish } = require('./core/eventBus');
const { EventPriorities } = require('./core/eventPriority');
const { ConsentService } = require('./core/consent');
const { ensureDefaultAdmin, verifyToken } = require('./core/auth');
const { PluginManager } = require('./core/PluginManager');
const { getHome } = require('./core/home');
const { PluginUpdater } = require('./core/PluginUpdater');
const { UpdateService } = require('./core/updates');
const { Agent } = require('./services/agent');
const { HubSession } = require('./services/hubSession');

// ---------- services & stores ----------
// State lives in the SQLite database: one `store` table,
// one row per logical store, JSON-encoded value. holai.db is the only
// persistent state layer.
const envStore = new SqlStore('env', {});
const settingsStore = new SqlStore('settings', {
  aiProvider: { type: 'mock', temperature: 0.2, fallback: { type: 'mock' } },
});
const audit = new AuditLog({ settingsStore });
// event priorities: rules tag every published event (normal/moderate/alarm),
// moderate+alarm are audited and feed the alarm endpoints (docs/api.md)
const eventPriorities = new EventPriorities({ audit });
const prioritizedPublish = eventPriorities.wrapPublish(publish);
// AI permission gate (docs/architecture.md "AI permissions & consent"):
// external providers, control actions, devices and scenario runs pass the
// user's consent — allow / ask each time / deny, per user + subject
const consent = new ConsentService({ settingsStore, publish: prioritizedPublish, audit, waitMs: config.consentWaitMs });
const pluginManager = new PluginManager({ config, audit, publish: prioritizedPublish, getEnv: () => envStore.data, getHomeInfo: () => getHome(), consent, bus });
const updater = new PluginUpdater({ pluginManager, audit, publish: prioritizedPublish });
// software updates: GitHub releases check + staged requests for the host
// updater (docs/deployment.md "Software updates & rollback")
const updates = new UpdateService({ config, audit, publish: prioritizedPublish });
const agent = new Agent({ settingsStore, envStore, pluginManager, consent });
// Outbound session to the remote-access hub
const hubSession = new HubSession({ settingsStore, port: config.port });
// Push channel: every local event also travels the hub to remote clients
bus.on('event', (event) => hubSession.push(event));

pluginManager.loadAll();
ensureDefaultAdmin();
fs.mkdirSync(config.audioDir, { recursive: true });

// ---------- http app ----------
const app = express();
app.disable('x-powered-by');

// CORS: the Flutter web client may be served from a different origin than the core.
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.set('Access-Control-Allow-Headers', 'authorization,content-type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// 25 mb: dictation chunks ride JSON (base64) through the hub tunnel —
// a 2-minute wav segment is ~4 mb raw / ~5.5 mb base64
app.use(express.json({ limit: '25mb' }));

const api = express.Router();
api.use('/auth', require('./routes/auth')());
api.use('/tools', require('./routes/tools')({ pluginManager }));
api.use('/voice', require('./routes/voice')({ pluginManager, agent, settingsStore, audit }));
api.use('/plugins', require('./routes/pluginApi')({ pluginManager })); // plugin routes first
api.use('/oauth', require('./routes/oauth')({ pluginManager })); // unified Google return
api.use('/plugins', require('./routes/plugins')({ pluginManager, updater }));
api.use('/registry', require('./routes/registry')());
api.use('/settings', require('./routes/settings')({ settingsStore, envStore }));
api.use('/users', require('./routes/users')());
api.use('/audit', require('./routes/audit')({ audit }));
api.use('/events', require('./routes/events')({ eventPriorities }));
api.use('/consent', require('./routes/consent')({ consent }));
api.use('/stt', require('./routes/stt')());
api.use('/permissions', require('./routes/permissions')({ consent, pluginManager }));
api.use('/updates', require('./routes/updates')({ updates }));
api.use('/dashboard', require('./routes/dashboard')({ pluginManager, settingsStore }));
api.use('/health', require('./routes/health')({ pluginManager, homeId: () => hubSession.config().homeId }));
api.use('/chat', require('./routes/chat')({ pluginManager, agent, settingsStore, audit, publish: prioritizedPublish }));
api.use('/tts', require('./routes/tts')({ settingsStore }));
api.use('/media', require('./routes/media')({ audit, publish: prioritizedPublish }));
api.use('/dictation', require('./routes/dictation')({ pluginManager, settingsStore, audit, publish: prioritizedPublish }));
api.use('/relay', require('./routes/relay')({ hubSession }));
api.use('/notify', require('./routes/notify')({ publish: prioritizedPublish }));
api.use('/', require('./routes/audio')());
app.use('/api/v1', api);

// Plugin admin pages: static files from <plugin>/ui/
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};
// Shared loader for plugin-UI i18n: plugin pages include
// <script src="/plugins-i18n.js"></script>, mark texts with data-i18n
// attributes, and translations come from <plugin>/ui/i18n/<lang>.json.
const pluginI18nLoader = () => fs.readFileSync(path.join(__dirname, 'plugin-ui-i18n.js'));
app.get('/plugins-i18n.js', (req, res) => {
  res.set('cache-control', 'no-cache'); // translations must update instantly, ETag revalidates
  res.type('application/javascript').send(pluginI18nLoader());
});

app.use('/plugins-ui', (req, res, next) => {
  const [pluginName, ...rest] = req.path.replace(/^\/+/, '').split('/');
  // manifest ui.entry may be written as "index.html" or "ui/index.html"; both
  // resolve to <plugin>/ui/<file> (no fun allowed double "ui/ui/" paths)
  const sub = (rest.join('/') || 'index.html').replace(/^ui\//, '');
  const entry = pluginManager.instances[pluginName];
  if (!entry) return next();
  const dir = path.join(entry.dir, 'ui');
  let file = path.resolve(dir, sub);
  if (!file.startsWith(dir + path.sep) && file !== dir) return res.status(403).json({ error: 'forbidden' });
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    // widget pages sit one level deeper (ui/widgets/) — their relative
    // i18n fetch must still reach the plugin's ui/i18n/ language tables
    const alt = sub.replace(/^widgets\/i18n\//, 'i18n/');
    file = path.resolve(dir, alt);
    if (!file.startsWith(dir + path.sep) && file !== dir) return res.status(403).json({ error: 'forbidden' });
    try {
      buf = fs.readFileSync(file);
    } catch {
      return res.status(404).json({ error: 'not found' });
    }
  }
  res.set('cache-control', 'no-cache'); // pages change during dev — ETag revalidates
  res.type(MIME[path.extname(file).toLowerCase()] || 'application/octet-stream').send(buf);
});

// Admin Dashboard SPA — build with `npm run build` in ../dashboard.
const dashboardDist = path.join(__dirname, '..', 'dashboard', 'dist');
if (fs.existsSync(path.join(dashboardDist, 'index.html'))) {
  app.use(
    '/admin',
    express.static(dashboardDist, {
      // hashed assets may cache long, but the html shell must always be
      // re-fetched — a stale shell keeps booting an outdated bundle
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
      },
    })
  );
  app.get('/admin', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(dashboardDist, 'index.html'));
  });
} else {
  app.get('/admin', (req, res) => res.type('html').send(adminPage()));
}

// A fresh visitor should never hit a JSON 404: "/" points to
// the dashboard (the SPA's own router handles unauthenticated state).
app.get('/', (req, res) => res.redirect(302, '/admin'));

app.use((req, res) => res.status(404).json({ error: 'not found' }));
app.use((err, req, res, next) => {
  const status = err.status || (err.name === 'MulterError' ? 400 : 500);
  if (status >= 500) console.error('[http]', err);
  res.status(status).json({ error: err.message || 'internal error' });
});

// ---------- server + websocket event bus ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/api/v1/events' });
wss.on('connection', (ws, req) => {
  try {
    const token = new URL(req.url, 'http://localhost').searchParams.get('token');
    verifyToken(token || '');
  } catch {
    ws.close(4401, 'unauthorized');
    return;
  }
  const listener = (event) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  };
  bus.on('event', listener);
  ws.on('close', () => bus.off('event', listener));
});

server.listen(config.port, () => {
  hubSession.restart(); // remote access outbound session
  console.log(`[holai] core listening on http://localhost:${config.port}`);
  console.log(`[holai] API base: http://localhost:${config.port}/api/v1 (dashboard: ${fs.existsSync(path.join(__dirname, '..', 'dashboard', 'dist', 'index.html')) ? 'http://localhost:' + config.port + '/admin' : 'not built — run npm run build in dashboard/'})`);
  console.log(`[holai] plugins loaded: ${Object.keys(pluginManager.tools).join(', ') || 'none'}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`[holai] ${signal} received, shutting down`);
    hubSession.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}

function adminPage() {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>holai admin</title>
<style>body{font-family:system-ui;max-width:720px;margin:3rem auto;color:#222}code{background:#f2f2f2;padding:2px 5px;border-radius:4px}</style>
</head>
<body>
<h1>holai core</h1>
<p>The Admin Dashboard SPA is not part of the server package yet. API base: <code>/api/v1</code></p>
<h2>Key endpoints</h2>
<ul>
  <li><code>POST /api/v1/auth/login</code> — get a JWT (default admin/admin)</li>
  <li><code>GET /api/v1/health</code> — core + STT + TTS status</li>
  <li><code>POST /api/v1/voice</code> — wav in, JSON + tts wav id out</li>
  <li><code>GET|POST /api/v1/tools[/:name]</code> — list / invoke tools</li>
  <li><code>GET|POST|DELETE /api/v1/plugins…</code> — install, update, rollback, remove</li>
  <li><code>GET /api/v1/registry/search?q=…</code> — npm marketplace</li>
  <li><code>GET /api/v1/audit</code> — audit log</li>
  <li><code>ws://…/api/v1/events?token=JWT</code> — live events</li>
</ul>
</body>
</html>`;
}
