const { db } = require('./db');

/**
 * Audit log — stored in the SQLite database.
 * Filter columns are extracted for real SQL queries; the full entry stays
 * JSON in the row. The database is the ONLY audit store.
 *
 * Retention: the log is a RING bounded two ways — by AGE (default 30 days,
 * admin-editable on the dashboard, persisted in the settings store) and by
 * ROW COUNT (AUDIT_CAP). Without bounds it once grew past 200 MB of state
 * polls and made every database snapshot crawl.
 */
db.exec(`CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  username TEXT,
  userId TEXT,
  tool TEXT,
  success INTEGER,
  event TEXT NOT NULL
)`);

const AUDIT_CAP = Number(process.env.AUDIT_CAP || 10000);

const insertStmt = db.prepare('INSERT INTO audit (ts, username, userId, tool, success, event) VALUES (?, ?, ?, ?, ?, ?)');

/** Append-only audit with simple query support (user/tool/from/to/limit). */
class AuditLog {
  constructor({ settingsStore } = {}) {
    this.settingsStore = settingsStore || null;
    const saved = this.settingsStore?.get('auditRetentionDays');
    this.retentionDays = Math.min(365, Math.max(1, Number(saved) || Number(process.env.AUDIT_DAYS) || 30));
    this._appends = 0;
    this.prune();
    // age-based rows only leave via the prune — re-check hourly
    this._timer = setInterval(() => this.prune(), 60 * 60 * 1000);
    if (this._timer.unref) this._timer.unref();
  }

  /** Admin-set retention (dashboard → audit page), persisted + applied now. */
  setRetention(days) {
    this.retentionDays = Math.min(365, Math.max(1, Math.round(Number(days) || 30)));
    this.settingsStore?.set('auditRetentionDays', this.retentionDays);
    this.prune(true);
    return this.retentionDays;
  }

  prune(force = false) {
    let dropped = 0;
    const cutoff = new Date(Date.now() - this.retentionDays * 86400000).toISOString();
    const old = db.prepare('SELECT COUNT(*) c FROM audit WHERE ts < ?').get(cutoff).c;
    if (old > 0) dropped += db.prepare('DELETE FROM audit WHERE ts < ?').run(cutoff).changes;
    // the row cap catches chatty installs even inside the retention window
    const total = db.prepare('SELECT COUNT(*) c FROM audit').get().c;
    if (total > AUDIT_CAP) {
      const keepFrom = db.prepare('SELECT id FROM audit ORDER BY id DESC LIMIT 1 OFFSET ?').get(AUDIT_CAP - 1)?.id;
      if (keepFrom) dropped += db.prepare('DELETE FROM audit WHERE id < ?').run(keepFrom).changes;
    }
    // reclaim the file space only when something meaningful was dropped —
    // a VACUUM on every tick would churn the disk for nothing
    if (force || dropped > 500) {
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.exec('VACUUM');
    }
    return dropped;
  }

  append(entry, opts = {}) {
    const record = { ts: opts.ts || new Date().toISOString(), ...entry };
    insertStmt.run(
      record.ts,
      record.username ?? null,
      record.userId ?? null,
      record.tool ?? null,
      record.success === undefined ? null : (record.success ? 1 : 0),
      JSON.stringify(record),
    );
    // bounded, cheap: a full age prune every 500 appends, not on every row
    if (++this._appends % 500 === 0) this.prune();
    return record;
  }

  query({ user, tool, toolExclude = false, from, to, limit = 100, offset = 0 } = {}) {
    const where = [];
    const params = [];
    if (user) { where.push('(username = ? OR userId = ?)'); params.push(user, user); }
    if (tool) {
      // include (default) or exclude — the same input, a checkbox decides
      where.push(toolExclude ? '(tool IS NULL OR tool != ?)' : 'tool = ?');
      params.push(tool);
    }
    if (from) { where.push('ts >= ?'); params.push(from); }
    if (to) { where.push('ts <= ?'); params.push(to); }
    const sql = `SELECT event FROM audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ? OFFSET ?`;
    const rows = db.prepare(sql).all(...params, Math.min(limit || 100, 1000), Math.max(offset || 0, 0));
    return rows.map((r) => JSON.parse(r.event));
  }
}

module.exports = { AuditLog };
