const express = require('express');
const { authenticate } = require('../middleware/auth');
const { wrap } = require('../core/util');

/**
 * Server-initiated notification: any authenticated
 * user (or a plugin calling the API) can push a message to everyone currently
 * watching this home — a chat bubble / in-app alert on LAN (ws /api/v1/events)
 * and a push through the hub to remote phones. `audioId` (e.g. from a
 * previous /voice or /chat TTS result) turns it into a voice notification.
 */
module.exports = function notifyRoutes({ publish }) {
  const router = express.Router();
  router.use(authenticate);

  router.post('/', wrap(async (req, res) => {
    const title = String(req.body?.title || '').trim().slice(0, 120);
    const body = String(req.body?.body || '').trim().slice(0, 1000);
    const audioId = req.body?.audioId ? String(req.body.audioId) : null;
    if (!title && !body && !audioId) {
      return res.status(400).json({ error: 'title, body or audioId is required' });
    }
    const event = publish('notify', { by: req.user.username, title, body, audioId });
    res.json({ ok: true, event });
  }));

  return router;
};
