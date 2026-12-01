const { db } = require('./db');

/**
 * SQLite-backed state: users, settings, env, plugin
 * selection and the plugin lock all live in holai.db — one `store`
 * table, one row per logical store, JSON-encoded value. The interface is a
 * drop-in for the old JsonStore (`data` + get/set/persist), so routes and
 * services are untouched. The database is the ONLY persistent layer — no
 * JSON fallback, no migration from legacy files.
 */
db.exec('CREATE TABLE IF NOT EXISTS store (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

const selectStmt = db.prepare('SELECT value FROM store WHERE key = ?');
const upsertStmt = db.prepare('INSERT INTO store (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

class SqlStore {
  constructor(key, defaults = {}) {
    this.key = key;
    this.defaults = defaults;
    this.data = this._load();
  }

  _load() {
    const row = selectStmt.get(this.key);
    if (row) {
      try { return JSON.parse(row.value); } catch { /* corrupt row — fall through to defaults */ }
    }
    this.persist(this.defaults);
    return this.defaults;
  }

  get(key, fallback) {
    const value = this.data[key];
    return value === undefined ? fallback : value;
  }

  set(key, value) {
    this.data[key] = value;
    this.persist();
    return value;
  }

  /** Keep the JsonStore signature — writes the whole object to its row. */
  persist(data = this.data) {
    upsertStmt.run(this.key, JSON.stringify(data ?? this.data));
  }
}

module.exports = { SqlStore };
