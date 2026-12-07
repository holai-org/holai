const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');
const { wrap } = require('../core/util');

/**
 *: admin screen "Remote access" — configure the
 * hub session (hub URL / home id / pair key), see status, get the QR string.
 * Admin-only (settings:remote-access scope).
 */
module.exports = function relayRoutes({ hubSession }) {
  const router = express.Router();
  router.use(authenticate, requireScope('settings:remote-access'));

  router.get('/status', wrap(async (req, res) => {
    const s = hubSession.status();
    res.json({ ...s, code: hubSession.connectionCode() });
  }));

  /** Store hub credentials (hub URL, pasted public key + admin token). */
  router.put('/config', wrap(async (req, res) => {
    res.json(hubSession.apply({
      hubUrl: req.body?.hubUrl,
      enabled: req.body?.enabled,
      hubPubKey: req.body?.hubPubKey,
      adminToken: req.body?.adminToken,
    }));
  }));

  /** Register/rotate at the hub using the stored hub-signed admin token.
   *  `revoke: true` = hard cut: no legacy key, fresh E2E key — every old
   *  connection code stops working (lost/stolen phone). */
  router.post('/pair', wrap(async (req, res) => {
    try {
      res.json(await hubSession.pair({
        rotate: !!req.body?.rotate,
        revoke: !!req.body?.revoke,
        enabled: req.body?.enabled,
      }));
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message });
    }
  }));

  /**
   * Public-hub self-service pairing: paste just a public hub URL (a hosted
   * "public mode" hub) and get the pair key + QR — no admin token needed.
   */
  router.post('/public-pair', wrap(async (req, res) => {
    try {
      if (req.body?.hubUrl !== undefined) hubSession.apply({ hubUrl: req.body.hubUrl, enabled: true });
      res.json(await hubSession.pairPublic());
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message });
    }
  }));

  return router;
};
