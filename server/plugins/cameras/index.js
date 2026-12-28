const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

/**
 * Cameras (RTSP) plugin.
 *
 * Uses ONLY the host-provided plugin API — so it works the
 * same for plugins distributed over npm as for the ones bundled with the core:
 *   ctx.publish(type, payload) — to the home event bus (phone push)
 *   ctx.token()                — short-lived machine JWT (worker/ingest auth)
 *   ctx.env / ctx.dataDir      — env store + persistent data dir
 *
 * The admin connects any number of RTSP cameras and storage destinations on
 * the plugin UI page; this module is the source of truth (stored in the
 * central SQLite holai.db) and PUSHES every change to the detection container
 * (server/cameras-worker, compose profile "cameras"). The worker streams its
 * live view and saved clips back through the core as authenticated proxies
 * (the browser only ever talks to the core), and reports detections to the
 * `/ingest` route with a self-minted machine JWT (shared JWT_SECRET).
 *
 * Degrades gracefully: with the worker down everything still configures and
 * the status endpoints explain exactly how to start the container.
 */

const WORKER_TIMEOUT = 8000;

// Google Drive connect runs with the SAME logic as the google_docs plugin:
// the admin presses one Connect button, consents in a popup, and the plugin keeps {label, email, refreshToken} in its own data
// dir. The access token is never stored — the worker refreshes silently.
const OAUTH_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN = 'https://oauth2.googleapis.com/token';
const DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'openid',
  'email',
];

class CamerasPlugin {
  /** Config / Drive state / events live in the CENTRAL SQLite holai.db
   *  (rows `plugin-cameras-*`) — the db is the only persistent state layer.
   *  Pre-registry builds kept JSON files in the data dir: first read imports
   *  the file (when the store is empty) and removes it — so a restore of an
   *  old format-1 backup re-imports its plugin-data payload automatically. */
  static _db(ctx, sub) {
    return ctx.sqlStore(`cameras-${sub}`);
  }

  static _importLegacy(ctx, file, store, key) {
    try {
      const legacy = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, file), 'utf8'));
      if (legacy && typeof legacy === 'object' && Object.keys(legacy).length) {
        store.set(key, legacy);
        fs.rmSync(path.join(ctx.dataDir, file), { force: true });
      }
    } catch { /* no legacy file — fine */ }
  }

  static _readStore(ctx) {
    const store = CamerasPlugin._db(ctx, 'cameras');
    if (store.get('cameras') === undefined) CamerasPlugin._importLegacy(ctx, 'cameras.json', store, 'cameras');
    return store.get('cameras') || { cameras: [], retentionDays: 90, storage: {} };
  }

  static _writeStore(ctx, data) {
    CamerasPlugin._db(ctx, 'cameras').set('cameras', data);
  }

  /** Events metadata (small pointers; media lives in the worker/container). */
  static _readEvents(ctx) {
    const store = CamerasPlugin._db(ctx, 'events');
    if (store.get('events') === undefined) CamerasPlugin._importLegacy(ctx, 'events.json', store, 'events');
    return store.get('events') || { events: [] };
  }

  static _writeEvents(ctx, ev) {
    CamerasPlugin._db(ctx, 'events').set('events', ev);
  }

  /** Dashboard env store first; fall back to process env (compose wiring). */
  static _workerUrl(ctx) {
    const url = ctx.env.CAMERAS_WORKER_URL || process.env.CAMERAS_WORKER_URL || 'http://cameras-worker:8000';
    return String(url).replace(/\/+$/, '');
  }

  /** Google OAuth client — the same GOOGLE_CLIENT_ID/SECRET as google_docs. */
  static _creds(ctx) {
    return {
      clientId: ctx.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '',
      clientSecret: ctx.env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '',
      redirectUri: ctx.env.GOOGLE_REDIRECT_URI || process.env.GOOGLE_REDIRECT_URI || '',
    };
  }

  /** Connected Drive accounts: { accounts: [{id,label,email,tokens,…}] } */
  static _readDriveAccounts(ctx) {
    const store = CamerasPlugin._db(ctx, 'drive');
    if (store.get('accounts') === undefined) CamerasPlugin._importLegacy(ctx, 'drive_accounts.json', store, 'accounts');
    return store.get('accounts') || { accounts: [] };
  }

  static _writeDriveAccounts(ctx, data) {
    CamerasPlugin._db(ctx, 'drive').set('accounts', data);
  }

  /** server start: orphaned pending OAuth files are always stale — the db
   *  is the source of truth and no connect can span a restart */
  warmup(ctx) {
    try { fs.rmSync(path.join(ctx.dataDir, 'drive_oauth_pending.json'), { force: true }); } catch { /* miss or lock */ }
  }

  // pending OAuth state is session-bound: any old file is stale junk —
  // discard it (the source of truth is this request's approval flow)
  static _readPending(ctx) {
    return CamerasPlugin._db(ctx, 'drive').get('pending', {}) || {};
  }

  static _writePending(ctx, pending) {
    CamerasPlugin._db(ctx, 'drive').set('pending', pending);
  }

  /** The ONE shared OAuth redirect every holai Google plugin uses:
   *  /api/v1/oauth/google/callback — register it exactly once. GOOGLE_REDIRECT_URI
   *  is honored only when it IS that shared callback (a value pointing at a
   *  per-plugin alias or anywhere else would trigger Google's mismatch). */
  static _redirectUri(ctx, req) {
    const configured = CamerasPlugin._creds(ctx).redirectUri;
    if (configured) {
      try {
        if (new URL(configured).pathname === '/oauth/google/callback') return configured;
      } catch { /* malformed — use the derived proxy-aware one */ }
    }
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
    return `${proto}://${host}/api/v1/oauth/google/callback`;
  }

  /** Ship the full desired state to the live worker (best effort). Weights
   *  the connected Google account into actual worker credentials (a refresh
   *  token riding the internal localhost channel — as only the core sees
   *  accounts at all, the worker needs SOMETHING it can upload with). */
  static _resolvedStorage(ctx) {
    const store = CamerasPlugin._readStore(ctx);
    const storage = { ...(store.storage || {}) };
    const drive = { ...(storage.drive || {}) };
    if (drive.serviceAccountJson) {
      // legacy service-account paste — still works unchanged
    } else {
      const account = CamerasPlugin._readDriveAccounts(ctx).accounts[0]; // default account
      const creds = CamerasPlugin._creds(ctx);
      if (account?.tokens?.refresh && creds.clientId && creds.clientSecret) {
        Object.assign(drive, {
          mode: 'oauth',
          clientId: creds.clientId,
          clientSecret: creds.clientSecret,
          refreshToken: account.tokens.refresh,
        });
      }
    }
    if (drive.serviceAccountJson || drive.mode === 'oauth' || drive.folderId) storage.drive = drive;
    else delete storage.drive;
    return storage;
  }

  /** Ship the full desired state to the live worker (best effort). */
  static async _pushConfig(ctx) {
    const store = CamerasPlugin._readStore(ctx);
    try {
      const res = await fetch(`${CamerasPlugin._workerUrl(ctx)}/config`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ctx.token()}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          cameras: store.cameras.filter((c) => c.enabled),
          retentionDays: store.retentionDays,
          settings: clipSettings(null, store.settings), // precision + detectionTime
          storage: CamerasPlugin._resolvedStorage(ctx),
        }),
        signal: AbortSignal.timeout(WORKER_TIMEOUT),
      });
      const body = await res.json().catch(() => ({}));
      return { ok: res.ok, applied: Boolean(body.applied), error: body.error || (res.ok ? null : `HTTP ${res.status}`) };
    } catch (err) {
      return { ok: false, error: err.message }; // detector not running yet — fine, next push applies
    }
  }

  /** Probe the worker (health + per-camera running state). */
  static async _health(ctx) {
    try {
      const res = await fetch(`${CamerasPlugin._workerUrl(ctx)}/health`, {
        headers: { authorization: `Bearer ${ctx.token()}` },
        signal: AbortSignal.timeout(WORKER_TIMEOUT),
      });
      const body = await res.json();
      return { reachable: true, ...body };
    } catch (err) {
      return { reachable: false, error: err.message };
    }
  }

  /** Media storage usage from the worker — null = unavailable. */
  static async _usage(ctx) {
    try {
      const res = await fetch(`${CamerasPlugin._workerUrl(ctx)}/usage`, {
        headers: { authorization: `Bearer ${ctx.token()}` },
        signal: AbortSignal.timeout(WORKER_TIMEOUT),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  /** Boot reconcile. The worker keeps its desired state in RAM: after a host
   *  reboot / image rebuild the detector container comes up EMPTY and —
   *  without a push here — detection stays dead until the admin happens to
   *  open the cameras page (the GET /status reconcile below). Warmup pushes
   *  the stored config at core boot, retrying briefly while the worker
   *  container is still starting up itself. */
  warmup(ctx) {
    let tries = 0;
    const push = async () => {
      tries += 1;
      const applied = await CamerasPlugin._pushConfig(ctx); // best effort, never throws
      if (applied.ok) {
        ctx.logger.info('cameras: config pushed to the detector (boot reconcile)');
        return;
      }
      if (tries < 6) {
        this._bootTimer = setTimeout(push, 20 * 1000);
        this._bootTimer.unref?.();
      } else {
        ctx.logger.warn(`cameras: detector unreachable after boot — config applies on the next admin change or status poll (${applied.error})`);
      }
    };
    void push();
    // periodic drift check: a RESTARTED detector container loses its RAM
    // state too — the stored config must re-apply even when nobody opens
    // the cameras page (cheap cadence: a matching worker costs one /health)
    this._reconTimer = setInterval(async () => {
      try {
        const health = await CamerasPlugin._health(ctx);
        if (!health.reachable) return;
        const store = CamerasPlugin._readStore(ctx);
        const want = store.cameras.filter((c) => c.enabled).map((c) => c.id).sort().join(',');
        const have = (health.cameras || []).map((c) => c.id).sort().join(',');
        if (want !== have) {
          await CamerasPlugin._pushConfig(ctx);
          ctx.logger.info('cameras: config re-applied to the detector (drift)');
        }
      } catch { /* best effort */ }
    }, 5 * 60 * 1000);
    this._reconTimer.unref?.();
  }

  routes(ctx) {
    return [
      // overview for the admin page: worker, media + slice of the settings
      { method: 'GET', path: '/status', role: 'user', handler: async (req, res) => {
        const store = CamerasPlugin._readStore(ctx);
        let health = await CamerasPlugin._health(ctx);
        // reconcile: the worker keeps the desired state in RAM — a restarted
        // (rebuilt) detector container comes up empty; the core store is the
        // source of truth, so push again whenever the live list drifts
        if (health.reachable) {
          const want = store.cameras.filter((c) => c.enabled).map((c) => c.id).sort().join(',');
          const have = (health.cameras || []).map((c) => c.id).sort().join(',');
          if (want !== have) {
            await CamerasPlugin._pushConfig(ctx);
            health = await CamerasPlugin._health(ctx);
          }
        }
        const ev = CamerasPlugin._readEvents(ctx);
        const drive = CamerasPlugin._readDriveAccounts(ctx);
        const { clientId } = CamerasPlugin._creds(ctx);
        res.json({
          worker: health,
          // media storage usage — raw bytes, the UI formats GB/percents
          usage: health.reachable ? await CamerasPlugin._usage(ctx) : null,
          retentionDays: store.retentionDays,
          storage: describeStorage(store.storage || {}, drive.accounts),
          driveOauth: {
            configured: Boolean(clientId),
            redirectUri: CamerasPlugin._redirectUri(ctx, req),
            accounts: drive.accounts.map((a) => ({ id: a.id, label: a.label, email: a.email, connectedAt: a.connectedAt })),
          },
          cameras: store.cameras.map((c) => ({ ...c, rtsp: redactRtsp(c.rtsp) })),
          settings: clipSettings(null, store.settings),
          detectionCount: ev.events.length,
        });
      } },

      // retention + storage destinations (admin credentials)
      { method: 'GET', path: '/settings', role: 'admin', handler: (req, res) => {
        const store = CamerasPlugin._readStore(ctx);
        res.json({
          retentionDays: store.retentionDays,
          settings: clipSettings(null, store.settings),
          storage: store.storage || {},
        });
      } },
      { method: 'PUT', path: '/settings', role: 'admin', handler: async (req, res) => {
        const store = CamerasPlugin._readStore(ctx);
        const days = Number(req.body?.retentionDays);
        store.retentionDays = Number.isFinite(days) && days >= 1 ? Math.round(days) : 90;
        store.storage = sanitizeStorage(req.body?.storage || {});
        store.settings = clipSettings(req.body, store.settings); // precision % + min detection time
        CamerasPlugin._writeStore(ctx, store);
        const applied = await CamerasPlugin._pushConfig(ctx);
        res.json({ ok: true, applied, retentionDays: store.retentionDays, settings: store.settings, storage: describeStorage(store.storage || {}) });
      } },

      // incidents from the detector (local buffer): straight into the
      // append-only audit log with the machine identity — append ONLY, the
      // worker cannot read or modify anything
      { method: 'POST', path: '/incident', role: 'user', handler: (req, res) => {
        const text = String(req.body?.text || '').trim().slice(0, 500);
        if (!text) return res.status(400).json({ error: 'incident text required' });
        ctx.audit.append({
          userId: null,
          username: 'cameras-worker',
          role: 'user',
          tool: 'cameras (incident)',
          args: { text },
          success: true,
        });
        res.json({ ok: true });
      } },

      // ---- Google Drive connect (same one-button logic as google_docs) ----

      // the "Connect button": 302 to the Google consent screen (popup)
      { method: 'GET', path: '/oauth/start', role: 'admin', handler: (req, res) => {
        const { clientId } = CamerasPlugin._creds(ctx);
        if (!clientId) {
          return res.status(501).json({
            error: 'Google client id/secret missing — set GOOGLE_CLIENT_ID and '
              + 'GOOGLE_CLIENT_SECRET in the Env variables screen, then reconnect.',
          });
        }
        const label = String(req.query.label || '').trim().slice(0, 40) || 'default';
        // the shared core callback dispatches by the plugin prefix…
        const nonce = `${ctx.plugin || 'cameras'}:${crypto.randomBytes(16).toString('base64url')}`;
        const pending = CamerasPlugin._readPending(ctx);
        pending[nonce] = { label, at: Date.now(), redirect: CamerasPlugin._redirectUri(ctx, req) };
        CamerasPlugin._writePending(ctx, pending);
        const url = new URL(OAUTH_AUTH);
        url.searchParams.set('client_id', clientId);
        url.searchParams.set('redirect_uri', pending[nonce].redirect);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('scope', DRIVE_SCOPES.join(' '));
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

      // disconnect a Drive account → the detector loses that destination
      { method: 'DELETE', path: '/drive/accounts/:account', role: 'admin', handler: async (req, res) => {
        const store = CamerasPlugin._readDriveAccounts(ctx);
        const key = String(req.params.account).toLowerCase();
        const before = store.accounts.length;
        store.accounts = store.accounts.filter((a) => a.id !== req.params.account && a.label.toLowerCase() !== key);
        if (store.accounts.length === before) return res.status(404).json({ error: `account "${req.params.account}" not found` });
        CamerasPlugin._writeDriveAccounts(ctx, store);
        const applied = await CamerasPlugin._pushConfig(ctx);
        res.json({ ok: true, left: store.accounts.length, applied });
      } },

      // camera CRUD → every change is pushed live to the detector
      { method: 'POST', path: '/cameras', role: 'admin', handler: async (req, res) => {
        const name = String(req.body?.name || '').trim().slice(0, 60);
        const rtsp = String(req.body?.rtsp || '').trim();
        if (!name || !/^rtsp:\/\//i.test(rtsp)) {
          return res.status(400).json({ error: 'name and an rtsp:// url are required, like rtsp://user:pass@ip:554/stream1' });
        }
        const store = CamerasPlugin._readStore(ctx);
        if (store.cameras.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
          return res.status(409).json({ error: `a camera named "${name}" already exists` });
        }
        const cam = { id: crypto.randomUUID(), name, rtsp, enabled: req.body?.enabled !== false, excludeLabels: parseExcludeLabels(req.body?.excludeLabels), roi: parseRoi(req.body?.roi) };
        store.cameras.push(cam);
        CamerasPlugin._writeStore(ctx, store);
        const applied = await CamerasPlugin._pushConfig(ctx);
        res.json({ ok: true, applied, camera: { ...cam, rtsp: redactRtsp(cam.rtsp) } });
      } },
      { method: 'PUT', path: '/cameras/:id', role: 'admin', handler: async (req, res) => {
        const store = CamerasPlugin._readStore(ctx);
        const cam = store.cameras.find((c) => c.id === req.params.id);
        if (!cam) return res.status(404).json({ error: 'camera not found' });
        if (req.body?.name) cam.name = String(req.body.name).trim().slice(0, 60);
        if (req.body?.rtsp) {
          if (!/^rtsp:\/\//i.test(String(req.body.rtsp))) return res.status(400).json({ error: 'the url must start with rtsp://' });
          cam.rtsp = String(req.body.rtsp).trim();
        }
        if (typeof req.body?.enabled === 'boolean') cam.enabled = req.body.enabled;
        if (req.body?.excludeLabels !== undefined) cam.excludeLabels = parseExcludeLabels(req.body.excludeLabels);
        if (req.body?.roi !== undefined) cam.roi = parseRoi(req.body.roi); // null clears the polygon
        CamerasPlugin._writeStore(ctx, store);
        const applied = await CamerasPlugin._pushConfig(ctx);
        res.json({ ok: true, applied, camera: { ...cam, rtsp: redactRtsp(cam.rtsp) } });
      } },
      { method: 'DELETE', path: '/cameras/:id', role: 'admin', handler: async (req, res) => {
        const store = CamerasPlugin._readStore(ctx);
        const before = store.cameras.length;
        store.cameras = store.cameras.filter((c) => c.id !== req.params.id);
        if (store.cameras.length === before) return res.status(404).json({ error: 'camera not found' });
        CamerasPlugin._writeStore(ctx, store);
        const applied = await CamerasPlugin._pushConfig(ctx);
        res.json({ ok: true, applied });
      } },

      // detection log (metadata; media stays in the container until retention):
      // newest FIRST, filters by camera id/name and by date, paginated
      // 6 per page (page=1 = newest); returns a paging envelope
      { method: 'GET', path: '/events', role: 'user', handler: (req, res) => {
        const ev = CamerasPlugin._readEvents(ctx);
        const camId = String(req.query.camera || '');
        const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from)) ? new Date(`${req.query.from}T00:00:00Z`).getTime() : null;
        const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to)) ? new Date(`${req.query.to}T23:59:59.999Z`).getTime() : null;
        const filtered = ev.events
          .filter((e) => (!camId || e.camId === camId || e.camera.toLowerCase() === camId.toLowerCase())
            && (from === null || e.ts >= from)
            && (to === null || e.ts <= to))
          .sort((a, b) => b.ts - a.ts); // newest first
        const total = filtered.length;
        const defaultPer = 6;
        const per = Math.min(Math.max(Number(req.query.perPage) || defaultPer, 1), 200);
        const pages = Math.max(1, Math.ceil(total / per));
        const page = Math.min(Math.max(Number(req.query.page) || 1, 1), pages);
        let events = filtered;
        if (req.query.perPage || req.query.page !== undefined || !req.query.limit) {
          events = filtered.slice((page - 1) * per, page * per);
        } else {
          // legacy plain `limit` (the agent tool) — newest N rows at once
          events = filtered.slice(0, Math.min(Number(req.query.limit) || 50, 200));
        }
        res.json({ events, total, page, pages, per });
      } },

      // saved media (clip / snapshot) — proxied upload from the worker volume
      { method: 'GET', path: '/media/:camId/:file', role: 'user', handler: async (req, res) => {
        // unicode-safe: clip names carry the camera name
        const safe = /^[\p{L}\p{N}-]+$/u.test(req.params.camId) && /^[\p{L}\p{N}._-]+$/u.test(req.params.file);
        if (!safe) return res.status(400).json({ error: 'bad media address' });
        // WORKER_TIMEOUT guards only the CONNECT (an 8s signal aborts the
        // fetch with the body — slow client reads truncated the mp4 file)
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), WORKER_TIMEOUT);
        try {
          const up = await fetch(
            `${CamerasPlugin._workerUrl(ctx)}/media/${req.params.camId}/${req.params.file}`,
            { headers: { authorization: `Bearer ${ctx.token()}` }, signal: ac.signal },
          );
          if (!up.ok) { res.status(up.status === 404 ? 404 : 502).json({ error: `media: HTTP ${up.status}` }); return; }
          clearTimeout(timer);
          res.setHeader('content-type', up.headers.get('content-type') || 'application/octet-stream');
          if (up.headers.get('content-length')) res.setHeader('content-length', up.headers.get('content-length'));
          res.setHeader('cache-control', 'private, max-age=3600');
          await pipeTo(res, up); // clips are mp4/webm (seekable via range on small files)
        } catch (err) {
          clearTimeout(timer);
          res.status(502).json({ error: `detection container unreachable: ${err.message}` });
        }
      } },

      // manual media deletion: the admin page selects whole events;
      // the worker deletes the clip + snapshot files from its media volume,
      // this route drops the event rows. 404 from the worker == already
      // purged (retention sweep) — still a success, never a failure.
      { method: 'POST', path: '/media/delete', role: 'admin', handler: async (req, res) => {
        const ids = new Set((Array.isArray(req.body?.events) ? req.body.events : []).map(String).slice(0, 100));
        if (!ids.size) return res.status(400).json({ error: 'no events selected' });
        const ev = CamerasPlugin._readEvents(ctx);
        const keep = [];
        let deleted = 0;
        const failed = [];
        const safeName = /^[\p{L}\p{N}._-]+$/u;
        for (const e of ev.events) {
          if (!ids.has(e.id)) { keep.push(e); continue; }
          for (const name of [e.clip, e.snapshot]) {
            if (!name || !safeName.test(name)) continue;
            try {
              const up = await fetch(
                `${CamerasPlugin._workerUrl(ctx)}/media/${encodeURIComponent(e.camId)}/${encodeURIComponent(name)}`,
                { method: 'DELETE', headers: { authorization: `Bearer ${ctx.token()}` }, signal: AbortSignal.timeout(WORKER_TIMEOUT) },
              );
              if (up.ok || up.status === 404) {
                if (up.ok) deleted += 1;
              } else {
                failed.push(`${name}: HTTP ${up.status}`);
              }
            } catch (err) {
              failed.push(`${name}: ${err.message}`); // worker down — event row is still dropped
            }
          }
        }
        ev.events = keep; // rows for the selected ids are simply not kept
        CamerasPlugin._writeEvents(ctx, ev);
        res.json({ ok: true, deleted, failed });
      } },

      // delete-all: purge the WHOLE detection log — every clip + snapshot
      // still on the media volume goes through the worker in parallel (404
      // == already purged by the retention sweep, a success), then the rows
      // are cleared. The retentionDays sweep itself stays untouched — this
      // only empties what exists today.
      { method: 'POST', path: '/media/delete-all', role: 'admin', handler: async (req, res) => {
        const ev = CamerasPlugin._readEvents(ctx);
        const safeName = /^[\p{L}\p{N}._-]+$/u;
        let deleted = 0;
        const failed = [];
        const jobs = [];
        const seen = new Set();
        for (const e of ev.events) {
          for (const name of [e.clip, e.snapshot]) {
            if (!name || !safeName.test(name) || seen.has(`${e.camId}/${name}`)) continue;
            seen.add(`${e.camId}/${name}`);
            jobs.push(
              fetch(
                `${CamerasPlugin._workerUrl(ctx)}/media/${encodeURIComponent(e.camId)}/${encodeURIComponent(name)}`,
                { method: 'DELETE', headers: { authorization: `Bearer ${ctx.token()}` }, signal: AbortSignal.timeout(WORKER_TIMEOUT) },
              ).then((up) => {
                if (up.ok || up.status === 404) deleted += 1;
                else failed.push(`${name}: HTTP ${up.status}`);
              }).catch((err) => failed.push(`${name}: ${err.message}`)),
            );
          }
        }
        await Promise.allSettled(jobs);
        ev.events = [];
        CamerasPlugin._writeEvents(ctx, ev);
        res.json({ ok: true, deleted, failed });
      } },

      // live RTSP→MJPEG view — proxied stream from the worker
      { method: 'GET', path: '/cameras/:id/stream.mjpg', role: 'user', handler: async (req, res) => {
        if (!/^[a-z0-9-]+$/i.test(req.params.id)) return res.status(400).json({ error: 'bad camera id' });
        // WORKER_TIMEOUT guards only the CONNECT — the stream itself runs
        // until the admin leaves the page (an 8s signal would cut every view)
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), WORKER_TIMEOUT);
        try {
          const up = await fetch(
            `${CamerasPlugin._workerUrl(ctx)}/cam/${req.params.id}/stream.mjpg`,
            { headers: { authorization: `Bearer ${ctx.token()}` }, signal: ac.signal },
          );
          clearTimeout(timer);
          if (!up.ok) { res.status(502).json({ error: `stream: HTTP ${up.status}` }); return; }
          res.setHeader('content-type', 'multipart/x-mixed-replace; boundary=frame');
          req.on('close', () => { try { up.body.cancel(); } catch { /* disconnected */ } });
          await pipeTo(res, up);
        } catch (err) {
          clearTimeout(timer);
          res.status(502).json({ error: `detection container unreachable: ${err.message}` });
        }
      } },

      // one live snapshot (for quick previews without a stream)
      { method: 'GET', path: '/cameras/:id/snap.jpg', role: 'user', handler: async (req, res) => {
        if (!/^[a-z0-9-]+$/i.test(req.params.id)) return res.status(400).json({ error: 'bad camera id' });
        try {
          const up = await fetch(
            `${CamerasPlugin._workerUrl(ctx)}/cam/${req.params.id}/snap.jpg`,
            { headers: { authorization: `Bearer ${ctx.token()}` }, signal: AbortSignal.timeout(WORKER_TIMEOUT) },
          );
          if (!up.ok) { res.status(502).json({ error: `snapshot: HTTP ${up.status}` }); return; }
          res.setHeader('content-type', 'image/jpeg');
          await pipeTo(res, up);
        } catch (err) {
          res.status(502).json({ error: `detection container unreachable: ${err.message}` });
        }
      } },

      // worker → home: a camera went unreachable (RTSP refused for a while)
      // or came back — ONE push per transition, the worker debounces
      { method: 'POST', path: '/camera-status', role: 'user', handler: (req, res) => {
        const store = CamerasPlugin._readStore(ctx);
        const cam = store.cameras.find((c) => c.id === req.body?.camId);
        if (!cam) return res.status(404).json({ error: 'unknown camera id (re-push the config?)' });
        const back = req.body?.state === 'online';
        ctx.publish('notify', {
          by: 'camera',
          priority: 'moderate',
          title: `Camera ${cam.name}`,
          body: back ? 'back online' : 'offline — the RTSP stream is unreachable',
        });
        // the dedicated bus event — scenarios can bind a trigger to it
        ctx.publish('cameras.status', { camera: cam.name, camId: cam.id, online: back });
        ctx.audit.append({
          userId: null,
          username: 'cameras-worker',
          role: 'user',
          tool: `cameras (${back ? 'back online' : 'offline'})`,
          args: { camera: cam.name },
          success: true,
        });
        res.json({ ok: true });
      } },

      // worker → home: new detection (self-minted machine JWT)
      { method: 'POST', path: '/ingest', role: 'user', handler: (req, res) => {
        const body = req.body || {};
        const store = CamerasPlugin._readStore(ctx);
        const cam = store.cameras.find((c) => c.id === body.camId) || null;
        if (!cam) return res.status(404).json({ error: 'unknown camera id (re-push the config?)' });
        const ev = CamerasPlugin._readEvents(ctx);
        const event = {
          id: crypto.randomUUID(),
          camId: cam.id,
          camera: cam.name,
          ts: Number(body.ts) || Date.now(),
          objects: Array.isArray(body.objects) ? body.objects.slice(0, 8).map((o) => ({
            label: String(o.label || '?').slice(0, 24),
            score: Number(o.score) || 0,
          })) : [],
          clip: typeof body.clip === 'string' ? path.basename(body.clip) : null,
          snapshot: typeof body.snapshot === 'string' ? path.basename(body.snapshot) : null,
          stored: Array.isArray(body.stored) ? body.stored.slice(0, 6) : [],
        };
        ev.events.unshift(event);
        ev.events.splice(500); // metadata only — cap the log
        CamerasPlugin._writeEvents(ctx, ev);

        const labels = [...new Set(event.objects.map((o) => o.label))].join(', ') || 'movement';
        // moderate floor: a person on camera is the documented moderate case —
        // the phone shows it as a notification, matching rules can raise it
        ctx.publish('notify', { by: 'camera', priority: 'moderate', title: `Camera ${cam.name}`, body: `${labels} detected` });
        // the dedicated detection event on the bus — scenarios bind their
        // event triggers to this (e.g. person detection → light when home)
        ctx.publish('cameras.detect', {
          camera: cam.name,
          camId: cam.id,
          labels,
          objects: event.objects,
          clip: event.clip,
          snapshot: event.snapshot,
          ts: event.ts,
        });
        res.json({ ok: true });
      } },

      // honest answer about the "manage own container" part
      { method: 'GET', path: '/container', role: 'admin', handler: async (req, res) => {
        const health = await CamerasPlugin._health(ctx);
        res.json({
          worker: health,
          howToStart: 'docker compose --profile cameras up -d --build',
          note: 'the core builds/starts its own container only via this compose profile '
            + '(a container cannot ship docker-in-docker for its home); config changes BELOW '
            + 'that are applied live with no restart.',
        });
      } },
    ];
  }

  // ---- OAuth2 plumbing -----------------------------------------------------

  /** Google return handler — serves BOTH the per-plugin alias route and the
   *  unified core callback (/api/v1/oauth/google/callback, dispatched by the
   *  `${plugin}:` prefixed state nonce). Exchange + identity + account store. */
  async oauthCallback(ctx, req, res) {
    const { clientId, clientSecret } = CamerasPlugin._creds(ctx);
    if (req.query.error || !req.query.code || !req.query.state) {
      return res.status(400).type('html').send(camPage(
        `Google denied the connect (${esc(String(req.query.error || 'no code in the answer'))}).`,
        'Retry the Connect button.'));
    }
    const pending = CamerasPlugin._readPending(ctx);
    const job = pending[String(req.query.state)];
    if (!job || Date.now() - job.at > 15 * 60 * 1000) {
      delete pending[String(req.query.state)];
      CamerasPlugin._writePending(ctx, pending);
      return res.status(400).type('html').send(camPage('The login attempt expired.', 'Press Connect and try again.'));
    }

    let tokens;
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
      const body = await r.json();
      if (!r.ok || !body.access_token) throw new Error(body.error_description || `HTTP ${r.status}`);
      tokens = body;
    } catch (err) {
      return res.status(502).type('html').send(camPage(`Token exchange failed: ${esc(err.message)}`, 'Check the client id/secret and the redirect URI.'));
    }

    // email comes from the id_token payload (no extra API call)
    let email = '';
    try {
      const payload = JSON.parse(Buffer.from(String(tokens.id_token), 'base64url').toString('utf8'));
      email = String(payload.email || '');
    } catch { /* keep the label only */ }
    if (!tokens.refresh_token) {
      return res.status(400).type('html').send(camPage(
        'Google did not provide a refresh token.',
        'Connect again and make sure the consent screen is fully accepted.'));
    }

    const store = CamerasPlugin._readDriveAccounts(ctx);
    const label = job.label || email || 'google';
    // same label/email → replace the tokens of THAT account (re-connect)
    const existing = store.accounts.find((a) => a.label.toLowerCase() === label.toLowerCase() || (email && a.email === email));
    const account = existing || { id: crypto.randomUUID(), label };
    account.label = label;
    account.email = email || account.email || '';
    account.tokens = {
      refresh: tokens.refresh_token,
      scope: tokens.scope || DRIVE_SCOPES.join(' '),
    };
    account.connectedAt = new Date().toISOString();
    if (!existing) store.accounts.push(account);
    CamerasPlugin._writeDriveAccounts(ctx, store);
    delete pending[String(req.query.state)];
    CamerasPlugin._writePending(ctx, pending);
    void CamerasPlugin._pushConfig(ctx); // best effort — apply to a live detector
    res.type('html').send(camPage(
      `Connected ${esc(account.label)}${account.email ? ` (${esc(account.email)})` : ''}.`,
      'You can close this window.', true));
  }

  // ---- agent tool (one tool: `cameras`, manifest `action` switch) -----------

  async execute(args, ctx) {
    try {
      switch (args?.action) {
        case 'list': return await this.list(ctx);
        case 'events': return await this.events(ctx, args);
        default: return { success: false, error: `unknown action "${args?.action}" (list | events)` };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async list(ctx) {
    const store = CamerasPlugin._readStore(ctx);
    const health = await CamerasPlugin._health(ctx);
    if (!store.cameras.length) {
      return { success: false, error: 'no cameras are connected yet — the admin adds them on the Cameras (RTSP) screen' };
    }
    return {
      success: true,
      message: health.reachable
        ? `cameras: ${store.cameras.map((c) => c.name).join(', ')} (detector running, ${health.model || 'default model'})`
        : `cameras: ${store.cameras.map((c) => c.name).join(', ')} — but the detection container is NOT running (docker compose --profile cameras up -d)`,
      data: {
        worker: health.reachable ? { model: health.model || null, cameras: health.cameras || [] } : { running: false },
        cameras: store.cameras.map((c) => ({ id: c.id, name: c.name, enabled: c.enabled })),
      },
    };
  }

  async events(ctx, args) {
    const ev = CamerasPlugin._readEvents(ctx);
    const filter = String(args?.camera || '').toLowerCase();
    let list = ev.events;
    if (filter) {
      list = list.filter((e) => e.camera.toLowerCase().includes(filter) || e.camId === filter);
    }
    list = list.slice(0, Math.min(Number(args?.limit) || 10, 50));
    if (!list.length) {
      return {
        success: false,
        error: filter
          ? `no detections for "${args.camera}" yet`
          : 'no detections recorded yet (detector running?)',
      };
    }
    const top = list[0];
    return {
      success: true,
      message: `newest detection: ${new Date(top.ts).toLocaleString()} — ${top.camera}: `
        + (top.objects.map((o) => o.label).join(', ') || 'movement'),
      data: {
        events: list.map((e) => ({
          camera: e.camera, at: new Date(e.ts).toISOString(),
          objects: e.objects.map((o) => `${o.label} (${Math.round(o.score * 100)}%)`),
          clip: e.clip ? `/api/v1/plugins/cameras/media/${e.camId}/${e.clip}` : null,
          snapshot: e.snapshot ? `/api/v1/plugins/cameras/media/${e.camId}/${e.snapshot}` : null,
          stored: e.stored,
        })),
      },
    };
  }
}

// ---- helpers ------------------------------------------------------------------

/** rtsp://user:pass@host/path → rtsp://user:***@host/path (never send creds back to the UI). */
function redactRtsp(url) {
  return String(url).replace(/(\/\/[^:/@]+:)[^@]+(@)/, '$1***$2');
}

function describeStorage(s, driveAccounts = []) {
  const oauthAccount = driveAccounts[0]
    ? { label: driveAccounts[0].label, email: driveAccounts[0].email || null }
    : null; // the first connected account is the upload destination
  return {
    drive: {
      configured: Boolean(driveAccounts[0] || ((s.drive?.serviceAccountJson && (s.drive?.folderId || s.drive?.folderName)))),
      folderId: s.drive?.folderId || null,
      folderName: s.drive?.folderName || null,
      account: oauthAccount,
    },
    ftp: { configured: Boolean(s.ftp?.host && s.ftp?.user), host: s.ftp?.host || null, dir: s.ftp?.dir || null },
    s3: {
      configured: Boolean(s.s3?.bucket && s.s3?.accessKey && s.s3?.secretKey),
      bucket: s.s3?.bucket || null, endpoint: s.s3?.endpoint || null,
    },
  };
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** Pipes a fetched worker body into res and resolves ONLY when the transfer
 *  is over — a plain `pipe(res)` resolves immediately, so the route wrapper
 *  (which 404s when the handler returns without headers sent) would write
 *  its no-response error over the still-running MJPEG stream. */
function pipeTo(res, up) {
  return new Promise((done) => {
    Readable.fromWeb(up.body).pipe(res);
    res.on('close', done);
    res.on('error', done);
  });
}

/** Small HTML answer for the OAuth return window (same dance). */
function camPage(what, hint, ok = false) {
  return `<!doctype html><meta charset="utf-8"><div style="font-family:system-ui;max-width:480px;margin:3rem auto">
    <h2 style="font-weight:600">Cameras — Google Drive</h2><p>${what}</p><p style="opacity:.6">${hint || ''}</p>
    <button onclick="window.close()" style="padding:8px 14px;border-radius:8px;border:1px solid #ccc;cursor:pointer">Close</button></div>
    <script>try { window.opener && window.opener.postMessage({ type: 'holai-oauth-done', ok: ${ok} }, window.location.origin); } catch {}
    setTimeout(() => window.close(), ${ok ? 1200 : 15000});</script>`;
}

/** Keep only known shape/limits — storage credentials ride inside the pushed config. */
function sanitizeStorage(s) {
  const str = (v, max) => { const t = String(v ?? '').trim().slice(0, max); return t || undefined; };
  const out = {};
  if (s.drive) out.drive = {
    folderId: str(s.drive.folderId, 80),
    folderName: str(s.drive.folderName, 80), // clips folder (created when missing)
    serviceAccountJson: str(s.drive.serviceAccountJson, 12000) || undefined,
  };
  if (s.ftp) out.ftp = { host: str(s.ftp.host, 120), user: str(s.ftp.user, 80), password: str(s.ftp.password, 200) || undefined, dir: str(s.ftp.dir, 200) || undefined };
  if (s.s3) out.s3 = {
    endpoint: str(s.s3.endpoint, 200) || undefined, region: str(s.s3.region, 40) || undefined,
    bucket: str(s.s3.bucket, 120), accessKey: str(s.s3.accessKey, 120), secretKey: str(s.s3.secretKey, 200),
    prefix: str(s.s3.prefix, 80), // s3 "folder" (key prefix)
  };
  return out;
}

function clipSettings(req, current = {}) {
  const clamp = (n, lo, hi, def) => (Number.isFinite(Number(n)) ? Math.min(hi, Math.max(lo, Number(n))) : def);
  // detector weights: yolov8n = fast (default), yolov8s = more accurate,
  // roughly twice the inference cost — the worker reloads its streams on a
  // switch (first use downloads the weights)
  const MODEL_SET = ['yolov8n.pt', 'yolov8s.pt'];
  const model = MODEL_SET.includes(req?.model)
    ? req.model
    : (MODEL_SET.includes(current.model) ? current.model : 'yolov8n.pt');
  return {
    precision: clamp(req?.precision, 0, 100, current.precision ?? 25),
    detectionTime: clamp(req?.detectionTime, 0, 120, current.detectionTime ?? 0),
    // min object size (box area, % of the frame): smaller detections are
    // ignored at all — falling snow, insects; 0 disables the gate
    minArea: clamp(req?.minArea, 0, 50, current.minArea ?? 0.3),
    // only MOVING objects trigger: a parked car is furniture, not a visit
    ignoreStatic: req?.ignoreStatic !== undefined ? Boolean(req.ignoreStatic) : (current.ignoreStatic !== false),
    // persistence gate (sec): a track id must live this long before an event
    // may open — snow flakes pass the motion gate but their ids die young
    persist: clamp(req?.persist, 0, 30, current.persist ?? 0),
    // failed uploads stay local and retry when the storage is back
    bufferLocal: req?.bufferLocal !== undefined ? Boolean(req.bufferLocal) : (current.bufferLocal !== false),
    model,
  };
}

/** Per-camera discard list: detections with these labels are NOT stored. */
function parseExcludeLabels(v) {
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[,;\n]/);
  return [...new Set(list.map((s) => String(s).trim().toLowerCase().slice(0, 24)).filter(Boolean))].slice(0, 12);
}

/** ROI polygon, normalized [x,y] points (3..64) — detections with the box
 *  center OUTSIDE the polygon are ignored by the worker. null = no ROI
 *  (the whole frame is watched). */
function parseRoi(v) {
  if (!Array.isArray(v)) return null;
  const pts = v
    .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [Math.min(1, Math.max(0, Number(p[0]))), Math.min(1, Math.max(0, Number(p[1])))])
    .slice(0, 64);
  return pts.length >= 3 ? pts : null;
}

module.exports = new CamerasPlugin();
