const express = require('express');
const { authenticate } = require('../middleware/auth');

/**
 * Dashboard widget registry + per-user layout.
 *
 * Widgets are declared by plugins in their manifest (`widgets` array, see
 * docs/plugins-api.md) and rendered by the dashboard as compact iframes
 * served from the plugin's own ui/ folder. The core only aggregates the
 * declarations and persists each user's arrangement — it knows nothing
 * about what a widget shows.
 */
module.exports = function dashboardRoutes({ pluginManager, settingsStore }) {
  const router = express.Router();
  router.use(authenticate);

  // every enabled plugin's widget declarations, normalized. A plugin may
  // declare widgets statically in the manifest AND provide a `widgets(ctx)`
  // method in index.js returning extra runtime declarations (e.g. one card
  // per device) — the two lists are merged by id.
  router.get('/widgets', async (req, res) => {
    const out = [];
    for (const [name, entry] of Object.entries(pluginManager.instances)) {
      if (pluginManager.enabled[name] === false) continue;
      const collect = (widgets) => {
        if (!Array.isArray(widgets)) return;
        for (const w of widgets) {
          if (!w || !w.id || !w.entry) continue;
          const span = (v, d) =>
            Array.isArray(v) && v.length === 2 && v.every((n) => Number.isInteger(n) && n >= 1 && n <= 4)
              ? v
              : d;
          const size = span(w.size, [1, 1]);
          out.push({
            plugin: name,
            id: String(w.id),
            title: String(w.title || w.id),
            entry: `widgets/${String(w.entry).replace(/^widgets\//, '')}`,
            size,
            min: span(w.min, [1, 1]),
            max: span(w.max, size),
            // the ⚙ button shows only for widgets that own a settings schema
            hasSettings: Boolean(w.settings),
          });
        }
      };
      collect(pluginManager.tools[name]?.widgets);
      // runtime hook — one failing plugin must not kill the registry
      if (typeof entry?.instance?.widgets === 'function') {
        try {
          collect(await entry.instance.widgets(pluginManager.ctxFor(name)));
        } catch (err) {
          console.error(`[dashboard] widgets(${name}) failed: ${err.message}`);
        }
      }
    }
    // merge duplicates by plugin/id (runtime wins on conflict)
    const seen = new Map();
    for (const w of out) seen.set(`${w.plugin}/${w.id}`, w);
    res.json([...seen.values()]);
  });

  const layoutKey = (uid) => `dashboard-layout:${uid}`;
  const validLayout = (l) =>
    l &&
    typeof l === 'object' &&
    Array.isArray(l.items) &&
    l.items.every(
      (i) =>
        i &&
        typeof i.plugin === 'string' &&
        typeof i.widget === 'string' &&
        Number.isInteger(i.w) && i.w >= 1 && i.w <= 4 &&
        Number.isInteger(i.h) && i.h >= 1 && i.h <= 4 &&
        (i.iid === undefined || (typeof i.iid === 'string' && i.iid.length <= 64)) &&
        // per-widget user settings — an opaque JSON blob the widget owns
        (i.s === undefined ||
          (typeof i.s === 'object' && i.s !== null && !Array.isArray(i.s) &&
            JSON.stringify(i.s).length <= 4000))
    ) &&
    // kinds the user removed from the default set — they must not respawn
    // on the next boot; re-adding from the picker clears the entry
    (l.dismissed === undefined ||
      (Array.isArray(l.dismissed) && l.dismissed.length <= 64 &&
        l.dismissed.every((k) => typeof k === 'string' && k.length <= 64)));

  router.get('/layout', (req, res) => {
    res.json(settingsStore.get(layoutKey(req.user.sub), null));
  });

  router.put('/layout', (req, res) => {
    const layout = req.body;
    if (!validLayout(layout)) return res.status(400).json({ error: 'invalid layout' });
    // only whitelisted fields persist — the rest is dashboard-local
    settingsStore.set(
      layoutKey(req.user.sub),
      {
        v: 1,
        items: layout.items.map(({ plugin, widget, w, h, iid, s }) => ({ plugin, widget, w, h, iid, s })),
        dismissed: layout.dismissed || [],
      }
    );
    res.json({ ok: true });
  });

  return router;
};
