const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * Google Docs & Sheets plugin.
 *
 * Admin-facing: "auth login buttons" on the plugin page — a standard OAuth2
 * consent flow per account; any number of accounts can be connected and are
 * addressed by a human label (or email). Tokens (incl. the refresh token)
 * stay on the home server in the plugin's own data dir.
 * Agent-facing: the `google_docs` tool appends text blocks to Docs and data
 * rows to Sheets — the storage place for things like scanned bills.
 *
 * The plugin only talks to Google from the home core; no third party sees
 * the tokens. Everything degrades to clear error strings when the user has
 * not configured Google credentials / not connected an account yet.
 */

const OAUTH_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN = 'https://oauth2.googleapis.com/token';
const DOCS_API = 'https://docs.googleapis.com/v1';
const SHEETS_API = 'https://sheets.googleapis.com/v4';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';

const SCOPES = [
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive',
  'openid',
  'email',
];

class GoogleDocsPlugin {
  /** Accounts + OAuth state live in the CENTRAL SQLite holai.db (rows
   *  `plugin-google_docs-*`) — the db is the only persistent state layer.
   *  Pre-registry builds kept JSON files in the data dir: first read imports
   *  the file (when the store is empty) and removes it — so a restore of an
   *  old format-1 backup re-imports its plugin-data payload automatically. */
  static _readStore(ctx) {
    const store = ctx.sqlStore('accounts');
    if (store.get('accounts') === undefined) GoogleDocsPlugin._importLegacy(ctx, 'accounts.json', 'accounts', store);
    return store.get('accounts') || { accounts: [] };
  }

  static _writeStore(ctx, data) {
    ctx.sqlStore('accounts').set('accounts', data);
  }

  static _importLegacy(ctx, file, key, store) {
    try {
      const legacy = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, file), 'utf8'));
      if (legacy && typeof legacy === 'object' && Object.keys(legacy).length) {
        store.set(key, legacy);
        fs.rmSync(path.join(ctx.dataDir, file), { force: true });
      }
    } catch { /* no legacy file — fine */ }
  }

  /** Dashboard env store first; fall back to process env (compose wiring). */
  static _creds(ctx) {
    return {
      clientId: ctx.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '',
      clientSecret: ctx.env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '',
      redirectUri: ctx.env.GOOGLE_REDIRECT_URI || process.env.GOOGLE_REDIRECT_URI || '',
    };
  }

  routes(ctx) {
    /** The ONE shared OAuth redirect every holai Google plugin uses
     *: /api/v1/oauth/google/callback — register it exactly once.
     *  GOOGLE_REDIRECT_URI is honored only when it IS that shared callback
     *  (a value pointing at a per-plugin alias or anywhere else would
     *  trigger Google's redirect_uri_mismatch). */
    const redirectUri = (req) => {
      const configured = GoogleDocsPlugin._creds(ctx).redirectUri;
      if (configured) {
        try {
          if (new URL(configured).pathname === '/oauth/google/callback') return configured;
        } catch { /* malformed — use the derived proxy-aware one */ }
      }
      const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
      const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
      return `${proto}://${host}/api/v1/oauth/google/callback`;
    };

    return [
      // what the admin page shows: configured or not, which accounts exist
      { method: 'GET', path: '/status', role: 'user', handler: (req, res) => {
        const { clientId, clientSecret } = GoogleDocsPlugin._creds(ctx);
        const store = GoogleDocsPlugin._readStore(ctx);
        res.json({
          configured: Boolean(clientId && clientSecret),
          redirectUri: redirectUri(req),
          accounts: store.accounts.map((a) => ({ id: a.id, label: a.label, email: a.email, connectedAt: a.connectedAt })),
        });
      } },

      // the "auth login button": 302 to the Google consent screen
      { method: 'GET', path: '/oauth/start', role: 'admin', handler: (req, res) => {
        const { clientId } = GoogleDocsPlugin._creds(ctx);
        if (!clientId) {
          return res.status(501).json({
            error: 'Google client id/secret missing — set GOOGLE_CLIENT_ID and '
              + 'GOOGLE_CLIENT_SECRET in the Env variables screen, then reconnect.',
          });
        }
        const label = String(req.query.label || '').trim().slice(0, 40) || 'default';
        // the shared core callback dispatches by the plugin prefix…
        const nonce = `${ctx.plugin || 'google_docs'}:${crypto.randomBytes(16).toString('base64url')}`;
        // pending handshakes survive a server restart of the flow (file, not memory)
        const pending = GoogleDocsPlugin._readPending(ctx);
        pending[nonce] = { label, at: Date.now(), redirect: redirectUri(req) };
        GoogleDocsPlugin._writePending(ctx, pending);
        const url = new URL(OAUTH_AUTH);
        url.searchParams.set('client_id', clientId);
        url.searchParams.set('redirect_uri', pending[nonce].redirect);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('scope', SCOPES.join(' '));
        url.searchParams.set('access_type', 'offline');   // refresh_token!
        url.searchParams.set('prompt', 'consent');        // …on every connect
        url.searchParams.set('state', nonce);
        // the ADMIN PAGE navigates the browser itself (a fetch would follow
        // the redirect instead of sending the user to Google)
        res.json({ ok: true, redirect: url.toString() });
      } },

      // Google may bounce the user back to the per-plugin alias (old
      // registrations); the unified return lives in the core: /oauth/…
      { method: 'GET', path: '/oauth/callback', public: true, handler: (req, res) => this.oauthCallback(ctx, req, res) },

      // disconnect an account by id/label
      { method: 'DELETE', path: '/accounts/:account', role: 'admin', handler: (req, res) => {
        const store = GoogleDocsPlugin._readStore(ctx);
        const key = String(req.params.account).toLowerCase();
        const before = store.accounts.length;
        store.accounts = store.accounts.filter((a) => a.id !== req.params.account && a.label.toLowerCase() !== key);
        if (store.accounts.length === before) return res.status(404).json({ error: `account "${req.params.account}" not found` });
        GoogleDocsPlugin._writeStore(ctx, store);
        res.json({ ok: true, left: store.accounts.length });
      } },
    ];
  }

  // ---- OAuth2 plumbing -----------------------------------------------------

  /** Google return handler — serves BOTH the per-plugin alias route and the
   *  unified core callback (/api/v1/oauth/google/callback, dispatched by the
   *  `${plugin}:` prefixed state nonce). Exchange + identity + token store. */
  async oauthCallback(ctx, req, res) {
    const { clientId, clientSecret } = GoogleDocsPlugin._creds(ctx);
    if (req.query.error || !req.query.code || !req.query.state) {
      return res.status(400).type('html').send(gpage(
        `Google denied the connect (${esc(String(req.query.error || 'no code in the answer'))}).`,
        'Retry the Connect button after checking the Google Cloud console screens.'));
    }
    const pending = GoogleDocsPlugin._readPending(ctx);
    const job = pending[String(req.query.state)];
    if (!job || Date.now() - job.at > 15 * 60 * 1000) {
      delete pending[String(req.query.state)];
      GoogleDocsPlugin._writePending(ctx, pending);
      return res.status(400).type('html').send(gpage('The login attempt expired.', 'Press Connect and try again.'));
    }

    let body, tokens;
    try {
      const r = await fetch(OAUTH_TOKEN, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(req.query.code),
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: job.redirect,
          grant_type: 'authorization_code',
        }),
        signal: AbortSignal.timeout(15000),
      });
      body = await r.json();
      if (!r.ok || !body.access_token) throw new Error(body.error_description || `HTTP ${r.status}`);
      tokens = body;
    } catch (err) {
      return res.status(502).type('html').send(gpage(`Token exchange failed: ${esc(err.message)}`, 'Check the client id/secret and the redirect URI.'));
    }

    // email comes from the id_token payload (no extra API call)
    let email = '';
    try {
      const payload = JSON.parse(Buffer.from(String(tokens.id_token), 'base64url').toString('utf8'));
      email = String(payload.email || '');
    } catch { /* keep the label only */ }

    const store = GoogleDocsPlugin._readStore(ctx);
    const label = job.label || email || 'google';
    // same label/email → replace the tokens of THAT account (re-connect)
    const existing = store.accounts.find((a) => a.label.toLowerCase() === label.toLowerCase() || (email && a.email === email));
    const account = existing || { id: crypto.randomUUID(), label };
    account.label = label;
    account.email = email || account.email || '';
    account.tokens = {
      access: tokens.access_token,
      refresh: tokens.refresh_token || account.tokens?.refresh || null,
      expiresAt: Date.now() + (tokens.expires_in || 3600) * 1000 - 30000,
      scope: tokens.scope || SCOPES.join(' '),
    };
    account.connectedAt = new Date().toISOString();
    if (!existing) store.accounts.push(account);
    GoogleDocsPlugin._writeStore(ctx, store);
    delete pending[String(req.query.state)];
    GoogleDocsPlugin._writePending(ctx, pending);
    res.type('html').send(gpage(
      `Connected ${esc(account.label)}${account.email ? ` (${esc(account.email)})` : ''}.`,
      'You can close this tab and use the account by its name.', true));
  }

  /** server start: orphaned pending OAuth files are always stale — the db
   *  is the source of truth and no connect can span a restart */
  warmup(ctx) {
    try { fs.rmSync(path.join(ctx.dataDir, 'oauth_pending.json'), { force: true }); } catch { /* miss or lock */ }
  }

  static _readPending(ctx) {
    return ctx.sqlStore('accounts').get('pending', {}) || {};
  }

  static _writePending(ctx, pending) {
    ctx.sqlStore('accounts').set('pending', pending);
  }

  /** account label/email/id → account or null. */
  static pick(ctx, account) {
    const store = GoogleDocsPlugin._readStore(ctx);
    if (!store.accounts.length) return null;
    if (!account) return store.accounts[0]; // the default account
    const key = String(account).toLowerCase();
    return store.accounts.find((a) => a.label.toLowerCase() === key || a.id.toLowerCase() === key)
      || store.accounts.find((a) => a.email.toLowerCase().includes(key))
      || null;
  }

  /** A valid access token for the account (refreshes silently when old). */
  static async _token(ctx, account) {
    const { clientId, clientSecret } = GoogleDocsPlugin._creds(ctx);
    if (!clientId || !clientSecret) throw new Error('Google client id/secret are not configured on the server');
    if (!account?.tokens?.refresh) throw new Error('the connected account has no refresh token — press the Connect button again');
    if (account.tokens.expiresAt > Date.now()) return account.tokens.access;
    const res = await fetch(OAUTH_TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: account.tokens.refresh,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw new Error(`Google token refresh failed: ${data.error || res.status}`);
    account.tokens.access = data.access_token;
    account.tokens.expiresAt = Date.now() + (data.expires_in || 3600) * 1000 - 30000;
    const store = GoogleDocsPlugin._readStore(ctx);
    const stored = store.accounts.find((a) => a.id === account.id);
    if (stored) {
      stored.tokens = { ...stored.tokens, access: account.tokens.access, expiresAt: account.tokens.expiresAt };
      GoogleDocsPlugin._writeStore(ctx, store);
    }
    return account.tokens.access;
  }

  static async _gfetch(ctx, account, url, init = {}) {
    const token = await GoogleDocsPlugin._token(ctx, account);
    const res = await fetch(url, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(init.headers || {}),
      },
      signal: init.signal || AbortSignal.timeout(30 * 1000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Google API ${res.status}: ${data.error?.message || 'request failed'}`);
    return data;
  }

  /** Drive search: an exact-name file of a given mime family (trashed excluded). */
  static async _findFile(ctx, account, name, mimeFamily) {
    const q = `name = '${String(name).replace(/'/g, "\\'")}' and trashed = false and mimeType contains '${mimeFamily}'`;
    const out = await GoogleDocsPlugin._gfetch(ctx, account, `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType)&pageSize=1`);
    return (out.files || [])[0] || null;
  }

  // ---- tool execution (mapped by manifest `action`) ------------------------

  async execute(args, ctx) {
    try {
      switch (args?.action) {
        case 'accounts': return this.accounts(ctx);
        case 'save': return await this.saveDoc(ctx, args);
        case 'record': return await this.recordRow(ctx, args);
        default: return { success: false, error: `unknown action "${args?.action}" (accounts | save | record)` };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /** action 'accounts' — what the agent may address by name. */
  accounts(ctx) {
    const store = GoogleDocsPlugin._readStore(ctx);
    const configured = Boolean(GoogleDocsPlugin._creds(ctx).clientId);
    if (!store.accounts.length) {
      return {
        success: false,
        error: configured
          ? 'no Google account is connected yet — the admin connects one on the Google Documents/Sheets screen'
          : 'Google is not configured yet (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET missing)',
      };
    }
    return {
      success: true,
      message: `connected Google accounts: ${store.accounts.map((a) => a.label).join(', ')}`,
      data: store.accounts.map((a) => ({ name: a.label, email: a.email, id: a.id })),
    };
  }

  /** action 'save' — dated text block on top of a Google Doc. */
  async saveDoc(ctx, args) {
    const account = GoogleDocsPlugin.pick(ctx, args.account);
    if (!account) return { success: false, error: `no Google account answers the name "${args.account || '(default)'}" — see action 'accounts'` };
    const text = String(args.text || '').trim();
    if (!text) return { success: false, error: '"text" is required for action save' };
    const title = String(args.title || '').trim() || 'holai notes';

    let doc = await GoogleDocsPlugin._findFile(ctx, account, title, 'application/vnd.google-apps.document');
    if (!doc) {
      const created = await GoogleDocsPlugin._gfetch(ctx, account, `${DOCS_API}/documents`, { method: 'POST', body: JSON.stringify({ title }) });
      // docs.create returns { documentId }, Drive search returns { id }
      doc = { id: created.documentId || created.id, name: title };
    }
    const block = new Date().toISOString().slice(0, 16).replace('T', ' ') + '\n' + text + '\n\n';
    await GoogleDocsPlugin._gfetch(ctx, account, `${DOCS_API}/documents/${doc.id}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({ requests: [{ insertText: { location: { index: 1 }, text: block } }] }),
    });
    return {
      success: true,
      message: `stored in Google Doc "${title}" (account ${account.label})`,
      data: { account: account.label, document: doc.id, url: `https://docs.google.com/document/d/${doc.id}/edit` },
    };
  }

  /** action 'record' — a data row in a Google Sheet (headers on creation). */
  async recordRow(ctx, args) {
    const account = GoogleDocsPlugin.pick(ctx, args.account);
    if (!account) return { success: false, error: `no Google account answers the name "${args.account || '(default)'}" — see action 'accounts'` };
    const values = args.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      return { success: false, error: '"values" must be an object like { vendor: "shop", total: 12.4 }' };
    }
    const keys = Object.keys(values);
    if (!keys.length) return { success: false, error: '"values" must contain at least one key' };
    const title = String(args.title || '').trim() || 'holai data';

    let sheet = await GoogleDocsPlugin._findFile(ctx, account, title, 'application/vnd.google-apps.spreadsheet');
    const isNew = !sheet;
    if (isNew) {
      const created = await GoogleDocsPlugin._gfetch(ctx, account, `${SHEETS_API}/v4/spreadsheets`, { method: 'POST', body: JSON.stringify({ properties: { title } }) });
      sheet = { spreadsheetId: created.spreadsheetId };
      // key order of the FIRST row defines the columns of the sheet
      await GoogleDocsPlugin._gfetch(ctx, account, `${SHEETS_API}/v4/spreadsheets/${sheet.spreadsheetId}/values/Sheet1!A1:append?valueInputOption=USER_ENTERED`, {
        method: 'POST',
        body: JSON.stringify({ values: [['stored at', ...keys]] }),
      });
    } else {
      // Drive-found files carry `id`, not `spreadsheetId`
      sheet = { spreadsheetId: sheet.id };
    }
    const row = [new Date().toISOString(), ...keys.map((k) => values[k] ?? '')];
    const table = await GoogleDocsPlugin._gfetch(ctx, account, `${SHEETS_API}/v4/spreadsheets/${sheet.spreadsheetId}/values/Sheet1!A1:append?valueInputOption=USER_ENTERED`, {
      method: 'POST',
      body: JSON.stringify({ values: [row] }),
    });
    const out = {
      success: true,
      message: `${isNew ? 'created and stored' : 'stored'} in Google Sheet "${title}" (row ${table.updates?.updatedRange || '?'}, account ${account.label})`,
      data: { account: account.label, sheet: sheet.spreadsheetId, row: row, url: `https://docs.google.com/spreadsheets/d/${sheet.spreadsheetId}/edit` },
    };
    return out;
  }
}

// ---- helpers ----------------------------------------------------------------

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** Small HTML answer for the OAuth return window. */
function gpage(what, hint, ok = false) {
  return `<!doctype html><meta charset="utf-8"><div style="font-family:system-ui;max-width:480px;margin:3rem auto">
    <h2 style="font-weight:600">Google Documents/Sheets</h2><p>${what}</p><p style="opacity:.6">${hint || ''}</p>
    <button onclick="window.close()" style="padding:8px 14px;border-radius:8px;border:1px solid #ccc;cursor:pointer">Close</button></div>
    <script>try { window.opener && window.opener.postMessage({ type: 'holai-oauth-done', ok: ${ok} }, window.location.origin); } catch {}
    setTimeout(() => window.close(), ${ok ? 1200 : 15000});</script>`;
}

module.exports = new GoogleDocsPlugin();
