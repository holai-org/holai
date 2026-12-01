const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');
const { EXTERNAL_PROVIDERS } = require('../core/consent');

/**
 * AI permission modes per user (docs/architecture.md "AI permissions &
 * consent"): the dashboard admin page reads/writes them; the consent
 * answers' "always" button writes the same store. Devices are listed by
 * the tuya plugin's own GET /plugins/tuya/devices route.
 */
module.exports = function permissionRoutes({ consent, pluginManager }) {
  const router = express.Router();
  router.use(authenticate);

  // what can be permitted at all (device keys ride the tuya device route)
  router.get('/catalog', requireScope('settings:ai-permissions'), (req, res) => {
    const tools = Object.entries(pluginManager.tools).map(([name, m]) => ({
      name,
      description: m.description || '',
      control: m.control?.actions || [],
      controlDescription: m.control?.description || '',
    }));
    res.json({ providers: EXTERNAL_PROVIDERS, tools });
  });

  router.get('/:userId', requireScope('settings:ai-permissions'), (req, res) => {
    res.json({ modes: consent.modes(req.params.userId) });
  });

  router.put('/:userId', requireScope('settings:ai-permissions'), (req, res) => {
    const { kind, key, mode } = req.body || {};
    consent.setMode(req.params.userId, kind, key, mode, req.user.username);
    res.json({ ok: true, modes: consent.modes(req.params.userId) });
  });

  return router;
};
