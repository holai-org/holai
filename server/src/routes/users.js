const crypto = require('crypto');
const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');
const { users, hashPassword, isValidRole } = require('../core/auth');
const { ROLE_LEVEL } = require('../core/permissions');

/**: household profiles, role assignment, kid restrictions. */
module.exports = function userRoutes() {
  const router = express.Router();
  router.use(authenticate, requireScope('users:manage'));

  const publicUser = (u) => ({
    id: u.id,
    username: u.username,
    role: u.role,
    allowedTools: u.allowedTools || null,
    quietHours: u.quietHours || null,
    createdAt: u.createdAt,
  });

  const isLastAdmin = (user) => {
    const admins = Object.values(users.data).filter((u) => u.role === 'admin');
    return user?.role === 'admin' && admins.length === 1;
  };

  router.get('/', (req, res) => res.json(Object.values(users.data).map(publicUser)));

  router.post('/', (req, res) => {
    const { username, password, role = 'user', allowedTools, quietHours } = req.body || {};
    if (!username || !password) return res.status(400).json({ error: 'username and password are required' });
    if (!isValidRole(role)) return res.status(400).json({ error: `role must be one of: ${Object.keys(ROLE_LEVEL).join(', ')}` });
    if (Object.values(users.data).some((u) => u.username === username)) {
      return res.status(409).json({ error: 'username already exists' });
    }
    const id = crypto.randomUUID();
    users.data[id] = {
      id,
      username: String(username),
      passwordHash: hashPassword(String(password)),
      role,
      allowedTools: Array.isArray(allowedTools) && allowedTools.length ? allowedTools : undefined,
      quietHours: normalizeQuietHours(quietHours),
      createdAt: new Date().toISOString(),
    };
    users.persist();
    res.status(201).json(publicUser(users.data[id]));
  });

  router.put('/:id', (req, res) => {
    const user = users.data[req.params.id];
    if (!user) return res.status(404).json({ error: 'user not found' });
    const { password, role, allowedTools, quietHours } = req.body || {};
    if (role !== undefined) {
      if (!isValidRole(role)) return res.status(400).json({ error: `role must be one of: ${Object.keys(ROLE_LEVEL).join(', ')}` });
      if (role !== 'admin' && isLastAdmin(user)) return res.status(409).json({ error: 'cannot demote the last admin' });
      user.role = role;
    }
    if (password) user.passwordHash = hashPassword(String(password));
    if (allowedTools !== undefined) user.allowedTools = Array.isArray(allowedTools) && allowedTools.length ? allowedTools : undefined;
    if (quietHours !== undefined) user.quietHours = normalizeQuietHours(quietHours);
    users.persist();
    res.json(publicUser(user));
  });

  router.delete('/:id', (req, res) => {
    const user = users.data[req.params.id];
    if (!user) return res.status(404).json({ error: 'user not found' });
    if (isLastAdmin(user)) return res.status(409).json({ error: 'cannot remove the last admin' });
    delete users.data[req.params.id];
    users.persist();
    res.json({ deleted: req.params.id });
  });

  return router;
};

function normalizeQuietHours(qh) {
  if (!qh) return undefined;
  const { start, end } = qh;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > 23 || end < 0 || end > 23) {
    return undefined;
  }
  return { start, end };
}
