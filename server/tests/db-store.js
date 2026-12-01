/**
 * SQLite state consolidation: users/settings/env/plugin-state
 * + audit live in holai.db (`store` + `audit` tables) — the only persistent
 * layer, no JSON fallback/migration. Fresh temp DB; no server started:
 *   node tests/db-store.js
 */
process.env.DB_PATH = require('path').join(require('os').tmpdir(), `holai-test-${process.pid}.db`);

let failures = 0;
const check = (name, cond, extra) =>
  cond ? console.log(`ok   ${name}`) : (failures++, console.log(`FAIL ${name}${extra ? ` — ${JSON.stringify(extra).slice(0, 200)}` : ''}`));

const fs = require('fs');
const path = require('path');

// isolate from the dev machine's real server/data
process.env.DATA_DIR = fs.mkdtempSync(path.join(require('os').tmpdir(), 'holai-test-data-'));

const { SqlStore } = require('../src/core/sqlStore');
const { AuditLog } = require('../src/core/audit');
const { db } = require('../src/core/db');

const users = new SqlStore('users', {});
users.data['11111111-1111-1111-1111-111111111111'] = { id: '11111111-1111-1111-1111-111111111111', username: 'ma', role: 'user' };
users.persist();
check('values survive a NEW instance (db is the sole source of truth)',
  Object.keys(new SqlStore('users').data).length === 1);

// generic store semantics (same as JsonStore: get/set/data/persist)
const settings = new SqlStore('settings', { aiProvider: { type: 'mock' } });
check('defaults used for a fresh store', settings.get('aiProvider').type === 'mock');
settings.set('speech', { sttLanguage: 'ru' });
check('set() is durable across instances', new SqlStore('settings').get('speech').sttLanguage === 'ru', settings.data);
settings.data.aiProvider = { type: 'ollama', model: 'qwen3:1.7b' };
settings.persist();
check('.data mutation + persist() works like JsonStore', settings.get('aiProvider').model === 'qwen3:1.7b');
check('one db row per logical store (upserts overwrite)', (() => {
  const n = db.prepare("SELECT COUNT(DISTINCT key) AS n FROM store WHERE key IN ('users','settings','env')").get().n;
  return n === 2; // users + settings so far
})());

// plugin-state shape check (PluginManager treats "missing entry = enabled")
const state = new SqlStore('plugin-state');
state.set('google_docs', false);
check('plugin-state disabled key persisted', new SqlStore('plugin-state').get('google_docs') === false);

// audit: append → SQL query filters + limit order (newest first)
const audit = new AuditLog();
audit.append({ username: 'admin', tool: 'chat', success: true, args: { text: 'q1' } });
audit.append({ username: 'pa', tool: 'tools', success: false, args: { tool: 'cameras' } });
audit.append({ username: 'admin', tool: 'chat', success: true, args: { text: 'q2' } });
const all = audit.query({ limit: 10 });
check('audit returns newest first', all[0].args.text === 'q2' && all.length === 3, all);
check('audit filtered by tool', audit.query({ tool: 'chat' }).length === 2);
check('audit filtered by user', audit.query({ user: 'pa' }).length === 1);
const small = audit.query({ limit: 1 });
check('audit limit', small.length === 1 && small[0].args.text === 'q2', small);

try { fs.rmSync(process.env.DB_PATH, { force: true }); } catch { } // Windows keeps the handle open — ignore
try { fs.rmSync(`${process.env.DB_PATH}-wal`, { force: true }); } catch { }
try { fs.rmSync(`${process.env.DB_PATH}-shm`, { force: true }); } catch { }
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall db-store checks passed');
process.exit(failures ? 1 : 0);
