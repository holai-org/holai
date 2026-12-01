const fs = require('fs');
const path = require('path');
const config = require('../config');

/**
 * SQLite home database: the ONLY persistent state layer — a consistent
 * snapshot lives in config.dbPath (default inside the data dir, overridable
 * via DB_PATH). Prefers better-sqlite3; falls back to the built-in
 * `node:sqlite` module (Node >= 22) when the native module is unavailable.
 */
const DB_PATH = config.dbPath;

/** Pre-0.3 installs kept the db in the server root — one-time move into the
 *  data dir. Only for the DEFAULT path resolution: an explicit DB_PATH is a
 *  deliberate placement ("this db, here") and must not get hijacked. */
function migrateLegacyPath() {
  if (process.env.DB_PATH) return;
  const legacy = path.join(config.serverRoot, 'holai.db');
  if (path.resolve(legacy) === path.resolve(DB_PATH)) return;
  if (!fs.existsSync(legacy) || fs.existsSync(DB_PATH)) return;
  try {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(legacy + suffix)) fs.renameSync(legacy + suffix, DB_PATH + suffix);
    }
    console.log(`[db] moved the home database: ${legacy} -> ${DB_PATH}`);
  } catch (err) {
    console.warn(`[db] could not move ${legacy} into the data dir: ${err.message}`);
  }
}

function open() {
  try {
    const Database = require('better-sqlite3');
    const db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    return db;
  } catch (err) {
    console.warn(`[db] better-sqlite3 unavailable (${err.message}); falling back to node:sqlite`);
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(DB_PATH);
  }
}

migrateLegacyPath();

/** The backup plugin stages a restore as `<dbPath>.pending`; swap it in
 *  HERE, before any connection opens: old WAL sidecars belong to a
 *  other database and would corrupt a different main file. */
function consumePendingRestore() {
  const pending = `${DB_PATH}.pending`;
  if (!fs.existsSync(pending)) return;
  try {
    for (const suffix of ['-wal', '-shm']) {
      try { fs.unlinkSync(DB_PATH + suffix); } catch { /* may be absent */ }
    }
    fs.renameSync(pending, DB_PATH);
    console.log(`[db] applied a staged restore: ${pending} -> ${DB_PATH}`);
  } catch (err) {
    console.warn(`[db] could not apply the staged restore: ${err.message}`);
  }
}

consumePendingRestore();
const db = open();
db.exec('CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT)');

/**
 * Consistent copy of the full database to destPath (backup-plugin style).
 * Truncates the WAL into the main file first, so no -wal sidecar is needed
 * while reading.
 */
async function snapshot(destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (typeof db.backup === 'function') {
    await db.backup(destPath);
    return true;
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(DB_PATH, destPath);
  return true;
}

module.exports = { db, DB_PATH, snapshot };
