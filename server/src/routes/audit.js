const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');

/**: queryable audit log (who, when, which tool, args, result). */
module.exports = function auditRoutes({ audit }) {
  const router = express.Router();
  router.use(authenticate, requireScope('audit:read'));

  // retention: how many days the audit ring keeps (admin-editable)
  router.get('/retention', (req, res) => {
    res.json({ days: audit.retentionDays });
  });

  router.put(
    '/retention',
    requireScope('audit:manage'),
    (req, res) => {
      const days = Number((req.body || {}).days);
      if (!Number.isFinite(days)) return res.status(400).json({ error: 'days must be a number' });
      res.json({ days: audit.setRetention(days) });
    }
  );

  router.get('/', (req, res) => {
    res.json(audit.query({
      user: req.query.user,
      tool: req.query.tool,
      // filter modes: default = include; `toolExclude=1` drops the tool's
      // entries instead (dashboard + client "exclude" checkbox)
      toolExclude: req.query.toolExclude === '1',
      from: req.query.from,
      to: req.query.to,
      limit: Number(req.query.limit) || 100,
      offset: Number(req.query.offset) || 0,
    }));
  });

  return router;
};
