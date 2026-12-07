const express = require('express');
const { authenticate, requireScope } = require('../middleware/auth');
const { PRIORITIES } = require('../core/eventPriority');

/** Event priority rules + the recent-events/alarm feeds (docs/api.md).
 *  Rules are admin-managed (dashboard → Events); the alarm feed needs only
 *  authentication — thin clients (the speaker bridge) poll it. */
module.exports = function eventRoutes({ eventPriorities }) {
  const router = express.Router();
  router.use(authenticate);

  router.get('/priorities', requireScope('settings:events'), (req, res) => {
    res.json({ rules: eventPriorities.rules() });
  });

  router.put('/priorities', requireScope('settings:events'), (req, res) => {
    const raw = Array.isArray(req.body?.rules) ? req.body.rules : null;
    if (!raw) { res.status(400).json({ error: 'body needs "rules": [ … ]' }); return; }
    const rules = [];
    for (const r of raw.slice(0, 100)) {
      if (!r || typeof r !== 'object' || !PRIORITIES.includes(r.priority)) {
        res.status(400).json({ error: 'every rule needs priority "moderate" or "alarm"' });
        return;
      }
      const type = typeof r.type === 'string' ? r.type.trim().slice(0, 60) : '';
      const source = typeof r.source === 'string' ? r.source.trim().slice(0, 60) : '';
      const text = typeof r.text === 'string' ? r.text.trim().slice(0, 200) : '';
      if (!type && !source && !text) {
        res.status(400).json({ error: 'a rule needs at least one of type / source / text' });
        return;
      }
      rules.push({
        id: r.id || `ev-${Date.now().toString(36)}-${rules.length}`,
        priority: r.priority,
        enabled: r.enabled !== false,
        ...(type ? { type } : {}),
        ...(source ? { source } : {}),
        ...(text ? { text } : {}),
      });
    }
    eventPriorities.saveRules(rules);
    res.json({ rules });
  });

  /** the last ~200 events of every priority — the rules editor's "mark a
   *  past event" list (events happen in the future; history helps naming them) */
  router.get('/recent', requireScope('settings:events'), (req, res) => {
    res.json({ events: eventPriorities.recent });
  });

  /** moderate/alarm events since an ISO timestamp — polled by the speaker
   *  bridge and other thin clients; any authenticated user may read it (it
   *  is the same content the events websocket pushes). `deep=1` adds the
   *  persistent audit history: the websocket only reaches a LIVE listener,
   *  a phone being updated or backgrounded misses pushes and must fetch
   *  them afterwards (the recent ring churns within minutes). */
  router.get('/alarms', (req, res) => {
    const deep = req.query.deep === '1' || req.query.deep === 'true';
    res.json({ now: new Date().toISOString(), events: eventPriorities.alarmsSince(req.query.since, { deep }) });
  });

  return router;
};
