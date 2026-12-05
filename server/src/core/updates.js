/**
 * Software updates (docs/deployment.md "Software updates & rollback").
 *
 * The core cannot swap itself (Docker read-only rootfs): it CHECKS GitHub
 * releases, asks the user (dashboard confirmation, stable/unstable channel),
 * takes a db snapshot and STAGES a request file; a small host-side helper
 * (updater/holai-updater.sh, bind-mounted <data>/updates) does the actual
 * image pull + container swap and can roll everything back. The request
 * and status files are flat KEY=VALUE — both sides parse them with zero
 * dependencies.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SqlStore } = require('./sqlStore');
const { snapshot } = require('./db');
const { compareSemver } = require('./registry');

const CURRENT = require('../../package.json').version;

/** release tags are "v1.2.3" — semver math wants the bare numbers */
const plain = (v) => String(v || '').replace(/^v/, '');

const RELEASES_TTL = 10 * 60 * 1000; // GitHub poll cache
const CHECK_INTERVAL = 6 * 60 * 60 * 1000; // periodic background check
const CHANNELS = ['stable', 'unstable'];

class UpdateService {
  constructor({ config, audit, publish }) {
    this.config = config;
    this.audit = audit;
    this.publish = publish;
    this.store = new SqlStore('updates', {
      channel: 'stable',
      repo: process.env.HOLO_REPO || 'holai-org/holai',
      lastCheck: null,
      lastResult: null,
      history: [],
    });
    // <data>/updates — bind-mounted to the host so the updater helper can
    // read requests and write status while the container is being replaced
    this.dir = path.join(config.dataDir, 'updates');
    fs.mkdirSync(this.dir, { recursive: true });
    this._releases = null; // { at, list }
    this._timer = setInterval(() => this.check().catch(() => {}), CHECK_INTERVAL);
    this._timer.unref?.();
  }

  get current() {
    return CURRENT;
  }

  /** docker = the host updater can swap images; anything else is manual */
  get mode() {
    return process.env.HOLO_DEPLOY === 'docker' ? 'docker' : 'manual';
  }

  status() {
    const s = this.store.data;
    const out = {
      current: CURRENT,
      mode: this.mode,
      channel: s.channel,
      repo: s.repo,
      lastCheck: s.lastCheck,
      latest: s.lastResult?.version || null,
      imageAvailable: s.imageAvailable === true,
      // offer the update ONLY when the container image for that exact
      // version exists and is pullable — a release without an image is a
      // dead end (nothing to pull), however new it is
      updateAvailable: Boolean(
        s.lastResult &&
        s.imageAvailable === true &&
        compareSemver(plain(s.lastResult.version), plain(CURRENT)) > 0
      ),
      major: Boolean(s.lastResult && this._isMajor(plain(CURRENT), plain(s.lastResult.version))),
      release: s.lastResult,
      history: s.history || [],
      // a compact recent-releases list for the dashboard (channel-filtered,
      // newest first) — the page otherwise shows only the update offer
      releases: (this._releases?.list ?? [])
        .filter((r) => r && !r.draft && (s.channel === 'stable' ? !r.prerelease : true))
        .slice(0, 8)
        .map((r) => ({
          version: String(r.tag_name || '').trim(),
          prerelease: Boolean(r.prerelease),
          publishedAt: r.published_at || null,
          url: r.html_url || null,
        })),
    };
    const staged = this.readRequest();
    if (staged) out.staged = staged;
    const st = this.readStatus();
    if (st) out.status = st;
    // reconcile history: the updater finishes a staged request while the core
    // is being replaced — the entries left behind still say "staged" until
    // the status file reports the outcome (the "Roll back" button keys on
    // it). Matching by target version also settles twin stagings of the
    // same release (e.g. a second click while the first was in flight).
    if (st && (st.STATE === 'done' || st.STATE === 'failed')) {
      let touched = false;
      for (const h of this.store.data.history || []) {
        if (h.state !== st.STATE && h.action === st.ACTION && String(h.to) === String(st.VERSION)) {
          h.state = st.STATE;
          touched = true;
        }
      }
      if (touched) this.store.persist();
    }
    return out;
  }

  _isMajor(from, to) {
    const p = (v) => plain(v).split('.');
    return p(to)[0] !== p(from)[0];
  }

  setChannel({ channel, repo } = {}) {
    if (channel !== undefined) {
      if (!CHANNELS.includes(channel)) {
        throw Object.assign(new Error(`channel must be one of: ${CHANNELS.join(', ')}`), { status: 400 });
      }
      this.store.data.channel = channel;
    }
    if (repo !== undefined) {
      const r = String(repo).trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '');
      if (!/^[^\s/]+\/[^\s/]+$/.test(r)) {
        throw Object.assign(new Error('repo must be "owner/name"'), { status: 400 });
      }
      this.store.data.repo = r;
      this._releases = null; // new feed
    }
    this.store.persist();
    return this.status();
  }

  /** releases of the configured repo, newest first (GitHub order) */
  async releases({ force = false } = {}) {
    // the dashboard's "Check for updates" button (force) must BYPASS the
    // caches — a fresh package visibility or a just-published release has
    // to be visible on the very next click
    if (!force && this._releases && Date.now() - this._releases.at < RELEASES_TTL) return this._releases.list;
    const base = process.env.HOLO_GH_API || 'https://api.github.com';
    const url = `${base}/repos/${this.store.data.repo}/releases?per_page=30`;
    const res = await fetch(url, {
      headers: { 'user-agent': 'holai-core', accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Object.assign(new Error(`GitHub releases answered HTTP ${res.status}`), { status: 502 });
    const list = await res.json();
    if (!Array.isArray(list)) throw Object.assign(new Error('GitHub releases came back malformed'), { status: 502 });
    this._releases = { at: Date.now(), list };
    return list;
  }

  /** the newest release of the configured channel */
  async check({ force = false } = {}) {
    const list = await this.releases({ force });
    const stable = this.store.data.channel === 'stable';
    const rel = list.find((r) => r && !r.draft && (stable ? !r.prerelease : true));
    if (!rel) {
      // the feed has no matching release — honest "nothing"
      this.store.data.lastCheck = new Date().toISOString();
      this.store.data.lastResult = null;
      this.store.data.imageAvailable = null;
      this.store.persist();
      return this.status();
    }
    const version = String(rel.tag_name || '').trim();
    const result = {
      version,
      name: rel.name || version,
      prerelease: Boolean(rel.prerelease),
      publishedAt: rel.published_at || null,
      url: rel.html_url || `https://github.com/${this.store.data.repo}/releases`,
      notes: String(rel.body || '').slice(0, 4000),
    };
    // a release alone is NOT enough — the container image for that exact
    // version must exist AND be pullable (releases tagged before the image
    // workflow existed have no image at all; a private one can't be pulled).
    // Anonymous registry check, cached alongside the releases feed.
    const imageOk = await this.imageAvailable(version, { force });
    this.store.data.imageAvailable = imageOk;
    const wasAvailable = this.status().updateAvailable;
    this.store.data.lastCheck = new Date().toISOString();
    this.store.data.lastResult = result;
    this.store.persist();
    const nowAvailable = this.status().updateAvailable;
    if (nowAvailable && !wasAvailable && !force) {
      this.publish('update.available', { version, channel: this.store.data.channel, url: result.url });
    }
    return this.status();
  }

  /** does the ghcr image for `version` exist and is it pullable anonymously?
   *  cached for the releases TTL — a registry round-trip per check is fine. */
  async imageAvailable(version, { force = false } = {}) {
    if (!force && this._imageCheck && this._imageCheck.version === version && Date.now() - this._imageCheck.at < RELEASES_TTL) {
      return this._imageCheck.ok;
    }
    let ok = false;
    try {
      const repo = this.store.data.repo;
      // anonymous pull token, then the manifest — 200 = exists AND public
      const tok = await fetch(`https://ghcr.io/token?scope=repository:${repo}/core:pull&service=ghcr.io`, {
        headers: { 'user-agent': 'holai-core' },
        signal: AbortSignal.timeout(10000),
      });
      if (tok.ok) {
        const { token } = await tok.json();
        const m = await fetch(`https://ghcr.io/v2/${repo}/core/manifests/${encodeURIComponent(version)}`, {
          headers: { 'user-agent': 'holai-core', authorization: `Bearer ${token}`, accept: 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json' },
          signal: AbortSignal.timeout(10000),
        });
        ok = m.status === 200;
      }
    } catch {
      ok = false; // registry unreachable — treat as unavailable (the updater would fail too)
    }
    this._imageCheck = { at: Date.now(), version, ok };
    return ok;
  }

  /** channel-filtered releases, one page — the dashboard's "recent
   *  releases" list (installing any published version is allowed: the
   *  image gate above protects against unpublished ones) */
  async releasesPage(page = 0, perPage = 5) {
    const list = await this.releases();
    const stable = this.store.data.channel === 'stable';
    const items = list
      .filter((r) => r && !r.draft && (stable ? !r.prerelease : true))
      .map((r) => ({
        version: String(r.tag_name || '').trim(),
        prerelease: Boolean(r.prerelease),
        publishedAt: r.published_at || null,
        url: r.html_url || null,
      }));
    const from = page * perPage;
    return { items: items.slice(from, from + perPage), page, hasMore: from + perPage < items.length };
  }

  /** one release by exact tag (any channel — explicit versions win) */
  async findRelease(version) {
    const list = await this.releases();
    return list.find((r) => r && !r.draft && String(r.tag_name) === String(version)) || null;
  }

  /** the version to update to: an explicit tag (any channel) or the
   *  channel's newest known release */
  async _resolveTarget(version) {
    if (version) {
      const rel = await this.findRelease(version);
      if (!rel) throw Object.assign(new Error(`no release "${version}" on ${this.store.data.repo}`), { status: 404 });
      return String(rel.tag_name);
    }
    const st = await this.check();
    if (!st.release?.version) {
      throw Object.assign(new Error(`no release on ${this.store.data.repo} for the ${this.store.data.channel} channel yet`), { status: 404 });
    }
    return String(st.release.version);
  }

  /**
   * Stage an update request: db snapshot first (rollback artifact), then the
   * flat request file the host updater consumes. The container swap happens
   * outside (docker mode); in manual mode we explain the command instead.
   */
  async apply(version) {
    if (this.mode !== 'docker') {
      throw Object.assign(
        new Error('this instance is not managed by the host updater (HOLO_DEPLOY=manual) — update from the console as described in the documentation (docs/deployment.md → Software updates & rollback)'),
        { status: 409 }
      );
    }
    if (this.readRequest()) {
      throw Object.assign(new Error('an update is already staged/running — check the status first'), { status: 409 });
    }
    const to = await this._resolveTarget(version);
    if (this.readStatus()?.STATE === 'running') {
      throw Object.assign(new Error('an update is running right now'), { status: 409 });
    }
    // the image must be published AND pullable — otherwise the updater's
    // pull would fail after the (long) snapshot; fail before the snapshot
    if (!(await this.imageAvailable(to))) {
      throw Object.assign(new Error(`the container image for ${to} is not published yet`), { status: 409 });
    }
    const image = `ghcr.io/${this.store.data.repo}/core:${to}`;
    const backup = `backup-${to}.db`;
    await snapshot(path.join(this.dir, backup));
    const request = {
      ID: crypto.randomUUID(),
      ACTION: 'update',
      VERSION: to,
      IMAGE: image,
      BACKUP: backup,
      FROM: CURRENT,
      REQUESTED_AT: new Date().toISOString(),
    };
    this._writeFlat('request.json', request);
    this.store.data.history = [
      { id: request.ID, action: 'update', from: CURRENT, to, at: request.REQUESTED_AT, backup, state: 'staged' },
      ...(this.store.data.history || []),
    ].slice(0, 30);
    this.store.persist();
    this.audit.append({
      tool: 'updates',
      username: 'system',
      args: { action: 'apply', from: CURRENT, to, image },
      success: true,
    });
    this.publish('update.started', { from: CURRENT, to, image });
    return { ...this.status(), staged: true };
  }

  /** stage a rollback request (previous image + the pre-update db snapshot) */
  async rollback(toVersion) {
    if (this.mode !== 'docker') {
      throw Object.assign(new Error('this instance is not managed by the host updater (HOLO_DEPLOY=manual) — roll back from the console as described in the documentation (docs/deployment.md → Software updates & rollback)'), { status: 409 });
    }
    if (this.readRequest()) {
      throw Object.assign(new Error('an update is already staged/running — check the status first'), { status: 409 });
    }
    if (this.readStatus()?.STATE === 'running') {
      throw Object.assign(new Error('an update is running right now'), { status: 409 });
    }
    const last = (this.store.data.history || []).find((h) => h.action === 'update');
    const to = toVersion || last?.from;
    if (!to) throw Object.assign(new Error('no previous version known — pass the version explicitly'), { status: 400 });
    const backup = last?.backup && fs.existsSync(path.join(this.dir, last.backup)) ? last.backup : null;
    const request = {
      ID: crypto.randomUUID(),
      ACTION: 'rollback',
      VERSION: to,
      IMAGE: `ghcr.io/${this.store.data.repo}/core:${to}`,
      BACKUP: backup || '',
      FROM: CURRENT,
      REQUESTED_AT: new Date().toISOString(),
    };
    this._writeFlat('request.json', request);
    this.store.data.history = [
      { id: request.ID, action: 'rollback', from: CURRENT, to, at: request.REQUESTED_AT, backup, state: 'staged' },
      ...(this.store.data.history || []),
    ].slice(0, 30);
    this.store.persist();
    this.audit.append({
      tool: 'updates',
      username: 'system',
      args: { action: 'rollback', from: CURRENT, to },
      success: true,
    });
    this.publish('update.rollback', { from: CURRENT, to });
    return { ...this.status(), staged: true };
  }

  /** flat KEY=VALUE writer — atomic (tmp + rename), zero dependencies */
  _writeFlat(name, obj) {
    const body = Object.entries(obj)
      .map(([k, v]) => `${k}=${String(v ?? '').replace(/\r?\n/g, ' ')}`)
      .join('\n');
    const tmp = path.join(this.dir, `.${name}.tmp`);
    fs.writeFileSync(tmp, body + '\n');
    fs.renameSync(tmp, path.join(this.dir, name));
  }

  readRequest() {
    return this._readFlat('request.json');
  }

  readStatus() {
    return this._readFlat('status.env');
  }

  _readFlat(name) {
    try {
      const body = fs.readFileSync(path.join(this.dir, name), 'utf8');
      const out = {};
      for (const line of body.split(/\r?\n/)) {
        const m = line.match(/^([A-Z_]+)=(.*)$/);
        if (m) out[m[1]] = m[2];
      }
      return Object.keys(out).length ? out : null;
    } catch {
      return null;
    }
  }
}

module.exports = { UpdateService, CHANNELS };
