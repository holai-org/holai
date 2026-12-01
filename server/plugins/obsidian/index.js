const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const git = require('isomorphic-git');

/**
 * Obsidian knowledge base ("second brain") plugin.
 *
 * The vault lives in the plugin data dir — <data>/plugin-data/obsidian/vault
 * — and the USER works in it with the real Obsidian app ("File → Open folder
 * as vault" on that folder). The AI side speaks to the vault through the
 * real obsidian-mcp-server (cyanheads), which drives the Obsidian app's
 * "Local REST API with MCP" community plugin:
 *
 *   - transport 'http' (Docker default): the plugin's docker-compose.yml
 *     sidecar runs the prebuilt obsidian-mcp-server image; we speak MCP
 *     streamable-HTTP to http://obsidian-mcp:3010
 *   - transport 'spawn' (bare-metal default): we spawn the vendored
 *     obsidian-mcp-server (needs node >= 24 on the host) as a stdio child
 *   - transport 'off': never connect — file fallback only
 *
 * When no MCP path answers (Obsidian app closed, sidecar down), a direct
 * file fallback still searches, reads and writes plain markdown, so the
 * agent keeps its knowledge base even without the app running.
 *
 * Every vault change — agent writes AND the user's Obsidian edits — lands
 * in a local git repo inside the vault (isomorphic-git; the core image has
 * no git binary). The manifest declares backup.include=vault, so the
 * backup plugin packs every md file into its zip (format 3).
 */

const VAULT_DIR = 'vault';
const GITIGNORE = '.obsidian/workspace.json\n.obsidian/workspace-mobile.json\n.trash/\n*.tmp\n';
const WELCOME = `# Welcome to the holai knowledge base

This vault is the household's **second brain**. Every note is plain
markdown — Obsidian shows and links them, holai's agent searches and
extends them.

## How to use
- Open this folder in Obsidian (**File → Open folder as vault**).
- Speak or write to holai: "what do we know about …" and "remember that …".
- The agent edits the same files you see here; every change is committed
  to git automatically.

## Notes for the agent
- Save new facts to \`Remembered.md\` unless the user names a better note.
- Use \`#tag\`s liberally — they are searchable.
`;
/** Inside a container 127.0.0.1 is the container itself — the user's
 *  Obsidian app (Local REST API with MCP) lives on the HOST, reachable via
 *  host.docker.internal (extra_hosts in the sidecar's compose / Docker
 *  Desktop default). Bare metal talks to the loopback directly. The app's
 *  HTTPS port (27124) is always on; its self-signed certificate is fine —
 *  the spawned server / sidecar run with OBSIDIAN_VERIFY_SSL=false. */
const IN_CONTAINER = (() => {
  try { return fs.existsSync('/.dockerenv'); } catch { return false; }
})();
const REST_URL_DEFAULT = IN_CONTAINER
  ? 'https://host.docker.internal:27124'
  : 'https://127.0.0.1:27124';
const DEFAULTS = {
  mcpMode: 'auto',                     // auto | http | spawn | off
  mcpUrl: 'http://obsidian-mcp:3010',  // sidecar from the plugin's docker-compose.yml
  restUrl: REST_URL_DEFAULT,         // Local REST API with MCP inside the user's Obsidian app
  apiKey: '',
  autoCommit: true,
};
const NOTE_EXT = new Set(['.md', '.txt', '.canvas']);
const MAX_LOCAL_READ = 256 * 1024; // fallback read cap per note
const HTTP_TIMEOUT_MS = 20000;
const PROTOCOL = '2025-03-26';

/** stdio MCP spawn: survives plugin re-require? no — each module instance owns
 *  a child; PluginManager re-require on plugin update unloads the old one. */

class ObsidianPlugin {
  constructor() {
    this.store = null;
    this.child = null;        // stdio MCP child
    this.childInit = false;   // initialize handshake done
    this.childFailed = null;  // last spawn failure (message) or 'closed'
    this.pending = new Map(); // request id → resolve/reject
    this.nextId = 1;
    this.queue = Promise.resolve(); // one call at a time (both transports)
    this.watcher = null;
    this.watchDebounce = null;
    this.mcpToolErr = null;
  }

  // ---- setup ------------------------------------------------------------

  get vaultSub() { return VAULT_DIR; }

  _init(ctx) {
    if (!this.store) this.store = ctx.sqlStore('config');
    return this.store;
  }

  cfg(ctx) {
    this._init(ctx);
    const saved = this.store.get('cfg', {});
    const env = ctx.env || {};
    const c = {
      mcpMode: ['auto', 'http', 'spawn', 'off'].includes(saved.mcpMode) ? saved.mcpMode : DEFAULTS.mcpMode,
      mcpUrl: String(env.OBSIDIAN_MCP_URL || saved.mcpUrl || DEFAULTS.mcpUrl).replace(/\/$/, ''),
      // builds before the container-aware default shipped loopback/HTTP
      // values that cannot reach the user's app — remap those defaults
      restUrl: String(env.OBSIDIAN_REST_URL
        || (['http://127.0.0.1:27123', 'http://host.docker.internal:27123'].includes(saved.restUrl)
          ? REST_URL_DEFAULT
          : saved.restUrl)
        || DEFAULTS.restUrl).replace(/\/$/, ''),
      apiKey: String(env.OBSIDIAN_API_KEY || saved.apiKey || ''),
      autoCommit: env.OBSIDIAN_AUTO_COMMIT !== undefined
        ? env.OBSIDIAN_AUTO_COMMIT !== 'false'
        : saved.autoCommit !== false,
    };
    return c;
  }

  saveCfg(ctx, patch = {}) {
    this._init(ctx);
    const next = { ...this.cfg(ctx), ...patch };
    // the env copy wins where it exists — never store a masked value
    const env = ctx.env || {};
    if (env.OBSIDIAN_API_KEY) delete next.apiKey;
    this.store.set('cfg', next);
    return this.cfg(ctx);
  }

  warmup(ctx) {
    // vault bootstrap: folder + welcome note + .gitignore, git repo on demand
    const vault = this.vault(ctx);
    fs.mkdirSync(vault, { recursive: true });
    const welcome = path.join(vault, 'Welcome.md');
    if (!fs.existsSync(welcome)) fs.writeFileSync(welcome, WELCOME);
    const gi = path.join(vault, '.gitignore');
    if (!fs.existsSync(gi)) fs.writeFileSync(gi, GITIGNORE);
    this._startWatcher(ctx);
    if (this.cfg(ctx).mcpMode === 'spawn') this._spawnPromise(this.cfg(ctx)); // async, never throws
  }

 vault(ctx) {
    return path.join(ctx.dataDir, VAULT_DIR);
  }

  // ---- vault paths -------------------------------------------------------

  /** vault-relative path → absolute, or null when it escapes the vault */
  _resolve(ctx, rel) {
    const vault = this.vault(ctx);
    const rel2 = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (rel2.split('/').includes('..')) return null;
    return path.join(vault, ...rel2.split('/'));
  }

  // ---- MCP: shared plumbing ------------------------------------------------

  queuePush(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(() => {}, () => {}); // keep the chain alive on errors
    return run;
  }

  _mcpAvailable(cfg) {
    return cfg.mcpMode === 'http' || cfg.mcpMode === 'spawn'
      || (cfg.mcpMode === 'auto' && !!cfg.mcpUrl);
  }

  /** one MCP tools/call through whichever transport is configured; throws
   *  when unreachable so the caller can fall back to the file layer */
  async mcpCall(ctx, tool, args) {
    const cfg = this.cfg(ctx);
    if (!this._mcpAvailable(cfg)) throw new Error('MCP transport disabled');
    return this.queuePush(async () => {
      if (cfg.mcpMode === 'spawn') return this._stdioCall(tool, args);
      return this._httpCall(tool, args, cfg);
    });
  }

  async _httpCall(tool, args, cfg) {
    const url = `${cfg.mcpUrl}/mcp`;
    const base = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    const call = async (body, headers = {}) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { ...base, ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      const sid = res.headers.get('mcp-session-id');
      const ctype = res.headers.get('content-type') || '';
      let raw = await res.text();
      if (ctype.includes('text/event-stream')) {
        for (const part of raw.split(/\n\n/)) {
          const line = part.split(/\n/).find((l) => l.startsWith('data:'));
          if (line) raw = line.slice(5).trim();
        }
      }
      const msg = raw ? JSON.parse(raw) : null;
      return { res, sid, msg };
    };

    let sessionId = null;
    const wrapFail = (err) => {
      const why = err?.cause?.code || err?.message || 'unreachable';
      throw new Error(
        `MCP server not reachable at ${url} (${why}) — start the sidecar `
        + `(docker compose -f server/plugins/obsidian/docker-compose.yml up -d) `
        + `or point the MCP server URL at a reachable MCP endpoint`,
      );
    };
    let init;
    try {
      init = await call({
        jsonrpc: '2.0', id: this.nextId++, method: 'initialize', params: {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: 'holai-obsidian-plugin', version: '1.0.0' },
        },
      });
    } catch (err) { wrapFail(err); }
    if (init.msg?.result) sessionId = init.sid;
    else throw new Error(`MCP init failed: ${init.msg?.error?.message || init.res.status}`);
    try {
      await call({ jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId ? { 'Mcp-Session-Id': sessionId } : {});
      const out = await call({
        jsonrpc: '2.0', id: this.nextId++, method: 'tools/call', params: { name: tool, arguments: args },
      }, sessionId ? { 'Mcp-Session-Id': sessionId } : {});
      if (out.msg?.error) throw new Error(out.msg.error.message || 'MCP tool call failed');
      if (!out.msg?.result) throw new Error('MCP returned no result');
      const texts = (out.msg.result.content || []).filter((c) => c.type === 'text').map((c) => c.text);
      if (out.msg.result.isError) throw new Error(texts.join('\n') || 'tool error');
      return texts.join('\n');
    } catch (err) {
      if (err?.cause || /fetch failed/.test(err?.message || '')) wrapFail(err);
      throw err;
    }
  }

  // stdio child (spawn mode): vendored obsidian-mcp-server, one handshake,
  // then keep the process — respawn only after a crash.
  _spawnPromise(cfg) {
    if (this.child) return;
    if (!cfg || !cfg.apiKey) { this.childFailed = 'no API key configured'; return; }
    let entry;
    try { entry = require.resolve('obsidian-mcp-server'); } catch {
      try { entry = require.resolve('obsidian-mcp-server/dist/index.js'); } catch {
        this.childFailed = 'obsidian-mcp-server is not installed (run npm install in the plugin folder)';
        return;
      }
    }
    this.childFailed = null;
    const child = spawn(process.execPath, [entry], {
      env: {
        ...process.env,
        OBSIDIAN_API_KEY: cfg.apiKey,
        OBSIDIAN_BASE_URL: cfg.restUrl,
        OBSIDIAN_VERIFY_SSL: 'false',
        MCP_TRANSPORT_TYPE: 'stdio',
        MCP_LOG_LEVEL: 'error',
        OTEL_ENABLED: 'false',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.childInit = false;
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; } // server log noise
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || 'MCP request failed'));
          else resolve(msg.result);
        }
      }
    });
    child.stderr.on('data', () => {}); // the server logs to stderr — noise
    child.on('exit', () => {
      for (const [, p] of this.pending) p.reject(new Error('obsidian-mcp-server exited'));
      this.pending.clear();
      this.child = null;
      this.childInit = false;
      if (!this.childFailed) this.childFailed = 'obsidian-mcp-server exited (node < 24? vault REST API down?)';
    });
  }

  _request(child, method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); }
      catch (err) { this.pending.delete(id); reject(err); }
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('MCP request timed out')); }
      }, HTTP_TIMEOUT_MS).unref();
    });
  }

  async _stdioCall(tool, args) {
    if (!this.child) { this._spawnPromise(); if (!this.child) throw new Error(this.childFailed || 'MCP spawn unavailable'); }
    if (!this.childInit) {
      const res = await this._request(this.child, 'initialize', {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: 'holai-obsidian-plugin', version: '1.0.0' },
      });
      void res;
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      this.childInit = true;
    }
    void cfg;
    const result = await this._request(this.child, 'tools/call', { name: tool, arguments: args });
    if (result.isError) {
      const text = (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      throw new Error(text || 'tool error');
    }
    return (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  }

  // ---- local file fallback -------------------------------------------------

  _mdFiles(ctx) {
    const vault = this.vault(ctx);
    const out = [];
    const walk = (dir) => {
      let names = [];
      try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const n of names) {
        const p = path.join(dir, n.name);
        if (n.isDirectory()) {
          if (n.name === '.git' || n.name === '.obsidian') continue;
          walk(p);
        } else if (NOTE_EXT.has(path.extname(n.name).toLowerCase())) {
          out.push(p);
        }
      }
    };
    walk(vault);
    return out;
  }

  _localRead(ctx, rel) {
    const p = this._resolve(ctx, rel);
    if (!p) throw new Error('note path escapes the vault');
    if (!NOTE_EXT.has(path.extname(p).toLowerCase())) throw new Error('only .md / .txt / .canvas notes are readable');
    let data;
    try { data = fs.readFileSync(p); } catch { throw new Error(`note not found: ${rel}`); }
    const text = data.length > MAX_LOCAL_READ ? `${data.subarray(0, MAX_LOCAL_READ).toString('utf8')}\n… (truncated)` : data.toString('utf8');
    return text;
  }

  _localWrite(ctx, rel, content) {
    const p = this._resolve(ctx, rel);
    if (!p) throw new Error('note path escapes the vault');
    if (!NOTE_EXT.has(path.extname(p).toLowerCase())) throw new Error('only .md / .txt / .canvas notes can be written');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, String(content ?? ''));
    return true;
  }

  _localAppend(ctx, rel, content, heading) {
    const p = this._resolve(ctx, rel);
    if (!p) throw new Error('note path escapes the vault');
    if (!NOTE_EXT.has(path.extname(p).toLowerCase())) throw new Error('only .md / .txt / .canvas notes can be written');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    let text = '';
    try { text = fs.readFileSync(p, 'utf8'); } catch { /* new note */ }
    if (heading) {
      const re = new RegExp(`^#{1,6}\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\S\\n]*$`, 'im');
      const m = re.exec(text);
      if (m) {
        const after = text.slice(m.index + m[0].length).replace(/^\n*/, '');
        text = `${text.slice(0, m.index + m[0].length)}\n${content}\n\n${after}`;
      } else {
        text += `\n\n## ${heading}\n\n${content}\n`;
      }
    } else {
      text = text.replace(/\n*$/, `\n${content}\n`);
    }
    fs.writeFileSync(p, text);
    return true;
  }

  _localList(ctx, rel = '', depth = 2, limit = 100) {
    const base = this._resolve(ctx, rel || '');
    if (!base) throw new Error('note path escapes the vault');
    const vault = this.vault(ctx);
    if (!path.resolve(base).startsWith(path.resolve(vault))) throw new Error('list start must stay in the vault');
    const entries = [];
    const walk = (dir, relPath, d) => {
      if (d < 0 || entries.length >= limit) return;
      let names = [];
      try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const n of names) {
        if (entries.length >= limit) return;
        if (n.name.startsWith('.')) continue;
        const sub = relPath ? `${relPath}/${n.name}` : n.name;
        const abs = path.join(dir, n.name);
        if (n.isDirectory()) {
          entries.push({ path: `${sub}/`, type: 'directory' });
          walk(abs, sub, d - 1);
        } else if (NOTE_EXT.has(path.extname(n.name).toLowerCase())) {
          entries.push({ path: sub, type: 'file' });
        }
      }
    };
    walk(base, String(rel || '').replace(/^\/+|\/+$/g, ''), Math.max(0, Math.min(20, depth - 1)));
    return { entries, truncated: entries.length >= limit };
  }

  _localDelete(ctx, rel) {
    const p = this._resolve(ctx, rel);
    if (!p) throw new Error('note path escapes the vault');
    if (path.dirname(p) === this.vault(ctx) && rel === 'Welcome.md') throw new Error('Welcome.md cannot be deleted');
    if (!NOTE_EXT.has(path.extname(p).toLowerCase())) throw new Error('only .md / .txt / .canvas notes can be deleted');
    fs.rmSync(p, { force: true });
    return true;
  }

  _localTags(ctx, limit = 200) {
    const tags = new Map();
    for (const file of this._mdFiles(ctx)) {
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const add = (t) => {
        if (!t || t.length > 64) return;
        tags.set(t, (tags.get(t) || 0) + 1);
      };
      const fm = /^---\n([\s\S]*?)\n---/.exec(text);
      if (fm) {
        const block = fm[1];
        const inlineList = /tags:\s*\[([^\]]*)\]/.exec(block);
        if (inlineList) inlineList[1].split(',').forEach((t) => add(t.trim().replace(/^["']|["']$/g, '')));
        const dash = block.match(/^\s*-\s*([#]?[\w/]+)/gm);
        if (/tags:/i.test(block) && dash && !inlineList) dash.forEach((d) => add(d.replace(/^\s*-\s+/, '')));
      }
      const body = fm ? text.slice(fm[0].length) : text;
      for (const t of body.matchAll(/(?:^|\s)#([\w][\w\/-]{0,63})/g)) add(t[1]);
    }
    return [...tags.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, Math.max(1, Math.min(10000, limit)))
      .map(([tag, count]) => ({ tag, count }));
  }

  _localSearch(ctx, query, limit = 20) {
    const tokens = String(query || '').split(/\s+/).filter(Boolean).map((t) => t.toLowerCase());
    if (!tokens.length) return { hits: [], total: 0 };
    const hits = [];
    for (const file of this._mdFiles(ctx)) {
      const rel = path.relative(this.vault(ctx), file).replace(/\\/g, '/');
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const low = text.toLowerCase();
      const nameHit = rel.toLowerCase().includes(tokens[0]);
      const contentHits = tokens.filter((t) => low.includes(t));
      const score = contentHits.length + (nameHit ? 2 : 0);
      if (!score) continue;
      let snippet = '';
      const first = low.indexOf(tokens[0]);
      if (first >= 0) {
        const from = Math.max(0, first - 60);
        snippet = text.slice(from, from + 160).replace(/\s+/g, ' ').trim();
      }
      hits.push({ path: rel, score, snippet });
      if (hits.length >= limit * 3) break;
    }
    hits.sort((a, b) => b.score - a.score);
    return { hits: hits.slice(0, limit), total: hits.length };
  }

  // ---- git (isomorphic-git — the vault is a real repo) -----------------------

  _gitOpts(ctx) {
    return { fs, dir: this.vault(ctx) };
  }

  async _ensureRepo(ctx) {
    const dir = this.vault(ctx);
    try {
      await git.log({ ...this._gitOpts(ctx), depth: 1 });
    } catch {
      await git.init({ ...this._gitOpts(ctx), defaultBranch: 'main' });
      await git.setConfig({ ...this._gitOpts(ctx), path: 'user.name', value: 'holai' });
      await git.setConfig({ ...this._gitOpts(ctx), path: 'user.email', value: 'holai@localhost' });
    }
  }

  /** stage every vault change and commit; empty tree → skip silently */
  async commitAll(ctx, message = 'vault sync') {
    await this._ensureRepo(ctx);
    const matrix = await git.statusMatrix(this._gitOpts(ctx));
    const changed = matrix.filter(([, head, work, stage]) => head !== 1 || work !== 1 || stage !== 1);
    for (const [file, , work] of changed) {
      if (work === 0) await git.remove({ ...this._gitOpts(ctx), filepath: file });
      else await git.add({ ...this._gitOpts(ctx), filepath: file });
    }
    if (!changed.length) return { committed: false };
    const oid = await git.commit({ ...this._gitOpts(ctx), message, noUpdateBranch: false });
    return { committed: true, oid: oid.slice(0, 10) };
  }

  async history(ctx, limit = 10) {
    await this._ensureRepo(ctx);
    try {
      const commits = await git.log({ ...this._gitOpts(ctx), depth: Math.max(1, Math.min(200, limit || 10)), force: true });
      return commits.map((c) => ({
        hash: c.oid.slice(0, 8),
        time: c.commit.author.timestamp * 1000,
        author: c.commit.author.name,
        message: c.commit.message.split('\n')[0],
      }));
    } catch {
      return [];
    }
  }

  _startWatcher(ctx) {
    if (this.watcher) return;
    const vault = this.vault(ctx);
    try {
      this.watcher = fs.watch(vault, { recursive: true }, () => {
        if (!this.cfg(ctx).autoCommit) return;
        clearTimeout(this.watchDebounce);
        this.watchDebounce = setTimeout(() => {
          this.commitAll(ctx, 'vault sync (file changes)').catch(() => {});
        }, 2500);
      });
      this.watcher.on('error', () => {}); // a dying watcher must never crash the plugin
    } catch { /* platform without recursive watch — git still works manually */ }
  }

  /** stop the fs watcher (plugin unload / data-dir swap during restore) */
  shutdown(ctx) {
    if (this.watcher) { try { this.watcher.close(); } catch { /* already gone */ } }
    this.watcher = null;
    if (this.watchDebounce) clearTimeout(this.watchDebounce);
    if (this.child) { try { this.child.kill(); } catch { /* already dead */ } this.child = null; }
    this.childInit = false;
    this.pending.clear();
  }

  // ---- stats ------------------------------------------------------------------

  stats(ctx) {
    const vault = this.vault(ctx);
    let notes = 0;
    let bytes = 0;
    for (const f of this._mdFiles(ctx)) {
      notes++;
      try { bytes += fs.statSync(f).size; } catch { /* vanished mid-walk */ }
    }
    const cfg = this.cfg(ctx);
    // the path the DESKTOP app opens: in the container layout the compose
    // file bind-mounts the vault to <repo>/server/data/plugin-data/obsidian/
    // vault on the host; a bare-metal server already runs on a PC path
    const hostPath = vault.startsWith('/app/data')
      ? 'server/data/plugin-data/obsidian/vault'
      : vault;
    return {
      vault,
      hostPath,
      notes,
      bytes,
      lastCommit: null,
      mode: cfg.mcpMode,
      mcpConfigured: this._mcpAvailable(cfg),
      note: this.mcpToolErr,
    };
  }

  // ---- the TOOL (called by the AI agent) ----------------------------------------

  async execute(args, ctx) {
    try {
      return await this._execute(args, ctx);
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async _execute(args, ctx) {
    this._init(ctx);
    try {
      switch (args?.action) {
        case 'search': return await this.toolSearch(ctx, args);
        case 'read': return await this.toolRead(ctx, args);
        case 'write': return await this.toolWrite(ctx, args);
        case 'append': return await this.toolAppend(ctx, args);
        case 'list': return await this.toolList(ctx, args);
        case 'tags': return await this.toolTags(ctx, args);
        case 'delete': return await this.toolDelete(ctx, args);
        case 'history': return await this.toolHistory(ctx, args);
        case 'status': return this.status(ctx, true);
        default: return { success: false, error: `unknown action "${args?.action}" (search | read | write | append | list | tags | delete | history | status)` };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  _limit(args, cap) {
    const n = Number(args?.limit);
    if (!Number.isFinite(n)) return cap;
    return Math.max(1, Math.min(cap, Math.round(n)));
  }

  async toolSearch(ctx, args) {
    const limit = this._limit(args, 20);
    let via = 'mcp';
    let out;
    try {
      const text = await this.mcpCall(ctx, 'obsidian_search_notes', {
        mode: 'text', query: String(args?.query || ''), maxMatchesPerHit: 3,
      });
      out = text;
    } catch (err) {
      this.mcpToolErr = err.message;
      via = 'file-fallback';
      if (!String(args?.query || '').trim()) {
        return { success: false, error: 'search needs a query' };
      }
      out = this._localSearch(ctx, args.query, limit);
    }
    return this._ok(`searched the vault for "${args?.query}"`, { via, ...(typeof out === 'string' ? { result: out } : out), query: args?.query ?? null });
  }

  async toolRead(ctx, args) {
    let via = 'mcp';
    let out;
    try {
      out = await this.mcpCall(ctx, 'obsidian_get_note', { target: String(args?.path || ''), format: 'content' });
    } catch (err) {
      this.mcpToolErr = err.message;
      via = 'file-fallback';
      out = this._localRead(ctx, args?.path);
    }
    return this._ok(`read ${args?.path} from the vault`, { via, path: args?.path ?? null, content: out });
  }

  async toolWrite(ctx, args) {
    let text = String(args?.content ?? '');
    let via = 'mcp';
    try {
      await this.mcpCall(ctx, 'obsidian_write_note', { target: String(args?.path || ''), content: text, overwrite: true });
    } catch (err) {
      this.mcpToolErr = err.message;
      via = 'file-fallback';
      this._localWrite(ctx, args?.path, text);
    }
    await this.commitAll(ctx, `agent: ${args?.path ?? ''} (write)`).catch(() => {});
    return this._ok(`saved ${args?.path} to the vault${via === 'file-fallback' ? ' (Obsidian offline — direct file write)' : ''}`, { via, path: args?.path ?? null, bytes: Buffer.byteLength(text) });
  }

  async toolAppend(ctx, args) {
    let text = String(args?.content ?? '');
    const head = args?.heading ? String(args.heading) : undefined;
    const created = (() => {
      try { return fs.existsSync(this._resolve(ctx, args?.path)); } catch { return false; }
    })();
    let via = 'mcp';
    try {
      const mcpArgs = { target: String(args?.path || ''), content: text };
      if (!created) mcpArgs.overwrite = false;
      await this.mcpCall(ctx, 'obsidian_append_to_note', mcpArgs);
    } catch (err) {
      this.mcpToolErr = err.message;
      via = 'file-fallback';
      this._localAppend(ctx, args?.path, text, head);
    }
    await this.commitAll(ctx, `agent: ${args?.path ?? ''} (append)`).catch(() => {});
    return this._ok(`added text to ${args?.path}${created ? '' : ' (new note)'}${via === 'file-fallback' ? ' (Obsidian offline — direct file append)' : ''}`, { via, path: args?.path ?? null });
  }

  async toolList(ctx, args) {
    let via = 'mcp';
    let out;
    try {
      out = await this.mcpCall(ctx, 'obsidian_list_notes', {
        path: String(args?.path || ''), depth: 3,
      });
    } catch (err) {
      this.mcpToolErr = err.message;
      via = 'file-fallback';
      out = this._localList(ctx, args?.path, 3, this._limit(args, 100));
    }
    return this._ok(`listed the vault`, { via, ...(typeof out === 'string' ? { result: out } : out) });
  }

  async toolTags(ctx, args) {
    let via = 'mcp';
    let out;
    try {
      out = await this.mcpCall(ctx, 'obsidian_list_tags', { limit: this._limit(args, 200) });
    } catch (err) {
      this.mcpToolErr = err.message;
      via = 'file-fallback';
      out = this._localTags(ctx, this._limit(args, 200));
    }
    return this._ok('listed vault tags', { via, tags: out });
  }

  async toolDelete(ctx, args) {
    if (args?.confirm !== true) return { success: false, error: 'delete needs confirm=true' };
    let via = 'mcp';
    try {
      await this.mcpCall(ctx, 'obsidian_delete_note', { target: String(args?.path || '') });
    } catch (err) {
      this.mcpToolErr = err.message;
      via = 'file-fallback';
      this._localDelete(ctx, args?.path);
    }
    await this.commitAll(ctx, `agent: ${args?.path ?? ''} (delete)`).catch(() => {});
    return this._ok(`deleted ${args?.path} from the vault`, { via, path: args?.path ?? null });
  }

  async toolHistory(ctx, args) {
    const items = await this.history(ctx, this._limit(args, 10));
    return this._ok(`vault history has ${items.length} commits`, { commits: items });
  }

  _ok(message, data) {
    return { success: true, message, data };
  }

  status(ctx, asTool = false) {
    const s = this.stats(ctx);
    return {
      success: true,
      message: `vault: ${s.notes} notes, ${Math.round(s.bytes / 1024)} KB; Obsidian bridge: ${s.mcpConfigured ? 'configured' : 'not reachable'}`,
      data: { ...s, apiKeySet: !!this.cfg(ctx).apiKey },
    };
  }

  // ---- admin HTTP -----------------------------------------------------------

  routes(ctx) {
    return [
      {
        method: 'GET', path: '/vault', role: 'user',
        handler: (req, res) => res.json(this.stats(ctx)),
      },
      {
        method: 'GET', path: '/history', role: 'user',
        handler: async (req, res) => {
          const commits = await this.history(ctx, Number(req.query.limit) || 20);
          res.json({ commits });
        },
      },
      {
        method: 'PUT', path: '/settings', role: 'admin',
        handler: (req, res) => {
          const b = req.body || {};
          const patch = {};
          if (['auto', 'http', 'spawn', 'off'].includes(b.mcpMode)) patch.mcpMode = b.mcpMode;
          if (typeof b.mcpUrl === 'string') patch.mcpUrl = b.mcpUrl.trim();
          if (typeof b.restUrl === 'string') patch.restUrl = b.restUrl.trim();
          if (typeof b.apiKey === 'string') patch.apiKey = b.apiKey.trim(); // '' keeps nothing saved → env wins
          if (typeof b.autoCommit === 'boolean') patch.autoCommit = b.autoCommit;
          const saved = this.saveCfg(ctx, patch);
          if (this.watcher) this.shutdown(ctx);
          if (saved.mcpMode === 'spawn') this.warmup(ctx);
          else this._startWatcher(ctx);
          res.json({ ok: true, settings: this.publicCfg(ctx) });
        },
      },
      {
        method: 'GET', path: '/settings', role: 'user',
        handler: (req, res) => res.json(this.publicCfg(ctx)),
      },
      {
        method: 'POST', path: '/test', role: 'admin',
        handler: async (req, res) => {
          try {
            const started = Date.now();
            const tools = await this.mcpCall(ctx, 'obsidian_search_notes', { mode: 'text', query: 'Welcome', maxMatchesPerHit: 1 });
            res.json({ ok: true, ms: Date.now() - started, sample: String(tools || '').slice(0, 400) });
          } catch (err) {
            res.json({ ok: false, error: err.message.slice(0, 300) });
          }
        },
      },
      {
        method: 'POST', path: '/commit', role: 'admin',
        handler: async (req, res) => {
          try {
            const out = await this.commitAll(ctx, String(req.body?.message || 'manual commit from the dashboard'));
            this._startWatcher(ctx);
            res.json({ ok: true, ...out });
          } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
          }
        },
      },
    ];
  }

  /** settings as the UI sees them — the API key never echoes back */
  publicCfg(ctx) {
    const c = this.cfg(ctx);
    return {
      mcpMode: c.mcpMode,
      mcpUrl: c.mcpUrl,
      restUrl: c.restUrl,
      autoCommit: c.autoCommit,
      apiKeySet: !!c.apiKey,
      vault: this.vault(ctx),
    };
  }
}

module.exports = new ObsidianPlugin();
