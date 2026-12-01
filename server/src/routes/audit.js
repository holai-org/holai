const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');

/**: queryable audit log (who, when, which tool, args, result). */
module.exports = function auditRoutes({ audit }) {
  const router = express.Router();
  router.use(authenticate, requireScope('audit:read'));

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
