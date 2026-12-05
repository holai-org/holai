const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');
const { HttpError } = require('../core/HttpError');
const { wrap } = require('../core/util');

/**: software updates (docs/deployment.md "Software updates & rollback").
 *  Read for every signed-in user; apply/rollback/channel are admin actions. */
module.exports = function updateRoutes({ updates }) {
  const router = express.Router();
  router.use(authenticate);

  const ok = (res, body) => res.json(body);

  router.get('/', (req, res) => ok(res, updates.status()));

  // the dashboard's button forces past the caches; a page-load silent
  // refresh passes ?force=0 and reuses the 10-minute releases cache
  router.post('/check', wrap(async (req, res) => ok(res, await updates.check({ force: req.query.force !== '0' }))));

  router.put('/channel', requireScope('settings:updates'), wrap(async (req, res) => {
    try {
      ok(res, updates.setChannel(req.body || {}));
    } catch (err) {
      throw new HttpError(err.status || 400, err.message);
    }
  }));

  // paginated recent releases (the dashboard's "install any version" list)
  router.get('/releases', requireScope('settings:updates'), wrap(async (req, res) => {
    ok(res, await updates.releasesPage(Number(req.query.page) || 0));
  }));

  router.post('/apply', requireScope('settings:updates'), wrap(async (req, res) => {
    try {
      ok(res, await updates.apply(req.body?.version));
    } catch (err) {
      throw new HttpError(err.status || 500, err.message);
    }
  }));

  router.post('/rollback', requireScope('settings:updates'), wrap(async (req, res) => {
    try {
      ok(res, await updates.rollback(req.body?.version));
    } catch (err) {
      throw new HttpError(err.status || 500, err.message);
    }
  }));

  return router;
};
