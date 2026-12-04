const express = require('express');
const { authenticate } = require('../middleware/auth');
const { hasScope, roleSatisfies } = require('../core/permissions');

/**
 *: mounts plugins' own HTTP routes under
 * /api/v1/plugins/<plugin>/<path>. Registered BEFORE routes/plugins.js in
 * src/index.js; when no plugin route matches, next() continues to the core
 * plugin-management endpoints (which are therefore never shadowed).
 * Every request is authenticated and role-/scope-checked per route spec,
 * EXCEPT routes that declare `public: true` (e.g. OAuth callbacks, which the
 * browser reaches from a third-party redirect without a bearer token — their
 * protection is the one-time `state` nonce the handler validates itself).
 */
module.exports = function pluginApiRoutes({ pluginManager }) {
  const router = express.Router();

  router.all('/:plugin/*', wrap(disp)); // eslint-disable-line no-unused-vars

  async function disp(req, res, next) {
    const plugin = req.params.plugin;
    const routes = pluginManager.httpRoutes[plugin];
    // route path inside the plugin: strip "/<plugin>"
    const inner = req.path.slice(plugin.length + 1);
    // "missing entry = enabled" — setEnabled(true) DELETES the store key,
    // so the value is undefined for every enabled-by-default plugin
    if (!req.path.startsWith(`/${plugin}/`) || !routes || pluginManager.enabled[plugin] === false) return next();
    const found = match(routes, req.method, inner);
    if (!found) return next();
    req.params = { ...req.params, ...found.params };

    const spec = found.spec;

    let user;
    if (spec.public) {
      user = { id: null, username: `plugin-${plugin}`, role: 'public', scopes: [] };
    } else {
      // authenticate inline so public routes can bypass it
      await new Promise((resolve) => authenticate(req, res, resolve));
      if (res.headersSent) return; // 401 already written
      user = req.user;
    }
    req.user = user;

    if (!spec.public && !roleSatisfies(user.role, spec.role)) {
      return res.status(403).json({ error: `role "${user.role}" is below the required "${spec.role}"` });
    }
    if (!spec.public && spec.scope && !hasScope(user.scopes, spec.scope)) {
      return res.status(403).json({ error: `token is missing the "${spec.scope}" scope` });
    }

    const started = Date.now();
    // capture the JSON response so the audit row carries the plugin's
    // answer, not only the request (the dashboard shows it too)
    let body;
    const origJson = res.json.bind(res);
    res.json = (j) => { body = j; return origJson(j); };
    try {
      await spec.handler(req, res);
    } catch (err) {
      if (!res.headersSent) res.status(err.status || 500).json({ error: err.message });
    } finally {
      const failed = res.statusCode >= 500;
      // GETs are state polls the dashboards fire every few seconds — without
      // this skip the audit once grew past 200 MB of identical device dumps
      if (req.method !== 'GET' || failed) {
        pluginManager.audit.append({
          userId: req.user.id,
          username: req.user.username,
          role: req.user.role,
          tool: `${plugin} (plugin route)`,
          args: { method: req.method, path: req.path },
          success: res.statusCode < 500,
          durationMs: Date.now() - started,
          result: body && !failed ? body : undefined,
          error: failed ? body?.error : undefined,
        });
      }
    }
    if (!res.headersSent) res.status(404).json({ error: 'route produced no response' });
  }

  return router;
};

/** Matches '/x/:id'-style patterns; returns { spec, params } or null. */
function match(routes, method, actualPath) {
  for (const spec of routes) {
    if (spec.method !== method) continue;
    const keys = [];
    const pattern = spec.path.replace(/:([A-Za-z0-9_]+)/g, (_, k) => {
      keys.push(k);
      return '([^/]+)';
    });
    const m = new RegExp(`^${pattern}$`).exec(actualPath);
    if (!m) continue;
    return { spec, params: Object.fromEntries(keys.map((k, i) => [k, decodeURIComponent(m[1 + i])])) };
  }
  return null;
}

function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}
