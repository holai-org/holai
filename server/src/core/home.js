const { db } = require('./db');
const { HttpError } = require('./HttpError');

/**
 * Home identity (docs/client.md): every holai instance carries a
 * displayable name and an accent color. Persisted in the SQLite `config`
 * table so users can change both. The color defaults to a RANDOM palette
 * entry — generated once and stored — so a second house looks/feels
 * different without the user touching any settings.
 */
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PALETTE = [
  '#3949ab', // indigo
  '#00897b', // teal
  '#6d4c41', // brown
  '#ad1457', // pink
  '#4527a0', // deep purple
  '#1565c0', // blue
  '#00695c', // dark teal
  '#7b1fa2', // purple
  '#e65100', // deep orange
  '#37474f', // blue grey
];

function getConfigValue(key) {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setConfigValue(key, value) {
  db.prepare(
    'INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

/** Returns { name, color } — color is generated (random palette) on first call. */
function getHome() {
  let color = getConfigValue('home_color');
  if (!color || !COLOR_RE.test(color)) {
    color = PALETTE[Math.floor(Math.random() * PALETTE.length)];
    setConfigValue('home_color', color);
  }
  return {
    name: getConfigValue('home_name') || 'My home',
    color: color.toLowerCase(),
  };
}

/** Updates the name and/or color; validates inputs, returns the new state. */
function setHome({ name, color } = {}) {
  if (name !== undefined) {
    const n = String(name).trim();
    if (!n || n.length > 60) throw new HttpError(400, 'name must be 1–60 characters');
    setConfigValue('home_name', n);
  }
  if (color !== undefined) {
    const c = String(color).trim();
    if (!COLOR_RE.test(c)) throw new HttpError(400, 'color must be a hex string like #3949ab');
    setConfigValue('home_color', c.toLowerCase());
  }
  return getHome();
}

module.exports = { getHome, setHome };
