const crypto = require('crypto');
const { SqlStore } = require('./sqlStore');
const { HttpError } = require('./HttpError');

/**
 * AI permission gate (docs/architecture.md "AI permissions & consent").
 *
 * Three modes per subject, PER USER:
 *   allow — the AI may use it freely
 *   ask   (default) — every use asks the user first (dialog in the app,
 *                     spoken yes/no on the speaker)
 *   deny  — the AI may not use it at all
 *
 * Subjects (kind + key):
 *   provider — an external AI service (openrouter, openai, anthropic …):
 *              queries must not leave the home without consent
 *   tool     — an agent tool as a whole (media_library, obsidian …)
 *   device   — one controllable device (tuya control, manage_light rooms)
 *   scenario — one user-defined scenario (AI-triggered run)
 *
 * User-authored logic runs WITHOUT the gate: scenario auto-fires (event,
 * condition, schedule) and scenario-chain steps are the user's own will.
 * The gate protects only what the AI initiates.
 */
const KINDS = ['provider', 'tool', 'device', 'scenario'];
const MODES = ['allow', 'ask', 'deny'];
const DEFAULT_MODE = 'ask';

/** Providers whose queries leave the home — the always-gated set. */
const EXTERNAL_PROVIDERS = ['openrouter', 'openai', 'anthropic'];

class ConsentService {
  constructor({ settingsStore, publish, audit, waitMs = 45000, log = console }) {
    this.store = new SqlStore('aiPermissions', { users: {} });
    this.publish = publish;
    this.audit = audit;
    this.waitMs = waitMs;
    this.log = log;
    this.pending = new Map(); // id → { id, userId, username, kind, key, name, at, resolve }
  }

  users() {
    return this.store.data.users || (this.store.data.users = {});
  }

  bucket(userId, kind) {
    const u = this.users()[String(userId)] || (this.users()[String(userId)] = {});
    return u[kind] || (u[kind] = {});
  }

  modeFor(userId, kind, key) {
    if (!KINDS.includes(kind)) return DEFAULT_MODE;
    const mode = this.bucket(userId, kind)[String(key || '')];
    return MODES.includes(mode) ? mode : DEFAULT_MODE;
  }

  setMode(userId, kind, key, mode, actor = 'system') {
    if (!KINDS.includes(kind)) throw new HttpError(400, `unknown permission kind "${kind}"`);
    if (!MODES.includes(mode)) throw new HttpError(400, `mode must be one of: ${MODES.join(', ')}`);
    const was = this.modeFor(userId, kind, key);
    this.bucket(userId, kind)[String(key)] = mode;
    this.store.persist();
    this.audit.append({
      tool: 'permissions',
      username: actor,
      args: { kind, key, mode, was, userId: String(userId) },
      success: true,
    });
    this.publish('permissions.changed', { userId: String(userId), kind, key, mode });
  }

  modes(userId) {
    const u = this.users()[String(userId)] || {};
    const out = {};
    for (const kind of KINDS) out[kind] = { ...(u[kind] || {}) };
    return out;
  }

  /**
   * The gate. Returns silently when allowed; throws HttpError 403 when
   * denied or when the user did not confirm in time. Plugins call it via
   * ctx.confirm({ kind, key, name }) — an older core without the hook is
   * tolerated by optional-call on the plugin side.
   */
  async confirm({ user, kind, key, name = '', timeoutMs = this.waitMs }) {
    const userId = String(user?.id ?? 'guest');
    const mode = this.modeFor(userId, kind, key);
    if (mode === 'allow') return true;
    if (mode === 'deny') {
      throw new HttpError(403, `the AI is not allowed to use ${kind} "${key}" (permission: deny)`);
    }
    // dedupe: an identical open request (same user + subject) is joined so
    // a retry does not stack a second dialog on the first one
    const dedupeKey = `${userId}|${kind}|${key}`;
    for (const p of this.pending.values()) {
      if (`${p.userId}|${p.kind}|${p.key}` === dedupeKey) {
        return p.promise; // resolves true or throws — same decision for both callers
      }
    }
    const id = crypto.randomUUID();
    const request = {
      id,
      userId,
      username: user?.username || String(userId),
      kind,
      key: String(key),
      name: String(name || key),
      at: new Date().toISOString(),
    };
    const promise = new Promise((resolve, reject) => {
      request.resolve = ({ allow, always, reason }) => {
        this.pending.delete(id);
        this.publish('consent.done', { id, allow, kind, key });
        if (!allow) {
          reject(new HttpError(403, reason || `the AI use of ${kind} "${name}" was not confirmed`));
          return;
        }
        if (always) this.setMode(userId, kind, key, 'allow', user?.username || String(userId));
        resolve(true);
      };
    });
    this.pending.set(id, request);
    request.promise = promise;
    // plain snapshot on the wire — the live entry carries resolve/promise
    this.publish('consent.request', {
      id, userId, username: request.username, kind, key, name: request.name, at: request.at, timeoutMs,
    });
    this.log.log(`[consent] request ${id}: ${kind} "${name}" for ${request.username} (waiting up to ${Math.round(timeoutMs / 1000)} s)`);
    const timer = setTimeout(() => {
      if (this.pending.has(id)) {
        request.resolve({ allow: false, reason: `no answer — the AI use of ${kind} "${name}" expired` });
      }
    }, timeoutMs);
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The user (or an admin) answers a pending request. */
  respond(id, { allow, always }, responder) {
    const p = this.pending.get(String(id || ''));
    if (!p) throw new HttpError(404, 'no such pending consent request (already answered or expired)');
    if (responder.id !== p.userId && responder.role !== 'admin') {
      throw new HttpError(403, 'only the requesting user (or an admin) may answer this request');
    }
    p.resolve({ allow: allow === true, always: allow === true && always === true });
    return { ok: true };
  }

  /** Open requests: one user's own, or all for an admin. */
  pendingFor(user) {
    const list = [...this.pending.values()].map(({ resolve, promise, ...rest }) => rest);
    if (user.role === 'admin') return list;
    return list.filter((r) => r.userId === String(user.id));
  }
}

module.exports = { ConsentService, EXTERNAL_PROVIDERS, KINDS, MODES, DEFAULT_MODE };
