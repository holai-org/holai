const { SqlStore } = require('./sqlStore');

/**
 * Per-user session language: persists in the SQLite
 * `store` table; missing entry = no preference (detection rules).
 */
const prefs = new SqlStore('user-lang', {});

const get = (userId) => prefs.get(userId) || null;
const set = (userId, code) => {
  if (code) prefs.set(userId, code);
  else prefs.set(userId, null); // explicit auto
  return get(userId);
};

module.exports = { get, set };
