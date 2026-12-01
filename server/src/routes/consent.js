const express = require('express');
const { authenticate } = require('../middleware/auth');

/**
 * AI consent (docs/architecture.md "AI permissions & consent"): answering
 * the pending permission requests the gate raised. Respond works for the
 * requesting user or an admin (so the speaker user's spoken asks can be
 * confirmed from the phone); pending lists one's own, admins see all.
 */
module.exports = function consentRoutes({ consent }) {
  const router = express.Router();
  router.use(authenticate);

  router.get('/pending', (req, res) => {
    res.json({ requests: consent.pendingFor(req.user) });
  });

  router.post('/respond', (req, res) => {
    try {
      res.json(consent.respond(req.body?.id, { allow: req.body?.allow, always: req.body?.always }, req.user));
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  return router;
};
