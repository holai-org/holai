'use strict';

/**
 * Composio bridge plugin — per-user identities.
 *
 * Privacy model: every household member may bring their OWN Composio
 * project (own API key, own connected accounts, own composio user id
 * `holai-<userId>`); guests may only run an admin-curated "guest identity"
 * (own project + allowlisted tool slugs — e.g. a least-privileged Google
 * account that has exactly one shared doc for feedback). The optional
 * house-level key (env COMPOSIO_API_KEY) is the fallback for members and
 * the admin can disable that fallback ("deny") so a member without an own
 * key gets no tool access at all. Keys live per user in ctx.sqlStore —
 * never in process env, never in another user's reach.
 *
 * Admin-facing: the plugin page manages identities (own key, member keys,
 * guest identity + allowlist) and shows connected accounts for the VIEWER's
 * identity. Agent-facing: the `composio` tool is a three-step gateway
 * (kits/find/run) that always resolves the CALLER's identity first.
 *
 * The SDK (@composio/core) is ESM-only and node>=22; it is loaded lazily
 * through a dynamic import so plugin discovery never loads a heavy cloud
 * SDK just to list the folder.
 */

const HOUSE_USER = 'holai';

const NO_KEY = 'Composio is not configured — set the COMPOSIO_API_KEY env variable on the Env variables screen.';
const GUEST_NO_KEY = 'Composio guest access is not configured — an admin must add a guest API key on the Composio page.';
const DENIED = 'No Composio identity of yours is set — add your own API key on the Composio page (the house fallback is disabled by the admin).';

let modPromise = null;
const clients = new Map(); // apiKey → SDK client (key-checked)

function envKey(ctx) {
  return ctx.env.COMPOSIO_API_KEY || process.env.COMPOSIO_API_KEY || '';
}

function houseUser(ctx) {
  return ctx.env.COMPOSIO_USER_ID || process.env.COMPOSIO_USER_ID || HOUSE_USER;
}

function readIdentities(ctx) {
  return ctx.sqlStore('identities').get('data') || { users: {}, guest: null };
}

function writeIdentities(ctx, data) {
  ctx.sqlStore('identities').set('data', data);
}

function fallbackPolicy(ctx) {
  const s = ctx.sqlStore('settings').get('policy') || {};
  return s.fallback === 'deny' ? 'deny' : 'allow';
}

/** Resolve the effective Composio identity FOR THE CALLER (routes pass req.user —
 *  the route ctx is bound at plugin load; the tool path gets ctx.user from the core). */
function resolve(ctx, user0) {
  const user = user0 ?? ctx.user ?? null;
  const house = envKey(ctx);
  const policy = fallbackPolicy(ctx);
  const role = user?.role || 'admin'; // plugin-internal calls (pseudouser) act at house level

  if (role === 'guest') {
    const g = readIdentities(ctx).guest;
    if (g?.apiKey) {
      return { key: g.apiKey, composioUser: g.composioUser || 'composio-guest', source: 'guest', allow: (g.allow || []).map((s) => String(s).toUpperCase()) };
    }
    return { key: '', source: 'guest', err: GUEST_NO_KEY };
  }

  const own = user ? readIdentities(ctx).users?.[String(user.id)] : null;
  if (own?.apiKey) {
    return { key: own.apiKey, composioUser: `holai-${user.id}`, source: 'own', allow: null };
  }
  if (house && policy === 'allow') {
    return { key: house, composioUser: houseUser(ctx), source: 'house', allow: null };
  }
  if (house) {
    return { key: '', source: 'own', err: DENIED };
  }
  return { key: '', source: 'own', err: NO_KEY };
}

async function client(ctx, id0) {
  if (!id0.key) {
    throw Object.assign(new Error(id0.err || NO_KEY), { status: id0.source === 'guest' ? 503 : 501 });
  }
  let c = clients.get(id0.key);
  if (!c) {
    if (!modPromise) modPromise = import('@composio/core');
    const { Composio } = await modPromise;
    // COMPOSIO_BASE_URL points tests (and self-hosted backends) at another server
    const base = ctx.env.COMPOSIO_BASE_URL || process.env.COMPOSIO_BASE_URL;
    c = new Composio({ apiKey: id0.key, ...(base ? { baseURL: base } : {}) });
    ctx.logger.info(`composio client ready (${id0.source} → ${id0.composioUser})`);
    clients.set(id0.key, c);
    if (clients.size > 12) clients.delete(clients.keys().next().value); // simple LRU cap
  }
  return c;
}

function mask(key) {
  return key ? `${key.slice(0, 4)}…${key.slice(-4)}` : null;
}

/** Keep error strings human — API keys / stack noise stay out of the agent voice. */
function human(err) {
  const raw = err?.message || String(err);
  if (/unauthorized|401|Invalid API[ _]key/i.test(raw)) return 'This Composio API key is not valid — check it on the Composio page.';
  return raw.length > 400 ? raw.slice(0, 400) : raw;
}

function accountToolkit(a) {
  const t = a.toolkit;
  return typeof t === 'string' ? t : (t?.slug || '?');
}

/** Short parameter summary agent models can act on without dumping full JSON schema. */
function schemaBrief(schema) {
  if (!schema || typeof schema !== 'object') return { required: [], optional: [] };
  const props = schema.properties || {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const optional = Object.keys(props).filter((k) => !required.includes(k));
  return { required, optional };
}

class ComposioPlugin {
  // the heavy ESM SDK import once at startup, so the FIRST tool call fits
  // into the core's tool time budget instead of paying for it mid-voice
  async warmup(ctx) {
    try {
      if (!modPromise) modPromise = import('@composio/core');
      await modPromise;
    } catch (err) {
      ctx.logger.warn(`composio sdk preload failed: ${err.message}`);
    }
  }

  // ---- the TOOL (called by the AI agent / voice pipeline) ----
  async execute(args, ctx) {
    try {
      const id0 = resolve(ctx, ctx.user);
      switch (args?.action) {
        case 'kits': {
          const c = await client(ctx, id0);
          const resp = await c.connectedAccounts.list({ userIds: [id0.composioUser] });
          const rows = (resp.items || []).map((a) => ({
            id: a.id,
            toolkit: accountToolkit(a),
            status: a.status,
            disabled: Boolean(a.isDisabled),
          }));
          if (!rows.length) {
            const host = id0.source === 'guest'
              ? 'No accounts are connected to the guest identity yet — an admin connects them on the Composio page.'
              : 'No online accounts are connected through Composio yet — connect one on the Composio page in the dashboard.';
            return { success: true, message: host, data: { kits: [] } };
          }
          const summary = rows.map((r) => `${r.toolkit} (${r.status})`).join(', ');
          return { success: true, message: `Connected toolkits: ${summary}.`, data: { kits: rows } };
        }

        case 'find': {
          const search = String(args?.search ?? '').trim();
          if (!search) return { success: false, error: "For action 'find' provide a 'search' query, e.g. \"send email\"." };
          const limit = Math.min(Math.max(Math.round(Number(args?.limit)) || 6, 1), 20);
          const toolkit = String(args?.toolkit || '').trim().toLowerCase();
          const c = await client(ctx, id0);
          const params = { search, limit };
          if (toolkit) params.toolkits = [toolkit];
          const tools = (await c.tools.get(id0.composioUser, params)) || [];
          if (!tools.length) {
            return {
              success: true,
              message: `No tools matched "${search}"${toolkit ? ` in ${toolkit}` : ''} — the toolkit may not be connected; action 'kits' lists what exists.`,
              data: { tools: [] },
            };
          }
          const brief = tools
            // guests only see what their allowlist could ever run
            .filter((t0) => !id0.allow || id0.allow.includes(String(t0.slug).toUpperCase()))
            .map((t0) => ({
              slug: t0.slug,
              name: t0.name,
              description: String(t0.description || '').slice(0, 240),
              parameters: schemaBrief(t0.inputParameters),
            }));
          if (!brief.length) {
            return { success: true, message: `No tools for "${search}" are in your allowed list.`, data: { tools: [] } };
          }
          return {
            success: true,
            message: `Tools found: ${brief.map((b) => b.slug).join(', ')} — call 'run' with 'tool' set to the chosen slug and 'args' matching its parameters.`,
            data: { tools: brief },
          };
        }

        case 'run': {
          const tool = String(args?.tool || '').trim();
          if (!tool) return { success: false, error: "For action 'run' provide 'tool' — a slug returned by action 'find'." };
          if (id0.allow && !id0.allow.includes(tool.toUpperCase())) {
            return { success: false, error: `Guests may only run allowlisted tools (${id0.allow.join(', ') || 'none yet'}) — ask an admin to add this one.` };
          }
          const args0 = args?.args && typeof args.args === 'object' ? args.args : {};
          const c = await client(ctx, id0);
          // 'latest' toolkit versioning like the SDK's own session meta-tools use
          const result = await c.tools.execute(tool, { userId: id0.composioUser, arguments: args0, dangerouslySkipVersionCheck: true });
          const ok = result?.successful !== false;
          const detail =
            typeof result?.data === 'string'
              ? result.data
              : JSON.stringify(result?.data ?? result ?? {}).slice(0, 400);
          return {
            success: ok,
            message: ok ? `${tool} executed — ${detail || 'no output'}` : `${tool} failed — ${result?.error || detail}`,
            data: result?.data ?? result,
          };
        }

        default:
          return { success: false, error: `unknown action "${args?.action}" — use 'kits', 'find' or 'run'` };
      }
    } catch (err) {
      return { success: false, error: human(err) };
    }
  }

  // ---- own HTTP routes under /api/v1/plugins/composio/… ----
  routes(ctx) {
    /** The CONTROLLER of a route call: /accounts & /kits & /connect work on
     *  the VIEWER's resolved identity; own-key CRUD is role 'user'. */
    return [
      { method: 'GET', path: '/status', role: 'user', handler: async (req, res) => {
        const house = Boolean(envKey(ctx));
        const id0 = resolve(ctx, req.user);
        res.json({
          role: req.user?.role || 'admin',
          houseConfigured: house,
          fallbackPolicy: fallbackPolicy(ctx),
          identities: readIdentities(ctx).users ? Object.keys(readIdentities(ctx).users).length : 0,
          source: id0.source,
          keyMask: mask(id0.key),
          allow: id0.allow || null,
        });
      } },

      // ---- identity management ----
      { method: 'GET', path: '/my-key', role: 'user', handler: async (req, res) => {
        const u = req.user;
        const own = ctx.sqlStore('identities').get('data')?.users?.[String(u.id)];
        res.json({
          set: Boolean(own?.apiKey),
          keyMask: mask(own?.apiKey),
          composioUser: own?.apiKey ? `holai-${u.id}` : null,
          fallback: fallbackPolicy(ctx) === 'allow' && Boolean(envKey(ctx)) && !own?.apiKey,
        });
      } },

      { method: 'PUT', path: '/my-key', role: 'user', handler: async (req, res) => {
        const u = req.user;
        const key = String(req.body?.apiKey || '').trim();
        if (!key) return res.status(400).json({ error: 'Provide the API key from composio.dev (your own project).' });
        const data = readIdentities(ctx);
        data.users = data.users || {};
        const prev = data.users[String(u.id)];
        data.users[String(u.id)] = { apiKey: key };
        writeIdentities(ctx, data);
        if (prev?.apiKey && prev.apiKey !== key) clients.delete(prev.apiKey);
        res.json({ ok: true });
      } },

      { method: 'DELETE', path: '/my-key', role: 'user', handler: async (req, res) => {
        const data = readIdentities(ctx);
        const u = req.user;
        const removed = data.users?.[String(u.id)];
        if (removed) {
          delete data.users[String(u.id)];
          writeIdentities(ctx, data);
          if (removed.apiKey) clients.delete(removed.apiKey);
        }
        res.json({ ok: true });
      } },

      { method: 'GET', path: '/identities', role: 'admin', handler: async (req, res) => {
        const data = readIdentities(ctx);
        res.json({
          house: { configured: Boolean(envKey(ctx)), keyMask: mask(envKey(ctx)), user: houseUser(ctx) },
          policy: fallbackPolicy(ctx),
          users: Object.entries(data.users || {}).map(([uid, row]) => ({
            userId: uid, keyMask: mask(row.apiKey), composioUser: `holai-${uid}`,
          })),
          guest: data.guest
            ? { keyMask: mask(data.guest.apiKey), composioUser: data.guest.composioUser || 'composio-guest', allow: data.guest.allow || [] }
            : null,
        });
      } },

      { method: 'PUT', path: '/identities', role: 'admin', handler: async (req, res) => {
        const key = String(req.body?.apiKey || '').trim();
        const b = req.body || {};
        if (b.guest) {
          if (!key && !readIdentities(ctx).guest) return res.status(400).json({ error: 'Provide the guest project API key.' });
          const data = readIdentities(ctx);
          const prev = data.guest || {};
          data.guest = {
            apiKey: key || prev.apiKey,
            composioUser: String(b.composioUser || prev.composioUser || 'composio-guest'),
            allow: Array.isArray(b.allow) ? b.allow.map((s) => String(s).trim().toUpperCase()).filter(Boolean) : (prev.allow || []),
          };
          writeIdentities(ctx, data);
          if (key) clients.delete(key);
          return res.json({ ok: true });
        }
        if (b.policy) {
          if (!['allow', 'deny'].includes(b.policy)) return res.status(400).json({ error: "policy must be 'allow' or 'deny'" });
          ctx.sqlStore('settings').set('policy', { fallback: b.policy });
          return res.json({ ok: true });
        }
        const uid = String(b.userId || '').trim();
        if (!uid) return res.status(400).json({ error: 'Provide userId, guest:true or policy.' });
        if (!key) return res.status(400).json({ error: 'Provide the member API key.' });
        const data = readIdentities(ctx);
        data.users = data.users || {};
        data.users[uid] = { apiKey: key };
        writeIdentities(ctx, data);
        clients.delete(key);
        res.json({ ok: true });
      } },

      { method: 'DELETE', path: '/identities', role: 'admin', handler: async (req, res) => {
        const data = readIdentities(ctx);
        if (req.query.guest) {
          if (data.guest?.apiKey) clients.delete(data.guest.apiKey);
          data.guest = null;
        } else {
          const uid = String(req.query.userId || '').trim();
          if (!uid) return res.status(400).json({ error: 'Provide userId or guest=true.' });
          if (data.users?.[uid]?.apiKey) clients.delete(data.users[uid].apiKey);
          delete data.users?.[uid];
        }
        writeIdentities(ctx, data);
        res.json({ ok: true });
      } },

      // ---- viewer-identity data ----
      { method: 'GET', path: '/accounts', role: 'guest', handler: async (req, res) => {
        const id0 = resolve(ctx, req.user);
        const c = await client(ctx, id0); // 501/503 with the configure hint when unset
        const resp = await c.connectedAccounts.list({ userIds: [id0.composioUser] });
        // only ACTIVE accounts can execute tools — surface them all, UI shows state
        res.json({
          accounts: (resp.items || []).map((a) => ({
            id: a.id,
            toolkit: accountToolkit(a),
            status: a.status,
            disabled: Boolean(a.isDisabled),
            createdAt: a.createdAt,
          })),
        });
      } },

      { method: 'GET', path: '/kits', role: 'guest', handler: async (req, res) => {
        const id0 = resolve(ctx, req.user);
        const c = await client(ctx, id0);
        const rows = await c.toolkits.get({ sortBy: 'usage', limit: 200 });
        const accounts = await c.connectedAccounts.list({ userIds: [id0.composioUser] });
        const connected = new Set((accounts.items || []).map((a) => accountToolkit(a)));
        const list = Array.isArray(rows) ? rows : (rows?.items || []);
        res.json({
          kits: list.map((k) => ({
            slug: k.slug,
            name: k.name,
            // managed-auth toolkits connect without any Composio-dashboard config
            managedAuth: Boolean((k.composioManagedAuthSchemes || []).length) || Boolean(k.noAuth),
            connected: connected.has(k.slug),
          })),
        });
      } },

      { method: 'POST', path: '/connect', role: 'user', handler: async (req, res) => {
        if (req.user.role === 'guest') {
          return res.status(403).json({ error: 'Guest connections are curated by an admin — ask them to connect the guest toolkits.' });
        }
        const slug = String(req.body?.toolkit || req.query.toolkit || '').trim().toLowerCase();
        if (!slug) return res.status(400).json({ error: 'Provide the toolkit slug, e.g. "gmail".' });
        const id0 = resolve(ctx, req.user);
        const c = await client(ctx, id0);
        const request0 = await c.toolkits.authorize(id0.composioUser, slug);
        res.json({ redirectUrl: request0.redirectUrl, connectionId: request0.id });
      } },

      { method: 'DELETE', path: '/accounts', role: 'user', handler: async (req, res) => {
        const id0 = resolve(ctx);
        const id = String(req.body?.id || req.query.id || '').trim();
        if (!id) return res.status(400).json({ error: 'Provide the connected account id.' });
        const c = await client(ctx, id0);
        // only accounts the CALLER can see may be removed by the caller
        const mine = await c.connectedAccounts.list({ userIds: [id0.composioUser] });
        if (!(mine.items || []).some((a) => a.id === id)) {
          return res.status(404).json({ error: 'This connected account is not in your identity.' });
        }
        await c.connectedAccounts.delete(id);
        res.json({ ok: true });
      } },
    ];
  }
}

module.exports = new ComposioPlugin();
