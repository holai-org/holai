const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');
const { wrap } = require('../core/util');
const npmRegistry = require('../core/registry');

/**: npm marketplace search + package details. */
module.exports = function registryRoutes() {
  const router = express.Router();
  router.use(authenticate, requireScope('plugins:install'));

  router.get('/search', wrap(async (req, res) => {
    res.json(await npmRegistry.searchPlugins(req.query.q || '', Number(req.query.limit) || 10));
  }));

  router.get('/package', wrap(async (req, res) => {
    const name = req.query.name;
    if (!name) return res.status(400).json({ error: 'query parameter "name" is required (e.g. @holai-org/plugin-light)' });
    const data = await npmRegistry.getPackage(String(name));
    res.json({
      name: data.name,
      description: data.description,
      'dist-tags': data['dist-tags'],
      versions: Object.keys(data.versions || {}),
      homepage: data.homepage,
      repository: data.repository,
      trust: await npmRegistry.trustOf(String(name)),
    });
  }));

  return router;
};
