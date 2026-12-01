const { db } = require('./db');

/**
 * Audit log — stored in the SQLite database.
 * Filter columns are extracted for real SQL queries; the full entry stays
 * JSON in the row. The database is the ONLY audit store.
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

const insertStmt = db.prepare('INSERT INTO audit (ts, username, userId, tool, success, event) VALUES (?, ?, ?, ?, ?, ?)');

/** Append-only audit with simple query support (user/tool/from/to/limit). */
class AuditLog {
  constructor() { }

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
