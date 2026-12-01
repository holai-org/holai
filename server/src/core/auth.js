const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { SqlStore } = require('./sqlStore');
const { effectiveScopes, isValidRole } = require('./permissions');

const users = new SqlStore('users', {});

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [salt, hash] = String(stored).split(':');
    const candidate = crypto.scryptSync(password, salt, 64);
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), candidate);
  } catch {
    return false;
  }
}

function createToken(user, { longLived = false } = {}) {
  return jwt.sign(
    {
      sub: user.id,
      username: user.username,
      role: user.role,
      scopes: effectiveScopes(user.role),
      allowedTools: user.allowedTools || null,
      quietHours: user.quietHours || null,
    },
    config.jwtSecret,
    { expiresIn: longLived ? config.jwtLongTtl : config.jwtTtl }
  );
}

function verifyToken(token) {
  return jwt.verify(token, config.jwtSecret);
}

function findUserByUsername(username) {
  return Object.values(users.data).find((u) => u.username === username) || null;
}

/** Creates admin/admin on first start so the dashboard is reachable. */
function ensureDefaultAdmin() {
  if (Object.keys(users.data).length > 0) return;
  const id = crypto.randomUUID();
  users.data[id] = {
    id,
    username: 'admin',
    passwordHash: hashPassword('admin'),
    role: 'admin',
    createdAt: new Date().toISOString(),
  };
  users.persist();
  console.warn('[auth] created default admin user "admin" (password "admin") — change the password!');
}

module.exports = {
  users,
  hashPassword,
  verifyPassword,
  createToken,
  verifyToken,
  findUserByUsername,
  ensureDefaultAdmin,
  isValidRole,
};
