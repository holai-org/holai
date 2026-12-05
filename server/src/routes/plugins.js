const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');
const { wrap } = require('../core/util');

/**: plugin management endpoints. */
module.exports = function pluginRoutes({ pluginManager, updater }) {
  const router = express.Router();
  router.use(authenticate);

  router.get('/', (req, res) =>
    res.json(pluginManager.listInstalled().map((p) => ({
      ...p,
      trust: updater.lockEntry(p.name)?.trust ?? null,
      // bundled core plugins / pure local plugins have no npm package —
      // they update with the core, the UI must not offer marketplace updates
      npmManaged: updater.npmManaged(p.name),
      hasVersions: updater.storedVersions(p.name).length > 0,
    })))
  );

  router.get('/updates', wrap(async (req, res) => res.json(await updater.checkUpdates())));

  router.get('/:name/manifest', (req, res) => {
    const manifest = pluginManager.tools[req.params.name];
    if (!manifest) return res.status(404).json({ error: `plugin "${req.params.name}" not found` });
    res.json(manifest);
  });

  router.get('/:name/migrations', (req, res) => res.json(updater.listMigrations(req.params.name)));

  router.post('/install', requireScope('plugins:install'), wrap(async (req, res) => {
    const { source = 'npm', package: pkg, version, approveScopes = false, force = false, acknowledgeRisk = false } = req.body || {};
    if (source !== 'npm') {
      return res.status(501).json({ error: `install source "${source}" is not implemented yet (npm only)` });
    }
    res.json(await updater.installFromNpm({ name: pkg, version }, { approveScopes, force, acknowledgeRisk }));
  }));

  router.post('/:name/apply-update', requireScope('plugins:update'), wrap(async (req, res) => {
    const { approveScopes = false, force = false, acknowledgeRisk = false } = req.body || {};
    res.json(await updater.applyUpdate(req.params.name, { approveScopes, force, acknowledgeRisk }));
  }));

  router.post('/:name/rollback', requireScope('plugins:update'), wrap(async (req, res) => {
    res.json(await updater.rollback(req.params.name));
  }));

  router.post('/:name/enable', requireScope('plugins:update'), (req, res) => {
    if (!pluginManager.tools[req.params.name]) return res.status(404).json({ error: `plugin "${req.params.name}" not found` });
    pluginManager.setEnabled(req.params.name, true);
    res.json({ plugin: req.params.name, enabled: true });
  });

  router.post('/:name/disable', requireScope('plugins:update'), (req, res) => {
    if (!pluginManager.tools[req.params.name]) return res.status(404).json({ error: `plugin "${req.params.name}" not found` });
    pluginManager.setEnabled(req.params.name, false);
    res.json({ plugin: req.params.name, enabled: false });
  });

  router.delete('/:name', requireScope('plugins:remove'), wrap(async (req, res) => {
    res.json(await updater.uninstall(req.params.name));
  }));

  return router;
};
