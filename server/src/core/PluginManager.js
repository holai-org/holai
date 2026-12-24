const fs = require('fs');
const jwt = require('jsonwebtoken');
const path = require('path');
const { HttpError } = require('./HttpError');
const { validateManifest } = require('./manifest');
const { SqlStore } = require('./sqlStore');
const { snapshot: snapshotDb } = require('./db');
const { roleSatisfies, hasAllScopes } = require('./permissions');
const { withTimeout } = require('./util');

/**
 * Core Plugin Loader: scans /server/plugins, validates manifests,
 * keeps instances, enforces permissions at call time and writes
 * the audit log for every execution.
 */
class PluginManager {
  constructor({ config, audit, publish, getEnv, getHomeInfo, consent, bus }) {
    this.config = config;
    // AI permission gate (docs/architecture.md "AI permissions & consent"):
    // manifest `control` actions pass through consent — allow / ask / deny
    // per user; device-level refinement comes from ctx.confirm in the plugin
    this.consent = consent || null;
    this.audit = audit;
    this.publish = publish;
    this.bus = bus || null;
    this.getEnv = getEnv;
    this.getHomeInfo = getHomeInfo;
    this.tools = {};      // name -> manifest
    this.instances = {};  // name -> { instance, dir }
    /** plugins exporting chat(text, ctx) register here — the FIRST enabled one answers when no tool matched */
    this.fallbacks = {};
    // enabled/disabled selection persisted in the db; an entry
    // missing from the store means "enabled" — everything enabled again
    // re-enables silently, the disable needs a ticket entry.
    this.state = new SqlStore('plugin-state', {});
    this.enabled = this.state.data; // name -> bool
    this.errors = {};     // name -> last load error
    this.httpRoutes = {}; // name -> null | [{ method, path, role, scope, handler }]
    // per-plugin event-bus subscriptions (ctx.on) — name -> [unsubscribe]
    this.eventListeners = {};
  }

  /** Toggle + persist the enabled state (routes/plugins.js). */
  setEnabled(name, on) {
    this.enabled[name] = Boolean(on);
    if (on) delete this.enabled[name]; // missing entry = enabled (one shape of truth)
    this.state.persist();
    this.publish('plugin.state', { plugin: name, enabled: Boolean(on) });
  }

  pluginPath(name) {
    return path.join(this.config.pluginsRoot, name);
  }

  isPluginDirName(name) {
    return !name.startsWith('.') && name !== 'node_modules';
  }

  loadAll() {
    fs.mkdirSync(this.config.pluginsRoot, { recursive: true });
    for (const entry of fs.readdirSync(this.config.pluginsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !this.isPluginDirName(entry.name)) continue;
      try {
        this.load(entry.name);
      } catch (err) {
        this.errors[entry.name] = err.message;
        console.error(`[plugins] failed to load "${entry.name}": ${err.message}`);
      }
    }
  }

  load(name) {
    const dir = this.pluginPath(name);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const { errors } = validateManifest(manifest);
    if (errors.length) throw new Error(`invalid manifest: ${errors.join('; ')}`);
    if (manifest.name !== name) {
      throw new Error(`folder name "${name}" must match manifest name "${manifest.name}"`);
    }
    const indexFile = path.join(dir, 'index.js');
    delete require.cache[require.resolve(indexFile)];
    const instance = require(indexFile);
    if (!instance || typeof instance.execute !== 'function') {
      throw new Error('index.js must export an object with an execute() method');
    }
    this.tools[name] = manifest;
    this.instances[name] = { instance, dir };
    // collect the plugin's own HTTP routes
    this.httpRoutes[name] = null;
    if (typeof instance.routes === 'function') {
      try {
        this.httpRoutes[name] = (instance.routes(this.ctxFor(name)) || []).map((r) => ({
          method: String(r.method || 'GET').toUpperCase(),
          path: r.path,
          role: r.role || manifest.permissions?.minRole || 'admin',
          scope: r.scope || null,
          public: Boolean(r.public),
          handler: r.handler,
        }));
        for (const r of this.httpRoutes[name]) {
          if (typeof r.handler !== 'function' || typeof r.path !== 'string') {
            throw new Error("routes() entries need a string 'path' and a 'handler' function");
          }
        }
      } catch (err) {
        this.httpRoutes[name] = null;
        throw new Error(`routes() failed: ${err.message}`);
      }
    }
    if (this.enabled[name] === undefined) this.enabled[name] = true;
    delete this.errors[name];
    if (typeof this.instances[name]?.instance?.chat === 'function') this.fallbacks[name] = this.instances[name].instance;
    else delete this.fallbacks[name];
    this.publish('plugin.loaded', { plugin: name, version: manifest.version });
    // optional warm-up (e.g. ollama preloads its model into VRAM so the FIRST
    // voice turn isn't slowed by the model load) — fire-and-forget, never fails
    if (typeof instance.warmup === 'function') {
      Promise.resolve()
        .then(() => instance.warmup(this.ctxFor(name)))
        .catch(() => {});
    }
    return manifest;
  }

  unload(name) {
    // optional stop() — plugins with timers/subscriptions unhook cleanly
    try { this.instances[name]?.instance?.stop?.(); } catch { /* never blocks unload */ }
    for (const off of this.eventListeners[name] || []) off();
    delete this.eventListeners[name];
    delete this.tools[name];
    delete this.instances[name];
    delete this.httpRoutes[name];
    delete this.fallbacks[name];
  }

  /**
   * The conversational fallback: the first ENABLED plugin that
   * exports chat(text, ctx) gets the request. Resolves null/throws when no
   * fallback is wired or it fails — callers degrade to the localized
   * "no matching tool" phrase.
   */
  async chatFallback(text, meta) {
    const name = Object.keys(this.fallbacks)
      .find((n) => this.enabled[n] !== false && this.tools[n]);
    if (!name) return null;
    return this.instances[name].instance.chat(text, this.ctxFor(name), meta);
  }

  /** Shared plugin context: data dir survives plugin updates. */
  ctxFor(name) {
    const dataDir = path.join(this.config.pluginDataRoot, name);
    fs.mkdirSync(dataDir, { recursive: true });
    return {
      plugin: name,
      dataDir,
      env: this.getEnv ? this.getEnv() : {},
      logger: makeLogger(name),
      // read-only overview of every LOADED plugin: name → { dir, dataDir,
      // manifest } — flat admin-level info (e.g. the backup plugin reads
      // manifest.backup.include dirs across plugins); never write into
      // another plugin's data dir through it
      plugins: () => Object.fromEntries(Object.entries(this.instances)
        .map(([n, e]) => [n, { dir: e.dir, dataDir: e.dataDir || path.join(this.config.pluginDataRoot, n), manifest: this.tools[n] }])),
      // path of the central holai.db + a consistent snapshot copy method
      // (backup-style plugins read/ship the whole home state with it)
      dbPath: this.config.dbPath,
      snapshot: async (to) => snapshotDb(to),
      // append-only audit access (e.g. cameras incidents) — routes may
      // log with the plugin identity; users cannot trigger arbitrary entries
      audit: this.audit,
      // plugin SQL state: ONE store per sub-name in the central
      // holai.db (`store` table) — replaces per-plugin JSON files for any
      // state that must survive updates; call ctx.sqlStore('sessions') etc.
      sqlStore: (sub) => new SqlStore(`plugin-${name}${sub ? `-${sub}` : ''}`, {}),
      // home identity snapshot (refreshed per request) — usable
      // e.g. by the chat-fallback LLM as grounding ("which language is set:")
      home: this.getHomeInfo ? this.getHomeInfo() : null,
      // tool catalog + execution for internal callers: a
      // chat-fallback model may run host tools (e.g. a websearch plugin's
      // results). Execution uses a plugin pseudouser (admin scopes — the
      // catalog is admin-curated, so the reach is acceptable; note kid
      // quiet-hours are NOT consulted here).
      listTools: () => Object.entries(this.tools)
        .map(([tn, m]) => ({ name: tn, description: m.description || '', parameters: m.parameters || { type: 'object', properties: {} } })),
      callTool: (tool, args) => this.callTool(tool, args, {
        id: null, username: `plugin-${name}`, role: 'admin', scopes: ['*'],
      }),
      // host-provided plugin API (works for npm-distributed plugins too):
      publish: (type, payload = {}) => this.publish(type, { plugin: name, ...payload }),
      // event-bus consumer side: watch EVERY home event (the same objects
      // the clients' websocket sees). The host unregisters listeners when
      // the plugin is unloaded; the returned function unsubscribes earlier.
      on: (fn) => {
        if (typeof fn !== 'function' || !this.bus) return () => {};
        const log = makeLogger(name);
        const listener = (ev) => { try { fn(ev); } catch (err) { log.warn(`event listener: ${err.message}`); } };
        this.bus.on('event', listener);
        const off = () => { this.bus.off('event', listener); };
        (this.eventListeners[name] = this.eventListeners[name] || []).push(off);
        return off;
      },
      /** short-lived admin machine JWT for plugin↔worker/internal calls */
      token: (ttl = '10m') => jwt.sign(
        { sub: `plugin-${name}`, username: `plugin-${name}`, role: 'admin', scopes: ['*'] },
        this.config.jwtSecret,
        { expiresIn: ttl },
      ),
    };
  }

  async reload(name) {
    this.unload(name);
    return this.load(name);
  }

  listInstalled() {
    const names = [...new Set([...Object.keys(this.tools), ...Object.keys(this.errors)])].sort();
    return names.map((name) => {
      const m = this.tools[name];
      return {
        name,
        version: m?.version || null,
        description: m?.description || null,
        enabled: m ? this.enabled[name] !== false : false,
        scopes: m?.permissions?.scopes || [],
        minRole: m?.permissions?.minRole || null,
        hasUi: Boolean(m?.ui?.entry),
        ui: m?.ui?.entry ? { title: m.ui.title || name, entry: m.ui.entry } : null,
        // bus events the plugin declares it publishes — the scenarios
        // editor's "Event type" autocomplete is built from these
        events: m?.events || [],
        // the tool's `action` enum — the scenarios editor lists every
        // plugin with a devices/players action as a provider even when
        // its backend is down (honest empty device list, not silence)
        toolActions: m?.parameters?.properties?.action?.enum || [],
        hasRoutes: Boolean(this.httpRoutes[name]),
        error: this.errors[name] || null,
      };
    });
  }

  /** Tools the LLM may see for this user: enabled + role >= minRole + allow-list. */
  toolsForUser(user) {
    return this.listInstalled()
      .filter((p) => p.enabled && !p.error)
      .map((p) => this.tools[p.name])
      .filter((m) => roleSatisfies(user.role, m.permissions?.minRole))
      .filter((m) => !user.allowedTools || user.allowedTools.includes(m.name));
  }

  validateArgs(args, manifest) {
    const schema = manifest.parameters || { type: 'object', properties: {} };
    const props = schema.properties || {};
    for (const key of schema.required || []) {
      if (args?.[key] === undefined) throw new HttpError(400, `missing required parameter "${key}"`);
    }
    for (const [key, value] of Object.entries(args || {})) {
      // `language` is a core-reserved transport key: the routes inject it
      // into EVERY tool call (the localization rule, docs/plugins-api.md).
      // A plugin may declare it in its schema to document its enum, but an
      // undeclared one still rides — rejecting it would break every tool
      // that has not learned the rule yet.
      if (key === 'language' && !props.language) continue;
      const spec = props[key];
      if (!spec) throw new HttpError(400, `unknown parameter "${key}"`);
      if (spec.type === 'string' && typeof value !== 'string') throw new HttpError(400, `parameter "${key}" must be a string`);
      if ((spec.type === 'number' || spec.type === 'integer') && typeof value !== 'number') throw new HttpError(400, `parameter "${key}" must be a number`);
      if (spec.type === 'boolean' && typeof value !== 'boolean') throw new HttpError(400, `parameter "${key}" must be a boolean`);
      if (Array.isArray(spec.enum) && !spec.enum.includes(value)) {
        throw new HttpError(400, `parameter "${key}" must be one of: ${spec.enum.join(', ')}`);
      }
    }
  }

  async callTool(name, args, user) {
    const manifest = this.tools[name];
    const entry = this.instances[name];
    if (!manifest || !entry) throw new HttpError(404, `Tool "${name}" not found`);
    // "missing entry = enabled" — only an explicit false disables
    if (this.enabled[name] === false) throw new HttpError(409, `Plugin "${name}" is disabled`);
    this.validateArgs(args, manifest);

    // Defense in depth: the tool list was already filtered, re-check at execution.
    if (!roleSatisfies(user.role, manifest.permissions?.minRole)) {
      throw new HttpError(403, `role "${user.role}" is below the required minRole "${manifest.permissions?.minRole}"`);
    }
    if (!hasAllScopes(user.scopes, manifest.permissions?.scopes)) {
      throw new HttpError(403, 'token is missing the scopes required by this plugin');
    }
    if (user.role === 'kid' && isQuietHours(user)) {
      throw new HttpError(403, 'outside the allowed hours for this profile');
    }

    // AI permission gate (docs/architecture.md): a manifest `control`
    // declaration marks the ACTUATING actions of a tool — `action` values
    // that change the real world (media play, vault write, scenario run …).
    // Each such call passes the user's consent (allow / ask / deny). Plugins
    // that refine down to a concrete device/scenario declare
    // `control: { plugin: true }` and gate themselves via ctx.confirm with
    // the resolved identity — the generic gate here is then skipped.
    const control = manifest.control;
    const needsControlGate =
      this.consent && control && Array.isArray(control.actions) && !control.plugin
      && (args?.action ?? args?.type) !== undefined
      && control.actions.includes(args?.action ?? args?.type);

    const started = Date.now();
    let success = true;
    let result;
    try {
      // the FULL plugin ctx (docs/plugins-api.md contract: sqlStore, publish,
      // home, listTools/callTool …) — the thin variant here used to starve
      // tools that need persistent SQL state or the event bus
      const ctx = {
        ...this.ctxFor(name),
        scopes: manifest.permissions?.scopes || [],
        // who invoked the tool — plugins build per-caller behavior on it
        // (per-user credentials); the audit log records the same identity
        user: { id: user.id, username: user.username, role: user.role, scopes: user.scopes },
        // the consent gate protects only what the AI (or a person in the
        // dashboard/app) initiates — plugin pseudouser calls (a scenario
        // cascade acting on devices) are the user's own will and must run
        // without asking; plugins skip ctx.confirm when this is false
        aiCall: !(user.id == null && String(user.username || '').startsWith('plugin-')),
      };
      // per-device / per-scenario consent refinement: the plugin calls it
      // with the RESOLVED identity after it knows what exactly would run
      ctx.confirm = this.consent
        ? (spec) => this.consent.confirm({
            user: { id: user.id, username: user.username, role: user.role },
            kind: spec?.kind || 'device',
            key: spec?.key,
            name: spec?.name || spec?.key,
          })
        : null;
      if (needsControlGate) {
        await this.consent.confirm({
          user: { id: user.id, username: user.username, role: user.role },
          kind: 'tool',
          key: name,
          name: manifest.name || name,
        });
      }
      result =
        (await withTimeout(
          Promise.resolve(entry.instance.execute(args || {}, ctx)),
          this.config.toolTimeoutMs,
          `plugin "${name}" timed out after ${this.config.toolTimeoutMs} ms`
        )) || null;
    } catch (err) {
      success = false;
      result = { success: false, error: err.message };
    }
    const durationMs = Date.now() - started;
    this.audit.append({
      userId: user.id,
      username: user.username,
      role: user.role,
      tool: name,
      args,
      success,
      durationMs,
      result: success ? result : undefined,
      error: success ? undefined : result?.error,
    });
    this.publish('tool.call', { plugin: name, username: user.username, success, durationMs });
    return result;
  }
}

function makeLogger(name) {
  const prefix = `[plugin:${name}]`;
  return {
    log: (...a) => console.log(prefix, ...a),
    info: (...a) => console.log(prefix, ...a),
    warn: (...a) => console.warn(prefix, ...a),
    error: (...a) => console.error(prefix, ...a),
  };
}

/** kid profiles may have quietHours like { start: 21, end: 7 }. */
function isQuietHours(user) {
  const qh = user.quietHours;
  if (!qh || !Number.isInteger(qh.start) || !Number.isInteger(qh.end)) return false;
  const h = new Date().getHours();
  return qh.start <= qh.end ? h >= qh.start && h < qh.end : h >= qh.start || h < qh.end;
}

module.exports = { PluginManager };
