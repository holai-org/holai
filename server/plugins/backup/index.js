const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { writeZip, readZip } = require('./lib/zip');

/**
 * Backup (disaster recovery) plugin.
 *
 * Packs ONE zip — a consistent holai.db snapshot plus every plugin's
 * persistent data dir — on a schedule (after every settings change / daily /
 * weekly, keeping the last N), stores local copies and uploads to Google
 * Drive (default), FTP and S3. Restore: upload a zip on the plugin page and
 * confirm the wipe — the db is staged (`holai.db.pending`, consumed by the
 * core before its next start) and plugin data dirs are swapped in, so the
 * restored home comes up with the restart; an automatic safety copy makes
 * every apply reversible with one press.
 *
 * Uses only the host plugin API (ctx.snapshot/ctx.dbPath for the database,
 * ctx.dataDir, ctx.sqlStore, ctx.publish, ctx.audit …) — no npm deps.
 */

const OAUTH_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN = 'https://oauth2.googleapis.com/token';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive', 'openid', 'email'];

const SCHEDULES = ['off', 'change', 'daily', 'weekly'];
const DEFAULTS = {
  schedule: 'daily',
  retain: 3,
  includeData: true, // pack the declared plugin data dirs (e.g. the obsidian vault)
  storage: { drive: { folderName: 'holai backups' }, ftp: {}, s3: {} },
};
const MAX_UPLOAD = 250 * 1024 * 1024; // staged zip cap
const NAME_PREFIX = 'holai-backup-';

/** survives a module re-require (plugin reload): the previous timer dies */
const WARMUP = { timer: null };

class BackupPlugin {
  constructor() {
    this.store = null; // sqlStore('data') — cached per instance
    this.busy = null;  // one backup/restore at a time
  }

  _init(ctx) {
    if (!this.store) this.store = ctx.sqlStore('data');
    // drive OAuth state lives in the central db (row `plugin-backup-drive`);
    // pre-registry builds kept JSON files in the data dir — first access
    // imports them once and removes the files
    if (this.store.get('driveMigrated') !== true) {
      this._migrateLegacyJson(ctx, 'drive_accounts.json', 'accounts', true);
      this._migrateLegacyJson(ctx, 'drive_oauth_pending.json', 'pending', false);
      this.store.set('driveMigrated', true);
    }
    // orphaned pending OAuth files are always stale — the db is the source
    // of truth and no connect can span a restart
    fs.rmSync(path.join(ctx.dataDir, 'drive_oauth_pending.json'), { force: true });
    return this.store;
  }

  /** import one legacy data-dir JSON into the db store, then drop the file */
  _migrateLegacyJson(ctx, file, key, dropWhenEmpty) {
    try {
      const legacy = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, file), 'utf8'));
      if (legacy && typeof legacy === 'object' && (!dropWhenEmpty || (legacy.accounts || []).length)) {
        this.store.set(key, legacy);
      }
      fs.rmSync(path.join(ctx.dataDir, file), { force: true });
    } catch { /* no legacy file — fine */ }
  }

  cfg() {
    const saved = this.store.get('cfg', {});
    return {
      schedule: SCHEDULES.includes(saved.schedule) ? saved.schedule : DEFAULTS.schedule,
      retain: Math.min(10, Math.max(1, Number(saved.retain) || DEFAULTS.retain)),
      includeData: saved.includeData !== false,
      storage: {
        drive: { folderName: 'holai backups', ...(saved.storage?.drive || {}) },
        ftp: { ...(saved.storage?.ftp || {}) },
        s3: { ...(saved.storage?.s3 || {}) },
      },
      fp: saved.fp || null,
      lastBackup: saved.lastBackup || null,
    };
  }

  saveCfg(patch = {}) {
    const next = { ...this.cfg(), ...patch };
    next.storage = { ...this.cfg().storage, ...(patch.storage || {}) };
    this.store.set('cfg', next);
    return next;
  }

  // ---- paths -----------------------------------------------------------------

  _backupsDir(ctx) { return path.join(ctx.dataDir, 'backups'); }
  _safetyZip(ctx) { return path.join(ctx.dataDir, 'safety', 'safety.zip'); }

  /** mtime/size fingerprint of the live db (+ WAL sidecars) — the
   *  'change' schedule detector: every settings write touches these. */
  _fingerprint(ctx) {
    return [ctx.dbPath, `${ctx.dbPath}-wal`, `${ctx.dbPath}-shm`]
      .map((f) => {
        try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; }
      }).join('|');
  }

  _stamp(d = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  // ---- zip building ------------------------------------------------------------

  /** manifest.json + db/holai.db + files/<plugin>/… for every plugin whose
   *  manifest declares backup.include dirs (relative to its data dir). */
  async _collectEntries(ctx) {
    const snap = path.join(ctx.dataDir, 'tmp', `snap-${process.pid}-${crypto.randomBytes(4).toString('hex')}.db`);
    fs.mkdirSync(path.dirname(snap), { recursive: true });
    await ctx.snapshot(snap);
    const dbData = fs.readFileSync(snap);
    fs.rmSync(snap, { force: true });

    // format 2 carried db + manifest only: ALL plugin state lives in the
    // central db (`ctx.sqlStore` rows). format 3 adds the folders a plugin
    // DECLARES for backup (manifest.backup.include, e.g. the obsidian
    // vault's md files — user-editable files that live only in the fs) —
    // opt-out via the "back up plugin data" checkbox (on by default).
    // Binary media deliberately stays out (camera clips have their own
    // volume); .git and node_modules are never packed.
    const entries = [
      { name: 'manifest.json', data: null }, // placeholder — filled below
      { name: 'db/holai.db', data: dbData },
    ];
    const OVER = { file: 12 * 1024 * 1024, total: 192 * 1024 * 1024 };
    const extras = [];
    const includeData = this.store ? this.cfg().includeData !== false : true;
    for (const [plugin, info] of Object.entries(includeData ? (ctx.plugins?.() || {}) : {})) {
      const include = Array.isArray(info.manifest?.backup?.include)
        ? info.manifest.backup.include.filter((d) => typeof d === 'string' && d && !d.includes('..'))
        : [];
      if (!include.length) continue;
      const packed = [];
      const skipped = { large: 0, missing: 0 };
      for (const dir of include) {
        const root = path.join(info.dataDir, dir);
        if (!fs.existsSync(root)) { skipped.missing++; continue; }
        packed.push(dir);
        const out = this._walkExtras(root, '', entries, `files/${plugin}/${dir}`, OVER);
        skipped.large += out.skippedLarge;
      }
      extras.push({ plugin, dirs: packed, skipped });
    }
    const plugins = Object.keys(ctx.plugins?.() || {}).filter((p) => p !== 'backup');
    const manifest = {
      app: 'holai',
      kind: 'backup',
      format: 3,
      createdAt: new Date().toISOString(),
      dbBytes: dbData.length,
      plugins,
      extras: extras.filter((e) => e.dirs.length),
    };
    entries[0] = { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) };
    return { entries, manifest };
  }

  /** push every file below root into entries under prefix (files/<plugin>/
   *  …); returns how many bytes went in — files over the per-file cap (and
   *  anything past the per-backup total) are skipped, one attachment must
   *  never block the whole backup. */
  _walkExtras(root, rel, entries, prefix, OVER) {
    let bytes = 0;
    let skippedLarge = 0;
    let full = rel ? path.join(root, rel) : root;
    let names = [];
    try { names = fs.readdirSync(full, { withFileTypes: true }); } catch { return { bytes, skippedLarge }; }
    for (const name of names) {
      if (bytes > OVER.total) break;
      const sub = rel ? `${rel}/${name.name}` : name.name;
      if (name.isDirectory()) {
        if (['.git', 'node_modules', '.trash'].includes(name.name)) continue;
        const out = this._walkExtras(root, sub, entries, prefix, OVER);
        bytes += out.bytes;
        skippedLarge += out.skippedLarge;
      } else if (name.isFile()) {
        try {
          const data = fs.readFileSync(path.join(root, sub));
          if (data.length > OVER.file) { skippedLarge++; continue; }
          if (bytes + data.length > OVER.total) break;
          entries.push({ name: `${prefix}/${sub}`, data });
          bytes += data.length;
        } catch { /* unreadable single file — skip */ }
      }
    }
    return { bytes, skippedLarge };
  }

  async runBackup(ctx, kind = 'manual') {
    if (this.busy) throw new Error('another backup/restore is already running');
    this.busy = { since: Date.now() };
    try {
      const cfg = this.cfg();
      const fpNow = this._fingerprint(ctx);
      const name = `${NAME_PREFIX}${this._stamp()}.zip`;
      fs.mkdirSync(this._backupsDir(ctx), { recursive: true });

      const { entries } = await this._collectEntries(ctx);
      const zip = writeZip(entries);
      fs.writeFileSync(path.join(this._backupsDir(ctx), name), zip);

      // every configured destination is independent insurance — try all
      const cfgNow = this.cfg();
      const destinations = {};
      if (this._driveConfigured(ctx, cfgNow)) destinations.drive = this._uploadDrive(ctx, cfgNow.storage.drive, name, zip);
      if (cfgNow.storage.ftp.host && cfgNow.storage.ftp.user) destinations.ftp = this._uploadFtp(ctx, cfgNow.storage.ftp, name, zip);
      if (cfgNow.storage.s3.bucket && cfgNow.storage.s3.accessKey && cfgNow.storage.s3.secretKey) destinations.s3 = this._uploadS3(ctx, cfgNow.storage.s3, name, zip);
      const results = await Promise.all(Object.entries(destinations).map(async ([key, p]) => {
        try {
          const out = await p;
          return [key, { ok: true, ...(out || {}) }];
        } catch (err) {
          return [key, { ok: false, error: err.message }];
        }
      }));
      const destinationsResult = Object.fromEntries(results);

      await this._trim(ctx, cfgNow); // keep `retain` here AND in every destination

      const history = this.store.get('history', []);
      history.unshift({ name, ts: Date.now(), size: zip.length, destinations: destinationsResult });
      history.splice(50);
      this.store.set('history', history);
      this.saveCfg({
        fp: fpNow,
        lastBackup: { at: Date.now(), name, size: zip.length, kind, destinations: destinationsResult },
      });
      ctx.publish('notify', {
        by: 'backup',
        title: 'Backup ready',
        body: `${name} (${Math.round(zip.length / 1024)} KB)${kind === 'scheduled' ? ' — scheduled' : ''}`,
      });
      return { ok: true, name, size: zip.length, destinations: destinationsResult };
    } finally {
      this.busy = null;
    }
  }

  /** keep the last N zips locally and in every destination folder. */
  async _trim(ctx, cfg) {
    const local = fs.existsSync(this._backupsDir(ctx))
      ? fs.readdirSync(this._backupsDir(ctx)).filter((f) => f.startsWith(NAME_PREFIX) && f.endsWith('.zip')).sort().reverse()
      : [];
    const cloudOld = local.slice(cfg.retain);
    for (const name of local.slice(cfg.retain)) {
      try { fs.unlinkSync(path.join(this._backupsDir(ctx), name)); } catch { /* gone */ }
    }
    if (this._driveConfigured(ctx, cfg)) {
      await this._driveTrim(ctx, cfg.storage.drive, cfg.retain, cloudOld).catch(() => {});
    }
    if (cfg.storage.ftp.host && cfg.storage.ftp.user) {
      await this._ftpTrim(ctx, cfg.storage.ftp, cfg.retain, cloudOld).catch(() => {});
    }
    if (cfg.storage.s3.bucket && cfg.storage.s3.accessKey && cfg.storage.s3.secretKey) {
      await this._s3Trim(ctx, cfg.storage.s3, cfg.retain, cloudOld).catch(() => {});
    }
    return { local: local.length };
  }

  _driveConfigured(ctx, cfg) {
    return Boolean(this._readDriveAccounts(ctx).accounts[0] || cfg.storage.drive.serviceAccountJson);
  }

  // ---- Google Drive ------------------------------------------------------------

  // drive OAuth state: central db rows (`plugin-backup-drive`), read via the
  // same {accounts} / pending shapes as the old JSON files did

  _readDriveAccounts(ctx) {
    return this.store.get('accounts', { accounts: [] }) || { accounts: [] };
  }

  _writeDriveAccounts(ctx, store) {
    this.store.set('accounts', store);
  }

  _readPending(ctx) {
    // pending OAuth state is session-bound: any old file is stale junk —
    // discard it once the db store takes over (first read)
    const file = path.join(ctx.dataDir, 'drive_oauth_pending.json');
    if (this.store.get('pending') === undefined && fs.existsSync(file)) {
      try { fs.rmSync(file, { force: true }); } catch { /* vanish or not */ }
    }
    return this.store.get('pending', {}) || {};
  }

  _writePending(ctx, pending) {
    this.store.set('pending', pending);
  }

  _creds(ctx) {
    return {
      clientId: ctx.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '',
      clientSecret: ctx.env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '',
      redirectUri: ctx.env.GOOGLE_REDIRECT_URI || process.env.GOOGLE_REDIRECT_URI || '',
    };
  }

  /** fetch with the real network reason attached: Node's "fetch failed"
   *  hides the cause (timeout, DNS, reset…) which made backup errors
   *  impossible to diagnose — surface e.cause's code/message instead. */
  async _fetch(url, init) {
    try {
      return await fetch(url, init);
    } catch (e) {
      const c = e.cause;
      const why = c ? `${c.code || c.message || c}` : e.message || 'network error';
      throw new Error(why === 'fetch failed' ? 'fetch failed (no detail from the network layer)' : `fetch failed: ${why}`);
    }
  }

  /** The ONE shared OAuth redirect every holai Google plugin uses:
   *  /api/v1/oauth/google/callback — registered exactly once. */
  _redirectUri(ctx, req) {
    const configured = this._creds(ctx).redirectUri;
    if (configured) {
      try {
        if (new URL(configured).pathname === '/oauth/google/callback') return configured;
      } catch { /* malformed — derive the proxy-aware one */ }
    }
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
    return `${proto}://${host}/api/v1/oauth/google/callback`;
  }

  async _driveToken(ctx, account) {
    const { clientId, clientSecret } = this._creds(ctx);
    if (!clientId || !clientSecret) throw new Error('Google client id/secret are not configured on the server');
    if (!account?.tokens?.refresh) throw new Error('the connected account has no refresh token — press the Connect button again');
    if (account.tokens.expiresAt > Date.now()) return account.tokens.access;
    const res = await this._fetch(OAUTH_TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId, client_secret: clientSecret,
        grant_type: 'refresh_token', refresh_token: account.tokens.refresh,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw new Error(`Google token refresh failed: ${data.error || res.status}`);
    account.tokens.access = data.access_token;
    account.tokens.expiresAt = Date.now() + (data.expires_in || 3600) * 1000 - 30000;
    const store = this._readDriveAccounts(ctx);
    const saved = store.accounts.find((a) => a.id === account.id);
    if (saved) saved.tokens = { ...saved.tokens, access: account.tokens.access, expiresAt: account.tokens.expiresAt };
    this._writeDriveAccounts(ctx, store);
    return account.tokens.access;
  }

  async _driveJson(ctx, account, url, init = {}) {
    const token = await this._driveToken(ctx, account);
    const res = await this._fetch(url, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init.headers || {}) },
      signal: init.signal || AbortSignal.timeout(120 * 1000),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(`Google API ${res.status}: ${data.error?.message || 'request failed'}`);
    }
    if (res.status === 204) return {};
    return await res.json().catch(() => ({}));
  }

  async _driveFolder(ctx, driveCfg) {
    const account = this._readDriveAccounts(ctx).accounts[0];
    if (!account) throw new Error('no Google Drive account is connected');
    const q = `trashed = false and mimeType = 'application/vnd.google-apps.folder' and name = '${String(driveCfg.folderName).replace(/'/g, "\\'")}'`;
    const found = await this._driveJson(ctx, account, `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=5`);
    if (found.files?.length) return { account, id: found.files[0].id };
    const created = await this._driveJson(ctx, account, `${DRIVE_API}/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: driveCfg.folderName, mimeType: 'application/vnd.google-apps.folder' }),
    });
    return { account, id: created.id };
  }

  async _uploadDrive(ctx, driveCfg, name, zip) {
    const { account, id } = await this._driveFolder(ctx, driveCfg);
    const boundary = `backupzip-${crypto.randomBytes(12).toString('hex')}`;
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n`
        + `${JSON.stringify({ name, parents: [id] })}\r\n`
        + `--${boundary}\r\ncontent-type: application/zip\r\n\r\n`,
      ),
      zip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const data = await this._driveJson(ctx, account, `${DRIVE_UPLOAD}?uploadType=multipart&supportsAllDrives=true`, {
      method: 'POST',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body,
    });
    return { id: data.id, account: account.email || account.label };
  }

  async _driveTrim(ctx, driveCfg, keep, cloudOld) {
    const { account, id } = await this._driveFolder(ctx, driveCfg);
    const q = `trashed = false and '${id}' in parents and name contains '${NAME_PREFIX}'`;
    const list = await this._driveJson(ctx, account, `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=200`);
    const names = (list.files || []).sort((a, b) => (a.name > b.name ? -1 : 1)); // stamp names sort chronologically
    const old = new Set(cloudOld);
    for (const [i, f] of names.entries()) {
      if (i >= keep || old.has(f.name)) {
        await this._driveJson(ctx, account, `${DRIVE_API}/files/${f.id}`, { method: 'DELETE' });
      }
    }
  }

  // ---- FTP (minimal passive-mode client over plain TCP, no FTPS) -----------------

  async _uploadFtp(ctx, ftpCfg, name, zip) {
    await withFtp(ftpCfg, async (ftp) => {
      await ftp.login(ftpCfg);
      await ftp.cwd(saveDir(ftpCfg));
      await ftp.stor(name, zip);
    });
    return { host: ftpCfg.host };
  }

  async _ftpTrim(ctx, ftpCfg, keep, cloudOld) {
    await withFtp(ftpCfg, async (ftp) => {
      await ftp.login(ftpCfg);
      await ftp.cwd(saveDir(ftpCfg));
      const names = await ftp.nlst();
      const backups = names.filter((n) => n.startsWith(NAME_PREFIX) && n.endsWith('.zip')).sort().reverse();
      const old = new Set(cloudOld);
      for (const [i, n] of backups.entries()) {
        if (i >= keep || old.has(n)) await ftp.dele(n).catch(() => {});
      }
    });
  }

  // ---- S3 (signature V4, path-style — AWS and any S3-compatible store) -----------

  _s3Url(cfg, key, query = {}) {
    const endpoint = (cfg.endpoint || 'https://s3.amazonaws.com').replace(/\/+$/, '');
    const prefix = cfg.prefix ? `${String(cfg.prefix).replace(/^\/+|\/+$/g, '')}/` : '';
    const url = new URL(`${endpoint}/${cfg.bucket}/${prefix}${key}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    return url;
  }

  /** AWS signature V4 for PUT/GET/DELETE with known payload (or ''), path-style. */
  _s3Headers(cfg, method, url, payload) {
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''); // YYYYMMDDTHHMMSSZ
    const date = amzDate.slice(0, 8);
    const region = cfg.region || 'us-east-1';
    const payloadHash = crypto.createHash('sha256').update(payload || '').digest('hex');
    // query keys sorted lexicographically (becomes the canonical query)
    const canonicalQuery = [...url.searchParams.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
    const canonical = [
      method,
      url.pathname,
      canonicalQuery,
      `host:${url.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`,
      'host;x-amz-content-sha256;x-amz-date',
      payloadHash,
    ].join('\n');
    const scope = `${date}/${region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      crypto.createHash('sha256').update(canonical).digest('hex'),
    ].join('\n');
    const kDate = hmac(`AWS4${cfg.secretKey}`, date);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
    return {
      // Host is set by fetch itself (and matches url.host used in the signature)
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}`,
    };
  }

  async _s3Fetch(cfg, method, key, payload, query = {}) {
    const url = this._s3Url(cfg, key, query);
    const res = await this._fetch(url, {
      method,
      headers: { ...this._s3Headers(cfg, method, url, payload), ...(method === 'PUT' ? { 'content-type': 'application/zip' } : {}) },
      body: method === 'GET' || method === 'DELETE' ? undefined : payload,
      signal: AbortSignal.timeout(120 * 1000),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) throw new Error(`S3 ${method} ${res.status}: ${text.replace(/<[^>]+>/g, ' ').trim().slice(0, 200) || 'request failed'}`);
    return text;
  }

  async _uploadS3(ctx, cfg, name, zip) {
    await this._s3Fetch(cfg, 'PUT', name, zip);
    return { bucket: cfg.bucket };
  }

  async _s3Trim(ctx, cfg, keep, cloudOld) {
    const prefix = cfg.prefix ? `${cfg.prefix.replace(/^\/+|\/+$/g, '')}/` : '';
    const xml = await this._s3Fetch(cfg, 'GET', '', '', { 'list-type': '2', prefix });
    const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1])
      .filter((k) => k.startsWith(prefix + NAME_PREFIX) && k.endsWith('.zip'))
      .sort().reverse();
    const old = new Set(cloudOld);
    for (const [i, k] of keys.entries()) {
      if (i >= keep || old.has(k)) await this._s3Fetch(cfg, 'DELETE', k.slice(prefix.length), '').catch(() => {});
    }
  }

  // ---- restore -------------------------------------------------------------------

  validateZip(buf) {
    const entries = readZip(buf);
    const byName = Object.fromEntries(entries.map((e) => [e.name, e.data]));
    let manifest;
    try {
      manifest = JSON.parse(byName['manifest.json'].toString('utf8'));
    } catch {
      throw new Error('not a holai backup — manifest.json missing/unreadable');
    }
    if (manifest.app !== 'holai' || manifest.kind !== 'backup') {
      throw new Error('not a holai backup zip (app/kind mismatch)');
    }
    const db = byName['db/holai.db'];
    if (!db) throw new Error('the zip has no db/holai.db entry');
    if (db.slice(0, 16).toString('utf8') !== 'SQLite format 3\0') {
      throw new Error('db/holai.db is not a valid SQLite database');
    }
    return {
      createdAt: manifest.createdAt || null,
      format: manifest.format || 1,
      dbBytes: db.length,
      pluginDataFiles: manifest.pluginDataFiles ?? null,
      extras: manifest.extras || [],
      plugins: manifest.plugins || [],
    };
  }

  /** Stage the restore: the db lands as `holai.db.pending` — the core swaps it
   *  in at the next start (before any connection opens). Plugin data dirs are
   *  exchanged right away; both take effect with the restart. */
  async applyRestore(ctx, zipPath, { safety = true } = {}) {
    if (this.busy) throw new Error('another backup/restore is already running');
    this.busy = { since: Date.now() };
    try {
      const zipBuf = fs.readFileSync(zipPath);
      const entries = readZip(zipBuf);
      const meta = this.validateZip(zipBuf);

      if (safety) {
        // reversible apply: snapshot the CURRENT configuration first
        const { entries: safetyEntries } = await this._collectEntries(ctx);
        const safetyZip = this._safetyZip(ctx);
        fs.mkdirSync(path.dirname(safetyZip), { recursive: true });
        const tmp = `${safetyZip}.tmp`;
        fs.writeFileSync(tmp, writeZip(safetyEntries));
        fs.renameSync(tmp, safetyZip); // exactly ONE safety copy exists at a time
      }

      const dbEntry = entries.find((e) => e.name === 'db/holai.db');
      fs.mkdirSync(path.dirname(ctx.dbPath), { recursive: true });
      const pending = `${ctx.dbPath}.pending`;
      const tmpDb = `${pending}.${crypto.randomBytes(3).toString('hex')}`;
      fs.writeFileSync(tmpDb, dbEntry.data);
      fs.renameSync(tmpDb, pending);
      for (const suffix of ['-wal', '-shm']) {
        try { fs.unlinkSync(ctx.dbPath + suffix); } catch {
          ctx.logger.warn(`could not remove ${ctx.dbPath + suffix} (locked?) — the core will retry on restart`);
        }
      }

      // format 1 zips (pre-db builds) carry per-plugin JSON files: swap every
      // plugin's data dir to fresh-instance semantics, then write ours back —
      // the plugins re-import their legacy files on first read. Format 2 has
      // no fs payload at all: the db row is the whole plugin state. Format 3
      // declared-extras (files/<plugin>/…, e.g. the obsidian vault) are also
      // wiped per DECLARED dir and rewritten — plugins that did not declare
      // anything keep their current files.
      if (meta.format < 2) {
        const pdRoot = path.dirname(ctx.dataDir);
        const groups = new Map();
        for (const e of entries) {
          const m = e.name.match(/^plugin-data\/([^/]+)\/(.+)$/);
          if (!m) continue;
          if (!groups.has(m[1])) groups.set(m[1], []);
          groups.get(m[1]).push({ rel: m[2], data: e.data });
        }
        if (fs.existsSync(pdRoot)) {
          for (const plugin of fs.readdirSync(pdRoot)) {
            if (plugin === 'backup') continue;
            const dir = path.join(pdRoot, plugin);
            if (!fs.statSync(dir).isDirectory()) continue;
            fs.rmSync(dir, { recursive: true, force: true });
          }
        }
        for (const [plugin, files] of groups) {
          if (plugin === 'backup') continue;
          const dir = path.join(pdRoot, plugin);
          fs.mkdirSync(dir, { recursive: true });
          for (const f of files) {
            const target = path.join(dir, ...f.rel.split('/'));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, f.data);
          }
        }
      }
      if (meta.format >= 3) {
        const pdRoot = path.dirname(ctx.dataDir);
        // the manifest names the dirs; entries carry files/<plugin>/<dir>/…
        const groups = new Map(); // plugin → file list
        for (const e of entries) {
          const m = e.name.match(/^files\/([^/]+)\/(.+)$/);
          if (!m) continue;
          if (!groups.has(m[1])) groups.set(m[1], []);
          groups.get(m[1]).push({ rel: m[2], data: e.data });
        }
        // zip paths are checked against the plugin-data root: a crafted
        // entry must never escape it (the wipe is limited to dirs the
        // CREATING instance declared — a same-name plugin of a different
        // setup is not touched beyond what the zip actually carries)
        for (const extra of meta.extras) {
          const base = path.resolve(pdRoot, extra.plugin);
          if (!base.startsWith(path.resolve(pdRoot) + path.sep)) continue;
          for (const dir of extra.dirs || []) {
            if (dir.includes('..') || path.isAbsolute(dir)) continue;
            fs.rmSync(path.join(base, dir), { recursive: true, force: true });
          }
          for (const f of groups.get(extra.plugin) || []) {
            if (f.rel.split('/').includes('..') || path.isAbsolute(f.rel)) continue;
            const target = path.join(base, ...f.rel.split('/'));
            if (!path.resolve(target).startsWith(base + path.sep)) continue;
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, f.data);
          }
        }
      }

      this.store.set('lastRestore', { at: Date.now(), name: path.basename(zipPath), undo: safety });
      ctx.publish('notify', {
        by: 'backup',
        title: 'Restore applied',
        body: 'Restart the home server to load the restored configuration.',
      });
      return { staged: true };
    } finally {
      this.busy = null;
    }
  }

  // ---- agent tool (admin-only) -----------------------------------------------------

  async execute(args, ctx) {
    this._init(ctx);
    try {
      switch (args?.action) {
        case 'status': return this.status(ctx, true);
        case 'run': {
          const out = await this.runBackup(ctx, 'manual');
          const where = Object.entries(out.destinations || {}).filter(([, d]) => d && d.ok).map(([k]) => k).join(', ') || 'local copy only';
          return {
            success: true,
            message: `backup ${out.name} created (${Math.round(out.size / 1024)} KB), stored in: ${where}`,
            data: out,
          };
        }
        default: return { success: false, error: `unknown action "${args?.action}" (status | run)` };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  status(ctx, asTool = false) {
    const cfg = this.cfg();
    const accounts = this._readDriveAccounts(ctx).accounts;
    const info = {
      schedule: cfg.schedule,
      retain: cfg.retain,
      includeData: cfg.includeData,
      lastBackup: cfg.lastBackup,
      lastRestore: this.store.get('lastRestore', null),
      pendingRestore: fs.existsSync(`${ctx.dbPath}.pending`),
      undoAvailable: fs.existsSync(this._safetyZip(ctx)),
      destinations: {
        drive: {
          configured: this._driveConfigured(ctx, cfg),
          account: accounts[0]?.email || accounts[0]?.label || null,
          folderName: cfg.storage.drive.folderName,
        },
        ftp: { configured: Boolean(cfg.storage.ftp.host && cfg.storage.ftp.user), host: cfg.storage.ftp.host || null, dir: cfg.storage.ftp.dir || null },
        s3: {
          configured: Boolean(cfg.storage.s3.bucket && cfg.storage.s3.accessKey && cfg.storage.s3.secretKey),
          bucket: cfg.storage.s3.bucket || null,
          endpoint: cfg.storage.s3.endpoint || null,
          prefix: cfg.storage.s3.prefix || null,
        },
      },
    };
    if (asTool) {
      const dest = info.destinations.drive.configured
        ? `Google Drive (${accounts[0]?.label})`
        : info.destinations.ftp.configured ? 'FTP'
          : info.destinations.s3.configured ? 'S3' : 'no cloud storage — local copies only';
      return {
        success: true,
        message: `backups are ${cfg.schedule === 'off' ? 'manual-only' : `scheduled: ${cfg.schedule}`}, keeping the last ${cfg.retain}; `
          + `destination: ${dest}; last backup: ${info.lastBackup ? new Date(info.lastBackup.at).toISOString().slice(0, 16).replace('T', ' ') : 'none yet'}`,
        data: info,
      };
    }
    return info;
  }

  // ---- scheduler ----------------------------------------------------------------------

  warmup(ctx) {
    this._init(ctx);
    if (WARMUP.timer) clearInterval(WARMUP.timer);
    WARMUP.timer = setInterval(() => this.tick(ctx).catch((e) => ctx.logger.warn(`scheduler: ${e.message}`)), 60 * 1000);
  }

  async tick(ctx) {
    const cfg = this.cfg();
    if (cfg.schedule === 'off') return;
    const last = cfg.lastBackup?.at || 0;
    if (cfg.schedule === 'change') {
      if (this._fingerprint(ctx) === cfg.fp) return; // nothing changed since the last backup
      if (Date.now() - last < 5 * 60 * 1000) return; // collapse edit bursts
      await this.runBackup(ctx, 'scheduled');
      return;
    }
    const period = cfg.schedule === 'daily' ? 24 * 3600 * 1000 : 7 * 24 * 3600 * 1000;
    if (Date.now() - last < period) return;
    await this.runBackup(ctx, 'scheduled');
  }

  // ---- routes ---------------------------------------------------------------------------

  routes(ctx) {
    this._init(ctx);
    return [
      { method: 'GET', path: '/status', role: 'admin', handler: (req, res) => {
        const out = this.status(ctx);
        out.driveOauth = {
          configured: Boolean(this._creds(ctx).clientId),
          redirectUri: this._redirectUri(ctx, req),
          accounts: this._readDriveAccounts(ctx).accounts.map((a) => ({ id: a.id, label: a.label, email: a.email, connectedAt: a.connectedAt })),
        };
        out.history = this.store.get('history', [])
          // `exists` — the zip is still on disk (retention keeps only the
          // last N; older log rows stay in the list, marked in the UI)
          .map((h) => ({ ...h, at: new Date(h.ts).toISOString().slice(0, 16).replace('T', ' '), exists: fs.existsSync(path.join(this._backupsDir(ctx), h.name)) }));
        res.json(out);
      } },

      { method: 'PUT', path: '/settings', role: 'admin', handler: (req, res) => {
        const body = req.body || {};
        const patch = {};
        if (SCHEDULES.includes(body.schedule)) patch.schedule = body.schedule;
        if (body.retain !== undefined) patch.retain = Math.min(10, Math.max(1, Number(body.retain) || DEFAULTS.retain));
        if (body.includeData !== undefined) patch.includeData = body.includeData === true;
        if (body.storage && typeof body.storage === 'object') {
          const current = this.cfg().storage;
          patch.storage = sanitizeStorage(body.storage);
          // secrets are write-only: an empty field (the UI never echoes them
          // back) keeps the stored value — same pattern as the core settings API
          if (!patch.storage.ftp?.password && current.ftp?.password) patch.storage.ftp = { ...patch.storage.ftp, password: current.ftp.password };
          if (!patch.storage.s3?.secretKey && current.s3?.secretKey) patch.storage.s3 = { ...patch.storage.s3, secretKey: current.s3.secretKey };
        }
        this.saveCfg(patch);
        res.json({ ok: true, ...this.status(ctx) });
      } },

      { method: 'POST', path: '/backup', role: 'admin', handler: async (req, res) => {
        const out = await this.runBackup(ctx, 'manual');
        res.json({ ok: true, ...out });
      } },

      { method: 'GET', path: '/backups/:name/download', role: 'admin', handler: (req, res) => {
        if (!/^[A-Za-z0-9._-]+\.zip$/.test(req.params.name)) return res.status(400).json({ error: 'bad backup name' });
        const file = path.join(this._backupsDir(ctx), req.params.name);
        if (!fs.existsSync(file)) return res.status(404).json({ error: 'backup not found (trimmed away?)' });
        res.setHeader('content-type', 'application/zip');
        res.setHeader('content-disposition', `attachment; filename="${req.params.name}"`);
        // zips are small config archives — a sync read+send keeps headersSent
        // true immediately (a piped stream resolves the route wrapper too early)
        res.send(fs.readFileSync(file));
      } },

      { method: 'DELETE', path: '/backups/:name', role: 'admin', handler: (req, res) => {
        if (!/^[A-Za-z0-9._-]+\.zip$/.test(req.params.name)) return res.status(400).json({ error: 'bad backup name' });
        // the row may be a trimmed log entry — the file is already gone then
        try { fs.unlinkSync(path.join(this._backupsDir(ctx), req.params.name)); } catch { /* trimmed earlier */ }
        this.store.set('history', this.store.get('history', []).filter((h) => h.name !== req.params.name));
        res.json({ ok: true });
      } },

      // restore: upload → summary → apply (confirmed) → restart
      { method: 'POST', path: '/restore', role: 'admin', handler: async (req, res) => {
        const buf = await readRaw(req);
        if (buf.length > MAX_UPLOAD) return res.status(413).json({ error: 'zip too large' });
        const summary = this.validateZip(buf);
        fs.mkdirSync(ctx.dataDir, { recursive: true });
        fs.writeFileSync(path.join(ctx.dataDir, 'upload.zip'), buf);
        res.json({ ok: true, summary });
      } },

      { method: 'POST', path: '/restore/apply', role: 'admin', handler: async (req, res) => {
        if (!req.body?.confirm) {
          return res.status(400).json({ error: 'confirmation required — applying wipes the current configuration' });
        }
        let zipPath;
        if (req.body.name) {
          if (!/^[A-Za-z0-9._-]+\.zip$/.test(String(req.body.name))) return res.status(400).json({ error: 'bad backup name' });
          const file = path.join(this._backupsDir(ctx), req.body.name);
          if (!fs.existsSync(file)) return res.status(404).json({ error: 'backup not found' });
          zipPath = file;
        } else {
          zipPath = path.join(ctx.dataDir, 'upload.zip');
          if (!fs.existsSync(zipPath)) {
            return res.status(404).json({ error: 'no staged zip — upload one first (or pass "name" of a stored backup)' });
          }
        }
        const out = await this.applyRestore(ctx, zipPath);
        res.json({ ok: true, restart: true, ...out });
      } },

      { method: 'POST', path: '/restore/undo', role: 'admin', handler: async (req, res) => {
        if (!req.body?.confirm) return res.status(400).json({ error: 'confirmation required' });
        const safety = this._safetyZip(ctx);
        if (!fs.existsSync(safety)) return res.status(404).json({ error: 'no safety copy exists' });
        await this.applyRestore(ctx, safety, { safety: false });
        res.json({ ok: true, restart: true });
      } },

      // ---- Google Drive connect (one-button, shared core OAuth callback) ----
      { method: 'GET', path: '/oauth/start', role: 'admin', handler: (req, res) => {
        const { clientId } = this._creds(ctx);
        if (!clientId) {
          return res.status(501).json({
            error: 'Google client id/secret missing — set GOOGLE_CLIENT_ID and '
              + 'GOOGLE_CLIENT_SECRET in the Env variables screen, then reconnect.',
          });
        }
        const label = String(req.query.label || '').trim().slice(0, 40) || 'default';
        const nonce = `${ctx.plugin || 'backup'}:${crypto.randomBytes(16).toString('base64url')}`;
        const pending = this._readPending(ctx);
        pending[nonce] = { label, at: Date.now(), redirect: this._redirectUri(ctx, req) };
        this._writePending(ctx, pending);
        const url = new URL(OAUTH_AUTH);
        url.searchParams.set('client_id', clientId);
        url.searchParams.set('redirect_uri', pending[nonce].redirect);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('scope', DRIVE_SCOPES.join(' '));
        url.searchParams.set('access_type', 'offline');  // refresh_token!
        url.searchParams.set('prompt', 'consent');       // …on every connect
        url.searchParams.set('state', nonce);
        res.json({ ok: true, redirect: url.toString() });
      } },
      { method: 'GET', path: '/oauth/callback', public: true, handler: (req, res) => this.oauthCallback(ctx, req, res) },

      { method: 'DELETE', path: '/drive/accounts/:account', role: 'admin', handler: (req, res) => {
        const store = this._readDriveAccounts(ctx);
        const key = String(req.params.account).toLowerCase();
        const before = store.accounts.length;
        store.accounts = store.accounts.filter((a) => a.id !== req.params.account && a.label.toLowerCase() !== key);
        if (store.accounts.length === before) return res.status(404).json({ error: `account "${req.params.account}" not found` });
        this._writeDriveAccounts(ctx, store);
        res.json({ ok: true, left: store.accounts.length });
      } },
    ];
  }

  async oauthCallback(ctx, req, res) {
    const { clientId, clientSecret } = this._creds(ctx);
    if (req.query.error || !req.query.code || !req.query.state) {
      return res.status(400).type('html').send(bpage(
        `Google denied the connect (${esc(String(req.query.error || 'no code in the answer'))}).`,
        'Retry the Connect button.'));
    }
    const pending = this._readPending(ctx);
    const job = pending[String(req.query.state)];
    if (!job || Date.now() - job.at > 15 * 60 * 1000) {
      delete pending[String(req.query.state)];
      this._writePending(ctx, pending);
      return res.status(400).type('html').send(bpage('The login attempt expired.', 'Press Connect and try again.'));
    }
    let tokens;
    try {
      const r = await this._fetch(OAUTH_TOKEN, {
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
      return res.status(502).type('html').send(bpage(`Token exchange failed: ${esc(err.message)}`, 'Check the client id/secret and the redirect URI.'));
    }
    if (!tokens.refresh_token) {
      return res.status(400).type('html').send(bpage('Google did not provide a refresh token.', 'Connect again and fully accept the consent screen.'));
    }
    let email = '';
    try {
      email = String(JSON.parse(Buffer.from(String(tokens.id_token), 'base64url').toString('utf8')).email || '');
    } catch { /* label only */ }
    const store = this._readDriveAccounts(ctx);
    const label = job.label || email || 'google';
    const existing = store.accounts.find((a) => a.label.toLowerCase() === label.toLowerCase() || (email && a.email === email));
    const account = existing || { id: crypto.randomUUID(), label };
    account.label = label;
    account.email = email || account.email || '';
    account.tokens = { refresh: tokens.refresh_token, scope: tokens.scope || DRIVE_SCOPES.join(' ') };
    account.connectedAt = new Date().toISOString();
    if (!existing) store.accounts.push(account);
    this._writeDriveAccounts(ctx, store);
    delete pending[String(req.query.state)];
    this._writePending(ctx, pending);
    res.type('html').send(bpage(`Connected ${esc(account.label)}${account.email ? ` (${esc(account.email)})` : ''}.`, 'You can close this window.', true));
  }
}

module.exports = new BackupPlugin();

// ---- helpers -------------------------------------------------------------------

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function bpage(what, hint, ok = false) {
  return `<!doctype html><meta charset="utf-8"><div style="font-family:system-ui;max-width:480px;margin:3rem auto">
    <h2 style="font-weight:600">Backup — Google Drive</h2><p>${what}</p><p style="opacity:.6">${hint || ''}</p>
    <button onclick="window.close()" style="padding:8px 14px;border-radius:8px;border:1px solid #ccc;cursor:pointer">Close</button></div>
    <script>try { window.opener && window.opener.postMessage({ type: 'holai-oauth-done', ok: ${ok} }, window.location.origin); } catch {}
    setTimeout(() => window.close(), ${ok ? 1200 : 15000});</script>`;
}

/** Collect a raw (non application/json) request body — express.json skipped it. */
function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_UPLOAD) {
        reject(new Error('zip too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Keep only known fields/limits of the storage credentials. */
function sanitizeStorage(s) {
  const str = (v, max) => { const t = String(v ?? '').trim().slice(0, max); return t || undefined; };
  const out = {};
  if (s.drive) out.drive = {
    folderName: str(s.drive.folderName, 80),
    serviceAccountJson: str(s.drive.serviceAccountJson, 12000) || undefined,
  };
  if (s.ftp) out.ftp = {
    host: str(s.ftp.host, 120),
    port: Math.min(65535, Math.max(1, Number(s.ftp.port) || 21)),
    user: str(s.ftp.user, 80),
    password: str(s.ftp.password, 200) || undefined,
    dir: str(s.ftp.dir, 200) || undefined,
  };
  if (s.s3) out.s3 = {
    endpoint: str(s.s3.endpoint, 200) || undefined,
    region: str(s.s3.region, 40) || undefined,
    bucket: str(s.s3.bucket, 120),
    accessKey: str(s.s3.accessKey, 120),
    secretKey: str(s.s3.secretKey, 200),
    prefix: str(s.s3.prefix, 80),
  };
  return out;
}

/** FTP working dir normalization: ONE path for CWD/MKD. */
function saveDir(ftpCfg) {
  const dir = String(ftpCfg.dir || '').trim().replace(/[\\/]+$/, '');
  return dir ? dir.replace(/\\/g, '/') : '';
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

/**
 * Tiny FTP client — passive mode, TYPE I (binary), plain TCP. One control
 * socket; every command resolves on its final reply line, multiline replies
 * ("250-…" then "250 …") are consumed line by line.
 */
class FtpClient {
  constructor(host, port) {
    this.host = host;
    this.port = Number(port) || 21;
    this.sock = null;
    this.buf = '';
    this.waiters = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: this.host, port: this.port });
      sock.setEncoding('utf8');
      const to = setTimeout(() => reject(new Error(`ftp connect timeout (${this.host})`)), 15000);
      sock.on('error', (e) => { clearTimeout(to); reject(e); });
      sock.on('data', (chunk) => {
        this.buf += chunk;
        const reply = this._popReply();
        if (!reply) return;
        clearTimeout(to);
        if (reply.code === 220) {
          sock.on('data', (c) => this._onData(c));
          this.sock = sock;
          resolve(this);
        } else {
          sock.destroy();
          reject(new Error(`unexpected ftp greeting (${reply.code})`));
        }
      });
    });
  }

  _onData(chunk) {
    this.buf += chunk;
    for (;;) {
      const reply = this._popReply();
      if (!reply) break;
      const waiter = this.waiters.shift();
      if (waiter) waiter(reply);
    }
  }

  /** consume ONE full reply; multiline shows as "250-…" until the final "250 …" */
  _popReply() {
    for (;;) {
      const nl = this.buf.indexOf('\r\n');
      if (nl < 0) return null;
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 2);
      const m = /^(\d{3})([ -])/.exec(line);
      if (m && m[2] === ' ') return { code: Number(m[1]), text: line }; // final line
      if (m) continue; // "250-" continuation header — skip the wrapped body lines
    }
  }

  cmd(line, timeout = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error('ftp not connected'));
      const to = setTimeout(() => reject(new Error(`ftp timeout on "${line}"`)), timeout);
      this.waiters.push((reply) => { clearTimeout(to); resolve(reply); });
      this.sock.write(`${line}\r\n`);
    });
  }

  /** resolve on the NEXT reply without sending anything (226 after transfers) */
  expect(timeout = 30000) {
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('ftp timeout waiting for reply')), timeout);
      this.waiters.push((reply) => { clearTimeout(to); resolve(reply); });
    });
  }

  async login(ftpCfg) {
    await this.cmd(`USER ${ftpCfg.user}`);
    const pass = await this.cmd(`PASS ${ftpCfg.password || ''}`);
    if (pass.code >= 500) throw new Error(`ftp login failed: ${pass.text}`);
    await this.cmd('TYPE I');
  }

  async cwd(dir) {
    if (!dir) return;
    let rep = await this.cmd(`CWD ${dir}`);
    if (rep.code >= 400) {
      await this.cmd(`MKD ${dir}`).catch(() => { /* exists */ });
      rep = await this.cmd(`CWD ${dir}`);
    }
    if (rep.code >= 400) throw new Error(`ftp CWD failed: ${rep.text}`);
  }

  /** passive-mode data connection — opened BEFORE the transfer command. */
  async _dataSocket() {
    const rep = await this.cmd('PASV');
    const m = rep.text.match(/(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/);
    if (!m) throw new Error(`PASV failed: ${rep.text}`);
    return new Promise((resolve, reject) => {
      const sock = net.connect({
        host: `${m[1]}.${m[2]}.${m[3]}.${m[4]}`,
        port: Number(m[5]) * 256 + Number(m[6]),
      });
      const chunks = [];
      const text = new Promise((res) => {
        sock.on('data', (c) => chunks.push(c));
        sock.on('close', () => res(Buffer.concat(chunks).toString('utf8')));
        sock.on('error', () => res(Buffer.concat(chunks).toString('utf8')));
      });
      const fail = (e) => reject(e);
      sock.on('error', fail);
      sock.on('connect', () => resolve({
        sock,
        /** binary blob collected until the server closes the data socket */
        body: () => Buffer.concat(chunks),
        text,
      }));
    });
  }

  async stor(name, zip) {
    const data = await this._dataSocket();
    const rep = await this.cmd(`STOR ${name}`);
    if (rep.code >= 400) throw new Error(`ftp STOR failed: ${rep.text}`);
    await new Promise((resolve, reject) => {
      data.sock.on('error', reject);
      data.sock.end(zip, () => resolve());
    });
    const done = await this.expect();
    if (done.code >= 400) throw new Error(`ftp transfer failed: ${done.text}`);
  }

  async nlst() {
    const data = await this._dataSocket();
    const rep = await this.cmd('NLST');
    if (rep.code >= 400) throw new Error(`ftp NLST failed: ${rep.text}`);
    const listing = await data.text;
    const done = await this.expect().catch(() => null); // connection often just closes
    if (done && done.code >= 400) throw new Error(`ftp NLST failed: ${done.text}`);
    return listing.split(/\r?\n/).filter(Boolean).map((s) => s.trim());
  }

  async dele(name) {
    const rep = await this.cmd(`DELE ${name}`);
    if (rep.code >= 400 && rep.code !== 550) throw new Error(`ftp DELE failed: ${rep.text}`);
  }

  end() {
    try { this.sock?.write('QUIT\r\n'); } catch { /* closed */ }
    setTimeout(() => { try { this.sock?.destroy(); } catch { /* closed */ } }, 300);
  }
}

async function withFtp(ftpCfg, fn) {
  const ftp = await new FtpClient(ftpCfg.host, ftpCfg.port).connect();
  try {
    return await fn(ftp);
  } finally {
    ftp.end();
  }
}
