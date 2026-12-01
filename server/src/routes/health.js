const express = require('express');
const config = require('../config');
const { wrap } = require('../core/util');
const home = require('../core/home');

/**: public health endpoint (core + STT + TTS status).
 * `homeId` (a resolver function) comes injected from index.js — it is the
 * hub-pairing identity of THIS instance; LAN profiles latch it into their
 * profile so LAN and hub twins share ONE chat history. */
module.exports = function healthRoutes({ pluginManager, homeId }) {
  const router = express.Router();

  router.get('/', wrap(async (req, res) => {
    const [sttUp, ttsUp] = await Promise.all([ping(config.stt.baseUrl), ping(config.tts.baseUrl)]);
    res.json({
      status: 'ok',
      app: 'holai-core', // discovery signature — clients scan the LAN for this
      home: home.getHome(), // instance identity: { name, color } for the clients
      homeId: typeof homeId === 'function' ? String(homeId() || '') : '',
      services: { stt: sttUp ? 'up' : 'down', tts: ttsUp ? 'up' : 'down' },
      plugins: pluginManager.listInstalled().length,
      uptimeSec: Math.round(process.uptime()),
    });
  }));

  return router;
};

async function ping(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.status < 500;
  } catch {
    return false;
  }
}
