const express = require('express');
const { authenticate } = require('../middleware/auth');
const { wrap } = require('../core/util');

/**: GET /tools, POST /tools/:name (direct tool invocation). */
module.exports = function toolRoutes({ pluginManager }) {
  const router = express.Router();
  router.use(authenticate);

  router.get('/', (req, res) => res.json(pluginManager.toolsForUser(req.user)));

  router.post('/:name', wrap(async (req, res) => {
    res.json(await pluginManager.callTool(req.params.name, req.body || {}, req.user));
  }));

  return router;
};
