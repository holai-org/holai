const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);
const config = require('../config');
const { HttpError } = require('./HttpError');
const { SqlStore } = require('./sqlStore');
const { validateManifest } = require('./manifest');
const { diffScopes } = require('./permissions');
const { runPendingMigrations, listPluginMigrations } = require('./migrations');
const { withTimeout } = require('./util');
const registry = require('./registry');

const npmCmd = () => (process.platform === 'win32' ? 'npm.cmd' : 'npm');

/**
 * Staged plugin lifecycle:
 *   stage → validate → permission diff → migrate → atomic swap → health check
 * with automatic rollback at every step. npm is just one source feeding `.staging`.
 */
class PluginUpdater {
  constructor({ pluginManager, audit, publish }) {
    this.pluginManager = pluginManager;
    this.audit = audit;
    this.publish = publish;
    this.lock = new SqlStore('plugins-lock', { plugins: {} });
    // plugin update NOTIFICATIONS: check every 6 h, announce each new
    // version ONCE — the user still clicks Update themselves (the staged
    // pipeline needs the scope-approval dialog anyway; nothing auto-installs)
    this._announced = this.lock.data.announced || (this.lock.data.announced = {});
    this._timer = setInterval(() => {
      this.notifyUpdates().catch(() => {});
    }, 6 * 60 * 60 * 1000);
    this._timer.unref?.();
  }

  async notifyUpdates() {
    for (const u of await this.checkUpdates()) {
      if (!u.updateAvailable || u.error) continue;
      if (this._announced[u.name] === u.latest) continue; // already announced
      this._announced[u.name] = u.latest;
      this.lock.persist();
      this.publish('update.available', {
        plugin: u.name, installed: u.installed, latest: u.latest, major: u.major,
      });
    }
  }

  lockEntry(name) {
    return this.lock.data.plugins[name] || null;
  }

  // ---------- user-patch priority ----------

  /** Checksums of the code files that an npm install/update owns. */
  filesChecksums(dir) {
    const out = {};
    const files = ['manifest.json', 'index.js', 'package.json'];
    const migrations = path.join(dir, 'migrations');
    if (fs.existsSync(migrations)) {
      for (const f of fs.readdirSync(migrations)) files.push(path.join('migrations', f).replace(/\\/g, '/'));
    }
    for (const f of files) {
      const p = path.join(dir, f);
      if (fs.existsSync(p)) {
        out[f.replace(/\\/g, '/')] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      }
    }
    return out;
  }

  /**
   * A plugin folder the admin/user placed or modified in plugins/ has HIGHER
   * priority than any npm package (they "patched it"): marketplace updates
   * refuse to overwrite until force=true. Users developing locally
   * rely on exactly this — their tree is never silently replaced.
   */
  async assertNotPatched(name, { force = false } = {}) {
    const entry = this.lockEntry(name);
    if (!entry?.checksums) return; // never npm-owned → pure user plugin, nothing to protect
    const current = this.filesChecksums(this.pluginManager.pluginPath(name));
    const dirty = Object.keys(entry.checksums)
      .filter((f) => entry.checksums[f] && current[f] !== entry.checksums[f]);
    if (dirty.length && !force) {
      throw new HttpError(409,
        `plugin "${name}" has local changes (${dirty.join(', ')}) — locally patched folders `
        + 'have higher priority than npm packages; pass force=true to overwrite them anyway');
    }
    if (dirty.length) {
      this.publish('patch.discard', { plugin: name, files: dirty });
    }
  }

  // ---------- npm marketplace ----------

  async installFromNpm({ name, version }, { approveScopes = false, force = false, acknowledgeRisk = false } = {}) {
    if (!name || typeof name !== 'string') throw new HttpError(400, '"package" (npm package name) is required');
    const resolved = await registry.resolveSpec(name.trim(), version || undefined);
    const risk = await this.riskCheck(resolved.name, { acknowledgeRisk });
    if (risk) return risk;
    const { staging, manifest } = await this.stageFromNpm(resolved);
    try {
      const existing = this.pluginManager.tools[manifest.name];
      const approval = this.approvalCheck(existing, manifest, approveScopes);
      if (approval) return approval;

      if (existing) {
        await this.assertNotPatched(manifest.name, { force });
        const outcome = await this.migrateAndSwap(manifest.name, staging);
        await this.updateLock(manifest, resolved, 'update');
        this.audit.append({
          username: 'system',
          tool: 'plugins.update',
          success: true,
          args: { package: resolved.name, version: resolved.version, trust: await registry.trustOf(resolved.name), riskAcknowledged: acknowledgeRisk },
          result: outcome,
        });
        return { status: 'updated', plugin: manifest.name, ...outcome };
      }

      const activeDir = this.pluginManager.pluginPath(manifest.name);
      fs.mkdirSync(this.pluginManager.config.pluginsRoot, { recursive: true }); // fresh installs on a bare tree
      fs.renameSync(staging, activeDir);
      await runPendingMigrations(activeDir);
      this.pluginManager.load(manifest.name);
      await this.updateLock(manifest, resolved, 'install', { acknowledgeRisk });
      this.audit.append({
        username: 'system',
        tool: 'plugins.install',
        success: true,
        args: { package: resolved.name, version: resolved.version, trust: await registry.trustOf(resolved.name), riskAcknowledged: acknowledgeRisk },
      });
      this.publish('plugin.installed', { plugin: manifest.name, version: manifest.version });
      return { status: 'installed', plugin: manifest.name, version: manifest.version };
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  async applyUpdate(name, { approveScopes = false, force = false, acknowledgeRisk = false } = {}) {
    const installed = this.pluginManager.tools[name];
    if (!installed) throw new HttpError(404, `plugin "${name}" is not installed`);
    await this.assertNotPatched(name, { force }); // user patch wins — before any download

    // 1) A manually staged folder wins (local directory source), 2) else npm latest.
    let staging = path.join(config.stagingDir, name);
    let manifest;
    let resolved = null;
    if (fs.existsSync(path.join(staging, 'manifest.json'))) {
      manifest = JSON.parse(fs.readFileSync(path.join(staging, 'manifest.json'), 'utf8'));
      const { errors } = validateManifest(manifest);
      if (errors.length) throw new HttpError(400, `invalid staged manifest: ${errors.join('; ')}`);
      if (manifest.name !== name) throw new HttpError(400, `staged plugin name "${manifest.name}" does not match "${name}"`);
    } else {
      const npmName = this.lockEntry(name)?.npmName;
      if (!npmName) throw new HttpError(409, `nothing staged for "${name}" and no npm package is associated with it`);
      const risk = await this.riskCheck(npmName, { acknowledgeRisk });
      if (risk) return risk;
      resolved = await registry.resolveSpec(npmName); // latest version
      ({ staging, manifest } = await this.stageFromNpm(resolved));
    }

    const approval = this.approvalCheck(installed, manifest, approveScopes);
    if (approval) return approval; // staging is kept so the approved retry reuses it

    try {
      await this.installDeps(staging, name);
      const outcome = await this.migrateAndSwap(name, staging);
      if (resolved) await this.updateLock(manifest, resolved, 'update');
      else {
        const entry = this.lockEntry(name);
        if (entry) {
          entry.version = manifest.version;
          entry.history = (entry.history || []).slice(-9);
          entry.history.push({ event: 'update', version: manifest.version, at: new Date().toISOString() });
          this.lock.persist();
        }
      }
      this.audit.append({
        username: 'system',
        tool: 'plugins.update',
        success: true,
        args: { plugin: name },
        result: outcome,
      });
      return { status: 'updated', plugin: name, ...outcome };
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  /**
   * Third-party trust gate (docs/marketplace.md "Plugin verification &
   * trust"): a package outside the org scope AND the org-curated allowlist
   * is NOT verified — installing it is the admin's own risk and must be
   * acknowledged explicitly (riskAcknowledged=true). The acknowledgment is
   * stored in the lock: later updates of the SAME package identity do not
   * re-ask (the risk was accepted once, and every update still runs the
   * full staged pipeline with its permission diff).
   */
  async riskCheck(npmName, { acknowledgeRisk = false } = {}) {
    const trust = await registry.trustOf(npmName);
    if (trust) return null;
    const entry = this.lockEntry(npmName) || this.lockEntryByNpmName(npmName);
    if (entry?.riskAcknowledged) return null;
    if (acknowledgeRisk) return null;
    return {
      status: 'risk-required',
      npmName,
      trust: null,
      note: `"${npmName}" is NOT verified: it is neither in the holai-org npm scope nor in the org-curated allowlist — installing it is at your own risk. Repeat the request with acknowledgeRisk=true to accept.`,
    };
  }

  /** find the lock entry by npm package name (the plugin may carry another name) */
  lockEntryByNpmName(npmName) {
    return Object.values(this.lock.data.plugins).find((e) => e.npmName === npmName) || null;
  }

  approvalCheck(existing, manifest, approveScopes) {
    const newScopes = diffScopes(existing?.permissions?.scopes || [], manifest.permissions?.scopes || []);
    if (approveScopes) return null;
    if (!existing) {
      return {
        status: 'approval-required',
        plugin: manifest.name,
        version: manifest.version,
        requestedScopes: manifest.permissions?.scopes || [],
        newScopes,
        note: 'first install requires admin approval — repeat the request with approveScopes=true',
      };
    }
    if (newScopes.length) {
      return {
        status: 'approval-required',
        plugin: manifest.name,
        version: manifest.version,
        requestedScopes: manifest.permissions?.scopes || [],
        newScopes,
        note: 'the new version requests additional scopes — repeat the request with approveScopes=true',
      };
    }
    return null;
  }

  async stageFromNpm(resolved) {
    const stagingTmp = path.join(config.stagingDir, `_tmp-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
    fs.mkdirSync(stagingTmp, { recursive: true });
    try {
      await this.downloadAndExtract(resolved, stagingTmp);
      const manifest = JSON.parse(fs.readFileSync(path.join(stagingTmp, 'manifest.json'), 'utf8'));
      const { errors } = validateManifest(manifest);
      if (errors.length) throw new HttpError(400, `invalid plugin manifest: ${errors.join('; ')}`);
      await this.installDeps(stagingTmp, manifest.name);
      const staging = path.join(config.stagingDir, manifest.name);
      fs.rmSync(staging, { recursive: true, force: true });
      fs.renameSync(stagingTmp, staging);
      return { staging, manifest };
    } finally {
      fs.rmSync(stagingTmp, { recursive: true, force: true });
    }
  }

  async downloadAndExtract(resolved, destDir) {
    this.publish('update.progress', { plugin: resolved.name, stage: 'download', version: resolved.version });
    const res = await fetch(resolved.tarball, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new HttpError(502, `failed to download ${resolved.tarball}: HTTP ${res.status}`);
    const tarball = path.join(destDir, 'package.tgz');
    fs.writeFileSync(tarball, Buffer.from(await res.arrayBuffer()));
    try {
      // relative paths + cwd: some tar builds (git-bash) read "C:\..." as a
      // REMOTE HOST argument and fail — absolute paths must never be args
      await execFileP('tar', ['-xzf', 'package.tgz'], { windowsHide: true, cwd: destDir });
    } catch (err) {
      throw new HttpError(500, `failed to extract plugin package (is "tar" on PATH?): ${err.message}`);
    }
    fs.rmSync(tarball, { force: true });
    // npm tarballs unpack into a "package/" root folder — flatten it.
    const root = path.join(destDir, 'package');
    if (fs.existsSync(root)) {
      for (const entry of fs.readdirSync(root)) {
        fs.renameSync(path.join(root, entry), path.join(destDir, entry));
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  async installDeps(dir, pluginName) {
    const pkgFile = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgFile)) return;
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    if (!Object.keys(pkg.dependencies || {}).length) return;
    this.publish('update.progress', { plugin: pluginName, stage: 'dependencies' });
    await execFileP(npmCmd(), ['install', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: dir,
      windowsHide: true,
      shell: process.platform === 'win32',
      // the npm cache lives in the home dir, which a hardened container
      // (read_only rootfs, docs/architecture.md) keeps unwritable — point
      // the cache at the OS temp dir instead
      env: { ...process.env, npm_config_cache: path.join(require('os').tmpdir(), 'holai-npm-cache') },
    });
  }

  async updateLock(manifest, resolved, event, { acknowledgeRisk = false } = {}) {
    const entry = this.lock.data.plugins[manifest.name] || {
      npmName: resolved.name,
      installedAt: new Date().toISOString(),
      history: [],
    };
    entry.npmName = resolved.name;
    entry.version = manifest.version;
    // the trust level lives in the lock so the UI can badge every screen
    // without re-querying npm; the risk acknowledgment persists per package
    entry.trust = await registry.trustOf(resolved.name);
    if (entry.trust) delete entry.riskAcknowledged;
    else if (acknowledgeRisk) entry.riskAcknowledged = true;
    entry.integrity = resolved.integrity || entry.integrity || null;
    // remember what the PACKAGE owns; later local edits make the update "patched"
    const cs = this.filesChecksums(this.pluginManager.pluginPath(manifest.name));
    if (Object.keys(cs).length) entry.checksums = cs;
    entry.lastUpdate = new Date().toISOString();
    entry.history = (entry.history || []).slice(-9);
    entry.history.push({ event, version: manifest.version, npmVersion: resolved.version, at: new Date().toISOString() });
    this.lock.data.plugins[manifest.name] = entry;
    this.lock.persist();
  }

  async checkUpdates() {
    const results = [];
    for (const [name, entry] of Object.entries(this.lock.data.plugins)) {
      const installed = this.pluginManager.tools[name]?.version || entry.version || null;
      let latest = null;
      let error = null;
      try {
        latest = await registry.latestVersion(entry.npmName);
      } catch (err) {
        error = err.message;
      }
      const updateAvailable = latest ? registry.compareSemver(installed, latest) === -1 : false;
      results.push({
        name,
        npmName: entry.npmName,
        installed,
        latest,
        updateAvailable,
        major: updateAvailable && registry.isMajorBump(installed, latest),
        trust: entry.trust ?? null,
        error,
      });
    }
    return results;
  }

  // ---------- staged swap with rollback ----------

  /** npm-managed = an npm package is associated with the plugin (the lock).
   *  Bundled core plugins and pure local/user plugins have no npm package:
   *  they update with the core (or by hand), never through the marketplace. */
  npmManaged(name) {
    return Boolean(this.lockEntry(name)?.npmName);
  }

  /** stored previous versions (update backups) — Roll back needs one */
  storedVersions(name) {
    const dir = path.join(config.versionsDir, name);
    if (!fs.existsSync(dir)) return [];
    try {
      return fs
        .readdirSync(dir)
        .filter((d) => fs.statSync(path.join(dir, d)).isDirectory())
        .filter((d) => !d.startsWith('pre-rollback-') && !d.startsWith('uninstalled-'))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  async migrateAndSwap(name, staging) {
    const activeDir = this.pluginManager.pluginPath(name);
    const activeStateFile = path.join(activeDir, '.plugin-state.json');
    const stateBackup = fs.existsSync(activeStateFile) ? fs.readFileSync(activeStateFile) : null;
    const oldVersion = this.pluginManager.tools[name]?.version || 'unknown';

    if (stateBackup) fs.copyFileSync(activeStateFile, path.join(staging, '.plugin-state.json'));
    this.publish('update.progress', { plugin: name, stage: 'migrate' });
    await runPendingMigrations(staging); // throws before anything is swapped

    this.publish('update.progress', { plugin: name, stage: 'swap' });
    const versionsDir = path.join(config.versionsDir, name);
    fs.mkdirSync(versionsDir, { recursive: true });
    const backupDir = path.join(versionsDir, `${oldVersion}-${Date.now()}`);
    fs.renameSync(activeDir, backupDir);
    try {
      fs.renameSync(staging, activeDir);
      this.pluginManager.unload(name);
      await this.pluginManager.load(name);
    } catch (err) {
      return this.restoreBackup(name, backupDir, stateBackup, err, 'swap failed');
    }

    this.publish('update.progress', { plugin: name, stage: 'health-check' });
    try {
      await this.healthCheck(name);
    } catch (err) {
      return this.restoreBackup(name, backupDir, stateBackup, err, 'health check failed');
    }
    return { from: oldVersion, to: this.pluginManager.tools[name].version };
  }

  async restoreBackup(name, backupDir, stateBackup, err, reason) {
    const activeDir = this.pluginManager.pluginPath(name);
    fs.rmSync(activeDir, { recursive: true, force: true });
    fs.renameSync(backupDir, activeDir);
    if (stateBackup) fs.writeFileSync(path.join(activeDir, '.plugin-state.json'), stateBackup);
    this.pluginManager.unload(name);
    await this.pluginManager.load(name).catch(() => {});
    this.publish('update.rollback', { plugin: name, reason: `${reason}: ${err.message}` });
    throw new HttpError(500, `${reason}, rolled back: ${err.message}`);
  }

  async healthCheck(name) {
    const entry = this.pluginManager.instances[name];
    if (!entry?.instance || typeof entry.instance.health !== 'function') return; // optional hook
    await withTimeout(
      Promise.resolve(entry.instance.health()),
      config.healthCheckTimeoutMs,
      'health check timed out'
    );
  }

  async rollback(name) {
    const candidates = this.storedVersions(name);
    if (!candidates.length) throw new HttpError(404, `no stored versions for "${name}"`);
    const versionsDir = path.join(config.versionsDir, name);

    const activeDir = this.pluginManager.pluginPath(name);
    if (!fs.existsSync(activeDir)) throw new HttpError(409, `plugin folder "${name}" is missing`);
    const currentVersion = this.pluginManager.tools[name]?.version || 'unknown';

    const keepDir = path.join(versionsDir, `pre-rollback-${Date.now()}`);
    fs.renameSync(activeDir, keepDir);
    fs.renameSync(path.join(versionsDir, candidates[0]), activeDir);
    this.pluginManager.unload(name);
    try {
      await this.pluginManager.load(name);
    } catch (err) {
      fs.rmSync(activeDir, { recursive: true, force: true });
      fs.renameSync(keepDir, activeDir);
      await this.pluginManager.load(name).catch(() => {});
      throw new HttpError(500, `rollback target is broken: ${err.message}`);
    }

    const to = versionFromDirName(candidates[0]);
    const entry = this.lockEntry(name);
    if (entry) {
      entry.version = to;
      entry.history = (entry.history || []).slice(-9);
      entry.history.push({ event: 'rollback', from: currentVersion, to, at: new Date().toISOString() });
      this.lock.persist();
    }
    this.audit.append({
      username: 'system',
      tool: 'plugins.rollback',
      success: true,
      args: { plugin: name },
      result: { from: currentVersion, to },
    });
    this.publish('plugin.rollback', { plugin: name, from: currentVersion, to });
    return { status: 'rolled-back', plugin: name, from: currentVersion, to };
  }

  async uninstall(name) {
    const activeDir = this.pluginManager.pluginPath(name);
    if (!this.pluginManager.tools[name] && !fs.existsSync(activeDir)) {
      throw new HttpError(404, `plugin "${name}" is not installed`);
    }
    if (fs.existsSync(activeDir)) {
      const versionsDir = path.join(config.versionsDir, name);
      fs.mkdirSync(versionsDir, { recursive: true });
      fs.renameSync(activeDir, path.join(versionsDir, `uninstalled-${Date.now()}`));
    }
    this.pluginManager.unload(name);
    delete this.lock.data.plugins[name];
    this.lock.persist();
    this.audit.append({ username: 'system', tool: 'plugins.remove', success: true, args: { plugin: name } });
    this.publish('plugin.removed', { plugin: name });
    return { status: 'removed', plugin: name };
  }

  listMigrations(name) {
    const dir = this.pluginManager.pluginPath(name);
    if (!fs.existsSync(dir)) throw new HttpError(404, `plugin "${name}" is not installed`);
    return listPluginMigrations(dir);
  }
}

function versionFromDirName(dirName) {
  return dirName.slice(0, dirName.lastIndexOf('-'));
}

module.exports = { PluginUpdater };
