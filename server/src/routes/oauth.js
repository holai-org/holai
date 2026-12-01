const express = require('express');

/**
 * Unified Google OAuth return endpoint: ONE redirect
 * URI for every Google plugin of the home —
 *
 *   /api/v1/oauth/google/callback?state=<plugin-name>:<nonce>
 *
 * The `state` nonce is namespaced by the requesting plugin, so this route
 * dispatches to the owning plugin's `oauthCallback(ctx, req, res)` instance
 * method; the plugin itself keeps its pending handshakes, scopes, accounts
 * and reply page (public: the browser arrives from a Google redirect with no
 * bearer token — the one-time 15-min `state` nonce is the protection).
 * The per-plugin `.../plugins/<name>/oauth/callback` routes stay as aliases
 * for clients registered before the unification.
 */
module.exports = function oauthRoutes({ pluginManager }) {
  const router = express.Router();

  const asyncWrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  router.get('/google/callback', asyncWrap(async (req, res) => {
    const state = String(req.query.state || '');
    const name = state.split(':', 1)[0];
    const entry = pluginManager.instances[name];
    const inst = entry && entry.instance;
    const started = Date.now();
    try {
      if (!name || !/^[a-z][a-z0-9_]{0,40}$/i.test(name) || !inst
        || !pluginManager.enabled[name] || typeof inst.oauthCallback !== 'function') {
        return res.status(400).type('html').send(unknownPage(state));
      }
      await inst.oauthCallback(pluginManager.ctxFor(name), req, res);
      if (!res.headersSent) res.status(500).type('html').send(unknownPage(state, 'the plugin did not answer'));
    } catch (err) {
      if (!res.headersSent) res.status(err.status || 500).json({ error: err.message || 'oauth dispatch failed' });
    } finally {
      pluginManager.audit.append({
        userId: null,
        username: 'google-oauth',
        role: 'public',
        tool: `${name || '?'} (oauth)`,
        args: { path: '/oauth/google/callback' },
        success: res.statusCode < 500,
        durationMs: Date.now() - started,
      });
    }
  }));

  return router;
};

/** Plugin-agnostic error page — same dance as the plugin reply pages. */
function unknownPage(state, why) {
  return `<!doctype html><meta charset="utf-8"><div style="font-family:system-ui;max-width:480px;margin:3rem auto">
    <h2 style="font-weight:600">holai — Google connect</h2>
    <p>This Google return address does not belong to an installed plugin${why ? ` (${why})` : ''}.</p>
    <p style="opacity:.6">state="${String(state).slice(0, 60).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}"</p>
    <p style="opacity:.6">Open the plugin screen and press its Connect button again.</p>
    <button onclick="window.close()" style="padding:8px 14px;border-radius:8px;border:1px solid #ccc;cursor:pointer">Close</button></div>
    <script>try { window.opener && window.opener.postMessage({ type: 'holai-oauth-done', ok: false }, window.location.origin); } catch {}
    setTimeout(() => window.close(), 15000);</script>`;
}
