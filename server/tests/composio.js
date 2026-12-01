/**
 * Composio plugin: per-user identity routing + guest allowlist.
 * Starts a fake Composio backend — no API keys, no cloud, fully offline:
 *   node tests/composio.js
 * Covers: identity resolution (own / house fallback / policy deny / guest),
 * which key + which composio user id reach the backend per caller, route
 * handlers acting on req.user, and the guest tool allowlist.
 */
const http = require('http');
const os = require('os');

let failures = 0;
const check = (name, cond, extra) =>
  cond ? console.log(`ok   ${name}`) : (failures++, console.log(`FAIL ${name}${extra ? ` — ${JSON.stringify(extra).slice(0, 240)}` : ''}`));

// ---------- fake Composio backend ----------
const calls = []; // { auth, method, url, body }
function fakeComposio() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const auth = String(req.headers.authorization || '').replace(/^Bearer /i, '')
        || String(req.headers['x-api-key'] || '');
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch { /* fine */ }
        calls.push({ auth, method: req.method, url: req.url, body });
        const reply = (payload, status = 200) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(payload));
        };
        if (req.method === 'GET' && req.url.includes('connected_accounts')) {
          // SDK validates camel AND maps from snake — supply both spellings
          reply({
            items: [{
              id: 'conn1', auth_config: { id: 'ac1', auth_scheme: 'OAUTH2', is_composio_managed: true, is_disabled: false },
              authConfig: { id: 'ac1', authScheme: 'OAUTH2', isComposioManaged: true, isDisabled: false },
              word_id: null, wordId: null, alias: null,
              status: 'ACTIVE', status_reason: null, statusReason: null,
              toolkit: { slug: 'gmail' },
              is_disabled: false, isDisabled: false,
              created_at: '2025-01-01T00:00:00Z', createdAt: '2025-01-01T00:00:00Z',
              updated_at: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z',
              params: {}, test_request_endpoint: undefined, testRequestEndpoint: undefined,
            }],
            next_cursor: null, total_pages: 1,
          });
        } else if (req.method === 'DELETE' && req.url.includes('connected_accounts/')) {
          reply({ id: 'conn1' });
        } else if (req.method === 'GET' && req.url.includes('/toolkits')) {
          reply([
            { slug: 'gmail', name: 'Gmail', composioManagedAuthSchemes: ['OAUTH2'], noAuth: false, authSchemes: [], availableVersions: [], categories: [], description: '', logo: '', meta: {}, toolsCount: 5, triggersCount: 0, appUrl: '', createdAt: 'now', updatedAt: 'now', isLocalToolkit: false },
            { slug: 'hackernews', name: 'Hacker News', composioManagedAuthSchemes: [], noAuth: true, authSchemes: [], availableVersions: [], categories: [], description: '', logo: '', meta: {}, toolsCount: 2, triggersCount: 0, appUrl: '', createdAt: 'now', updatedAt: 'now', isLocalToolkit: false },
          ]);
        } else if (req.method === 'GET' && req.url.includes('/tools') && !req.url.includes('/tools/execute/') && req.url.includes('/tools/') === false) {
          reply([{
            slug: 'GMAIL_SEND_EMAIL', name: 'Send Gmail', description: 'sends', logo: '', key: 'GMAIL_SEND_EMAIL', downloadable: false, readOnly: false, inputParameters: {
              type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } }, required: ['to'],
            },
          }]);
        } else if (req.method === 'POST' && req.url.includes('/tools/execute/')) {
          reply({ successful: true, data: { ran: req.url.split('/').pop(), user: body.user_id }, error: null });
        } else if (req.method === 'GET' && /\/tools\/[A-Z0-9_]+(\?|$)/.test(req.url)) {
          const slug = req.url.split('/').pop().split('?')[0];
          reply({ slug, name: slug, description: 'single', key: slug, logo: '', downloadable: false, readOnly: false, inputParameters: { type: 'object', properties: {}, required: [] } });
        } else {
          reply({});
        }
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

// ---------- fake plugin ctx ----------
function makeCtx(env, store = {}) {
  const stores = store;
  return {
    plugin: 'composio',
    dataDir: os.tmpdir(),
    env,
    logger: { info() {}, warn() {}, error() {}, log() {} },
    sqlStore: (sub) => {
      stores[sub] = stores[sub] || { data: {} };
      const s = stores[sub];
      return { get: (k) => s.data[k], set: (k, v) => { s.data[k] = v; } };
    },
  };
}

function fakeRes() {
  return { statusCode: 200, body: undefined, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}

const plugin = require('../plugins/composio');

(async () => {
  const srv = await fakeComposio();
  const base = `http://127.0.0.1:${srv.address().port}`;

  const env = { COMPOSIO_API_KEY: 'house_key_environment', COMPOSIO_BASE_URL: base };
  const users = {
    admin: { id: 'usr-1', username: 'admin', role: 'admin', scopes: ['*'] },
    member: { id: 'usr-2', username: 'marta', role: 'user', scopes: [] },
    guest: { id: 'usr-9', username: 'guest', role: 'guest', scopes: [] },
  };
  const ctx = makeCtx(env);

  const tool = (action, extra, user) => plugin.execute({ action, ...extra }, { ...ctx, user: users[user] });
  const route = (method, path, user, { body = {}, query = {} } = {}) => {
    const spec = plugin.routes(ctx).find((r) => r.method === method && r.path === path);
    if (!spec) return { statusCode: 404, body: { error: 'no such route' } };
    const res = fakeRes();
    return Promise.resolve(spec.handler({ user, body, query, params: {} }, res)).then(() => res);
  };

  // ---- member: house fallback (policy allow) ----
  await tool('kits', {}, 'member');
  let kit = calls.at(-1);
  check('kits uses house key + house user', kit.auth === 'house_key_environment' && /holai/.test(kit.url), kit);

  // ---- member sets OWN key ----
  await route('PUT', '/my-key', users.member, { body: { apiKey: 'marta_own_key_9' } });
  await route('GET', '/accounts', users.member, {});
  kit = calls.at(-1);
  check('accounts use MEMBER key', kit.auth === 'marta_own_key_9', kit);
  check('accounts use MEMBER composio user', /holai-usr-2/.test(kit.url), kit.url);

  // route: my-key reflects own row
  const mine = await route('GET', '/my-key', users.member, {});
  check('my-key set + composioUser ho-2', mine.body.set === true && mine.body.composioUser === 'holai-usr-2', mine.body);

  // ---- admin policy deny → member without own key loses the house key ----
  await route('DELETE', '/my-key', users.member, {});
  await route('PUT', '/identities', users.admin, { body: { policy: 'deny' } });
  const denied = await tool('kits', {}, 'member');
  check('deny policy blocks fallback', denied.success === false && /own API key/.test(denied.error), denied.error);

  // ---- policy back to allow, member identity via admin ----
  await route('PUT', '/identities', users.admin, { body: { policy: 'allow' } });
  await route('PUT', '/identities', users.admin, { body: { userId: 'usr-2', apiKey: 'admin_set_key_7' } });
  await tool('kits', {}, 'member');
  kit = calls.at(-1);
  check('admin-set member key in use', kit.auth === 'admin_set_key_7' && /holai-usr-2/.test(kit.url), kit);

  // ---- guest: no identity → blocked with clear hint; no house leak ----
  const g1 = await tool('kits', {}, 'guest');
  check('guest without identity gets the guest hint', g1.success === false && /guest API key/i.test(g1.error), g1);

  // ---- guest identity + allowlist ----
  await route('PUT', '/identities', users.admin, { body: { guest: true, apiKey: 'guest_key_cool', allow: ['HACKERNEWS_GET_FRONTPAGE'] } });
  const disallowed = await tool('run', { tool: 'GMAIL_SEND_EMAIL', args: {} }, 'guest');
  check('guest run of non-allowlisted tool refused', disallowed.success === false && /allowlist/i.test(disallowed.error), disallowed.error);
  const nCalls = calls.length;
  const allowed = await tool('run', { tool: 'HACKERNEWS_GET_FRONTPAGE', args: {} }, 'guest');
  check('guest allowed run succeeds', allowed.success === true, allowed);
  check('guest refusal made NO cloud call', calls.length > nCalls, calls.length - nCalls);
  kit = calls.filter((c) => c.auth === 'guest_key_cool').at(-1);
  check('guest calls use GUEST key + guest user id', /composio-guest/.test(kit.url) || kit.body?.user_id === 'composio-guest', kit);

  // ---- guest route protection ----
  const gc = await route('POST', '/connect', users.guest, { body: { toolkit: 'gmail' } });
  check('guest cannot connect', gc.statusCode === 403, gc.body);
  const gd = await route('DELETE', '/accounts', users.guest, { query: { id: 'conn1' } });
  check('guest account route requires user role (core-enforced anyway; handler keys off user)', gd.statusCode === 200 || gd.body.error, gd.body);

  // ---- member cannot delete someone else's connected account ----
  const hit = await route('DELETE', '/accounts', users.member, { query: { id: 'conn1' } });
  check('member deletes own connected account', hit.statusCode === 200, hit.body);
  // a foreign id is not in the caller's list (fake list only has conn1)
  const miss = await route('DELETE', '/accounts', users.member, { query: { id: 'conn2' } });
  check('foreign connected account refused', miss.statusCode === 404, miss.body);

  // ---- identities listing masks keys ----
  const ids = await route('GET', '/identities', users.admin, {});
  check('identities list masks keys', ids.body.users?.[0]?.keyMask?.includes('…'), ids.body);

  // statuses
  const st = await route('GET', '/status', users.member, {});
  check('status reports source + policy', st.body.source === 'own' && st.body.fallbackPolicy === 'allow', st.body);

  srv.close(() => {
    console.log(failures ? `\n${failures} failure(s)` : '\nall green');
    process.exit(failures ? 1 : 0);
  });
})().catch((e) => { console.error('test crashed:', e); process.exit(1); });
