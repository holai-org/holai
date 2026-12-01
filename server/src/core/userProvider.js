const { SqlStore } = require('./sqlStore');

/**
 * Per-user dynamic AI provider override: persists in the SQLite
 * `store` table. Missing entry = no override (the DEFAULT provider from the
 * ai-provider settings answers). Set by the spoken "for response use
 * openrouter" command, cleared by "use the default provider".
 */
const prefs = new SqlStore('user-provider', {});

const get = (userId) => prefs.get(userId) || null;
const set = (userId, type) => {
  prefs.set(userId, type || null); // null = back to the default
  return get(userId);
};

module.exports = { get, set };
