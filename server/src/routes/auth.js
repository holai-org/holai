const crypto = require('crypto');
const express = require('express');
const { authenticate } = require('../middleware/auth');
const { users, findUserByUsername, createToken, verifyPassword, hashPassword } = require('../core/auth');

module.exports = function authRoutes() {
  const router = express.Router();

  router.post('/login', (req, res) => {
    const { username, password, remember } = req.body || {};
    const user = username && findUserByUsername(String(username));
    if (!user || !verifyPassword(String(password || ''), user.passwordHash)) {
      return res.status(401).json({ error: 'invalid credentials' });
    }
    res.json({
      token: createToken(user, { longLived: remember === true }),
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        allowedTools: user.allowedTools || null,
        quietHours: user.quietHours || null,
      },
    });
  });

  /** Passwordless guest session (least-privileged role). */
  router.post('/guest', (req, res) => {
    const { remember } = req.body || {};
    let user = findUserByUsername('guest');
    if (!user) {
      const id = crypto.randomUUID();
      users.data[id] = {
        id,
        username: 'guest',
        passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')),
        role: 'guest',
        createdAt: new Date().toISOString(),
      };
      users.persist();
      user = users.data[id];
    } else if (user.role !== 'guest') {
      user.role = 'guest';
      users.persist();
    }
    res.json({
      token: createToken(user, { longLived: remember === true }),
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        allowedTools: user.allowedTools || null,
        quietHours: user.quietHours || null,
      },
    });
  });

  router.get('/me', authenticate, (req, res) => res.json(req.user));

  return router;
};
